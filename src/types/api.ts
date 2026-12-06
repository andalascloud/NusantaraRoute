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

export type NavTab = 'console' | 'datasets' | 'spatial' | 'docs' | 'qgis';

export interface StorageStatus {
  storageMode: 'postgres-pgrouting' | 'disk-csr';
  postgresConfigured: boolean;
  postgisVersion: string | null;
  pgroutingVersion: string | null;
}

export interface AdminAuthStatus {
  configured: boolean;
  mode: 'env' | 'setup-claimed' | 'unconfigured';
  authenticated: boolean;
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
  | 'spatial_api'
  | 'datasets'
  | 'health'
  | 'admin'
  | 'stats';

export interface ApiRequestStatsSummary {
  storageBackend: 'postgres' | 'disk';
  daysFilter: number | null;
  lastUpdatedAt: string | null;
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
