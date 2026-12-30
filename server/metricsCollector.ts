import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { cacheStore } from './cacheStore.ts';
import { customLayerStore } from './customLayerStore.ts';
import { datasetManager } from './datasetManager.ts';
import { systemLogStore } from './logStore.ts';
import { pmtilesService } from './pmtilesService.ts';
import { requestStatsStore } from './requestStatsStore.ts';
import type { SystemMetricsSnapshot } from './types.ts';
import { probeValhallaStatus } from './valhallaClient.ts';

interface HttpMetricSample {
  ts: number;
  durationMs: number;
  statusCode: number;
}

const WINDOW_5M_MS = 5 * 60 * 1000;
const WINDOW_1M_MS = 60 * 1000;
const MAX_SAMPLES = 20_000;

class MetricsCollector {
  private eventLoopMonitor = monitorEventLoopDelay({ resolution: 20 });
  private samples: HttpMetricSample[] = [];
  private lastCpuUsage = process.cpuUsage();
  private lastCpuAt = Date.now();
  private lastCpuPercent = 0;

  constructor() {
    try {
      this.eventLoopMonitor.enable();
    } catch {
      // Ignore if environment restricts perf_hooks
    }
  }

  recordHttpSample(durationMs: number, statusCode: number): void {
    const now = Date.now();
    this.samples.push({
      ts: now,
      durationMs: Math.max(0, durationMs),
      statusCode,
    });
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    }
    this.pruneOldSamples(now);
  }

  private pruneOldSamples(now: number): void {
    const cutoff = now - WINDOW_5M_MS;
    let dropCount = 0;
    while (dropCount < this.samples.length && this.samples[dropCount].ts < cutoff) {
      dropCount += 1;
    }
    if (dropCount > 0) {
      this.samples.splice(0, dropCount);
    }
  }

  private computeCpuPercent(cores: number): number {
    const now = Date.now();
    const elapsedMs = now - this.lastCpuAt;
    if (elapsedMs < 250) {
      return this.lastCpuPercent;
    }
    const diff = process.cpuUsage(this.lastCpuUsage);
    this.lastCpuUsage = process.cpuUsage();
    this.lastCpuAt = now;

    const totalCpuUs = diff.user + diff.system;
    const elapsedUs = elapsedMs * 1000 * Math.max(1, cores);
    const pct = elapsedUs > 0 ? (totalCpuUs / elapsedUs) * 100 : 0;
    this.lastCpuPercent = Number(Math.min(100, Math.max(0, pct)).toFixed(2));
    return this.lastCpuPercent;
  }

  async collectSnapshot(): Promise<SystemMetricsSnapshot> {
    const now = Date.now();
    this.pruneOldSamples(now);

    const cpus = os.cpus();
    const cores = cpus.length || 1;
    const cpuModel = cpus[0]?.model?.trim() || 'Virtual CPU';
    const [load1, load5, load15] = os.loadavg();
    const processCpuPercent = this.computeCpuPercent(cores);

    const mem = process.memoryUsage();
    const osTotal = os.totalmem();
    const osFree = os.freemem();
    const osUsedPct = osTotal > 0 ? Number((((osTotal - osFree) / osTotal) * 100).toFixed(1)) : 0;

    // Event loop delay (nanoseconds -> milliseconds)
    const meanMs = Number((this.eventLoopMonitor.mean / 1e6).toFixed(2));
    const p50Ms = Number((this.eventLoopMonitor.percentile(50) / 1e6).toFixed(2));
    const p95Ms = Number((this.eventLoopMonitor.percentile(95) / 1e6).toFixed(2));
    const maxMs = Number((this.eventLoopMonitor.max / 1e6).toFixed(2));

    // Rolling HTTP stats
    const cutoff1m = now - WINDOW_1M_MS;
    let count1m = 0;
    let err5m = 0;
    let durSum5m = 0;
    const durations5m: number[] = [];

    for (const s of this.samples) {
      if (s.ts >= cutoff1m) count1m += 1;
      if (s.statusCode >= 400) err5m += 1;
      durSum5m += s.durationMs;
      durations5m.push(s.durationMs);
    }

    durations5m.sort((a, b) => a - b);
    const count5m = this.samples.length;
    const p95Idx = count5m > 0 ? Math.min(count5m - 1, Math.floor(count5m * 0.95)) : 0;
    const p95LatencyMs5m = count5m > 0 ? Number(durations5m[p95Idx].toFixed(1)) : 0;
    const avgLatencyMs5m = count5m > 0 ? Number((durSum5m / count5m).toFixed(1)) : 0;
    const errorRatePercent5m = count5m > 0 ? Number(((err5m / count5m) * 100).toFixed(1)) : 0;

    const uptimeSeconds = Math.round(process.uptime());
    const requestsPerMinute =
      uptimeSeconds >= 60
        ? count1m
        : Number(((count5m / Math.max(10, uptimeSeconds)) * 60).toFixed(1));

    // Storage health + Postgres ping
    const storageStatus = datasetManager.getStorageStatus();
    const pgPool = datasetManager.getPgPool();
    let postgresUp = false;
    let postgresPingMs: number | null = null;
    if (pgPool) {
      const t0 = performance.now();
      try {
        await pgPool.query('SELECT 1');
        postgresUp = true;
        postgresPingMs = Number((performance.now() - t0).toFixed(2));
      } catch {
        postgresUp = false;
        postgresPingMs = null;
      }
    }

    // Active dataset info
    let activeMeta: ReturnType<typeof datasetManager.getActiveGraph>['metadata'] | null = null;
    try {
      activeMeta = datasetManager.getActiveGraph().metadata;
    } catch {
      activeMeta = null;
    }
    const datasets = await datasetManager.listDatasets().catch(() => []);
    const compileStatus = datasetManager.getCompileStatus();
    const statsSummary = requestStatsStore.getSummary(7);
    const logCounts = systemLogStore.getCountsByLevel();
    const [valhallaStatus, pmtilesStatus, customLayersCount] = await Promise.all([
      probeValhallaStatus().catch(() => undefined),
      pmtilesService.getStatus().catch(() => undefined),
      customLayerStore.getCount().catch(() => 0),
    ]);

    return {
      timestamp: new Date(now).toISOString(),
      hostname: os.hostname(),
      nodeVersion: process.version,
      platform: `${os.platform()} ${os.arch()}`,
      pid: process.pid,
      uptimeSeconds,
      cpu: {
        cores,
        model: cpuModel,
        processPercent: processCpuPercent,
        loadAvg1m: Number(load1.toFixed(2)),
        loadAvg5m: Number(load5.toFixed(2)),
        loadAvg15m: Number(load15.toFixed(2)),
      },
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
        osTotalBytes: osTotal,
        osFreeBytes: osFree,
        osUsedPercent: osUsedPct,
      },
      eventLoop: {
        meanMs: Number.isFinite(meanMs) ? meanMs : 0,
        p50Ms: Number.isFinite(p50Ms) ? p50Ms : 0,
        p95Ms: Number.isFinite(p95Ms) ? p95Ms : 0,
        maxMs: Number.isFinite(maxMs) ? maxMs : 0,
      },
      http: {
        requestsPerMinute,
        requestsLast1m: count1m,
        requestsLast5m: count5m,
        avgLatencyMs5m,
        p95LatencyMs5m,
        errorRatePercent5m,
        errorsLast5m: err5m,
        totalRequestsAllTime: statsSummary.totals.totalRequests,
      },
      storage: {
        mode: storageStatus.storageMode,
        postgresUp,
        postgresPingMs,
        poolTotal: pgPool?.totalCount ?? 0,
        poolIdle: pgPool?.idleCount ?? 0,
        poolWaiting: pgPool?.waitingCount ?? 0,
        postgisVersion: storageStatus.postgisVersion,
        pgroutingVersion: storageStatus.pgroutingVersion,
      },
      valhalla: valhallaStatus,
      pmtiles: pmtilesStatus
        ? {
            activeFile: pmtilesStatus.activeFile,
            basemapMode: pmtilesStatus.activeMode,
            totalFiles: pmtilesStatus.files.length,
          }
        : undefined,
      customLayersCount,
      cache: cacheStore.getStats(),
      dataset: {
        activeId: activeMeta?.id ?? null,
        activeName: activeMeta?.name ?? null,
        routableNodes: activeMeta?.stats.routableNodes ?? 0,
        routableEdges: activeMeta?.stats.routableEdges ?? 0,
        poiCount: activeMeta?.stats.poiCount ?? 0,
        ferryEdges: activeMeta?.stats.ferryEdges ?? 0,
        loadedCount: datasets.length,
        compilePhase: compileStatus.phase,
        compileProgressPercent: compileStatus.progressPercent,
      },
      logs: logCounts,
    };
  }

  async renderPrometheusMetrics(): Promise<string> {
    const snap = await this.collectSnapshot();
    const summary = requestStatsStore.getSummary(7);
    const cpuUs = process.cpuUsage();
    const cpuSecondsTotal = Number(((cpuUs.user + cpuUs.system) / 1e6).toFixed(3));
    const datasetLabel = (snap.dataset.activeId ?? 'none').replace(/"/g, '\\"');

    const lines: string[] = [
      '# HELP process_cpu_seconds_total Total user and system CPU time spent in seconds.',
      '# TYPE process_cpu_seconds_total counter',
      `process_cpu_seconds_total ${cpuSecondsTotal}`,
      '',
      '# HELP process_resident_memory_bytes Resident memory size in bytes.',
      '# TYPE process_resident_memory_bytes gauge',
      `process_resident_memory_bytes ${snap.memory.rssBytes}`,
      '',
      '# HELP nodejs_heap_size_used_bytes Process heap space used from Node.js in bytes.',
      '# TYPE nodejs_heap_size_used_bytes gauge',
      `nodejs_heap_size_used_bytes ${snap.memory.heapUsedBytes}`,
      '',
      '# HELP nodejs_heap_size_total_bytes Process heap size total from Node.js in bytes.',
      '# TYPE nodejs_heap_size_total_bytes gauge',
      `nodejs_heap_size_total_bytes ${snap.memory.heapTotalBytes}`,
      '',
      '# HELP nodejs_eventloop_lag_seconds Mean event loop delay in seconds.',
      '# TYPE nodejs_eventloop_lag_seconds gauge',
      `nodejs_eventloop_lag_seconds ${(snap.eventLoop.meanMs / 1000).toFixed(6)}`,
      '',
      '# HELP nodejs_eventloop_lag_p95_seconds 95th percentile event loop delay in seconds.',
      '# TYPE nodejs_eventloop_lag_p95_seconds gauge',
      `nodejs_eventloop_lag_p95_seconds ${(snap.eventLoop.p95Ms / 1000).toFixed(6)}`,
      '',
      '# HELP nusantara_uptime_seconds NusantaraRoute process uptime in seconds.',
      '# TYPE nusantara_uptime_seconds gauge',
      `nusantara_uptime_seconds ${snap.uptimeSeconds}`,
      '',
      '# HELP nusantara_system_cpu_process_percent Normalized process CPU utilization percentage.',
      '# TYPE nusantara_system_cpu_process_percent gauge',
      `nusantara_system_cpu_process_percent ${snap.cpu.processPercent}`,
      '',
      '# HELP nusantara_system_memory_used_ratio Ratio of host memory currently used (0-1).',
      '# TYPE nusantara_system_memory_used_ratio gauge',
      `nusantara_system_memory_used_ratio ${(snap.memory.osUsedPercent / 100).toFixed(4)}`,
      '',
      '# HELP nusantara_http_requests_total Total tracked API requests served.',
      '# TYPE nusantara_http_requests_total counter',
      `nusantara_http_requests_total ${summary.totals.totalRequests}`,
      '',
      '# HELP nusantara_http_errors_total Total tracked HTTP error responses by class.',
      '# TYPE nusantara_http_errors_total counter',
      `nusantara_http_errors_total{class="4xx"} ${summary.totals.clientError4xx}`,
      `nusantara_http_errors_total{class="5xx"} ${summary.totals.serverError5xx}`,
      '',
      '# HELP nusantara_http_requests_per_minute Rolling HTTP requests per minute.',
      '# TYPE nusantara_http_requests_per_minute gauge',
      `nusantara_http_requests_per_minute ${snap.http.requestsPerMinute}`,
      '',
      '# HELP nusantara_http_request_duration_ms HTTP request duration summary in milliseconds (5m window).',
      '# TYPE nusantara_http_request_duration_ms gauge',
      `nusantara_http_request_duration_ms{quantile="avg"} ${snap.http.avgLatencyMs5m}`,
      `nusantara_http_request_duration_ms{quantile="p95"} ${snap.http.p95LatencyMs5m}`,
      '',
      '# HELP nusantara_cache_hits_total Total cache hits by namespace.',
      '# TYPE nusantara_cache_hits_total counter',
      `nusantara_cache_hits_total{namespace="all"} ${snap.cache.hits}`,
      `nusantara_cache_hits_total{namespace="tile"} ${snap.cache.tileHits}`,
      `nusantara_cache_hits_total{namespace="geocode"} ${snap.cache.geocodeHits}`,
      `nusantara_cache_hits_total{namespace="route"} ${snap.cache.routeHits}`,
      '',
      '# HELP nusantara_cache_misses_total Total cache misses by namespace.',
      '# TYPE nusantara_cache_misses_total counter',
      `nusantara_cache_misses_total{namespace="all"} ${snap.cache.misses}`,
      `nusantara_cache_misses_total{namespace="tile"} ${snap.cache.tileMisses}`,
      `nusantara_cache_misses_total{namespace="geocode"} ${snap.cache.geocodeMisses}`,
      `nusantara_cache_misses_total{namespace="route"} ${snap.cache.routeMisses}`,
      '',
      '# HELP nusantara_postgres_up PostgreSQL/PostGIS availability status (1 = up, 0 = down/disabled).',
      '# TYPE nusantara_postgres_up gauge',
      `nusantara_postgres_up ${snap.storage.postgresUp ? 1 : 0}`,
      '',
      '# HELP nusantara_postgres_ping_ms PostgreSQL SELECT 1 ping latency in milliseconds.',
      '# TYPE nusantara_postgres_ping_ms gauge',
      `nusantara_postgres_ping_ms ${snap.storage.postgresPingMs ?? 0}`,
      '',
      '# HELP nusantara_redis_up Redis cache connectivity status (1 = connected, 0 = fallback memory).',
      '# TYPE nusantara_redis_up gauge',
      `nusantara_redis_up ${snap.cache.connected ? 1 : 0}`,
      '',
      '# HELP nusantara_active_dataset_nodes Routable nodes in active OSM dataset.',
      '# TYPE nusantara_active_dataset_nodes gauge',
      `nusantara_active_dataset_nodes{dataset="${datasetLabel}"} ${snap.dataset.routableNodes}`,
      '',
      '# HELP nusantara_active_dataset_edges Routable edges in active OSM dataset.',
      '# TYPE nusantara_active_dataset_edges gauge',
      `nusantara_active_dataset_edges{dataset="${datasetLabel}"} ${snap.dataset.routableEdges}`,
      '',
      '# HELP nusantara_active_dataset_pois Indexed POIs in active OSM dataset.',
      '# TYPE nusantara_active_dataset_pois gauge',
      `nusantara_active_dataset_pois{dataset="${datasetLabel}"} ${snap.dataset.poiCount}`,
      '',
      '# HELP nusantara_logs_total Buffered centralized log entries by severity level.',
      '# TYPE nusantara_logs_total gauge',
      `nusantara_logs_total{level="info"} ${snap.logs.info}`,
      `nusantara_logs_total{level="warn"} ${snap.logs.warn}`,
      `nusantara_logs_total{level="error"} ${snap.logs.error}`,
      '',
    ];

    return lines.join('\n');
  }
}

export const metricsCollector = new MetricsCollector();
