import {
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  FolderSearch,
  Lock,
  LogOut,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  AdminAuthStatus,
  CompileJobStatus,
  LocalPbfFileInfo,
  OsmDatasetMetadata,
  StorageStatus,
} from '../types/api';

interface DatasetManagerViewProps {
  datasets: OsmDatasetMetadata[];
  activeDataset: OsmDatasetMetadata | null;
  localFiles: LocalPbfFileInfo[];
  pbfDirectory: string;
  initialCompileStatus: CompileJobStatus | null;
  storageStatus: StorageStatus | null;
  authToken: string | null;
  authStatus: AdminAuthStatus | null;
  onAuthTokenChange: (token: string | null) => Promise<void>;
  onDatasetsUpdated: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function DatasetManagerView({
  datasets,
  activeDataset,
  localFiles,
  pbfDirectory,
  initialCompileStatus,
  storageStatus,
  authToken,
  authStatus,
  onAuthTokenChange,
  onDatasetsUpdated,
}: DatasetManagerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [customName, setCustomName] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [compileStatus, setCompileStatus] = useState<CompileJobStatus | null>(
    initialCompileStatus,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Admin authentication form state
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);

  const isAuthenticated = Boolean(authToken);
  const isPostgres = storageStatus?.storageMode === 'postgres-pgrouting';

  useEffect(() => {
    setCompileStatus(initialCompileStatus);
    if (initialCompileStatus?.phase === 'failed') {
      setErrorMsg(initialCompileStatus.error || initialCompileStatus.message);
    }
  }, [initialCompileStatus]);

  const isCompiling =
    isAuthenticated &&
    (compileStatus?.phase === 'pass1_ways' ||
      compileStatus?.phase === 'pass2_nodes' ||
      compileStatus?.phase === 'pass3_csr');

  // Poll compilation progress every 1s while active
  useEffect(() => {
    if (!isCompiling || !authToken) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/datasets/compile-status', {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (res.status === 401) {
          await onAuthTokenChange(null);
          return;
        }
        const json = await res.json();
        const st = json.status as CompileJobStatus;
        if (st.phase === 'idle') {
          const msg =
            'Proses kompilasi terhenti karena server ter-restart atau kehabisan memori. Periksa log server/Docker dan coba lagi.';
          setCompileStatus((prev) =>
            prev ? { ...prev, phase: 'failed', error: msg, message: msg } : null,
          );
          setErrorMsg(msg);
          return;
        }
        setCompileStatus(st);
        if (st.phase === 'ready') {
          setSuccessMsg(st.message);
          await onDatasetsUpdated();
        } else if (st.phase === 'failed') {
          setErrorMsg(st.error || st.message);
        }
      } catch {
        // ignore transient poll error
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isCompiling, authToken, onAuthTokenChange, onDatasetsUpdated]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const needsSetup = authStatus && !authStatus.configured;
    if (needsSetup) {
      if (password.length < 8) {
        setErrorMsg('Kata sandi admin wajib minimal 8 karakter.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Konfirmasi kata sandi tidak cocok.');
        return;
      }
    }

    setAuthBusy(true);
    try {
      const endpoint = needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Autentikasi admin gagal.');
      }
      setPassword('');
      setConfirmPassword('');
      await onAuthTokenChange(json.token);
      setSuccessMsg(
        needsSetup
          ? 'Kata sandi admin berhasil ditetapkan dan sesi dibuka.'
          : 'Sesi admin berhasil dibuka.',
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      if (authToken) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${authToken}` },
        });
      }
    } finally {
      await onAuthTokenChange(null);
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
    if (!authToken) return;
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
        await onAuthTokenChange(null);
        throw new Error('Sesi admin kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memulai kompilasi.');
      setCompileStatus(json.status);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authToken) return;
    if (!selectedFile) {
      setErrorMsg('Pilih file .osm.pbf terlebih dahulu sebelum mengunggah.');
      return;
    }

    setUploading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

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
        await onAuthTokenChange(null);
        throw new Error('Sesi admin kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Gagal mengompilasi file .osm.pbf.');
      }

      setSelectedFile(null);
      setCustomName('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setSuccessMsg(`Dataset "${json.dataset.name}" berhasil dikompilasi dan diaktifkan.`);
      await onDatasetsUpdated();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const handleActivate = async (id: string) => {
    if (!authToken) return;
    setBusyId(id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/datasets/${encodeURIComponent(id)}/activate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthTokenChange(null);
        throw new Error('Sesi admin kedaluwarsa. Silakan masuk kembali.');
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
    if (!authToken) return;
    setBusyId(id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/datasets/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthTokenChange(null);
        throw new Error('Sesi admin kedaluwarsa. Silakan masuk kembali.');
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
              Pengelola Dataset &amp; Mesin Graf (.osm.pbf)
            </h1>
            <p className="mt-1 text-sm text-slate-600 max-w-2xl">
              Mendukung file nasional seperti{' '}
              <code className="text-slate-900 font-medium">indonesia-latest.osm.pbf</code> (1,6 GB)
              melalui streaming batch 3-pass langsung menuju PostgreSQL + PostGIS + pgRouting (atau
              fallback indeks disk CSR lokal bila database belum dijalankan).
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                <Database className="w-3.5 h-3.5 text-blue-600" />
                <span>
                  Mesin Penyimpanan:{' '}
                  {isPostgres
                    ? 'PostgreSQL + PostGIS + pgRouting'
                    : 'Fallback Indeks Disk CSR Lokal'}
                </span>
              </span>
              {isPostgres && storageStatus?.pgroutingVersion && (
                <span className="font-mono text-slate-500">
                  PostGIS {storageStatus.postgisVersion} · pgRouting {storageStatus.pgroutingVersion}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href="/api/datasets/sample/download?kind=interisland"
              download="nusantara-lintas-pulau.osm.pbf"
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Sampel Lintas Pulau</span>
            </a>
            <a
              href="/api/datasets/sample/download?kind=jakarta"
              download="jakarta-pusat.osm.pbf"
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Sampel Jakarta</span>
            </a>
            {isAuthenticated && (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Keluar Admin</span>
              </button>
            )}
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

        {/* Active Dataset Summary (Public read-only visibility) */}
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
                      {isPostgres ? 'Estimasi Tabel DB' : 'Indeks CSR'}:{' '}
                      {formatBytes(activeDataset.indexSizeBytes)}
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

        {/* Authentication Gate for Dataset Management & PBF Compilation */}
        {!isAuthenticated ? (
          <section className="bg-white border border-slate-200 rounded-lg p-6 max-w-xl">
            <div className="flex items-start gap-3">
              <Lock className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {authStatus && !authStatus.configured
                    ? 'Pengaturan Kata Sandi Admin Pertama Kali'
                    : 'Masuk Admin untuk Pengelolaan Dataset'}
                </h2>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  {authStatus && !authStatus.configured
                    ? 'Belum ada kata sandi admin yang ditetapkan. Buat kata sandi admin baru (minimal 8 karakter) untuk melindungi proses kompilasi PBF, pemindaian disk, dan pengaktifan dataset. Endpoint API ORS v2 tetap terbuka bagi QGIS ORS Tools.'
                    : authStatus?.mode === 'env'
                      ? 'Autentikasi menggunakan variabel environment ADMIN_PASSCODE pada server/Docker. Masukkan nilai ADMIN_PASSCODE untuk mengelola dataset. Endpoint API ORS v2 tetap terbuka bagi QGIS ORS Tools.'
                      : 'Masukkan kata sandi admin yang dibuat saat pengaturan awal untuk memindai folder PBF lokal, mengompilasi file OSM PBF, atau mengalihkan dataset aktif. Endpoint API ORS v2 tetap terbuka bagi QGIS ORS Tools.'}
                </p>
              </div>
            </div>

            <form onSubmit={handleAuthSubmit} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Kata Sandi Admin
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={authStatus && !authStatus.configured ? 8 : 1}
                    placeholder={
                      authStatus && !authStatus.configured
                        ? 'Minimal 8 karakter'
                        : 'Masukkan kata sandi admin'
                    }
                    className="w-full px-3 py-2 pr-10 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                    className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {authStatus && !authStatus.configured && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Konfirmasi Kata Sandi Admin
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={8}
                    placeholder="Ulangi kata sandi admin"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {authBusy
                    ? 'Memverifikasi...'
                    : authStatus && !authStatus.configured
                      ? 'Simpan Sandi & Masuk Admin'
                      : 'Masuk Admin'}
                </span>
              </button>
            </form>
          </section>
        ) : (
          <>
            {/* Live Compilation Progress Panel */}
            {compileStatus && compileStatus.phase !== 'idle' && (
              <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2.5">
                    <Cpu className="w-4 h-4 text-blue-600" />
                    <span className="text-sm font-semibold text-slate-900">
                      Kompilasi {isPostgres ? 'PostGIS + pgRouting' : 'Indeks Disk'}:{' '}
                      {compileStatus.filename}
                    </span>
                  </div>
                  <span className="font-mono text-xs tabular-nums font-semibold text-blue-700">
                    {compileStatus.progressPercent}%
                  </span>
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

            {/* Manual Local Folder Scanner */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                    <FolderSearch className="w-4 h-4 text-slate-700" />
                    <span>Pemuatan Manual Folder Lokal Server</span>
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    Letakkan file PBF berukuran besar (seperti{' '}
                    <code className="text-slate-900">indonesia-261204.osm.pbf</code> 1,6 GB) ke
                    folder <code className="text-blue-700 font-medium">data/pbf/</code> (path server:{' '}
                    <code className="text-slate-700">{pbfDirectory || 'data/pbf'}</code>), lalu
                    pindai dan kompilasi menuju{' '}
                    {isPostgres ? 'tabel PostgreSQL + PostGIS/pgRouting' : 'indeks disk CSR'}.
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
                      <th className="py-2.5 px-4">
                        Status {isPostgres ? 'PostgreSQL / pgRouting' : 'Indeks Disk'}
                      </th>
                      <th className="py-2.5 px-6 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {localFiles.map((lf) => (
                      <tr key={lf.filename} className="hover:bg-slate-50">
                        <td className="py-3 px-6 font-mono text-xs text-slate-900">
                          {lf.filename}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                          {formatBytes(lf.fileSizeBytes)}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {lf.isActive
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
                            {lf.isIndexed
                              ? 'Kompilasi Ulang'
                              : isPostgres
                                ? 'Kompilasi ke PostGIS'
                                : 'Kompilasi Indeks Disk'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Browser Upload Form (<= 25 MB) */}
            <section className="bg-white border border-slate-200 rounded-lg p-6">
              <h2 className="text-base font-semibold text-slate-900">
                Unggah File OpenStreetMap (.osm.pbf) via Browser (≤ 25 MB)
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Cocok untuk ekstrak level kota/kabupaten. Untuk file provinsi atau nasional &gt; 25
                MB, gunakan metode peletakan manual di folder lokal di atas.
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
                    disabled={uploading}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>{uploading ? 'Mengompilasi...' : 'Unggah & Kompilasi'}</span>
                  </button>
                </div>
              </form>
            </section>

            {/* Compiled Inventory Table */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-base font-semibold text-slate-900">
                  {isPostgres
                    ? 'Dataset Graf Tersimpan di PostgreSQL + PostGIS'
                    : 'Indeks Graf Tersedia di Disk'}
                </h2>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                      <th className="py-3 px-6">Nama Dataset</th>
                      <th className="py-3 px-4">File Sumber</th>
                      <th className="py-3 px-4 text-right">
                        {isPostgres ? 'Ukuran Tabel DB' : 'Indeks Disk'}
                      </th>
                      <th className="py-3 px-4 text-right">Node Jalan</th>
                      <th className="py-3 px-4 text-right">Edge</th>
                      <th className="py-3 px-4 text-right">Feri</th>
                      <th className="py-3 px-6 text-right">Aksi</th>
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
                        <td className="py-3.5 px-4 font-mono text-xs text-slate-700">
                          {ds.filename}
                        </td>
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
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
