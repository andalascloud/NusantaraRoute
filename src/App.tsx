import { useCallback, useEffect, useState } from 'react';
import { ApiDocsView } from './components/ApiDocsView';
import { DatasetManagerView } from './components/DatasetManagerView';
import { LoginScreen } from './components/LoginScreen';
import { MonitoringView } from './components/MonitoringView';
import { QgisGuideView } from './components/QgisGuideView';
import { RoutingConsoleView } from './components/RoutingConsoleView';
import { SpatialEditorView } from './components/SpatialEditorView';
import { TopBar } from './components/TopBar';
import type {
  AuthStatusResponse,
  CompileJobStatus,
  ConsoleService,
  LocalPbfFileInfo,
  NavTab,
  OsmDatasetMetadata,
  StorageStatus,
  UserPublicRecord,
} from './types/api';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('console');
  const [activeService, setActiveService] = useState<ConsoleService>('directions');
  const [datasets, setDatasets] = useState<OsmDatasetMetadata[]>([]);
  const [activeDataset, setActiveDataset] = useState<OsmDatasetMetadata | null>(null);
  const [localFiles, setLocalFiles] = useState<LocalPbfFileInfo[]>([]);
  const [pbfDirectory, setPbfDirectory] = useState<string>('data/pbf');
  const [compileStatus, setCompileStatus] = useState<CompileJobStatus | null>(null);
  const [storageStatus, setStorageStatus] = useState<StorageStatus | null>(null);

  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<UserPublicRecord | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [categoriesVersion, setCategoriesVersion] = useState(0);
  const [customLayersVersion, setCustomLayersVersion] = useState(0);
  const [pmtilesRefreshKey, setPmtilesRefreshKey] = useState(0);

  const fetchAuthStatus = useCallback(async (tokenOverride?: string | null) => {
    try {
      const headers: HeadersInit = tokenOverride
        ? { Authorization: `Bearer ${tokenOverride}` }
        : {};
      const res = await fetch('/api/auth/status', { headers });
      if (!res.ok) return null;
      const st = (await res.json()) as AuthStatusResponse;
      setAuthStatus(st);
      if (tokenOverride && (!st.authenticated || !st.user)) {
        setAuthToken(null);
        setAuthUser(null);
      }
      return st;
    } catch {
      return null;
    } finally {
      setAuthChecking(false);
    }
  }, []);

  const fetchDatasets = useCallback(
    async (tokenOverride?: string | null) => {
      const token = tokenOverride !== undefined ? tokenOverride : authToken;
      if (!token) return;
      try {
        const res = await fetch('/api/datasets', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          setAuthToken(null);
          setAuthUser(null);
          await fetchAuthStatus(null);
          return;
        }
        if (!res.ok) throw new Error('Gagal memuat daftar dataset PBF dari server.');
        const data = await res.json();
        setActiveDataset(data.active ?? null);
        setDatasets(data.datasets ?? []);
        setStorageStatus(data.storage ?? null);
        setLocalFiles(data.localFiles ?? []);
        setPbfDirectory(data.pbfDirectory ?? 'data/pbf');
        setCompileStatus((prev) => {
          const next = (data.compileStatus ?? null) as CompileJobStatus | null;
          if (!next) return prev;
          if (
            prev &&
            next.jobId === prev.jobId &&
            (prev.phase === 'pass1_ways' ||
              prev.phase === 'pass2_nodes' ||
              prev.phase === 'pass3_csr') &&
            (next.phase === 'pass1_ways' ||
              next.phase === 'pass2_nodes' ||
              next.phase === 'pass3_csr') &&
            next.progressPercent < prev.progressPercent
          ) {
            return prev;
          }
          return next;
        });
        setLoadError(null);
      } catch (err) {
        setLoadError((err as Error).message);
      }
    },
    [authToken, fetchAuthStatus],
  );

  useEffect(() => {
    void fetchAuthStatus(null);
  }, [fetchAuthStatus]);

  useEffect(() => {
    if (authToken) {
      void fetchDatasets(authToken);
    }
  }, [authToken, fetchDatasets]);

  useEffect(() => {
    if (authUser?.role === 'viewer' && activeTab === 'spatial') {
      setActiveTab('console');
    }
  }, [authUser, activeTab]);

  const handleLoginSuccess = useCallback(
    async (token: string, user: UserPublicRecord) => {
      setAuthToken(token);
      setAuthUser(user);
      setActiveTab('console');
      await Promise.all([fetchAuthStatus(token), fetchDatasets(token)]);
    },
    [fetchAuthStatus, fetchDatasets],
  );

  const handleLogout = useCallback(async () => {
    const tokenToRevoke = authToken;
    setAuthToken(null);
    setAuthUser(null);
    setDatasets([]);
    setActiveDataset(null);
    setCompileStatus(null);
    setLoadError(null);
    try {
      if (tokenToRevoke) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenToRevoke}` },
        });
      }
    } finally {
      await fetchAuthStatus(null);
    }
  }, [authToken, fetchAuthStatus]);

  const refreshCompileStatus = useCallback(async () => {
    if (!authToken || authUser?.role !== 'admin') return;
    try {
      const res = await fetch('/api/datasets/compile-status', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await handleLogout();
        return;
      }
      if (!res.ok) return;
      const json = await res.json();
      const st = json.status as CompileJobStatus;
      setCompileStatus(st);
    } catch {
      // ignore transient status fetch error
    }
  }, [authToken, authUser?.role, handleLogout]);

  const isCompiling =
    authUser?.role === 'admin' &&
    (compileStatus?.phase === 'pass1_ways' ||
      compileStatus?.phase === 'pass2_nodes' ||
      compileStatus?.phase === 'pass3_csr');

  // Keep polling compilation progress across all tabs while active
  useEffect(() => {
    if (!isCompiling || !authToken || authUser?.role !== 'admin') return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/datasets/compile-status', {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (res.status === 401) {
          await handleLogout();
          return;
        }
        if (!res.ok) return;
        const json = await res.json();
        const st = json.status as CompileJobStatus;
        if (st.phase === 'idle') {
          const msg =
            'Proses kompilasi terhenti karena server ter-restart atau kehabisan memori. Periksa log server/Docker dan coba lagi.';
          setCompileStatus((prev) =>
            prev ? { ...prev, phase: 'failed', error: msg, message: msg } : null,
          );
          return;
        }
        setCompileStatus(st);
        if (st.phase === 'ready') {
          await fetchDatasets(authToken);
        }
      } catch {
        // ignore transient poll error
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isCompiling, authToken, authUser?.role, handleLogout, fetchDatasets]);

  // Sync latest compile status whenever user returns to the Dataset PBF tab
  useEffect(() => {
    if (activeTab === 'datasets' && authToken && authUser?.role === 'admin') {
      void refreshCompileStatus();
    }
  }, [activeTab, authToken, authUser?.role, refreshCompileStatus]);

  const handleTryServiceFromDocs = (service: ConsoleService) => {
    setActiveService(service);
    setActiveTab('console');
  };

  if (authChecking) {
    return (
      <div className="min-h-screen w-full bg-slate-50 flex items-center justify-center text-xs text-slate-500">
        Memeriksa status autentikasi server...
      </div>
    );
  }

  if (!authToken || !authUser) {
    return <LoginScreen authStatus={authStatus} onAuthenticated={handleLoginSuccess} />;
  }

  const mobileNavItems: { id: NavTab; label: string }[] = [
    { id: 'console', label: 'Konsol Peta' },
    { id: 'datasets', label: 'Mesin & PMTiles' },
    ...(authUser.role !== 'viewer' ? [{ id: 'spatial' as const, label: 'Kelola Data' }] : []),
    { id: 'monitoring', label: 'Monitoring' },
    { id: 'docs', label: 'Dokumentasi API' },
    { id: 'qgis', label: 'Panduan QGIS' },
  ];

  return (
    <div className="h-screen w-full flex flex-col overflow-y-auto md:overflow-hidden bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        user={authUser}
        onLogout={handleLogout}
      />

      {/* Mobile navigation fallback */}
      <nav className="flex md:hidden border-b border-slate-200 bg-white px-4 gap-4 overflow-x-auto shrink-0">
        {mobileNavItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`py-2.5 text-xs font-medium whitespace-nowrap border-b-2 ${
              activeTab === item.id
                ? 'border-blue-600 text-slate-900'
                : 'border-transparent text-slate-600'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {loadError && (
        <div className="bg-red-50 border-b border-red-200 px-6 py-2 text-xs text-red-800 shrink-0">
          {loadError}
        </div>
      )}

      {activeTab === 'console' && (
        <RoutingConsoleView
          dataset={activeDataset}
          activeService={activeService}
          onServiceChange={setActiveService}
          categoriesRefreshKey={categoriesVersion}
          customLayersVersion={customLayersVersion}
          pmtilesRefreshKey={pmtilesRefreshKey}
          authToken={authToken}
        />
      )}

      {activeTab === 'datasets' && (
        <DatasetManagerView
          datasets={datasets}
          activeDataset={activeDataset}
          localFiles={localFiles}
          pbfDirectory={pbfDirectory}
          compileStatus={compileStatus}
          onCompileStatusChange={setCompileStatus}
          onRefreshCompileStatus={refreshCompileStatus}
          storageStatus={storageStatus}
          authToken={authToken}
          userRole={authUser.role}
          onAuthExpired={handleLogout}
          onDatasetsUpdated={() => fetchDatasets(authToken)}
          onPmtilesChanged={() => setPmtilesRefreshKey((v) => v + 1)}
        />
      )}

      {activeTab === 'spatial' && authUser.role !== 'viewer' && (
        <SpatialEditorView
          activeDataset={activeDataset}
          authToken={authToken}
          userRole={authUser.role}
          currentUserId={authUser.id}
          onAuthExpired={handleLogout}
          onOverlayChanged={() => setCategoriesVersion((v) => v + 1)}
          onCustomLayersChanged={() => setCustomLayersVersion((v) => v + 1)}
        />
      )}

      {activeTab === 'monitoring' && (
        <MonitoringView
          authToken={authToken}
          userRole={authUser.role}
          onAuthExpired={handleLogout}
        />
      )}

      {activeTab === 'docs' && <ApiDocsView onTryService={handleTryServiceFromDocs} />}

      {activeTab === 'qgis' && <QgisGuideView />}
    </div>
  );
}
