export type OrsProfile =
  | 'driving-car'
  | 'driving-hgv'
  | 'cycling-regular'
  | 'foot-walking';

export const SUPPORTED_PROFILES: OrsProfile[] = [
  'driving-car',
  'driving-hgv',
  'cycling-regular',
  'foot-walking',
];

export interface BoundingBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface OsmDatasetMetadata {
  id: string;
  name: string;
  filename: string;
  fileSizeBytes: number;
  indexSizeBytes: number;
  source: string;
  isBuiltIn: boolean;
  isActive: boolean;
  loadedAt: string;
  bbox: BoundingBox;
  center: [number, number]; // [lon, lat]
  samplePoints?: [number, number][];
  stats: {
    totalNodes: number;
    routableNodes: number;
    routableEdges: number;
    waysCount: number;
    ferryEdges: number;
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

export interface GraphNode {
  index: number;
  lon: number;
  lat: number;
}

export interface GraphEdge {
  from: number;
  to: number;
  distanceMeters: number;
  nameId: number;
  name: string;
  osmWayId?: number;
  highway: string;
  maxSpeedKmh: number;
  toll: boolean;
  ferry: boolean;
  motorway: boolean;
  roundabout: boolean;
  allowCar: boolean;
  allowHgv: boolean;
  allowBike: boolean;
  allowFoot: boolean;
}

export interface SpatialLocationRecord {
  id: string;
  osmId: number;
  osmType: 'node' | 'way';
  name: string;
  label: string;
  lon: number;
  lat: number;
  layer: string;
  street?: string;
  housenumber?: string;
  district?: string;
  city?: string;
  country?: string;
  categoryGroup: string;
  categoryId: number;
  categoryName: string;
  tags: Record<string, string>;
  customSource?: 'osm' | 'custom' | 'override';
  customId?: string;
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

export interface OsmStreetCandidate {
  osmWayId: number | null;
  name: string;
  highway: string;
  lon: number;
  lat: number;
}

export type ApiKeyScope = 'spatial:read' | 'spatial:write';

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scope: ApiKeyScope;
  requestCount: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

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

export interface EndpointRequestStat {
  endpointKey: string;
  method: string;
  category: ApiStatCategory;
  totalCount: number;
  status2xx: number;
  status3xx: number;
  status4xx: number;
  status5xx: number;
  publicCount: number;
  apiKeyCount: number;
  adminCount: number;
  totalDurationMs: number;
  maxDurationMs: number;
  lastStatus: number;
  lastRequestAt: string;
}

export interface DailyRequestStat {
  statDate: string;
  category: ApiStatCategory;
  totalCount: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  totalDurationMs: number;
}

export interface StatusCodeStat {
  statusCode: number;
  totalCount: number;
  lastSeenAt: string;
}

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
  statusCodes: StatusCodeStat[];
}

export interface ApiRequestStatsAdminDetail extends ApiRequestStatsSummary {
  authBreakdown: {
    public: number;
    apiKey: number;
    admin: number;
  };
  apiKeys: ApiKeyPublicRecord[];
}

export interface RoutingGraphStore {
  metadata: OsmDatasetMetadata;
  nodeCount: number;
  edgeCount: number;
  getNode(index: number): Promise<GraphNode>;
  getEdges(index: number): Promise<GraphEdge[]>;
  snapToNearestNode(
    lon: number,
    lat: number,
    profile: OrsProfile,
    maxDistanceMeters?: number,
  ): Promise<{ nodeIndex: number; distanceMeters: number } | null>;
  getOverlay(): OverlayGraphData | null;
  findShortestPathNative?(
    startIdx: number,
    endIdx: number,
    profile: OrsProfile,
    preference: 'fastest' | 'shortest' | 'recommended',
    avoidFeatures: string[],
  ): Promise<GraphEdge[] | null>;
  computeMatrixNative?(
    profile: OrsProfile,
    snappedNodeIndices: number[],
    sourcePositions: number[],
    destPositions: number[],
  ): Promise<{ durations: (number | null)[][]; distances: (number | null)[][] } | null>;
  computeIsochroneSamplesNative?(
    startIdx: number,
    profile: OrsProfile,
    ranges: number[],
    rangeType: 'time' | 'distance',
    locationType: 'start' | 'destination',
  ): Promise<{
    center: [number, number];
    samplesByRange: Map<number, { lon: number; lat: number }[]>;
  } | null>;
  searchLocations(
    query: string,
    options?: {
      size?: number;
      focusLon?: number;
      focusLat?: number;
      layers?: string[];
    },
  ): Promise<{ record: SpatialLocationRecord; score: number }[]>;
  reverseLocations(
    lon: number,
    lat: number,
    options?: {
      size?: number;
      radiusKm?: number;
      layers?: string[];
    },
  ): Promise<{ record: SpatialLocationRecord; distM: number }[]>;
  getPois(filter?: {
    bbox?: [[number, number], [number, number]];
    categoryIds?: number[];
    categoryGroupIds?: number[];
    names?: string[];
  }): Promise<SpatialLocationRecord[]>;
  lookupRawOsmPois?(query: string, limit?: number): Promise<SpatialLocationRecord[]>;
  lookupRawOsmStreets?(query: string, limit?: number): Promise<OsmStreetCandidate[]>;
  getNetworkGeoJson(bbox?: BoundingBox, limitEdges?: number): Promise<{
    type: 'FeatureCollection';
    features: Record<string, unknown>[];
  }>;
  getSamplePoints(): Promise<[number, number][]>;
  close(): void;
}

export interface OverlayEdge {
  fromOverlay: number;
  toOverlay: number;
  distanceMeters: number;
  highway: string;
  maxSpeedKmh: number;
  toll: boolean;
  ferry: boolean;
  motorway: boolean;
  roundabout: boolean;
  allowCar: boolean;
  allowHgv: boolean;
  allowBike: boolean;
  allowFoot: boolean;
  name: string;
  // Underlying full-graph path node indices along this overlay edge (optional for long chords, or direct edge)
  fullFrom: number;
  fullTo: number;
}

export interface OverlayGraphData {
  overlayToFull: Uint32Array;
  findOverlayIndex(fullNodeId: number): number;
  getOverlayEdges(ovIdx: number): OverlayEdge[];
}

export interface DirectionsRequest {
  coordinates: [number, number][];
  preference?: 'fastest' | 'shortest' | 'recommended';
  units?: 'm' | 'km' | 'mi';
  language?: string;
  instructions?: boolean;
  geometry?: boolean;
  elevation?: boolean;
  options?: {
    avoid_features?: string[];
  };
}

export interface MatrixRequest {
  locations: [number, number][];
  sources?: number[] | 'all';
  destinations?: number[] | 'all';
  metrics?: ('duration' | 'distance')[];
  units?: 'm' | 'km' | 'mi';
}

export interface IsochronesRequest {
  locations: [number, number][];
  range: number[];
  range_type?: 'time' | 'distance';
  interval?: number;
  units?: 'm' | 'km' | 'mi';
  location_type?: 'start' | 'destination';
  attributes?: string[];
  smoothing?: number;
}

export interface OptimizationVehicle {
  id: number;
  profile?: OrsProfile;
  start?: [number, number];
  end?: [number, number];
  capacity?: number[];
  time_window?: [number, number];
  skills?: number[];
  max_tasks?: number;
}

export interface OptimizationJob {
  id: number;
  location: [number, number];
  service?: number;
  setup?: number;
  delivery?: number[];
  pickup?: number[];
  time_windows?: [number, number][];
  skills?: number[];
  priority?: number;
  description?: string;
}

export interface OptimizationRequest {
  jobs: OptimizationJob[];
  vehicles: OptimizationVehicle[];
  options?: {
    g?: boolean;
  };
}

export interface PoisRequest {
  request: 'pois' | 'stats' | 'list';
  geometry?: {
    bbox?: [[number, number], [number, number]];
    geojson?: {
      type: 'Point' | 'Polygon';
      coordinates: unknown;
    };
    buffer?: number;
  };
  filters?: {
    category_group_ids?: number[];
    category_ids?: number[];
    name?: string[];
  };
  limit?: number;
  sortby?: 'distance' | 'category';
}
