export type OrsProfile =
  | 'driving-car'
  | 'driving-hgv'
  | 'cycling-regular'
  | 'foot-walking';

export type ConsoleService =
  | 'directions'
  | 'matrix'
  | 'isochrones'
  | 'optimization'
  | 'geocode';

export type NavTab = 'console' | 'datasets' | 'spatial' | 'monitoring' | 'docs' | 'qgis';

export interface StorageStatus {
  storageMode: 'postgres-pgrouting' | 'disk-csr';
  postgresConfigured: boolean;
  postgisVersion: string | null;
  pgroutingVersion: string | null;
}

export type UserRole = 'admin' | 'editor' | 'viewer';

export interface UserPublicRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthStatusResponse {
  configured: boolean;
  needsInitialSetup: boolean;
  mode: 'env-bootstrap' | 'users-db' | 'unconfigured';
  authenticated: boolean;
  user: UserPublicRecord | null;
  totalUsers: number;
}

export type AdminAuthStatus = AuthStatusResponse;

export interface SpatialSearchItem {
  id: string;
  kind: 'poi' | 'street' | 'address';
  name: string;
  label: string;
  lon: number;
  lat: number;
  category: string;
  source: 'osm' | 'custom' | 'override';
  score: number;
  highway?: string;
  street?: string;
  city?: string;
}

export interface CacheStatsSnapshot {
  backend: 'redis' | 'memory';
  connected: boolean;
  redisConfigured: boolean;
  overlayVersion: number;
  streetVersion: number;
  datasetRevision: number;
  hits: number;
  misses: number;
  hitRatePercent: number;
  tileHits: number;
  tileMisses: number;
  geocodeHits: number;
  geocodeMisses: number;
  routeHits: number;
  routeMisses: number;
  memoryEntries: number;
}

export interface CustomPoiCategory {
  categoryId: number;
  groupId: number;
  groupName: string;
  name: string;
  isBuiltIn: boolean;
  isOverridden: boolean;
  isDeleted: boolean;
  updatedAt?: string;
}

export interface CustomPoiRecord {
  id: string;
  recordKind: 'custom' | 'override';
  targetOsmType?: 'node' | 'way' | null;
  targetOsmId?: number | null;
  name: string;
  label: string;
  lon: number;
  lat: number;
  street?: string;
  housenumber?: string;
  district?: string;
  city?: string;
  country: string;
  categoryId: number;
  categoryName: string;
  categoryGroup: string;
  tags: Record<string, string>;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomStreetRecord {
  id: string;
  recordKind: 'custom' | 'override';
  targetOsmWayId?: number | null;
  targetOriginalName?: string | null;
  matchLon?: number | null;
  matchLat?: number | null;
  matchRadiusM?: number | null;
  name: string;
  label: string;
  lon: number;
  lat: number;
  district?: string;
  city?: string;
  highway: string;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OsmPoiLookupItem {
  id: string;
  osmId: number;
  osmType: 'node' | 'way';
  name: string;
  label: string;
  lon: number;
  lat: number;
  street?: string;
  housenumber?: string;
  district?: string;
  city?: string;
  categoryId: number;
  categoryName: string;
  categoryGroup: string;
  overrideStatus: 'none' | 'overridden' | 'hidden';
  overrideRecord: CustomPoiRecord | null;
}

export interface OsmStreetLookupItem {
  osmWayId: number | null;
  name: string;
  highway: string;
  lon: number;
  lat: number;
  overrideStatus: 'none' | 'overridden' | 'hidden';
  overrideRecord: CustomStreetRecord | null;
}

export interface OsmDatasetMetadata {
  id: string;
  name: string;
  filename: string;
  fileSizeBytes: number;
  indexSizeBytes?: number;
  source: string;
  isBuiltIn: boolean;
  isActive: boolean;
  loadedAt: string;
  bbox: {
    minLon: number;
    minLat: number;
    maxLon: number;
    maxLat: number;
  };
  center: [number, number];
  samplePoints?: [number, number][];
  stats: {
    totalNodes: number;
    routableNodes: number;
    routableEdges: number;
    waysCount: number;
    ferryEdges?: number;
    poiCount: number;
    addressCount: number;
  };
}

export interface LocalPbfFileInfo {
  filename: string;
  fileSizeBytes: number;
  indexedDatasetId: string | null;
  isBuiltIn: boolean;
  isIndexed: boolean;
  isActive: boolean;
}

export type CompilePhase =
  | 'idle'
  | 'pass1_ways'
  | 'pass2_nodes'
  | 'pass3_csr'
  | 'ready'
  | 'failed';

export interface CompileJobStatus {
  jobId: string | null;
  filename: string | null;
  phase: CompilePhase;
  progressPercent: number;
  message: string;
  processedWays: number;
  processedNodes: number;
  ferryWays: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  datasetId: string | null;
}

export interface ApiExchangeLog {
  method: 'GET' | 'POST';
  endpoint: string;
  status: number;
  durationMs: number;
  requestBody?: unknown;
  responseBody: unknown;
}

export const PROFILE_OPTIONS: {
  id: OrsProfile;
  label: string;
  desc: string;
}[] = [
  { id: 'driving-car', label: 'Mobil', desc: 'Rute jalan raya, tol & feri' },
  { id: 'driving-hgv', label: 'Kendaraan Berat', desc: 'Truk logistik & penyeberangan feri' },
  { id: 'cycling-regular', label: 'Sepeda', desc: 'Jalur sepeda, lingkungan & feri' },
  { id: 'foot-walking', label: 'Jalan Kaki', desc: 'Trotoar, pejalan kaki & feri' },
];

export type ApiKeyScope = 'spatial:read' | 'spatial:write';

export interface ApiKeyPublicRecord {
  id: string;
  name: string;
  keyPrefix: string;
  scope: ApiKeyScope;
  requestCount: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export type ApiStatCategory =
  | 'routing'
  | 'matrix'
  | 'isochrones'
  | 'snap'
  | 'export'
  | 'optimization'
  | 'geocode'
  | 'pois'
  | 'tiles'
  | 'spatial_api'
  | 'datasets'
  | 'health'
  | 'admin'
  | 'stats';

export interface ApiRequestStatsSummary {
  storageBackend: 'postgres' | 'disk';
  daysFilter: number | null;
  lastUpdatedAt: string | null;
  cache?: CacheStatsSnapshot;
  totals: {
    totalRequests: number;
    success2xx: number;
    redirect3xx: number;
    clientError4xx: number;
    serverError5xx: number;
    successRatePercent: number;
    avgDurationMs: number;
    maxDurationMs: number;
    activeEndpointsCount: number;
  };
  byCategory: Array<{
    category: ApiStatCategory;
    label: string;
    totalCount: number;
    status2xx: number;
    status4xx: number;
    status5xx: number;
    avgDurationMs: number;
  }>;
  endpoints: Array<{
    endpointKey: string;
    method: string;
    category: ApiStatCategory;
    totalCount: number;
    status2xx: number;
    status3xx: number;
    status4xx: number;
    status5xx: number;
    avgDurationMs: number;
    maxDurationMs: number;
    lastStatus: number;
    lastRequestAt: string;
  }>;
  daily: Array<{
    date: string;
    totalCount: number;
    status2xx: number;
    status4xx: number;
    status5xx: number;
    avgDurationMs: number;
  }>;
  statusCodes: Array<{
    statusCode: number;
    totalCount: number;
    lastSeenAt: string;
  }>;
}

export interface ApiRequestStatsAdminDetail extends ApiRequestStatsSummary {
  authBreakdown: {
    public: number;
    apiKey: number;
    admin: number;
  };
  apiKeys: ApiKeyPublicRecord[];
}

export type LogLevel = 'info' | 'warn' | 'error';

export type LogService =
  | 'routing'
  | 'spatial'
  | 'datasets'
  | 'auth'
  | 'cache'
  | 'tiles'
  | 'monitoring'
  | 'system';

export interface SystemLogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  service: LogService;
  message: string;
  requestId?: string;
  method?: string;
  path?: string;
  statusCode?: number;
  durationMs?: number;
  actor?: string;
  meta?: Record<string, unknown>;
}

export interface LogsQueryResult {
  logs: SystemLogEntry[];
  total: number;
  counts: {
    all: number;
    info: number;
    warn: number;
    error: number;
  };
  storageBackend: 'postgres' | 'disk';
}

export interface SystemMetricsSnapshot {
  timestamp: string;
  hostname: string;
  nodeVersion: string;
  platform: string;
  pid: number;
  uptimeSeconds: number;
  cpu: {
    cores: number;
    model: string;
    processPercent: number;
    loadAvg1m: number;
    loadAvg5m: number;
    loadAvg15m: number;
  };
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    externalBytes: number;
    osTotalBytes: number;
    osFreeBytes: number;
    osUsedPercent: number;
  };
  eventLoop: {
    meanMs: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
  };
  http: {
    requestsPerMinute: number;
    requestsLast1m: number;
    requestsLast5m: number;
    avgLatencyMs5m: number;
    p95LatencyMs5m: number;
    errorRatePercent5m: number;
    errorsLast5m: number;
    totalRequestsAllTime: number;
  };
  storage: {
    mode: 'postgres-pgrouting' | 'disk-csr';
    postgresUp: boolean;
    postgresPingMs: number | null;
    poolTotal: number;
    poolIdle: number;
    poolWaiting: number;
    postgisVersion: string | null;
    pgroutingVersion: string | null;
  };
  valhalla?: ValhallaStatus;
  pmtiles?: {
    activeFile: string | null;
    basemapMode: 'pmtiles' | 'osm-raster';
    totalFiles: number;
  };
  customLayersCount?: number;
  cache: CacheStatsSnapshot;
  dataset: {
    activeId: string | null;
    activeName: string | null;
    routableNodes: number;
    routableEdges: number;
    poiCount: number;
    ferryEdges: number;
    loadedCount: number;
    compilePhase: CompilePhase;
    compileProgressPercent: number;
  };
  logs: {
    all: number;
    info: number;
    warn: number;
    error: number;
  };
}

export interface ValhallaStatus {
  configured: boolean;
  url: string | null;
  reachable: boolean;
  activeEngine: 'valhalla' | 'disk-csr';
  version: string | null;
  tilesetLastModified: number | null;
  latencyMs: number | null;
  message: string;
}

export interface PmtilesFileInfo {
  filename: string;
  sizeBytes: number;
  minZoom: number;
  maxZoom: number;
  bounds: [number, number, number, number];
  center: [number, number, number];
  tileType: string;
  vectorLayerIds: string[];
  schemaHint: 'openmaptiles' | 'protomaps' | 'generic' | 'raster';
  isActive: boolean;
  url: string;
  error?: string;
}

export interface PmtilesStatus {
  configuredFile: string | null;
  activeFile: string | null;
  activeMode: 'pmtiles' | 'osm-raster';
  directory: string;
  fallbackUrl: string;
  files: PmtilesFileInfo[];
}

export interface LegacyRoutingTableInfo {
  tableName: string;
  exists: boolean;
  sizeBytes: number;
  estimatedRows: number;
}

export interface LegacyRoutingTablesStatus {
  postgresAvailable: boolean;
  tables: LegacyRoutingTableInfo[];
  totalSizeBytes: number;
  datasetsRowCount: number;
}

export type CustomLayerImportFormat = 'geojson' | 'shapefile-zip' | 'csv' | 'gpx' | 'kml';

export interface CustomLayerRecord {
  id: string;
  name: string;
  description?: string;
  sourceFormat: CustomLayerImportFormat;
  sourceFilename?: string;
  geometryType: string;
  featureCount: number;
  color: string;
  opacity: number;
  lineWidth: number;
  pointRadius: number;
  visible: boolean;
  bbox: [number, number, number, number] | null;
  propertyKeys: string[];
  storageBackend?: 'postgis' | 'disk';
  createdAt: string;
  updatedAt: string;
}

export interface CustomLayerPreviewResult {
  format: CustomLayerImportFormat;
  sourceFilename: string;
  suggestedName: string;
  geometryType: string;
  validCount: number;
  skippedCount: number;
  skipReasons: string[];
  bbox: [number, number, number, number] | null;
  propertyKeys: string[];
  csvColumns?: string[];
  detectedLatColumn?: string | null;
  detectedLonColumn?: string | null;
  detectedNameColumn?: string | null;
  sampleFeatures: Record<string, unknown>[];
  previewGeoJson: {
    type: 'FeatureCollection';
    features: Record<string, unknown>[];
  };
}
