import { useCallback, useEffect, useState } from 'react';
import { ApiDocsView } from './components/ApiDocsView';
import { DatasetManagerView } from './components/DatasetManagerView';
import { QgisGuideView } from './components/QgisGuideView';
import { RoutingConsoleView } from './components/RoutingConsoleView';
import { SpatialEditorView } from './components/SpatialEditorView';
import { TopBar } from './components/TopBar';
import type {
  AdminAuthStatus,
  CompileJobStatus,
  ConsoleService,
  LocalPbfFileInfo,
  NavTab,
  OsmDatasetMetadata,
  StorageStatus,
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
  const [authStatus, setAuthStatus] = useState<AdminAuthStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [categoriesVersion, setCategoriesVersion] = useState(0);

  const fetchAuthStatus = useCallback(async (tokenOverride?: string | null) => {
    const token = tokenOverride !== undefined ? tokenOverride : authToken;
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch('/api/auth/status', { headers });
      if (!res.ok) return;
      const st = (await res.json()) as AdminAuthStatus;
      setAuthStatus(st);
      if (token && !st.authenticated) {
        setAuthToken(null);
      }
    } catch {
      // ignore transient auth check error
    }
  }, [authToken]);

  const fetchDatasets = useCallback(async (tokenOverride?: string | null) => {
    const token = tokenOverride !== undefined ? tokenOverride : authToken;
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch('/api/datasets', { headers });
      if (!res.ok) throw new Error('Gagal memuat daftar dataset PBF dari server.');
      const data = await res.json();
      setActiveDataset(data.active ?? null);
      setDatasets(data.datasets ?? []);
      setStorageStatus(data.storage ?? null);
      setLocalFiles(data.localFiles ?? []);
      setPbfDirectory(data.pbfDirectory ?? 'data/pbf');
      setCompileStatus(data.compileStatus ?? null);
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, [authToken]);

  useEffect(() => {
    void fetchAuthStatus();
    void fetchDatasets();
  }, [fetchAuthStatus, fetchDatasets]);

  const handleAuthTokenChange = useCallback(
    async (nextToken: string | null) => {
      setAuthToken(nextToken);
      await Promise.all([fetchAuthStatus(nextToken), fetchDatasets(nextToken)]);
    },
    [fetchAuthStatus, fetchDatasets],
  );

  const handleTryServiceFromDocs = (service: ConsoleService) => {
    setActiveService(service);
    setActiveTab('console');
  };

  return (
    <div className="h-screen w-full flex flex-col overflow-y-auto md:overflow-hidden bg-slate-50 text-slate-900">
      <TopBar activeTab={activeTab} onTabChange={setActiveTab} />

      {/* Mobile navigation fallback */}
      <nav className="flex md:hidden border-b border-slate-200 bg-white px-4 gap-4 overflow-x-auto shrink-0">
        {(
          [
            { id: 'console', label: 'Konsol Peta' },
            { id: 'datasets', label: 'Dataset PBF' },
            { id: 'spatial', label: 'Kelola Data' },
            { id: 'docs', label: 'Dokumentasi API' },
            { id: 'qgis', label: 'Panduan QGIS' },
          ] as const
        ).map((item) => (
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
        />
      )}

      {activeTab === 'datasets' && (
        <DatasetManagerView
          datasets={datasets}
          activeDataset={activeDataset}
          localFiles={localFiles}
          pbfDirectory={pbfDirectory}
          initialCompileStatus={compileStatus}
          storageStatus={storageStatus}
          authToken={authToken}
          authStatus={authStatus}
          onAuthTokenChange={handleAuthTokenChange}
          onDatasetsUpdated={() => fetchDatasets()}
        />
      )}

      {activeTab === 'spatial' && (
        <SpatialEditorView
          activeDataset={activeDataset}
          authToken={authToken}
          authStatus={authStatus}
          onAuthTokenChange={handleAuthTokenChange}
          onOverlayChanged={() => setCategoriesVersion((v) => v + 1)}
        />
      )}

      {activeTab === 'docs' && (
        <ApiDocsView onTryService={handleTryServiceFromDocs} />
      )}

      {activeTab === 'qgis' && <QgisGuideView />}
    </div>
  );
}
