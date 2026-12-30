import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  LogLevel,
  LogService,
  LogsQueryResult,
  SystemLogEntry,
  SystemMetricsSnapshot,
  UserRole,
} from '../types/api';
import { ApiStatsPanel } from './ApiStatsPanel';

interface MonitoringViewProps {
  authToken: string;
  userRole: UserRole;
  onAuthExpired: () => Promise<void>;
}

type MonitoringSubTab = 'overview' | 'api-stats' | 'prometheus';

const SERVICE_OPTIONS: { id: LogService | 'all'; label: string }[] = [
  { id: 'all', label: 'Semua Layanan' },
  { id: 'routing', label: 'Routing & ORS' },
  { id: 'spatial', label: 'Spasial & Geocode' },
  { id: 'datasets', label: 'Dataset PBF' },
  { id: 'auth', label: 'Autentikasi & RBAC' },
  { id: 'cache', label: 'Cache Redis / Memori' },
  { id: 'tiles', label: 'Vector Tiles' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'system', label: 'Sistem' },
];

const SERVICE_LABELS: Record<LogService, string> = {
  routing: 'Routing',
  spatial: 'Spasial',
  datasets: 'Dataset',
  auth: 'Auth',
  cache: 'Cache',
  tiles: 'Tiles',
  monitoring: 'Monitoring',
  system: 'Sistem',
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUptime(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 60) return `${Math.max(0, Math.round(totalSec))} dtk`;
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}h ${hours}j ${mins}m`;
  if (hours > 0) return `${hours}j ${mins}m`;
  return `${mins}m ${totalSec % 60}d`;
}

function formatTimeStamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function MonitoringView({ authToken, userRole, onAuthExpired }: MonitoringViewProps) {
  const isAdmin = userRole === 'admin';
  const [subTab, setSubTab] = useState<MonitoringSubTab>('overview');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [metrics, setMetrics] = useState<SystemMetricsSnapshot | null>(null);
  const [logsResult, setLogsResult] = useState<LogsQueryResult | null>(null);
  const [promText, setPromText] = useState<string>('');

  const [levelFilter, setLevelFilter] = useState<LogLevel | 'all'>('all');
  const [serviceFilter, setServiceFilter] = useState<LogService | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'url' | 'yaml' | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery), 220);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const fetchOverviewData = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams({
          level: levelFilter,
          service: serviceFilter,
          limit: '150',
        });
        if (debouncedSearch.trim()) {
          params.set('search', debouncedSearch.trim());
        }

        const headers = { Authorization: `Bearer ${authToken}` };
        const [sysRes, logsRes] = await Promise.all([
          fetch('/api/monitoring/system', { headers }),
          fetch(`/api/monitoring/logs?${params.toString()}`, { headers }),
        ]);

        if (sysRes.status === 401 || logsRes.status === 401) {
          await onAuthExpired();
          return;
        }
        if (!sysRes.ok) {
          const body = (await sysRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Gagal memuat metrik sistem (HTTP ${sysRes.status}).`);
        }
        if (!logsRes.ok) {
          const body = (await logsRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Gagal memuat log terpusat (HTTP ${logsRes.status}).`);
        }

        const [sysData, logsData] = (await Promise.all([
          sysRes.json(),
          logsRes.json(),
        ])) as [SystemMetricsSnapshot, LogsQueryResult];

        setMetrics(sysData);
        setLogsResult(logsData);
      } catch (err) {
        setErrorMsg((err as Error).message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [authToken, debouncedSearch, levelFilter, onAuthExpired, serviceFilter],
  );

  const fetchPrometheus = useCallback(async () => {
    setRefreshing(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/metrics');
      if (!res.ok) throw new Error(`Gagal memuat /metrics (HTTP ${res.status}).`);
      const text = await res.text();
      setPromText(text);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'overview') {
      void fetchOverviewData(false);
    } else if (subTab === 'prometheus') {
      void fetchPrometheus();
    }
  }, [subTab, fetchOverviewData, fetchPrometheus]);

  useEffect(() => {
    if (!autoRefresh) return;
    if (subTab === 'api-stats') return;
    const timer = setInterval(() => {
      if (subTab === 'overview') {
        void fetchOverviewData(true);
      } else if (subTab === 'prometheus') {
        void fetchPrometheus();
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRefresh, subTab, fetchOverviewData, fetchPrometheus]);

  const handleExportLogs = async (format: 'csv' | 'json') => {
    if (!isAdmin) return;
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        format,
        level: levelFilter,
        service: serviceFilter,
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await fetch(`/api/monitoring/logs/export?${params.toString()}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Gagal mengekspor log.');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      a.href = url;
      a.download = `nusantararoute-logs-${stamp}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleClearLogs = async () => {
    if (!isAdmin) return;
    setClearing(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/monitoring/logs/clear', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Gagal membersihkan riwayat log.');
      }
      setConfirmClear(false);
      await fetchOverviewData(false);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setClearing(false);
    }
  };

  const metricsEndpointUrl = useMemo(() => {
    if (typeof window === 'undefined') return 'http://localhost:3000/metrics';
    return `${window.location.origin}/metrics`;
  }, []);

  const prometheusScrapeSnippet = useMemo(() => {
    const host =
      typeof window !== 'undefined' && window.location.host ? window.location.host : 'localhost:3000';
    const scheme =
      typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'https' : 'http';
    return `scrape_configs:
  - job_name: 'nusantararoute'
    metrics_path: '/metrics'
    scheme: '${scheme}'
    scrape_interval: 15s
    static_configs:
      - targets: ['${host}']`;
  }, []);

  const handleCopy = async (kind: 'url' | 'yaml', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
    }
  };

  const logs: SystemLogEntry[] = logsResult?.logs ?? [];
  const counts = logsResult?.counts ?? metrics?.logs ?? { all: 0, info: 0, warn: 0, error: 0 };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      {/* Header Toolbar */}
      <div className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              Monitoring Sistem &amp; Log Terpusat
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Metrik CPU/RAM/Event Loop, kesehatan PostgreSQL &amp; Redis, stream log API terstruktur, dan eksposisi Prometheus.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {subTab !== 'api-stats' && (
              <>
                <button
                  type="button"
                  onClick={() => setAutoRefresh((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                    autoRefresh
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {autoRefresh ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>{autoRefresh ? 'Auto 5 dtk Aktif' : 'Auto Refresh Dijeda'}</span>
                </button>

                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() =>
                    void (subTab === 'overview' ? fetchOverviewData(false) : fetchPrometheus())
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>Muat Ulang</span>
                </button>
              </>
            )}

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {(
                [
                  { id: 'overview', label: 'Metrik & Log' },
                  { id: 'api-stats', label: 'Statistik API' },
                  { id: 'prometheus', label: 'Prometheus (/metrics)' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSubTab(t.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    subTab === t.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto p-6 space-y-6">
        {errorMsg && (
          <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-center justify-between gap-4">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() =>
                void (subTab === 'overview' ? fetchOverviewData(false) : fetchPrometheus())
              }
              className="font-medium underline cursor-pointer shrink-0"
            >
              Coba Lagi
            </button>
          </div>
        )}

        {/* ==================== SUB-TAB 1: METRIK SISTEM & LOG TERPUSAT ==================== */}
        {subTab === 'overview' && (
          <>
            {loading && !metrics ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-28 bg-white border border-slate-200 rounded-lg animate-pulse"
                    />
                  ))}
                </div>
                <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
              </div>
            ) : (
              metrics && (
                <>
                  {/* 4-Column System Metrics KPI Strip */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-white border border-slate-200 rounded-lg p-4">
                      <div className="text-xs font-medium text-slate-500">
                        CPU &amp; Event Loop Lag
                      </div>
                      <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                        {metrics.cpu.processPercent}%
                      </div>
                      <div className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
                        {metrics.cpu.cores} core · Load {metrics.cpu.loadAvg1m} · Lag p95{' '}
                        <span
                          className={
                            metrics.eventLoop.p95Ms > 100
                              ? 'text-amber-700 font-medium'
                              : 'text-slate-700'
                          }
                        >
                          {metrics.eventLoop.p95Ms} ms
                        </span>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-4">
                      <div className="text-xs font-medium text-slate-500">
                        Memori Proses (RSS) &amp; Host
                      </div>
                      <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                        {formatBytes(metrics.memory.rssBytes)}
                      </div>
                      <div className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
                        Heap {formatBytes(metrics.memory.heapUsedBytes)} /{' '}
                        {formatBytes(metrics.memory.heapTotalBytes)} · OS{' '}
                        {metrics.memory.osUsedPercent}%
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-4">
                      <div className="text-xs font-medium text-slate-500">
                        Throughput &amp; Latensi (5 mnt)
                      </div>
                      <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                        {metrics.http.requestsPerMinute} req/mnt
                      </div>
                      <div className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
                        Avg {metrics.http.avgLatencyMs5m} ms · P95 {metrics.http.p95LatencyMs5m} ms ·
                        Error{' '}
                        <span
                          className={
                            metrics.http.errorRatePercent5m > 5
                              ? 'text-red-700 font-medium'
                              : 'text-emerald-700'
                          }
                        >
                          {metrics.http.errorRatePercent5m}%
                        </span>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-lg p-4">
                      <div className="text-xs font-medium text-slate-500">
                        Mesin Routing &amp; PostGIS
                      </div>
                      <div className="mt-2 text-lg font-bold text-slate-900">
                        {metrics.valhalla?.reachable
                          ? 'Valhalla Direct PBF'
                          : 'Disk CSR (Fallback)'}
                      </div>
                      <div className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
                        {metrics.storage.postgresUp
                          ? `PostGIS ${metrics.storage.postgresPingMs ?? 0} ms`
                          : 'PG nonaktif'}
                        <span aria-hidden="true"> · </span>
                        {metrics.cache.connected ? 'Redis Aktif' : 'LRU Memori'} (
                        {metrics.cache.hitRatePercent}% hit)
                      </div>
                    </div>
                  </div>

                  {/* Runtime & Active Graph Summary Strip */}
                  <div className="bg-white border border-slate-200 rounded-lg px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-3 text-slate-600 font-mono tabular-nums">
                      <span>
                        Runtime: <strong className="text-slate-900">{metrics.nodeVersion}</strong>
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>
                        Uptime:{' '}
                        <strong className="text-slate-900">
                          {formatUptime(metrics.uptimeSeconds)}
                        </strong>
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>
                        Basemap:{' '}
                        <strong className="text-slate-900">
                          {metrics.pmtiles?.basemapMode === 'pmtiles'
                            ? `PMTiles (${metrics.pmtiles.activeFile})`
                            : 'OSM Raster'}
                        </strong>
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>
                        Custom Layer:{' '}
                        <strong className="text-slate-900">{metrics.customLayersCount ?? 0}</strong>
                      </span>
                      {metrics.storage.postgresUp && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span>
                            Pool PG:{' '}
                            <strong className="text-slate-900">
                              {metrics.storage.poolTotal - metrics.storage.poolIdle}/
                              {metrics.storage.poolTotal} aktif
                            </strong>
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-slate-600 font-mono tabular-nums">
                      <span>
                        Dataset lokal:{' '}
                        <strong className="text-slate-900">
                          {metrics.dataset.activeName ?? 'Tidak ada'}
                        </strong>
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>
                        {metrics.dataset.routableNodes.toLocaleString('id-ID')} node /{' '}
                        {metrics.dataset.routableEdges.toLocaleString('id-ID')} edge /{' '}
                        {metrics.dataset.poiCount.toLocaleString('id-ID')} POI
                      </span>
                    </div>
                  </div>
                </>
              )
            )}

            {/* Centralized Log Explorer */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 space-y-3">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Log Aktivitas &amp; Error Terpusat
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                      Menampilkan {logs.length} dari {logsResult?.total ?? 0} entri cocok · Penyimpanan:{' '}
                      {logsResult?.storageBackend === 'postgres'
                        ? 'PostgreSQL (system_logs)'
                        : 'Ring Buffer + Disk Lokal'}
                    </p>
                  </div>

                  {isAdmin && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleExportLogs('csv')}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Ekspor CSV</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExportLogs('json')}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Ekspor JSON</span>
                      </button>
                      {!confirmClear ? (
                        <button
                          type="button"
                          onClick={() => setConfirmClear(true)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Bersihkan Log</span>
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-md px-2.5 py-1 text-xs">
                          <span className="text-red-800 font-medium">Hapus semua log?</span>
                          <button
                            type="button"
                            disabled={clearing}
                            onClick={() => void handleClearLogs()}
                            className="px-2 py-0.5 bg-red-600 text-white rounded hover:bg-red-700 cursor-pointer font-medium"
                          >
                            {clearing ? '...' : 'Ya, Hapus'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmClear(false)}
                            className="px-2 py-0.5 bg-white text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            Batal
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Filters Row */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
                    {(
                      [
                        { id: 'all', label: 'Semua', count: counts.all },
                        { id: 'info', label: 'Info', count: counts.info },
                        { id: 'warn', label: 'Warning', count: counts.warn },
                        { id: 'error', label: 'Error', count: counts.error },
                      ] as const
                    ).map((lv) => (
                      <button
                        key={lv.id}
                        type="button"
                        onClick={() => setLevelFilter(lv.id)}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer font-mono tabular-nums ${
                          levelFilter === lv.id
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {lv.label} ({lv.count})
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Filter layanan log"
                      value={serviceFilter}
                      onChange={(e) => setServiceFilter(e.target.value as LogService | 'all')}
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                    >
                      {SERVICE_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Cari pesan, endpoint, aktor, ID..."
                        className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 w-60"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Log Table */}
              {logs.length === 0 ? (
                <div className="px-6 py-12 text-center text-xs text-slate-500 space-y-2">
                  <p>Tidak ada entri log yang sesuai dengan filter saat ini.</p>
                  {(levelFilter !== 'all' || serviceFilter !== 'all' || searchQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setLevelFilter('all');
                        setServiceFilter('all');
                        setSearchQuery('');
                      }}
                      className="text-blue-600 font-medium hover:underline cursor-pointer"
                    >
                      Reset Semua Filter
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                        <th className="py-2.5 px-4 w-36">Waktu</th>
                        <th className="py-2.5 px-3 w-20">Level</th>
                        <th className="py-2.5 px-3 w-24">Layanan</th>
                        <th className="py-2.5 px-3 w-28 text-right">Status / Latensi</th>
                        <th className="py-2.5 px-4">Pesan &amp; Path</th>
                        <th className="py-2.5 px-3 w-28">Aktor</th>
                        <th className="py-2.5 px-3 w-12 text-right">Detail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {logs.map((entry) => {
                        const isExpanded = expandedLogId === entry.id;
                        const levelColor =
                          entry.level === 'error'
                            ? 'text-red-700 font-semibold'
                            : entry.level === 'warn'
                              ? 'text-amber-700 font-semibold'
                              : 'text-blue-700 font-semibold';
                        const statusColor =
                          entry.statusCode && entry.statusCode >= 500
                            ? 'text-red-700'
                            : entry.statusCode && entry.statusCode >= 400
                              ? 'text-amber-700'
                              : 'text-emerald-700';

                        return (
                          <LogTableRow
                            key={entry.id}
                            entry={entry}
                            isExpanded={isExpanded}
                            levelColor={levelColor}
                            statusColor={statusColor}
                            onToggleExpand={() =>
                              setExpandedLogId((prev) => (prev === entry.id ? null : entry.id))
                            }
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

        {/* ==================== SUB-TAB 2: STATISTIK ENDPOINT API ==================== */}
        {subTab === 'api-stats' && (
          <ApiStatsPanel
            mode={isAdmin ? 'admin' : 'public'}
            authToken={authToken}
            onAuthExpired={onAuthExpired}
          />
        )}

        {/* ==================== SUB-TAB 3: PROMETHEUS (/metrics) ==================== */}
        {subTab === 'prometheus' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Endpoint Eksposisi Prometheus
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Format teks standar OpenMetrics / Prometheus v0.0.4 tanpa memerlukan autentikasi sesi agar mudah di-scrape.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy('url', metricsEndpointUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer shrink-0"
                  >
                    {copiedKey === 'url' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedKey === 'url' ? 'Tersalin' : 'Salin URL'}</span>
                  </button>
                </div>

                <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md font-mono text-xs text-slate-900 break-all">
                  GET {metricsEndpointUrl}
                </div>

                <div className="text-xs text-slate-600 space-y-1">
                  <div className="font-medium text-slate-800">Metrik utama yang tersedia:</div>
                  <div className="font-mono text-[11px] text-slate-500 leading-relaxed">
                    process_cpu_seconds_total · process_resident_memory_bytes · nodejs_heap_size_used_bytes · nodejs_eventloop_lag_seconds · nusantara_http_requests_total · nusantara_http_errors_total · nusantara_http_request_duration_ms · nusantara_cache_hits_total · nusantara_postgres_up · nusantara_redis_up · nusantara_active_dataset_edges
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Contoh Konfigurasi <code className="font-mono">prometheus.yml</code>
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Salin blok berikut ke server Prometheus / Grafana Agent Anda.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy('yaml', prometheusScrapeSnippet)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer shrink-0"
                  >
                    {copiedKey === 'yaml' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedKey === 'yaml' ? 'Tersalin' : 'Salin YAML'}</span>
                  </button>
                </div>

                <pre className="p-3 bg-slate-900 text-slate-100 rounded-md text-xs font-mono overflow-x-auto leading-relaxed">
                  {prometheusScrapeSnippet}
                </pre>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Pratinjau Payload Langsung (<code className="font-mono">/metrics</code>)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Diperbarui otomatis setiap 5 detik saat auto-refresh aktif.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void fetchPrometheus()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>Scrape Sekarang</span>
                </button>
              </div>

              <pre className="p-5 bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto max-h-[520px] leading-relaxed">
                {promText || '# Memuat metrik Prometheus...'}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface LogTableRowProps {
  entry: SystemLogEntry;
  isExpanded: boolean;
  levelColor: string;
  statusColor: string;
  onToggleExpand: () => void;
}

function LogTableRow({
  entry,
  isExpanded,
  levelColor,
  statusColor,
  onToggleExpand,
}: LogTableRowProps) {
  return (
    <>
      <tr className="hover:bg-slate-50 transition-colors align-top">
        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
          {formatTimeStamp(entry.timestamp)}
        </td>
        <td className={`py-2.5 px-3 font-mono uppercase whitespace-nowrap ${levelColor}`}>
          {entry.level}
        </td>
        <td className="py-2.5 px-3 text-slate-700 font-medium whitespace-nowrap">
          {SERVICE_LABELS[entry.service] ?? entry.service}
        </td>
        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
          {entry.statusCode !== undefined ? (
            <span className={statusColor}>{entry.statusCode}</span>
          ) : (
            <span className="text-slate-400">—</span>
          )}
          {entry.durationMs !== undefined && (
            <span className="text-slate-400 ml-1.5">{entry.durationMs}ms</span>
          )}
        </td>
        <td className="py-2.5 px-4 text-slate-900 min-w-[260px]">
          <div className="break-words">{entry.message}</div>
          {entry.path && (
            <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
              {entry.method ? `${entry.method} ` : ''}
              {entry.path}
            </div>
          )}
        </td>
        <td className="py-2.5 px-3 font-mono text-slate-600 truncate max-w-[130px]">
          {entry.actor || 'system'}
        </td>
        <td className="py-2.5 px-3 text-right">
          <button
            type="button"
            onClick={onToggleExpand}
            aria-label="Tampilkan detail log"
            className="inline-flex items-center justify-center p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
          >
            {isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
        </td>
      </tr>
      {isExpanded && (
        <tr className="bg-slate-50/80">
          <td colSpan={7} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-slate-600 mb-2">
              <span>ID: {entry.id}</span>
              {entry.requestId && <span>Request-ID: {entry.requestId}</span>}
              <span>Timestamp: {entry.timestamp}</span>
            </div>
            <pre className="p-3 bg-white border border-slate-200 rounded-md text-[11px] font-mono text-slate-800 overflow-x-auto">
              {JSON.stringify(
                {
                  service: entry.service,
                  level: entry.level,
                  actor: entry.actor ?? null,
                  method: entry.method ?? null,
                  path: entry.path ?? null,
                  statusCode: entry.statusCode ?? null,
                  durationMs: entry.durationMs ?? null,
                  meta: entry.meta ?? {},
                },
                null,
                2,
              )}
            </pre>
          </td>
        </tr>
      )}
    </>
  );
}
