import {
  Cpu,
  Database,
  Download,
  FolderSearch,
  Layers,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CompileJobStatus,
  LegacyRoutingTablesStatus,
  LocalPbfFileInfo,
  OsmDatasetMetadata,
  PmtilesStatus,
  StorageStatus,
  UserRole,
} from '../types/api';

interface DatasetManagerViewProps {
  datasets: OsmDatasetMetadata[];
  activeDataset: OsmDatasetMetadata | null;
  localFiles: LocalPbfFileInfo[];
  pbfDirectory: string;
  compileStatus: CompileJobStatus | null;
  onCompileStatusChange: (status: CompileJobStatus | null) => void;
  onRefreshCompileStatus: () => Promise<void>;
  storageStatus: StorageStatus | null;
  authToken: string;
  userRole: UserRole;
  onAuthExpired: () => Promise<void>;
  onDatasetsUpdated: () => Promise<void>;
  onPmtilesChanged?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getPhaseLabel(phase: CompileJobStatus['phase']): string {
  switch (phase) {
    case 'pass1_ways':
      return 'Pass 1/3 · Penyaringan Way & Feri';
    case 'pass2_nodes':
      return 'Pass 2/3 · Indeks Node & POI';
    case 'pass3_csr':
      return 'Pass 3/3 · Topologi & Edge Graf';
    case 'ready':
      return 'Selesai';
    case 'failed':
      return 'Gagal';
    default:
      return 'Siap';
  }
}

export function DatasetManagerView({
  datasets,
  activeDataset,
  localFiles,
  pbfDirectory,
  compileStatus,
  onCompileStatusChange,
  onRefreshCompileStatus,
  storageStatus,
  authToken,
  userRole,
  onAuthExpired,
  onDatasetsUpdated,
  onPmtilesChanged,
}: DatasetManagerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [customName, setCustomName] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [downloadingKind, setDownloadingKind] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [engineInfo, setEngineInfo] = useState<{
    postgisConnected: boolean;
    customLayersCount: number;
    pbfMaxMb: number;
  } | null>(null);
  const [pmtilesStatus, setPmtilesStatus] = useState<PmtilesStatus | null>(null);
  const [legacyStatus, setLegacyStatus] = useState<LegacyRoutingTablesStatus | null>(null);
  const [confirmDropLegacy, setConfirmDropLegacy] = useState(false);
  const [droppingLegacy, setDroppingLegacy] = useState(false);
  const [switchingPmtiles, setSwitchingPmtiles] = useState<string | null>(null);

  const isAdmin = userRole === 'admin';
  const pbfMaxMb = engineInfo?.pbfMaxMb ?? 25;

  const loadEngineAndPmtiles = useCallback(async () => {
    try {
      const headers = { Authorization: `Bearer ${authToken}` };
      const [engRes, pmRes] = await Promise.all([
        fetch('/api/engine/status', { headers }),
        fetch('/api/pmtiles/status'),
      ]);
      if (engRes.ok) {
        const engJson = (await engRes.json()) as {
          postgisConnected?: boolean;
          customLayersCount?: number;
          uploadLimits?: { pbfMaxMb?: number; layerMaxMb?: number };
        };
        setEngineInfo({
          postgisConnected: Boolean(engJson.postgisConnected),
          customLayersCount: engJson.customLayersCount ?? 0,
          pbfMaxMb:
            typeof engJson.uploadLimits?.pbfMaxMb === 'number' && engJson.uploadLimits.pbfMaxMb > 0
              ? engJson.uploadLimits.pbfMaxMb
              : 25,
        });
      }
      if (pmRes.ok) {
        const pmJson = (await pmRes.json()) as PmtilesStatus;
        setPmtilesStatus(pmJson);
      }
      if (isAdmin) {
        const legRes = await fetch('/api/admin/legacy-routing-tables', { headers });
        if (legRes.ok) {
          setLegacyStatus((await legRes.json()) as LegacyRoutingTablesStatus);
        }
      }
    } catch {
      // ignore transient status error
    }
  }, [authToken, isAdmin]);

  useEffect(() => {
    void loadEngineAndPmtiles();
  }, [loadEngineAndPmtiles]);

  const handleSelectPmtiles = async (filename: string | null) => {
    if (!isAdmin) return;
    setSwitchingPmtiles(filename ?? '__osm_raster__');
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/pmtiles/select', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ filename }),
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as PmtilesStatus & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Gagal mengganti sumber basemap.');
      setPmtilesStatus(json);
      onPmtilesChanged?.();
      setSuccessMsg(
        json.activeMode === 'pmtiles'
          ? `Basemap aktif dialihkan ke arsip PMTiles: ${json.activeFile}`
          : 'Basemap dialihkan ke OpenStreetMap Raster Fallback.',
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSwitchingPmtiles(null);
    }
  };

  const handleDropLegacyTables = async () => {
    if (!isAdmin) return;
    setDroppingLegacy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/admin/legacy-routing-tables/drop', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as {
        droppedTables?: string[];
        reclaimedBytes?: number;
        after?: LegacyRoutingTablesStatus;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || 'Gagal menghapus tabel routing lama.');
      setConfirmDropLegacy(false);
      if (json.after) setLegacyStatus(json.after);
      setSuccessMsg(
        `Pembersihan selesai. Tabel dihapus: ${(json.droppedTables ?? []).join(', ') || 'tidak ada'} · Ruang disk dibebaskan: ${formatBytes(json.reclaimedBytes ?? 0)}.`,
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDroppingLegacy(false);
    }
  };

  const isCompiling =
    isAdmin &&
    (compileStatus?.phase === 'pass1_ways' ||
      compileStatus?.phase === 'pass2_nodes' ||
      compileStatus?.phase === 'pass3_csr');

  useEffect(() => {
    if (compileStatus?.phase === 'failed') {
      setErrorMsg(compileStatus.error || compileStatus.message);
    } else if (compileStatus?.phase === 'ready' && isAdmin) {
      setSuccessMsg(compileStatus.message);
    }
  }, [compileStatus?.phase, compileStatus?.error, compileStatus?.message, isAdmin]);

  const handleDownloadSample = async (kind: 'interisland' | 'jakarta', filename: string) => {
    setDownloadingKind(kind);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/datasets/sample/download?kind=${kind}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(`Gagal mengunduh sampel PBF (HTTP ${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDownloadingKind(null);
    }
  };

  const handleScanLocal = async () => {
    setScanning(true);
    setErrorMsg(null);
    try {
      await onDatasetsUpdated();
      setSuccessMsg('Pemindaian folder lokal selesai.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const handleCompileLocal = async (filename: string) => {
    if (!isAdmin) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/datasets/compile-local', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ filename }),
      });
      if (res.status === 401) {
        await onAuthExpired();
        throw new Error('Sesi login kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memulai kompilasi.');
      onCompileStatusChange(json.status);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || isCompiling) return;
    if (!selectedFile) {
      setErrorMsg('Pilih file .osm.pbf terlebih dahulu sebelum mengunggah.');
      return;
    }
    if (selectedFile.size > pbfMaxMb * 1024 * 1024) {
      setErrorMsg(
        `Ukuran file (${formatBytes(selectedFile.size)}) melebihi batas unggahan ${pbfMaxMb} MB. Naikkan UPLOAD_MAX_PBF_MB di file .env atau letakkan file langsung di folder lokal.`,
      );
      return;
    }

    setUploading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    const syncTimer = window.setTimeout(() => {
      void onRefreshCompileStatus();
    }, 450);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      if (customName.trim()) {
        formData.append('name', customName.trim());
      }

      const res = await fetch('/api/datasets/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
        body: formData,
      });
      if (res.status === 401) {
        await onAuthExpired();
        throw new Error('Sesi login kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Gagal mengompilasi file .osm.pbf.');
      }

      setSelectedFile(null);
      setCustomName('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setSuccessMsg(`Dataset "${json.dataset.name}" berhasil dikompilasi dan diaktifkan.`);
      await Promise.all([onRefreshCompileStatus(), onDatasetsUpdated()]);
    } catch (err) {
      setErrorMsg((err as Error).message);
      await onRefreshCompileStatus();
    } finally {
      window.clearTimeout(syncTimer);
      setUploading(false);
    }
  };

  const handleActivate = async (id: string) => {
    if (!isAdmin) return;
    setBusyId(id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/datasets/${encodeURIComponent(id)}/activate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        throw new Error('Sesi login kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengaktifkan dataset.');
      setSuccessMsg(`Dataset aktif dialihkan ke "${json.dataset.name}".`);
      await onDatasetsUpdated();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (!isAdmin) return;
    setBusyId(id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/datasets/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        throw new Error('Sesi login kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menghapus dataset.');
      setSuccessMsg('Dataset dan indeks berhasil dihapus.');
      await onDatasetsUpdated();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Dataset PBF (Disk CSR) &amp; Basemap PMTiles
            </h1>
            <p className="mt-1 text-sm text-slate-600 max-w-2xl">
              Routing, matrix, isochrones, snap, optimasi, dan geocode membaca{' '}
              <code className="text-slate-900 font-medium">indonesia.osm.pbf</code> melalui indeks
              disk CSR cepat tanpa impor graf ke PostGIS. Basemap vector tile memprioritaskan{' '}
              <code className="text-slate-900 font-medium">indonesia.pmtiles</code> dengan fallback
              raster OSM, dan PostGIS khusus untuk Custom POI &amp; Layer GeoJSON.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                <Server className="w-3.5 h-3.5 text-blue-600" />
                <span>Mesin Routing Aktif: Disk CSR (Bi-Directional A* + Overlay Arteri)</span>
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                <Database className="w-3.5 h-3.5 text-slate-500" />
                <span>
                  PostGIS:{' '}
                  {storageStatus?.postgisVersion
                    ? `Aktif v${storageStatus.postgisVersion} (POI & GeoJSON)`
                    : 'Tidak terhubung'}
                </span>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={downloadingKind === 'interisland'}
              onClick={() =>
                void handleDownloadSample('interisland', 'nusantara-lintas-pulau.osm.pbf')
              }
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {downloadingKind === 'interisland' ? 'Mengunduh...' : 'Sampel Lintas Pulau'}
              </span>
            </button>
            <button
              type="button"
              disabled={downloadingKind === 'jakarta'}
              onClick={() => void handleDownloadSample('jakarta', 'jakarta-pusat.osm.pbf')}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingKind === 'jakarta' ? 'Mengunduh...' : 'Sampel Jakarta'}</span>
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
            {successMsg}
          </div>
        )}

        {/* Disk CSR Engine Status + PMTiles Archive Manager */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Server className="w-4 h-4 text-blue-600" />
                <span>Mesin Routing &amp; Geocode (Disk CSR)</span>
              </h2>
              <button
                type="button"
                onClick={() => void loadEngineAndPmtiles()}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-600 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Cek</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                <div className="text-slate-500">Arsitektur Graf</div>
                <div className="mt-0.5 font-semibold text-emerald-700">
                  Disk CSR + Overlay Arteri
                </div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                <div className="text-slate-500">PostGIS (POI &amp; Layer)</div>
                <div className="mt-0.5 font-semibold font-mono tabular-nums text-slate-900">
                  {engineInfo?.postgisConnected
                    ? `${engineInfo.customLayersCount} Layer GeoJSON`
                    : 'Fallback Disk'}
                </div>
              </div>
            </div>
            <p className="text-xs text-slate-600">
              File <code className="font-mono text-slate-800">indonesia.osm.pbf</code> di{' '}
              <code className="font-mono text-slate-800">data/pbf/</code> dideteksi otomatis saat
              startup untuk kompilasi indeks biner cepat (routing, matrix 1-to-Many, geocode disk)
              tanpa menyimpan graf jalan di PostgreSQL.
            </p>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Layers className="w-4 h-4 text-blue-600" />
                <span>Basemap Vector Tile (.pmtiles)</span>
              </h2>
              <span className="text-xs font-mono text-slate-600">
                Mode: {pmtilesStatus?.activeMode === 'pmtiles' ? 'PMTiles' : 'OSM Raster'}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              Letakkan file arsip peta vektor di{' '}
              <code className="text-blue-700 font-medium">data/pmtiles/</code>. Jika kosong, peta
              otomatis memakai raster OpenStreetMap.
            </p>
            <div className="space-y-1.5 max-h-36 overflow-y-auto">
              {(pmtilesStatus?.files ?? []).map((f) => (
                <div
                  key={f.filename}
                  className="flex items-center justify-between gap-2 px-3 py-2 border border-slate-200 rounded text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-medium text-slate-900 truncate">{f.filename}</div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {formatBytes(f.sizeBytes)} · z{f.minZoom}-{f.maxZoom} · {f.schemaHint}
                    </div>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      disabled={switchingPmtiles !== null || f.isActive}
                      onClick={() => void handleSelectPmtiles(f.filename)}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded whitespace-nowrap cursor-pointer ${
                        f.isActive
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                      }`}
                    >
                      {f.isActive ? 'Aktif' : 'Gunakan'}
                    </button>
                  )}
                </div>
              ))}
              {isAdmin && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 border border-slate-200 rounded text-xs bg-slate-50">
                  <div>
                    <div className="font-medium text-slate-800">OpenStreetMap Raster Fallback</div>
                    <div className="text-[11px] text-slate-500">tile.openstreetmap.org</div>
                  </div>
                  <button
                    type="button"
                    disabled={switchingPmtiles !== null || pmtilesStatus?.activeMode === 'osm-raster'}
                    onClick={() => void handleSelectPmtiles(null)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded whitespace-nowrap cursor-pointer ${
                      pmtilesStatus?.activeMode === 'osm-raster'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {pmtilesStatus?.activeMode === 'osm-raster' ? 'Aktif' : 'Pakai OSM'}
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>

        {isAdmin && legacyStatus && (
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Pembersihan Tabel Routing Lama di PostGIS
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Tabel <code className="font-mono">road_nodes</code>,{' '}
                  <code className="font-mono">road_edges</code>, dan{' '}
                  <code className="font-mono">locations</code> tidak lagi diperlukan karena routing
                  dan geocode berjalan langsung di indeks disk CSR. Tabel Custom POI &amp; Layer
                  GeoJSON tidak akan tersentuh.
                </p>
              </div>
              {legacyStatus.postgresAvailable && legacyStatus.tables.some((t) => t.exists) && (
                confirmDropLegacy ? (
                  <div className="inline-flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={droppingLegacy}
                      onClick={() => void handleDropLegacyTables()}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md cursor-pointer disabled:opacity-50"
                    >
                      {droppingLegacy ? 'Menghapus...' : 'Konfirmasi Hapus & VACUUM'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDropLegacy(false)}
                      className="px-3 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      Batal
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDropLegacy(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>
                      Hapus Tabel Lama ({formatBytes(legacyStatus.totalSizeBytes)})
                    </span>
                  </button>
                )
              )}
            </div>

            {!legacyStatus.postgresAvailable ? (
              <div className="text-xs text-slate-500">
                PostgreSQL/PostGIS tidak terhubung pada instance preview ini. Jalankan melalui
                Docker Compose untuk memeriksa dan membersihkan tabel lama.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                {legacyStatus.tables.map((t) => (
                  <div
                    key={t.tableName}
                    className="p-3 bg-slate-50 border border-slate-200 rounded flex items-center justify-between"
                  >
                    <div>
                      <div className="font-mono font-medium text-slate-900">{t.tableName}</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {t.exists
                          ? `~${t.estimatedRows.toLocaleString('id-ID')} baris`
                          : 'Sudah dihapus / tidak ada'}
                      </div>
                    </div>
                    <div className="font-mono tabular-nums text-slate-700 font-semibold">
                      {t.exists ? formatBytes(t.sizeBytes) : '0 B'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Active Dataset Summary */}
        {activeDataset && (
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-slate-500">Graf Routing Aktif</div>
                <h2 className="text-base font-semibold text-slate-900 mt-0.5">
                  {activeDataset.name}
                </h2>
              </div>
              <div className="text-xs text-slate-600 font-mono tabular-nums flex flex-wrap items-center gap-2">
                <span>PBF: {formatBytes(activeDataset.fileSizeBytes)}</span>
                {activeDataset.indexSizeBytes !== undefined && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Indeks CSR: {formatBytes(activeDataset.indexSizeBytes)}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>
                  BBox [{activeDataset.bbox.minLon}, {activeDataset.bbox.minLat},{' '}
                  {activeDataset.bbox.maxLon}, {activeDataset.bbox.maxLat}]
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
              <div className="p-4">
                <div className="text-xs text-slate-500">Total Node OSM</div>
                <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                  {activeDataset.stats.totalNodes.toLocaleString('id-ID')}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">Node Graf Jalan</div>
                <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                  {activeDataset.stats.routableNodes.toLocaleString('id-ID')}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">Edge Berarah</div>
                <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                  {activeDataset.stats.routableEdges.toLocaleString('id-ID')}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">Segmen Feri</div>
                <div className="mt-1 text-xl font-semibold text-cyan-700 font-mono tabular-nums">
                  {(activeDataset.stats.ferryEdges ?? 0).toLocaleString('id-ID')}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">Titik POI</div>
                <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                  {activeDataset.stats.poiCount.toLocaleString('id-ID')}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">Entri Alamat</div>
                <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
                  {activeDataset.stats.addressCount.toLocaleString('id-ID')}
                </div>
              </div>
            </div>
          </section>
        )}

        {!isAdmin && (
          <div className="px-4 py-3 bg-white border border-slate-200 rounded-lg text-xs text-slate-600 flex items-center gap-2.5">
            <ShieldAlert className="w-4 h-4 text-slate-500 shrink-0" />
            <span>
              Anda masuk sebagai <strong>{userRole === 'editor' ? 'Editor' : 'Viewer'}</strong>.
              Pengunggahan, kompilasi ulang, pengaktifan, dan penghapusan dataset PBF hanya tersedia untuk peran <strong>Admin</strong>.
            </span>
          </div>
        )}

        {isAdmin && compileStatus && compileStatus.phase !== 'idle' && (
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <Cpu className={`w-4 h-4 shrink-0 ${isCompiling ? 'text-blue-600 animate-pulse' : 'text-slate-600'}`} />
                <span className="text-sm font-semibold text-slate-900 truncate">
                  Kompilasi Indeks Disk CSR: {compileStatus.filename}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-medium text-slate-600">
                  {getPhaseLabel(compileStatus.phase)}
                </span>
                <span
                  className={`font-mono text-xs tabular-nums font-semibold ${
                    compileStatus.phase === 'failed'
                      ? 'text-red-700'
                      : compileStatus.phase === 'ready'
                        ? 'text-emerald-700'
                        : 'text-blue-700'
                  }`}
                >
                  {compileStatus.progressPercent}%
                </span>
              </div>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  compileStatus.phase === 'failed'
                    ? 'bg-red-600'
                    : compileStatus.phase === 'ready'
                      ? 'bg-emerald-600'
                      : 'bg-blue-600'
                }`}
                style={{ width: `${compileStatus.progressPercent}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span className={compileStatus.phase === 'failed' ? 'text-red-700 font-medium' : ''}>
                {compileStatus.phase === 'failed'
                  ? compileStatus.error || compileStatus.message
                  : compileStatus.message}
              </span>
              <span className="font-mono tabular-nums">
                Ways: {compileStatus.processedWays.toLocaleString('id-ID')} · Nodes:{' '}
                {compileStatus.processedNodes.toLocaleString('id-ID')} · Feri:{' '}
                {compileStatus.ferryWays.toLocaleString('id-ID')}
              </span>
            </div>
          </section>
        )}

        {isAdmin && (
          <>
            {/* Manual Local Folder Scanner */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                    <FolderSearch className="w-4 h-4 text-slate-700" />
                    <span>Pemuatan Manual Folder Lokal Server</span>
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    Letakkan file PBF berukuran besar seperti{' '}
                    <code className="text-blue-700 font-medium">indonesia.osm.pbf</code> ke folder{' '}
                    <code className="text-blue-700 font-medium">data/pbf/</code> (path server:{' '}
                    <code className="text-slate-700">{pbfDirectory || 'data/pbf'}</code>) untuk
                    auto-kompilasi saat startup atau kompilasi manual menuju indeks disk CSR.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={handleScanLocal}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  <span>Pindai Folder Lokal</span>
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                      <th className="py-2.5 px-6">Nama File PBF</th>
                      <th className="py-2.5 px-4 text-right">Ukuran File</th>
                      <th className="py-2.5 px-4">Status Indeks Disk CSR</th>
                      <th className="py-2.5 px-6 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {localFiles.map((lf) => {
                      const isThisFileCompiling =
                        isCompiling && compileStatus?.filename === lf.filename;
                      return (
                        <tr key={lf.filename} className="hover:bg-slate-50">
                          <td className="py-3 px-6 font-mono text-xs text-slate-900">
                            {lf.filename}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                            {formatBytes(lf.fileSizeBytes)}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600">
                            {isThisFileCompiling
                              ? `Sedang mengompilasi (${compileStatus.progressPercent}%)`
                              : lf.isActive
                                ? 'Tersimpan · Aktif digunakan'
                                : lf.isIndexed
                                  ? 'Sudah dikompilasi · Siap diaktifkan'
                                  : 'Belum dikompilasi'}
                          </td>
                          <td className="py-3 px-6 text-right">
                            <button
                              type="button"
                              disabled={isCompiling}
                              onClick={() => handleCompileLocal(lf.filename)}
                              className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                            >
                              {isThisFileCompiling
                                ? 'Sedang Mengompilasi...'
                                : lf.isIndexed
                                  ? 'Kompilasi Ulang'
                                  : 'Kompilasi Indeks Disk'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Browser Upload Form */}
            <section className="bg-white border border-slate-200 rounded-lg p-6">
              <h2 className="text-base font-semibold text-slate-900">
                Unggah File OpenStreetMap (.osm.pbf) via Browser (&le; {pbfMaxMb} MB)
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Cocok untuk ekstrak level kota/kabupaten. Untuk file provinsi atau nasional &gt;{' '}
                {pbfMaxMb} MB, gunakan metode peletakan manual di folder lokal di atas atau atur{' '}
                <code>UPLOAD_MAX_PBF_MB</code> di <code>.env</code>.
              </p>

              <form onSubmit={handleUpload} className="mt-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                <div className="md:col-span-5">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    File Biner OSM PBF
                  </label>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pbf,.osm.pbf"
                    onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                    className="block w-full text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100 border border-slate-300 rounded-md p-1 bg-white cursor-pointer"
                  />
                </div>

                <div className="md:col-span-4">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Nama Wilayah / Label (Opsional)
                  </label>
                  <input
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="Mis. Kota Bandung Pusat"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="md:col-span-3">
                  <button
                    type="submit"
                    disabled={uploading || isCompiling}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>
                      {uploading || isCompiling ? 'Mengompilasi...' : 'Unggah & Kompilasi'}
                    </span>
                  </button>
                </div>
              </form>
            </section>
          </>
        )}

        {/* Compiled Inventory Table (visible to all authenticated roles; actions Admin-only) */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Indeks Graf Tersedia di Disk (CSR)
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-6">Nama Dataset</th>
                  <th className="py-3 px-4">File Sumber</th>
                  <th className="py-3 px-4 text-right">Indeks Disk</th>
                  <th className="py-3 px-4 text-right">Node Jalan</th>
                  <th className="py-3 px-4 text-right">Edge</th>
                  <th className="py-3 px-4 text-right">Feri</th>
                  {isAdmin && <th className="py-3 px-6 text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {datasets.map((ds) => (
                  <tr key={ds.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3.5 px-6">
                      <div className="font-medium text-slate-900">{ds.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {ds.isBuiltIn ? 'Sampel Bawaan' : 'Kompilasi Lokal / Kustom'}
                        <span aria-hidden="true"> · </span>
                        <span className={ds.isActive ? 'text-emerald-700 font-medium' : ''}>
                          {ds.isActive ? 'Aktif digunakan' : 'Siap digunakan'}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700">{ds.filename}</td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                      {ds.indexSizeBytes !== undefined ? formatBytes(ds.indexSizeBytes) : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                      {ds.stats.routableNodes.toLocaleString('id-ID')}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                      {ds.stats.routableEdges.toLocaleString('id-ID')}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-cyan-700">
                      {(ds.stats.ferryEdges ?? 0).toLocaleString('id-ID')}
                    </td>
                    {isAdmin && (
                      <td className="py-3.5 px-6 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          {!ds.isActive && (
                            <button
                              type="button"
                              disabled={busyId === ds.id}
                              onClick={() => handleActivate(ds.id)}
                              className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                            >
                              Aktifkan
                            </button>
                          )}
                          {!ds.isBuiltIn && (
                            <button
                              type="button"
                              disabled={busyId === ds.id}
                              onClick={() => handleDelete(ds.id)}
                              title="Hapus dataset"
                              className="p-1.5 text-slate-500 hover:text-red-700 rounded hover:bg-red-50 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
