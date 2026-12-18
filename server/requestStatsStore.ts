import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { apiKeyStore } from './apiKeyStore.ts';
import { cacheStore } from './cacheStore.ts';
import type {
  ApiRequestStatsAdminDetail,
  ApiRequestStatsSummary,
  ApiStatCategory,
  DailyRequestStat,
  EndpointRequestStat,
  StatusCodeStat,
} from './types.ts';

const PREFERRED_STATS_PATH = path.resolve(process.cwd(), 'data', 'api-stats.json');
const FALLBACK_STATS_PATH = path.join(os.tmpdir(), 'nusantara-route-data', 'api-stats.json');

const CATEGORY_LABELS: Record<ApiStatCategory, string> = {
  routing: 'Directions (Routing)',
  matrix: 'Matrix Jarak & Waktu',
  isochrones: 'Isochrones',
  snap: 'Snap ke Graf',
  export: 'Export Topologi',
  optimization: 'Optimasi VRP',
  geocode: 'Geocode & Pencarian',
  pois: 'POIs Gateway',
  tiles: 'Vector Tiles (MVT)',
  spatial_api: 'API Data Spasial',
  datasets: 'Dataset PBF',
  health: 'Health & Status',
  admin: 'Admin, Akun & API Keys',
  stats: 'Statistik API',
};

interface PersistedDiskStats {
  lastUpdatedAt: string | null;
  endpoints: EndpointRequestStat[];
  daily: DailyRequestStat[];
  statusCodes: StatusCodeStat[];
}

function getTodayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

export function normalizeApiRoute(
  method: string,
  rawUrl: string,
): { endpointKey: string; category: ApiStatCategory } | null {
  if (method === 'OPTIONS') return null;
  const qIdx = rawUrl.indexOf('?');
  let clean = (qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl).replace(/\/{2,}/g, '/');
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1);
  }

  // Ignore Vite / static asset / HTML root requests
  if (
    clean === '/' ||
    clean.startsWith('/src/') ||
    clean.startsWith('/assets/') ||
    clean.startsWith('/@') ||
    clean.startsWith('/node_modules/') ||
    clean.endsWith('.js') ||
    clean.endsWith('.mjs') ||
    clean.endsWith('.ts') ||
    clean.endsWith('.tsx') ||
    clean.endsWith('.css') ||
    clean.endsWith('.svg') ||
    clean.endsWith('.png') ||
    clean.endsWith('.ico') ||
    clean.endsWith('.map')
  ) {
    return null;
  }

  // Strip /openrouteservice or /ors mount prefix for consistent ORS normalization
  const orsPath = clean.replace(/^\/(?:openrouteservice|ors)(?=\/|$)/, '') || '/';

  // ORS v2 endpoints
  if (/^\/v2\/directions\/[^/]+(?:\/(?:json|geojson|gpx))?$/.test(orsPath)) {
    return { endpointKey: '/v2/directions/{profile}', category: 'routing' };
  }
  if (/^\/v2\/matrix\/[^/]+(?:\/json)?$/.test(orsPath)) {
    return { endpointKey: '/v2/matrix/{profile}', category: 'matrix' };
  }
  if (/^\/v2\/isochrones\/[^/]+(?:\/(?:json|geojson))?$/.test(orsPath)) {
    return { endpointKey: '/v2/isochrones/{profile}', category: 'isochrones' };
  }
  if (/^\/v2\/snap\/[^/]+(?:\/(?:json|geojson))?$/.test(orsPath)) {
    return { endpointKey: '/v2/snap/{profile}', category: 'snap' };
  }
  if (/^\/v2\/export\/[^/]+(?:\/(?:json|topojson))?$/.test(orsPath)) {
    return { endpointKey: '/v2/export/{profile}', category: 'export' };
  }
  if (orsPath === '/optimization' || orsPath === '/v2/optimization' || orsPath === '/vroom/v0') {
    return { endpointKey: '/v2/optimization', category: 'optimization' };
  }
  if (orsPath === '/pois' || orsPath === '/v2/pois' || orsPath === '/openpoiservice/v0/pois') {
    return { endpointKey: '/v2/pois', category: 'pois' };
  }
  if (/^\/(?:v2\/geocode|geocode|pelias\/v1)\/search\/structured$/.test(orsPath)) {
    return { endpointKey: '/geocode/search/structured', category: 'geocode' };
  }
  if (/^\/(?:v2\/geocode|geocode|pelias\/v1)\/autocomplete$/.test(orsPath)) {
    return { endpointKey: '/geocode/autocomplete', category: 'geocode' };
  }
  if (/^\/(?:v2\/geocode|geocode|pelias\/v1)\/reverse$/.test(orsPath)) {
    return { endpointKey: '/geocode/reverse', category: 'geocode' };
  }
  if (/^\/(?:v2\/geocode|geocode|pelias\/v1)\/search$/.test(orsPath)) {
    return { endpointKey: '/geocode/search', category: 'geocode' };
  }
  if (orsPath === '/health' || orsPath === '/v2/health') {
    return { endpointKey: '/v2/health', category: 'health' };
  }
  if (orsPath === '/status' || orsPath === '/v2/status' || clean === '/ors' || clean === '/openrouteservice') {
    return { endpointKey: '/v2/status', category: 'health' };
  }

  // Programmatic Spatial CRUD API (/api/v1/*)
  if (clean === '/api/v1/pois') {
    return { endpointKey: '/api/v1/pois', category: 'spatial_api' };
  }
  if (clean === '/api/v1/pois/batch') {
    return { endpointKey: '/api/v1/pois/batch', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/pois\/[^/]+\/hide$/.test(clean)) {
    return { endpointKey: '/api/v1/pois/{id}/hide', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/pois\/[^/]+\/restore$/.test(clean)) {
    return { endpointKey: '/api/v1/pois/{id}/restore', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/pois\/[^/]+$/.test(clean)) {
    return { endpointKey: '/api/v1/pois/{id}', category: 'spatial_api' };
  }

  if (clean === '/api/v1/poi-categories' || clean === '/api/poi-categories') {
    return { endpointKey: clean, category: 'spatial_api' };
  }
  if (/^\/api\/v1\/poi-categories\/[^/]+\/hide$/.test(clean)) {
    return { endpointKey: '/api/v1/poi-categories/{id}/hide', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/poi-categories\/[^/]+\/restore$/.test(clean)) {
    return { endpointKey: '/api/v1/poi-categories/{id}/restore', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/poi-categories\/[^/]+$/.test(clean)) {
    return { endpointKey: '/api/v1/poi-categories/{id}', category: 'spatial_api' };
  }

  if (clean === '/api/v1/streets') {
    return { endpointKey: '/api/v1/streets', category: 'spatial_api' };
  }
  if (clean === '/api/v1/streets/batch') {
    return { endpointKey: '/api/v1/streets/batch', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/streets\/[^/]+\/hide$/.test(clean)) {
    return { endpointKey: '/api/v1/streets/{id}/hide', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/streets\/[^/]+\/restore$/.test(clean)) {
    return { endpointKey: '/api/v1/streets/{id}/restore', category: 'spatial_api' };
  }
  if (/^\/api\/v1\/streets\/[^/]+$/.test(clean)) {
    return { endpointKey: '/api/v1/streets/{id}', category: 'spatial_api' };
  }

  // Legacy/Web UI custom spatial endpoints
  if (clean === '/api/custom/pois' || clean === '/api/custom/streets' || clean === '/api/custom/categories') {
    return { endpointKey: clean, category: 'spatial_api' };
  }
  if (/^\/api\/custom\/categories\/[^/]+\/restore$/.test(clean)) {
    return { endpointKey: '/api/custom/categories/{id}/restore', category: 'spatial_api' };
  }
  if (/^\/api\/custom\/(pois|streets|categories)\/[^/]+$/.test(clean)) {
    const resource = clean.split('/')[3];
    return { endpointKey: `/api/custom/${resource}/{id}`, category: 'spatial_api' };
  }

  // Datasets
  if (clean === '/api/datasets' || clean === '/api/datasets/local-files' || clean === '/api/datasets/compile-local' || clean === '/api/datasets/compile-status' || clean === '/api/datasets/upload' || clean === '/api/datasets/active/network' || clean === '/api/datasets/sample/download') {
    return { endpointKey: clean, category: 'datasets' };
  }
  if (/^\/api\/datasets\/[^/]+\/activate$/.test(clean)) {
    return { endpointKey: '/api/datasets/{id}/activate', category: 'datasets' };
  }
  if (/^\/api\/datasets\/[^/]+$/.test(clean)) {
    return { endpointKey: '/api/datasets/{id}', category: 'datasets' };
  }

  // Self-hosted Vector Tiles & Spatial Search
  if (clean === '/tiles/style.json') {
    return { endpointKey: '/tiles/style.json', category: 'tiles' };
  }
  if (/^\/tiles\/\d+\/\d+\/\d+\.pbf$/.test(clean)) {
    return { endpointKey: '/tiles/{z}/{x}/{y}.pbf', category: 'tiles' };
  }
  if (clean === '/api/spatial/search') {
    return { endpointKey: '/api/spatial/search', category: 'geocode' };
  }

  // Admin & Auth & Users
  if (clean.startsWith('/api/auth/')) {
    return { endpointKey: clean, category: 'admin' };
  }
  if (clean === '/api/admin/users') {
    return { endpointKey: '/api/admin/users', category: 'admin' };
  }
  if (/^\/api\/admin\/users\/[^/]+$/.test(clean)) {
    return { endpointKey: '/api/admin/users/{id}', category: 'admin' };
  }
  if (clean === '/api/admin/cache/flush') {
    return { endpointKey: '/api/admin/cache/flush', category: 'admin' };
  }
  if (clean === '/api/admin/osm-lookup' || clean === '/api/admin/api-keys') {
    return { endpointKey: clean, category: 'admin' };
  }
  if (/^\/api\/admin\/api-keys\/[^/]+\/revoke$/.test(clean)) {
    return { endpointKey: '/api/admin/api-keys/{id}/revoke', category: 'admin' };
  }
  if (/^\/api\/admin\/api-keys\/[^/]+$/.test(clean)) {
    return { endpointKey: '/api/admin/api-keys/{id}', category: 'admin' };
  }

  // Stats & Monitoring endpoints
  if (clean === '/api/stats/summary' || clean === '/api/stats/requests' || clean === '/api/stats/reset') {
    return { endpointKey: clean, category: 'stats' };
  }
  if (clean === '/metrics' || clean.startsWith('/api/monitoring/')) {
    return { endpointKey: clean, category: 'stats' };
  }

  // Fallback for unknown /api/* or /v2/* endpoints so 404 API probes are also measured
  if (clean.startsWith('/api/') || clean.startsWith('/v2/') || clean.startsWith('/pelias/') || clean.startsWith('/openpoiservice/') || clean.startsWith('/vroom/')) {
    return {
      endpointKey: clean.slice(0, 80),
      category: clean.startsWith('/api/') ? 'spatial_api' : 'routing',
    };
  }

  return null;
}

class RequestStatsStore {
  private pool: Pool | null = null;
  private diskPath: string = PREFERRED_STATS_PATH;
  private endpoints = new Map<string, EndpointRequestStat>();
  private daily = new Map<string, DailyRequestStat>();
  private statusCodes = new Map<number, StatusCodeStat>();
  private dirtyEndpoints = new Set<string>();
  private dirtyDaily = new Set<string>();
  private dirtyStatusCodes = new Set<number>();
  private diskDirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastUpdatedAt: string | null = null;
  private initialized = false;

  private async resolveDiskPath(): Promise<string> {
    const canWrite = async (targetPath: string): Promise<boolean> => {
      try {
        await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
        const probe = path.join(path.dirname(targetPath), `.probe-stats-${process.pid}-${Date.now()}`);
        await fs.promises.writeFile(probe, '');
        await fs.promises.unlink(probe);
        return true;
      } catch {
        return false;
      }
    };

    if (await canWrite(PREFERRED_STATS_PATH)) return PREFERRED_STATS_PATH;
    await fs.promises.mkdir(path.dirname(FALLBACK_STATS_PATH), { recursive: true });
    return FALLBACK_STATS_PATH;
  }

  async init(pool: Pool | null): Promise<void> {
    if (this.initialized) return;
    this.pool = pool;
    this.endpoints.clear();
    this.daily.clear();
    this.statusCodes.clear();

    if (this.pool) {
      const epRes = await this.pool.query<{
        endpoint_key: string;
        method: string;
        category: ApiStatCategory;
        total_count: string | number;
        status_2xx: string | number;
        status_3xx: string | number;
        status_4xx: string | number;
        status_5xx: string | number;
        public_count: string | number;
        api_key_count: string | number;
        admin_count: string | number;
        total_duration_ms: number;
        max_duration_ms: number;
        last_status: number;
        last_request_at: Date | string;
      }>('SELECT * FROM api_request_stats_endpoints');

      for (const r of epRes.rows) {
        const lastReq =
          r.last_request_at instanceof Date
            ? r.last_request_at.toISOString()
            : String(r.last_request_at);
        const key = `${r.method} ${r.endpoint_key}`;
        this.endpoints.set(key, {
          endpointKey: r.endpoint_key,
          method: r.method,
          category: r.category,
          totalCount: Number(r.total_count) || 0,
          status2xx: Number(r.status_2xx) || 0,
          status3xx: Number(r.status_3xx) || 0,
          status4xx: Number(r.status_4xx) || 0,
          status5xx: Number(r.status_5xx) || 0,
          publicCount: Number(r.public_count) || 0,
          apiKeyCount: Number(r.api_key_count) || 0,
          adminCount: Number(r.admin_count) || 0,
          totalDurationMs: Number(r.total_duration_ms) || 0,
          maxDurationMs: Number(r.max_duration_ms) || 0,
          lastStatus: Number(r.last_status) || 200,
          lastRequestAt: lastReq,
        });
        if (!this.lastUpdatedAt || lastReq > this.lastUpdatedAt) {
          this.lastUpdatedAt = lastReq;
        }
      }

      const dailyRes = await this.pool.query<{
        stat_date: string;
        category: ApiStatCategory;
        total_count: string | number;
        status_2xx: string | number;
        status_4xx: string | number;
        status_5xx: string | number;
        total_duration_ms: number;
      }>('SELECT * FROM api_request_stats_daily');

      for (const r of dailyRes.rows) {
        const key = `${r.stat_date}|${r.category}`;
        this.daily.set(key, {
          statDate: r.stat_date,
          category: r.category,
          totalCount: Number(r.total_count) || 0,
          status2xx: Number(r.status_2xx) || 0,
          status4xx: Number(r.status_4xx) || 0,
          status5xx: Number(r.status_5xx) || 0,
          totalDurationMs: Number(r.total_duration_ms) || 0,
        });
      }

      const codeRes = await this.pool.query<{
        status_code: number;
        total_count: string | number;
        last_seen_at: Date | string;
      }>('SELECT * FROM api_request_stats_status_codes');

      for (const r of codeRes.rows) {
        this.statusCodes.set(Number(r.status_code), {
          statusCode: Number(r.status_code),
          totalCount: Number(r.total_count) || 0,
          lastSeenAt:
            r.last_seen_at instanceof Date ? r.last_seen_at.toISOString() : String(r.last_seen_at),
        });
      }
    } else {
      this.diskPath = await this.resolveDiskPath();
      for (const candidate of [this.diskPath, PREFERRED_STATS_PATH, FALLBACK_STATS_PATH]) {
        if (!fs.existsSync(candidate)) continue;
        try {
          const parsed = JSON.parse(await fs.promises.readFile(candidate, 'utf8')) as PersistedDiskStats;
          this.lastUpdatedAt = parsed.lastUpdatedAt ?? null;
          for (const ep of parsed.endpoints ?? []) {
            this.endpoints.set(`${ep.method} ${ep.endpointKey}`, ep);
          }
          for (const d of parsed.daily ?? []) {
            this.daily.set(`${d.statDate}|${d.category}`, d);
          }
          for (const sc of parsed.statusCodes ?? []) {
            this.statusCodes.set(sc.statusCode, sc);
          }
          break;
        } catch {
          // try next path
        }
      }
    }

    this.initialized = true;
  }

  record(input: {
    method: string;
    endpointKey: string;
    category: ApiStatCategory;
    statusCode: number;
    durationMs: number;
    authKind: 'public' | 'admin' | 'api_key';
  }): void {
    const nowIso = new Date().toISOString();
    const dateStr = nowIso.slice(0, 10);
    const dur = Math.max(0, Number(input.durationMs.toFixed(2)));
    const code = Number(input.statusCode) || 200;
    const is2xx = code >= 200 && code < 300;
    const is3xx = code >= 300 && code < 400;
    const is4xx = code >= 400 && code < 500;
    const is5xx = code >= 500;

    const epKey = `${input.method} ${input.endpointKey}`;
    const ep =
      this.endpoints.get(epKey) ??
      ({
        endpointKey: input.endpointKey,
        method: input.method,
        category: input.category,
        totalCount: 0,
        status2xx: 0,
        status3xx: 0,
        status4xx: 0,
        status5xx: 0,
        publicCount: 0,
        apiKeyCount: 0,
        adminCount: 0,
        totalDurationMs: 0,
        maxDurationMs: 0,
        lastStatus: code,
        lastRequestAt: nowIso,
      } satisfies EndpointRequestStat);

    ep.totalCount += 1;
    if (is2xx) ep.status2xx += 1;
    else if (is3xx) ep.status3xx += 1;
    else if (is4xx) ep.status4xx += 1;
    else if (is5xx) ep.status5xx += 1;

    if (input.authKind === 'admin') ep.adminCount += 1;
    else if (input.authKind === 'api_key') ep.apiKeyCount += 1;
    else ep.publicCount += 1;

    ep.totalDurationMs += dur;
    ep.maxDurationMs = Math.max(ep.maxDurationMs, dur);
    ep.lastStatus = code;
    ep.lastRequestAt = nowIso;
    this.endpoints.set(epKey, ep);
    this.dirtyEndpoints.add(epKey);

    const dailyKey = `${dateStr}|${input.category}`;
    const d =
      this.daily.get(dailyKey) ??
      ({
        statDate: dateStr,
        category: input.category,
        totalCount: 0,
        status2xx: 0,
        status4xx: 0,
        status5xx: 0,
        totalDurationMs: 0,
      } satisfies DailyRequestStat);

    d.totalCount += 1;
    if (is2xx) d.status2xx += 1;
    if (is4xx) d.status4xx += 1;
    if (is5xx) d.status5xx += 1;
    d.totalDurationMs += dur;
    this.daily.set(dailyKey, d);
    this.dirtyDaily.add(dailyKey);

    const sc =
      this.statusCodes.get(code) ??
      ({
        statusCode: code,
        totalCount: 0,
        lastSeenAt: nowIso,
      } satisfies StatusCodeStat);
    sc.totalCount += 1;
    sc.lastSeenAt = nowIso;
    this.statusCodes.set(code, sc);
    this.dirtyStatusCodes.add(code);

    this.lastUpdatedAt = nowIso;
    this.diskDirty = true;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch(() => undefined);
    }, 2500);
    this.flushTimer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.pool) {
      const epKeys = Array.from(this.dirtyEndpoints);
      const dailyKeys = Array.from(this.dirtyDaily);
      const scKeys = Array.from(this.dirtyStatusCodes);
      this.dirtyEndpoints.clear();
      this.dirtyDaily.clear();
      this.dirtyStatusCodes.clear();

      for (const k of epKeys) {
        const ep = this.endpoints.get(k);
        if (!ep) continue;
        await this.pool.query(
          `
          INSERT INTO api_request_stats_endpoints (
            endpoint_key, method, category, total_count, status_2xx, status_3xx, status_4xx, status_5xx,
            public_count, api_key_count, admin_count, total_duration_ms, max_duration_ms, last_status, last_request_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
          ON CONFLICT (endpoint_key, method) DO UPDATE SET
            category = EXCLUDED.category,
            total_count = EXCLUDED.total_count,
            status_2xx = EXCLUDED.status_2xx,
            status_3xx = EXCLUDED.status_3xx,
            status_4xx = EXCLUDED.status_4xx,
            status_5xx = EXCLUDED.status_5xx,
            public_count = EXCLUDED.public_count,
            api_key_count = EXCLUDED.api_key_count,
            admin_count = EXCLUDED.admin_count,
            total_duration_ms = EXCLUDED.total_duration_ms,
            max_duration_ms = EXCLUDED.max_duration_ms,
            last_status = EXCLUDED.last_status,
            last_request_at = EXCLUDED.last_request_at
          `,
          [
            ep.endpointKey,
            ep.method,
            ep.category,
            String(ep.totalCount),
            String(ep.status2xx),
            String(ep.status3xx),
            String(ep.status4xx),
            String(ep.status5xx),
            String(ep.publicCount),
            String(ep.apiKeyCount),
            String(ep.adminCount),
            ep.totalDurationMs,
            ep.maxDurationMs,
            ep.lastStatus,
            ep.lastRequestAt,
          ],
        );
      }

      for (const k of dailyKeys) {
        const d = this.daily.get(k);
        if (!d) continue;
        await this.pool.query(
          `
          INSERT INTO api_request_stats_daily (
            stat_date, category, total_count, status_2xx, status_4xx, status_5xx, total_duration_ms
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (stat_date, category) DO UPDATE SET
            total_count = EXCLUDED.total_count,
            status_2xx = EXCLUDED.status_2xx,
            status_4xx = EXCLUDED.status_4xx,
            status_5xx = EXCLUDED.status_5xx,
            total_duration_ms = EXCLUDED.total_duration_ms
          `,
          [
            d.statDate,
            d.category,
            String(d.totalCount),
            String(d.status2xx),
            String(d.status4xx),
            String(d.status5xx),
            d.totalDurationMs,
          ],
        );
      }

      for (const code of scKeys) {
        const sc = this.statusCodes.get(code);
        if (!sc) continue;
        await this.pool.query(
          `
          INSERT INTO api_request_stats_status_codes (status_code, total_count, last_seen_at)
          VALUES ($1, $2, $3)
          ON CONFLICT (status_code) DO UPDATE SET
            total_count = EXCLUDED.total_count,
            last_seen_at = EXCLUDED.last_seen_at
          `,
          [sc.statusCode, String(sc.totalCount), sc.lastSeenAt],
        );
      }
      return;
    }

    if (!this.diskDirty) return;
    this.diskDirty = false;
    this.dirtyEndpoints.clear();
    this.dirtyDaily.clear();
    this.dirtyStatusCodes.clear();

    const payload: PersistedDiskStats = {
      lastUpdatedAt: this.lastUpdatedAt,
      endpoints: Array.from(this.endpoints.values()),
      daily: Array.from(this.daily.values()),
      statusCodes: Array.from(this.statusCodes.values()),
    };
    await fs.promises.mkdir(path.dirname(this.diskPath), { recursive: true });
    await fs.promises.writeFile(this.diskPath, JSON.stringify(payload, null, 2));
  }

  async reset(): Promise<void> {
    this.endpoints.clear();
    this.daily.clear();
    this.statusCodes.clear();
    this.dirtyEndpoints.clear();
    this.dirtyDaily.clear();
    this.dirtyStatusCodes.clear();
    this.lastUpdatedAt = null;
    this.diskDirty = true;

    if (this.pool) {
      await this.pool.query('TRUNCATE api_request_stats_endpoints, api_request_stats_daily, api_request_stats_status_codes');
    } else {
      await this.flush();
    }
  }

  getSummary(daysFilter: number | null = 7): ApiRequestStatsSummary {
    const endpointList = Array.from(this.endpoints.values());
    let totalRequests = 0;
    let success2xx = 0;
    let redirect3xx = 0;
    let clientError4xx = 0;
    let serverError5xx = 0;
    let totalDurationMs = 0;
    let maxDurationMs = 0;

    const categoryAgg = new Map<
      ApiStatCategory,
      {
        category: ApiStatCategory;
        totalCount: number;
        status2xx: number;
        status4xx: number;
        status5xx: number;
        totalDurationMs: number;
      }
    >();

    for (const ep of endpointList) {
      totalRequests += ep.totalCount;
      success2xx += ep.status2xx;
      redirect3xx += ep.status3xx;
      clientError4xx += ep.status4xx;
      serverError5xx += ep.status5xx;
      totalDurationMs += ep.totalDurationMs;
      maxDurationMs = Math.max(maxDurationMs, ep.maxDurationMs);

      const cat = categoryAgg.get(ep.category) ?? {
        category: ep.category,
        totalCount: 0,
        status2xx: 0,
        status4xx: 0,
        status5xx: 0,
        totalDurationMs: 0,
      };
      cat.totalCount += ep.totalCount;
      cat.status2xx += ep.status2xx;
      cat.status4xx += ep.status4xx;
      cat.status5xx += ep.status5xx;
      cat.totalDurationMs += ep.totalDurationMs;
      categoryAgg.set(ep.category, cat);
    }

    // Daily series rollup
    const dailyByDate = new Map<
      string,
      { totalCount: number; status2xx: number; status4xx: number; status5xx: number; totalDurationMs: number }
    >();
    for (const d of this.daily.values()) {
      const existing = dailyByDate.get(d.statDate) ?? {
        totalCount: 0,
        status2xx: 0,
        status4xx: 0,
        status5xx: 0,
        totalDurationMs: 0,
      };
      existing.totalCount += d.totalCount;
      existing.status2xx += d.status2xx;
      existing.status4xx += d.status4xx;
      existing.status5xx += d.status5xx;
      existing.totalDurationMs += d.totalDurationMs;
      dailyByDate.set(d.statDate, existing);
    }

    const dailySeries: ApiRequestStatsSummary['daily'] = [];
    if (daysFilter && daysFilter > 0) {
      const today = new Date(`${getTodayDateString()}T00:00:00.000Z`);
      for (let i = daysFilter - 1; i >= 0; i--) {
        const dt = new Date(today.getTime() - i * 86400_000);
        const dateKey = dt.toISOString().slice(0, 10);
        const row = dailyByDate.get(dateKey);
        dailySeries.push({
          date: dateKey,
          totalCount: row?.totalCount ?? 0,
          status2xx: row?.status2xx ?? 0,
          status4xx: row?.status4xx ?? 0,
          status5xx: row?.status5xx ?? 0,
          avgDurationMs:
            row && row.totalCount > 0 ? Number((row.totalDurationMs / row.totalCount).toFixed(1)) : 0,
        });
      }
    } else {
      const sortedDates = Array.from(dailyByDate.keys()).sort();
      for (const dateKey of sortedDates) {
        const row = dailyByDate.get(dateKey)!;
        dailySeries.push({
          date: dateKey,
          totalCount: row.totalCount,
          status2xx: row.status2xx,
          status4xx: row.status4xx,
          status5xx: row.status5xx,
          avgDurationMs:
            row.totalCount > 0 ? Number((row.totalDurationMs / row.totalCount).toFixed(1)) : 0,
        });
      }
    }

    return {
      storageBackend: this.pool ? 'postgres' : 'disk',
      daysFilter,
      lastUpdatedAt: this.lastUpdatedAt,
      cache: cacheStore.getStats(),
      totals: {
        totalRequests,
        success2xx,
        redirect3xx,
        clientError4xx,
        serverError5xx,
        successRatePercent:
          totalRequests > 0 ? Number(((success2xx / totalRequests) * 100).toFixed(1)) : 100,
        avgDurationMs:
          totalRequests > 0 ? Number((totalDurationMs / totalRequests).toFixed(1)) : 0,
        maxDurationMs: Number(maxDurationMs.toFixed(1)),
        activeEndpointsCount: endpointList.length,
      },
      byCategory: Array.from(categoryAgg.values())
        .sort((a, b) => b.totalCount - a.totalCount)
        .map((c) => ({
          category: c.category,
          label: CATEGORY_LABELS[c.category] ?? c.category,
          totalCount: c.totalCount,
          status2xx: c.status2xx,
          status4xx: c.status4xx,
          status5xx: c.status5xx,
          avgDurationMs:
            c.totalCount > 0 ? Number((c.totalDurationMs / c.totalCount).toFixed(1)) : 0,
        })),
      endpoints: endpointList
        .sort((a, b) => b.totalCount - a.totalCount)
        .map((ep) => ({
          endpointKey: ep.endpointKey,
          method: ep.method,
          category: ep.category,
          totalCount: ep.totalCount,
          status2xx: ep.status2xx,
          status3xx: ep.status3xx,
          status4xx: ep.status4xx,
          status5xx: ep.status5xx,
          avgDurationMs:
            ep.totalCount > 0 ? Number((ep.totalDurationMs / ep.totalCount).toFixed(1)) : 0,
          maxDurationMs: Number(ep.maxDurationMs.toFixed(1)),
          lastStatus: ep.lastStatus,
          lastRequestAt: ep.lastRequestAt,
        })),
      daily: dailySeries,
      statusCodes: Array.from(this.statusCodes.values()).sort((a, b) => a.statusCode - b.statusCode),
    };
  }

  getAdminDetails(daysFilter: number | null = 7): ApiRequestStatsAdminDetail {
    const summary = this.getSummary(daysFilter);
    let pub = 0;
    let apiKey = 0;
    let admin = 0;
    for (const ep of this.endpoints.values()) {
      pub += ep.publicCount;
      apiKey += ep.apiKeyCount;
      admin += ep.adminCount;
    }
    return {
      ...summary,
      authBreakdown: {
        public: pub,
        apiKey,
        admin,
      },
      apiKeys: apiKeyStore.listKeys(),
    };
  }
}

export const requestStatsStore = new RequestStatsStore();
