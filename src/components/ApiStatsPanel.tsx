import { RefreshCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApiRequestStatsAdminDetail, ApiRequestStatsSummary } from '../types/api';

interface ApiStatsPanelProps {
  mode: 'public' | 'admin';
  authToken?: string | null;
  onAuthExpired?: () => Promise<void>;
}

type DaysFilter = '7' | '30' | 'all';

function formatShortDate(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Belum ada';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function ApiStatsPanel({ mode, authToken, onAuthExpired }: ApiStatsPanelProps) {
  const [daysFilter, setDaysFilter] = useState<DaysFilter>('7');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [stats, setStats] = useState<ApiRequestStatsSummary | ApiRequestStatsAdminDetail | null>(
    null,
  );

  const loadStats = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const endpoint =
        mode === 'admin' && authToken
          ? `/api/stats/requests?days=${daysFilter}`
          : `/api/stats/summary?days=${daysFilter}`;
      const headers: HeadersInit =
        mode === 'admin' && authToken ? { Authorization: `Bearer ${authToken}` } : {};
      const res = await fetch(endpoint, { headers });
      if (res.status === 401 && onAuthExpired) {
        await onAuthExpired();
        throw new Error('Sesi admin kedaluwarsa. Silakan masuk kembali.');
      }
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Gagal memuat statistik API (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as ApiRequestStatsSummary | ApiRequestStatsAdminDetail;
      setStats(data);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [mode, authToken, daysFilter, onAuthExpired]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const handleReset = async () => {
    if (!authToken) return;
    setResetting(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/stats/reset', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Gagal mereset statistik API.');
      }
      await loadStats();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setResetting(false);
    }
  };

  const filteredEndpoints = useMemo(() => {
    if (!stats) return [];
    const q = searchQuery.trim().toLowerCase();
    return stats.endpoints.filter((ep) => {
      if (categoryFilter !== 'all' && ep.category !== categoryFilter) return false;
      if (q && !ep.endpointKey.toLowerCase().includes(q) && !ep.method.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [stats, searchQuery, categoryFilter]);

  const maxDailyCount = useMemo(() => {
    if (!stats || stats.daily.length === 0) return 1;
    return Math.max(1, ...stats.daily.map((d) => d.totalCount));
  }, [stats]);

  const adminDetail =
    stats && 'authBreakdown' in stats ? (stats as ApiRequestStatsAdminDetail) : null;

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
          {(
            [
              { id: '7', label: '7 Hari' },
              { id: '30', label: '30 Hari' },
              { id: 'all', label: 'Semua' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setDaysFilter(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                daysFilter === item.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            JSON: {mode === 'admin' ? '/api/stats/requests' : '/api/stats/summary'}
          </span>
          <button
            type="button"
            onClick={() => void loadStats()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Muat Ulang</span>
          </button>
          {mode === 'admin' && authToken && (
            <button
              type="button"
              onClick={() => void handleReset()}
              disabled={resetting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{resetting ? 'Mereset...' : 'Reset Statistik'}</span>
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      {/* Loading skeleton */}
      {loading && !stats && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
            ))}
          </div>
          <div className="h-56 bg-white border border-slate-200 rounded-lg animate-pulse" />
        </div>
      )}

      {stats && (
        <>
          {/* 4-Column KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Total Request API</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {stats.totals.totalRequests.toLocaleString('id-ID')}
              </div>
              <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                {stats.totals.activeEndpointsCount} pola endpoint aktif
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Keberhasilan (2xx)</div>
              <div className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
                {stats.totals.successRatePercent}%
              </div>
              <div className="mt-1 text-xs text-slate-600 font-mono tabular-nums">
                {stats.totals.success2xx.toLocaleString('id-ID')} respons sukses
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Respons Error (4xx / 5xx)</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {(stats.totals.clientError4xx + stats.totals.serverError5xx).toLocaleString('id-ID')}
              </div>
              <div className="mt-1 text-xs font-mono tabular-nums">
                <span className="text-amber-700">{stats.totals.clientError4xx} (4xx)</span>
                <span aria-hidden="true" className="text-slate-300"> · </span>
                <span className="text-red-700">{stats.totals.serverError5xx} (5xx)</span>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Rata-rata Latensi</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {stats.totals.avgDurationMs} ms
              </div>
              <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                Maks {stats.totals.maxDurationMs} ms · {stats.storageBackend === 'postgres' ? 'PostgreSQL' : 'Disk Persisten'}
              </div>
            </div>
          </div>

          {/* Redis / Memory LRU Cache Performance Strip */}
          {stats.cache && (
            <div className="bg-white border border-slate-200 rounded-lg px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-900">
                  Cache Layer:{' '}
                  <span className="text-blue-700">
                    {stats.cache.backend === 'redis' && stats.cache.connected
                      ? 'Redis Terhubung'
                      : 'Memori LRU (Fallback Lokal)'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  Dataset rev #{stats.cache.datasetRevision} · Overlay v
                  {stats.cache.overlayVersion} · Street v{stats.cache.streetVersion}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-slate-600">
                <span>
                  Hit Rate:{' '}
                  <strong className="text-emerald-700">{stats.cache.hitRatePercent}%</strong> (
                  {stats.cache.hits} hit / {stats.cache.misses} miss)
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  Tile MVT:{' '}
                  <strong className="text-slate-900">{stats.cache.tileHits}</strong>/
                  {stats.cache.tileHits + stats.cache.tileMisses}
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  Geocode/POI:{' '}
                  <strong className="text-slate-900">{stats.cache.geocodeHits}</strong>/
                  {stats.cache.geocodeHits + stats.cache.geocodeMisses}
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  Routing:{' '}
                  <strong className="text-slate-900">{stats.cache.routeHits}</strong>/
                  {stats.cache.routeHits + stats.cache.routeMisses}
                </span>
              </div>
            </div>
          )}

          {/* Auth breakdown strip in Admin mode */}
          {adminDetail && (
            <div className="bg-white border border-slate-200 rounded-lg px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="font-medium text-slate-700">Distribusi Autentikasi Request:</div>
              <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-slate-600">
                <span>
                  Publik / QGIS:{' '}
                  <strong className="text-slate-900">
                    {adminDetail.authBreakdown.public.toLocaleString('id-ID')}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  API Key:{' '}
                  <strong className="text-blue-700">
                    {adminDetail.authBreakdown.apiKey.toLocaleString('id-ID')}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  Sesi Pengguna:{' '}
                  <strong className="text-emerald-700">
                    {adminDetail.authBreakdown.admin.toLocaleString('id-ID')}
                  </strong>
                </span>
              </div>
            </div>
          )}

          {/* Daily Traffic Chart + HTTP Status Distribution */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Volume Request Harian
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Pembaruan terakhir: {formatDateTime(stats.lastUpdatedAt)}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-slate-600">
                  <span>Biru: 2xx Sukses</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>Amber: 4xx Klien</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>Merah: 5xx Server</span>
                </div>
              </div>

              {stats.daily.length === 0 ? (
                <div className="h-44 flex items-center justify-center border border-dashed border-slate-200 rounded-md text-xs text-slate-500">
                  Belum ada data request harian yang tercatat.
                </div>
              ) : (
                <div className="w-full overflow-x-auto">
                  <div className="min-w-[420px]">
                    <div className="h-44 flex items-end gap-1.5 pt-4 pb-2 border-b border-slate-200">
                      {stats.daily.map((d) => {
                        const hTotalPct = (d.totalCount / maxDailyCount) * 100;
                        const okPct = d.totalCount > 0 ? (d.status2xx / d.totalCount) * 100 : 0;
                        const err4Pct = d.totalCount > 0 ? (d.status4xx / d.totalCount) * 100 : 0;
                        const err5Pct = d.totalCount > 0 ? (d.status5xx / d.totalCount) * 100 : 0;
                        return (
                          <div
                            key={d.date}
                            className="flex-1 h-full flex flex-col justify-end items-center group"
                            title={`${d.date}: ${d.totalCount} total (${d.status2xx} 2xx, ${d.status4xx} 4xx, ${d.status5xx} 5xx)`}
                          >
                            <div
                              className="w-full max-w-[32px] rounded-t overflow-hidden flex flex-col-reverse bg-slate-100 transition-opacity group-hover:opacity-85"
                              style={{ height: d.totalCount > 0 ? `${Math.max(6, hTotalPct)}%` : '3px' }}
                            >
                              {d.status2xx > 0 && (
                                <div className="w-full bg-blue-600" style={{ height: `${okPct}%` }} />
                              )}
                              {d.status4xx > 0 && (
                                <div className="w-full bg-amber-500" style={{ height: `${err4Pct}%` }} />
                              )}
                              {d.status5xx > 0 && (
                                <div className="w-full bg-red-600" style={{ height: `${err5Pct}%` }} />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex gap-1.5 pt-2">
                      {stats.daily.map((d, idx) => {
                        const showLabel =
                          stats.daily.length <= 10 ||
                          idx === 0 ||
                          idx === stats.daily.length - 1 ||
                          idx % Math.ceil(stats.daily.length / 7) === 0;
                        return (
                          <div
                            key={d.date}
                            className="flex-1 text-center text-[10px] font-mono tabular-nums text-slate-500 truncate"
                          >
                            {showLabel ? formatShortDate(d.date) : ''}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* HTTP Status Code Distribution */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Status HTTP Tercatat</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Agregasi kode status persisten lintas endpoint
                </p>
              </div>

              {stats.statusCodes.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  Belum ada kode status HTTP tercatat.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {stats.statusCodes.map((sc) => {
                    const pct =
                      stats.totals.totalRequests > 0
                        ? ((sc.totalCount / stats.totals.totalRequests) * 100).toFixed(1)
                        : '0.0';
                    const colorClass =
                      sc.statusCode >= 500
                        ? 'text-red-700'
                        : sc.statusCode >= 400
                          ? 'text-amber-700'
                          : 'text-emerald-700';
                    return (
                      <div key={sc.statusCode} className="py-2.5 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span className={`font-mono font-semibold tabular-nums ${colorClass}`}>
                            HTTP {sc.statusCode}
                          </span>
                        </div>
                        <div className="font-mono tabular-nums text-slate-700">
                          {sc.totalCount.toLocaleString('id-ID')}{' '}
                          <span className="text-slate-400">({pct}%)</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Endpoint Breakdown Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Statistik per Endpoint API</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Menampilkan jumlah permintaan, distribusi status, serta latensi rata-rata dan maksimum.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari path atau method..."
                    className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 w-48"
                  />
                </div>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                >
                  <option value="all">Semua Kategori</option>
                  {stats.byCategory.map((c) => (
                    <option key={c.category} value={c.category}>
                      {c.label} ({c.totalCount})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {filteredEndpoints.length === 0 ? (
              <div className="px-6 py-10 text-center text-xs text-slate-500">
                Tidak ada endpoint yang sesuai dengan filter atau belum ada request yang tercatat.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                      <th className="py-2.5 px-4">Endpoint</th>
                      <th className="py-2.5 px-4 text-right">Total</th>
                      <th className="py-2.5 px-4 text-right">2xx Sukses</th>
                      <th className="py-2.5 px-4 text-right">4xx Klien</th>
                      <th className="py-2.5 px-4 text-right">5xx Server</th>
                      <th className="py-2.5 px-4 text-right">Rata-rata</th>
                      <th className="py-2.5 px-4 text-right">Maks</th>
                      <th className="py-2.5 px-4 text-right">Status Terakhir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredEndpoints.map((ep) => {
                      const lastColor =
                        ep.lastStatus >= 500
                          ? 'text-red-700'
                          : ep.lastStatus >= 400
                            ? 'text-amber-700'
                            : 'text-emerald-700';
                      return (
                        <tr
                          key={`${ep.method}:${ep.endpointKey}`}
                          className="hover:bg-slate-50 transition-colors"
                        >
                          <td className="py-2.5 px-4 font-mono">
                            <span className="font-semibold text-blue-700 mr-2">{ep.method}</span>
                            <span className="text-slate-900">{ep.endpointKey}</span>
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {ep.totalCount.toLocaleString('id-ID')}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-emerald-700">
                            {ep.status2xx.toLocaleString('id-ID')}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-amber-700">
                            {ep.status4xx.toLocaleString('id-ID')}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-red-700">
                            {ep.status5xx.toLocaleString('id-ID')}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                            {ep.avgDurationMs} ms
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                            {ep.maxDurationMs} ms
                          </td>
                          <td className={`py-2.5 px-4 text-right font-mono tabular-nums font-medium ${lastColor}`}>
                            {ep.lastStatus}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
