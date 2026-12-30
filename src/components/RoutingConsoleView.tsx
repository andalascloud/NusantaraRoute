import {
  Clock,
  Crosshair,
  MapPin,
  Navigation,
  Play,
  Route,
  Search,
  Ship,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PROFILE_OPTIONS,
  type ApiExchangeLog,
  type ConsoleService,
  type CustomPoiCategory,
  type OrsProfile,
  type OsmDatasetMetadata,
  type SpatialSearchItem,
} from '../types/api';
import { ApiInspectorDrawer } from './ApiInspectorDrawer';
import {
  MapCanvas,
  type MapMarkerInput,
  type MapPolygonInput,
  type MapPolylineInput,
} from './MapCanvas';

interface RoutingConsoleViewProps {
  dataset: OsmDatasetMetadata | null;
  activeService: ConsoleService;
  onServiceChange: (service: ConsoleService) => void;
  categoriesRefreshKey?: number;
  customLayersVersion?: number;
  pmtilesRefreshKey?: number;
  authToken?: string | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SERVICE_TABS: { id: ConsoleService; label: string }[] = [
  { id: 'directions', label: 'Directions' },
  { id: 'matrix', label: 'Matrix' },
  { id: 'isochrones', label: 'Isochrones' },
  { id: 'optimization', label: 'VRP' },
  { id: 'geocode', label: 'Geocode & POI' },
];

const VEHICLE_COLORS = ['#2563eb', '#059669', '#d97706', '#dc2626', '#4f46e5'];
const ISO_COLORS = ['#93c5fd', '#3b82f6', '#1d4ed8'];

function formatDuration(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} dtk`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return s > 0 ? `${m} mnt ${s} dtk` : `${m} mnt`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h} jam ${remM} mnt`;
}

function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

export function RoutingConsoleView({
  dataset,
  activeService,
  onServiceChange,
  categoriesRefreshKey = 0,
  customLayersVersion = 0,
  pmtilesRefreshKey = 0,
  authToken = null,
}: RoutingConsoleViewProps) {
  const [profile, setProfile] = useState<OrsProfile>('driving-car');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exchange, setExchange] = useState<ApiExchangeLog | null>(null);

  const [syncedDatasetId, setSyncedDatasetId] = useState<string | null>(null);

  // 1. Directions State (default: Nusantara Lintas Pulau Sumatera–Jawa–Bali–Lombok)
  const [dirWaypoints, setDirWaypoints] = useState<[number, number][]>([
    [105.2582, -5.4241], // Bandar Lampung
    [116.1228, -8.5892], // Mataram Lombok (3 Feri)
  ]);
  const [dirPreference, setDirPreference] = useState<'fastest' | 'shortest' | 'recommended'>('fastest');
  const [avoidHighways, setAvoidHighways] = useState(false);
  const [avoidTollways, setAvoidTollways] = useState(false);
  const [dirResult, setDirResult] = useState<Record<string, unknown> | null>(null);

  // 2. Matrix State
  const [matrixPoints, setMatrixPoints] = useState<{ label: string; coord: [number, number] }[]>([
    { label: 'B. Lampung', coord: [105.2582, -5.4241] },
    { label: 'Jakarta', coord: [106.827153, -6.175392] },
    { label: 'Surabaya', coord: [112.7521, -7.2575] },
    { label: 'Denpasar', coord: [115.2126, -8.6705] },
  ]);
  const [matrixResult, setMatrixResult] = useState<Record<string, unknown> | null>(null);

  // 3. Isochrones State
  const [isoCenter, setIsoCenter] = useState<[number, number]>([106.827153, -6.175392]);
  const [isoRangeType, setIsoRangeType] = useState<'time' | 'distance'>('time');
  const [isoRangeInput, setIsoRangeInput] = useState('1800, 3600, 7200');
  const [isoLocationType, setIsoLocationType] = useState<'start' | 'destination'>('start');
  const [isoResult, setIsoResult] = useState<Record<string, unknown> | null>(null);

  // 4. Optimization (VRP) State
  const [vrpDepot, setVrpDepot] = useState<[number, number]>([106.827153, -6.175392]);
  const [vrpVehicleCount, setVrpVehicleCount] = useState(2);
  const [vrpCapacity, setVrpCapacity] = useState(8);
  const [vrpJobs, setVrpJobs] = useState<
    { id: number; description: string; location: [number, number]; delivery: number; service: number }[]
  >([
    { id: 1, description: 'Bandar Lampung', location: [105.2582, -5.4241], delivery: 2, service: 600 },
    { id: 2, description: 'Semarang', location: [110.4203, -6.9932], delivery: 2, service: 600 },
    { id: 3, description: 'Surabaya', location: [112.7412, -7.2654], delivery: 3, service: 600 },
    { id: 4, description: 'Denpasar Bali', location: [115.2215, -8.6632], delivery: 2, service: 600 },
    { id: 5, description: 'Mataram Lombok', location: [116.1228, -8.5892], delivery: 2, service: 600 },
  ]);
  const [vrpResult, setVrpResult] = useState<Record<string, unknown> | null>(null);

  // 5. Geocode & POI State
  const [geoMode, setGeoMode] = useState<'search' | 'reverse' | 'pois'>('search');
  const [geoQuery, setGeoQuery] = useState('Pelabuhan');
  const [reverseCoord, setReverseCoord] = useState<[number, number]>([106.827153, -6.175392]);
  const [poiCategoryId, setPoiCategoryId] = useState<number | 'all'>('all');
  const [poiBufferM, setPoiBufferM] = useState(5000);
  const [geoFeatures, setGeoFeatures] = useState<Record<string, unknown>[]>([]);
  const [poiCategories, setPoiCategories] = useState<CustomPoiCategory[]>([]);

  // 6. Integrated MapLibre Spatial Search State
  const [spatialQuery, setSpatialQuery] = useState('');
  const [spatialType, setSpatialType] = useState<'all' | 'poi' | 'street'>('all');
  const [spatialResults, setSpatialResults] = useState<SpatialSearchItem[]>([]);
  const [spatialLoading, setSpatialLoading] = useState(false);
  const [spatialOpen, setSpatialOpen] = useState(false);
  const [focusCenter, setFocusCenter] = useState<[number, number] | null>(null);
  const [selectedSpatialPin, setSelectedSpatialPin] = useState<SpatialSearchItem | null>(null);

  useEffect(() => {
    let active = true;
    const headers: HeadersInit = authToken ? { Authorization: `Bearer ${authToken}` } : {};
    fetch('/api/poi-categories', { headers })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.categories) return;
        const list = (data.categories as CustomPoiCategory[])
          .filter((c) => !c.isDeleted)
          .sort((a, b) => a.categoryId - b.categoryId);
        setPoiCategories(list);
      })
      .catch(() => {
        // fallback options used when offline
      });
    return () => {
      active = false;
    };
  }, [categoriesRefreshKey, dataset?.id, authToken]);

  const callApi = useCallback(
    async (method: 'GET' | 'POST', endpoint: string, body?: unknown) => {
      setLoading(true);
      setErrorMsg(null);
      const t0 = performance.now();
      try {
        const res = await fetch(endpoint, {
          method,
          headers:
            method === 'POST'
              ? { 'Content-Type': 'application/json', Accept: 'application/json, application/geo+json' }
              : { Accept: 'application/json, application/geo+json' },
          body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        });
        const data = await res.json();
        const durationMs = Math.round(performance.now() - t0);
        setExchange({
          method,
          endpoint,
          status: res.status,
          durationMs,
          requestBody: body,
          responseBody: data,
        });
        if (!res.ok) {
          throw new Error(data?.error?.message || `HTTP ${res.status}`);
        }
        return data;
      } catch (err) {
        setErrorMsg((err as Error).message);
        return null;
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Run functions per service
  const runDirections = useCallback(
    async (waypointsOverride?: [number, number][]) => {
      const coords = waypointsOverride ?? dirWaypoints;
      if (coords.length < 2) {
        setErrorMsg('Tambahkan minimal 2 titik koordinat untuk menghitung rute.');
        return;
      }
      const avoid: string[] = [];
      if (avoidHighways) avoid.push('highways');
      if (avoidTollways) avoid.push('tollways');

      const payload: Record<string, unknown> = {
        coordinates: coords,
        preference: dirPreference,
        instructions: true,
        geometry: true,
        language: 'id',
      };
      if (avoid.length > 0) {
        payload.options = { avoid_features: avoid };
      }

      const data = await callApi('POST', `/v2/directions/${profile}/geojson`, payload);
      if (data) setDirResult(data);
    },
    [avoidHighways, avoidTollways, callApi, dirPreference, dirWaypoints, profile],
  );

  const runMatrix = useCallback(async () => {
    if (matrixPoints.length < 2) {
      setErrorMsg('Tambahkan minimal 2 titik untuk menghitung matriks.');
      return;
    }
    const payload = {
      locations: matrixPoints.map((p) => p.coord),
      metrics: ['duration', 'distance'],
      units: 'm',
    };
    const data = await callApi('POST', `/v2/matrix/${profile}`, payload);
    if (data) setMatrixResult(data);
  }, [callApi, matrixPoints, profile]);

  const runIsochrones = useCallback(
    async (centerOverride?: [number, number]) => {
      const center = centerOverride ?? isoCenter;
      const parsedRanges = isoRangeInput
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (parsedRanges.length === 0) {
        setErrorMsg('Masukkan minimal satu nilai rentang angka positif (mis. 180, 360, 540).');
        return;
      }
      const payload = {
        locations: [center],
        range: parsedRanges,
        range_type: isoRangeType,
        location_type: isoLocationType,
        attributes: ['total_pop'],
      };
      const data = await callApi('POST', `/v2/isochrones/${profile}`, payload);
      if (data) setIsoResult(data);
    },
    [callApi, isoCenter, isoLocationType, isoRangeInput, isoRangeType, profile],
  );

  const isWideDataset = Boolean(
    dataset &&
      (dataset.bbox.maxLon - dataset.bbox.minLon > 0.5 ||
        dataset.bbox.maxLat - dataset.bbox.minLat > 0.5),
  );

  const runOptimization = useCallback(async () => {
    if (vrpJobs.length === 0) {
      setErrorMsg('Tambahkan minimal 1 titik pengiriman (Job).');
      return;
    }
    const maxShiftSeconds = isWideDataset ? 604800 : 7200;
    const vehicles = Array.from({ length: vrpVehicleCount }, (_, i) => ({
      id: i + 1,
      profile,
      start: vrpDepot,
      end: vrpDepot,
      capacity: [vrpCapacity],
      time_window: [0, maxShiftSeconds],
    }));
    const payload = {
      vehicles,
      jobs: vrpJobs.map((j) => ({
        id: j.id,
        description: j.description,
        location: j.location,
        delivery: [j.delivery],
        service: j.service,
      })),
      options: { g: true },
    };
    const data = await callApi('POST', '/optimization', payload);
    if (data) setVrpResult(data);
  }, [callApi, isWideDataset, profile, vrpCapacity, vrpDepot, vrpJobs, vrpVehicleCount]);

  const runGeocode = useCallback(
    async (modeOverride?: 'search' | 'reverse' | 'pois', coordOverride?: [number, number]) => {
      const m = modeOverride ?? geoMode;
      if (m === 'search') {
        const q = geoQuery.trim();
        if (!q) {
          setErrorMsg('Masukkan kata kunci pencarian lokasi.');
          return;
        }
        const data = await callApi(
          'GET',
          `/geocode/search?text=${encodeURIComponent(q)}&size=12`,
        );
        if (data?.features) setGeoFeatures(data.features);
      } else if (m === 'reverse') {
        const pt = coordOverride ?? reverseCoord;
        const data = await callApi(
          'GET',
          `/geocode/reverse?point.lon=${pt[0]}&point.lat=${pt[1]}&size=8&boundary.circle.radius=3`,
        );
        if (data?.features) setGeoFeatures(data.features);
      } else {
        const pt = coordOverride ?? reverseCoord;
        const payload: Record<string, unknown> = {
          request: 'pois',
          geometry: {
            geojson: { type: 'Point', coordinates: pt },
            buffer: poiBufferM,
          },
          limit: 30,
        };
        if (poiCategoryId !== 'all') {
          payload.filters = { category_ids: [poiCategoryId] };
        }
        const data = await callApi('POST', '/pois', payload);
        if (data?.features) setGeoFeatures(data.features);
      }
    },
    [callApi, geoMode, geoQuery, poiBufferM, poiCategoryId, reverseCoord],
  );

  // Synchronize preset coordinates cleanly when switching between Inter-Island, Jakarta Pusat, or Custom PBF
  useEffect(() => {
    if (!dataset) return;
    if (syncedDatasetId === dataset.id) return;

    if (dataset.id === 'nusantara-lintas-pulau-sample') {
      setDirWaypoints([
        [105.2582, -5.4241],
        [116.1228, -8.5892],
      ]);
      setMatrixPoints([
        { label: 'B. Lampung', coord: [105.2582, -5.4241] },
        { label: 'Jakarta', coord: [106.827153, -6.175392] },
        { label: 'Surabaya', coord: [112.7521, -7.2575] },
        { label: 'Denpasar', coord: [115.2126, -8.6705] },
      ]);
      setIsoCenter([106.827153, -6.175392]);
      setIsoRangeType('time');
      setIsoRangeInput('1800, 3600, 7200');
      setVrpDepot([106.827153, -6.175392]);
      setVrpJobs([
        { id: 1, description: 'Bandar Lampung', location: [105.2582, -5.4241], delivery: 2, service: 600 },
        { id: 2, description: 'Semarang', location: [110.4203, -6.9932], delivery: 2, service: 600 },
        { id: 3, description: 'Surabaya', location: [112.7412, -7.2654], delivery: 3, service: 600 },
        { id: 4, description: 'Denpasar Bali', location: [115.2215, -8.6632], delivery: 2, service: 600 },
        { id: 5, description: 'Mataram Lombok', location: [116.1228, -8.5892], delivery: 2, service: 600 },
      ]);
      setGeoQuery('Pelabuhan');
      setReverseCoord([106.827153, -6.175392]);
    } else if (dataset.id === 'jakarta-pusat-sample') {
      setDirWaypoints([
        [106.827153, -6.175392],
        [106.823052, -6.194957],
        [106.823472, -6.202389],
      ]);
      setMatrixPoints([
        { label: 'Monas', coord: [106.827153, -6.175392] },
        { label: 'St. Gambir', coord: [106.830594, -6.176656] },
        { label: 'Bundaran HI', coord: [106.823052, -6.194957] },
        { label: 'RSCM Salemba', coord: [106.84688, -6.19724] },
      ]);
      setIsoCenter([106.823472, -6.202389]);
      setIsoRangeType('time');
      setIsoRangeInput('180, 360, 540');
      setVrpDepot([106.827153, -6.175392]);
      setVrpJobs([
        { id: 1, description: 'Stasiun Gambir', location: [106.830594, -6.176656], delivery: 2, service: 120 },
        { id: 2, description: 'Sarinah Thamrin', location: [106.82368, -6.18745], delivery: 2, service: 120 },
        { id: 3, description: 'Grand Indonesia', location: [106.82112, -6.1952], delivery: 3, service: 180 },
        { id: 4, description: 'RSCM Salemba', location: [106.84688, -6.19724], delivery: 2, service: 180 },
        { id: 5, description: 'Stasiun Cikini', location: [106.84145, -6.19849], delivery: 2, service: 120 },
        { id: 6, description: 'Stasiun Tanah Abang', location: [106.810833, -6.185694], delivery: 3, service: 150 },
      ]);
      setGeoQuery('Stasiun');
      setReverseCoord([106.827153, -6.175392]);
    } else {
      const pts = dataset.samplePoints;
      const [cLon, cLat] = pts && pts.length > 0 ? pts[0] : dataset.center;
      const dLon = Math.min(0.05, Math.max(0.004, (dataset.bbox.maxLon - dataset.bbox.minLon) * 0.15));
      const dLat = Math.min(0.05, Math.max(0.004, (dataset.bbox.maxLat - dataset.bbox.minLat) * 0.15));
      const p1: [number, number] =
        pts && pts.length >= 2
          ? pts[0]
          : [Number((cLon - dLon).toFixed(6)), Number((cLat + dLat).toFixed(6))];
      const pMid: [number, number] =
        pts && pts.length >= 3 ? pts[1] : [cLon, cLat];
      const p2: [number, number] =
        pts && pts.length >= 2
          ? pts[pts.length - 1]
          : [Number((cLon + dLon).toFixed(6)), Number((cLat - dLat).toFixed(6))];
      setDirWaypoints([p1, p2]);
      setMatrixPoints([
        { label: 'Titik 1', coord: p1 },
        { label: 'Titik 2', coord: pMid },
        { label: 'Titik 3', coord: p2 },
      ]);
      setIsoCenter(p1);
      setIsoRangeType('time');
      setIsoRangeInput('300, 600, 900');
      setVrpDepot(pMid);
      setVrpJobs([
        { id: 1, description: 'Pengiriman A', location: p1, delivery: 2, service: 120 },
        { id: 2, description: 'Pengiriman B', location: p2, delivery: 2, service: 120 },
      ]);
      setGeoQuery('Jalan');
      setReverseCoord(p1);
    }

    setDirResult(null);
    setMatrixResult(null);
    setIsoResult(null);
    setVrpResult(null);
    setGeoFeatures([]);
    setSyncedDatasetId(dataset.id);
  }, [dataset, syncedDatasetId]);

  // Execute active service once synced with current dataset presets
  useEffect(() => {
    if (!dataset || syncedDatasetId !== dataset.id) return;
    if (activeService === 'directions' && !dirResult) {
      void runDirections();
    } else if (activeService === 'matrix' && !matrixResult) {
      void runMatrix();
    } else if (activeService === 'isochrones' && !isoResult) {
      void runIsochrones();
    } else if (activeService === 'optimization' && !vrpResult) {
      void runOptimization();
    } else if (activeService === 'geocode' && geoFeatures.length === 0) {
      void runGeocode();
    }
  }, [activeService, syncedDatasetId]);

  const handleMapClick = useCallback(
    (lon: number, lat: number) => {
      if (activeService === 'directions') {
        const next = [...dirWaypoints, [lon, lat] as [number, number]];
        setDirWaypoints(next);
        void runDirections(next);
      } else if (activeService === 'matrix') {
        setMatrixPoints((prev) => [
          ...prev,
          { label: `Titik ${prev.length + 1}`, coord: [lon, lat] },
        ]);
      } else if (activeService === 'isochrones') {
        setIsoCenter([lon, lat]);
        void runIsochrones([lon, lat]);
      } else if (activeService === 'optimization') {
        setVrpJobs((prev) => {
          const nextId = prev.reduce((max, j) => Math.max(max, j.id), 0) + 1;
          return [
            ...prev,
            {
              id: nextId,
              description: `Tujuan #${nextId}`,
              location: [lon, lat],
              delivery: 2,
              service: 120,
            },
          ];
        });
      } else if (activeService === 'geocode') {
        setReverseCoord([lon, lat]);
        const targetMode = geoMode === 'search' ? 'reverse' : geoMode;
        if (geoMode === 'search') setGeoMode('reverse');
        void runGeocode(targetMode, [lon, lat]);
      }
    },
    [activeService, dirWaypoints, geoMode, runDirections, runGeocode, runIsochrones],
  );

  const runSpatialSearch = useCallback(
    async (queryOverride?: string, typeOverride?: 'all' | 'poi' | 'street') => {
      const q = (queryOverride ?? spatialQuery).trim();
      const t = typeOverride ?? spatialType;
      if (!q) {
        setSpatialResults([]);
        setSpatialOpen(false);
        return;
      }
      setSpatialLoading(true);
      setSpatialOpen(true);
      try {
        const headers: HeadersInit = authToken ? { Authorization: `Bearer ${authToken}` } : {};
        const focusParams = dataset?.center
          ? `&focusLon=${dataset.center[0]}&focusLat=${dataset.center[1]}`
          : '';
        const res = await fetch(
          `/api/spatial/search?q=${encodeURIComponent(q)}&type=${t}&limit=15${focusParams}`,
          { headers },
        );
        if (res.ok) {
          const data = (await res.json()) as { items?: SpatialSearchItem[] };
          setSpatialResults(data.items ?? []);
        }
      } catch {
        setSpatialResults([]);
      } finally {
        setSpatialLoading(false);
      }
    },
    [authToken, dataset?.center, spatialQuery, spatialType],
  );

  const handleFocusSpatialItem = useCallback((item: SpatialSearchItem) => {
    setSelectedSpatialPin(item);
    setFocusCenter([item.lon, item.lat]);
    setSpatialOpen(false);
  }, []);

  const handleUseSpatialItemInService = useCallback(
    (item: SpatialSearchItem) => {
      setSelectedSpatialPin(item);
      setFocusCenter([item.lon, item.lat]);
      setSpatialOpen(false);
      handleMapClick(item.lon, item.lat);
    },
    [handleMapClick],
  );

  // Derive Map Markers, Polylines, Polygons from active service
  const { markers, polylines, polygons } = useMemo(() => {
    const mk: MapMarkerInput[] = [];
    const pl: MapPolylineInput[] = [];
    const pg: MapPolygonInput[] = [];

    if (activeService === 'directions') {
      dirWaypoints.forEach((pt, idx) => {
        mk.push({
          id: `wp-${idx}`,
          lon: pt[0],
          lat: pt[1],
          label: String(idx + 1),
          title: idx === 0 ? 'Titik Asal' : idx === dirWaypoints.length - 1 ? 'Tujuan Akhir' : `Singgah ${idx}`,
          color: idx === 0 ? '#16a34a' : idx === dirWaypoints.length - 1 ? '#dc2626' : '#2563eb',
        });
      });
      const feat = (dirResult?.features as Record<string, unknown>[] | undefined)?.[0];
      const geom = feat?.geometry as { coordinates?: [number, number][] } | undefined;
      const props = feat?.properties as { ferry_segments?: [number, number][] } | undefined;
      if (geom?.coordinates && geom.coordinates.length >= 2) {
        const coords = geom.coordinates;
        const ferryRanges = [...(props?.ferry_segments ?? [])].sort((a, b) => a[0] - b[0]);

        if (ferryRanges.length === 0) {
          pl.push({
            id: 'dir-route',
            coordinates: coords,
            color: '#2563eb',
            weight: 5,
          });
        } else {
          let cursor = 0;
          let segCounter = 0;
          for (const [fStart, fEnd] of ferryRanges) {
            if (fStart > cursor) {
              const roadSlice = coords.slice(cursor, fStart + 1);
              if (roadSlice.length >= 2) {
                pl.push({
                  id: `dir-road-${segCounter++}`,
                  coordinates: roadSlice,
                  color: '#2563eb',
                  weight: 5,
                });
              }
            }
            const ferrySlice = coords.slice(fStart, fEnd + 1);
            if (ferrySlice.length >= 2) {
              pl.push({
                id: `dir-ferry-${segCounter++}`,
                coordinates: ferrySlice,
                color: '#0891b2',
                weight: 5,
                dashArray: '7 7',
                popupText: 'Penyeberangan Feri Lintas Pulau',
              });
            }
            cursor = Math.max(cursor, fEnd);
          }
          if (cursor < coords.length - 1) {
            const tailSlice = coords.slice(cursor);
            if (tailSlice.length >= 2) {
              pl.push({
                id: `dir-road-${segCounter++}`,
                coordinates: tailSlice,
                color: '#2563eb',
                weight: 5,
              });
            }
          }
        }
      }
    } else if (activeService === 'matrix') {
      matrixPoints.forEach((pt, idx) => {
        mk.push({
          id: `mat-${idx}`,
          lon: pt.coord[0],
          lat: pt.coord[1],
          label: String.fromCharCode(65 + (idx % 26)),
          title: pt.label,
          color: '#0f172a',
        });
      });
    } else if (activeService === 'isochrones') {
      mk.push({
        id: 'iso-center',
        lon: isoCenter[0],
        lat: isoCenter[1],
        label: 'P',
        title: 'Titik Pusat Isokron',
        color: '#1d4ed8',
      });
      const feats = (isoResult?.features as Record<string, unknown>[] | undefined) ?? [];
      feats.forEach((f, idx) => {
        const props = f.properties as { value?: number; area?: number };
        const geom = f.geometry as { coordinates?: [number, number][][] };
        if (geom?.coordinates) {
          const valLabel =
            isoRangeType === 'time'
              ? `${Math.round((props.value ?? 0) / 60)} menit (${props.value} dtk)`
              : `${props.value} meter`;
          pg.push({
            id: `iso-${idx}`,
            coordinates: geom.coordinates,
            color: ISO_COLORS[idx % ISO_COLORS.length],
            fillOpacity: 0.2 + idx * 0.08,
            popupText: `Jangkauan ${valLabel} · Luas ${((props.area ?? 0) / 1_000_000).toFixed(2)} km²`,
          });
        }
      });
    } else if (activeService === 'optimization') {
      mk.push({
        id: 'vrp-depot',
        lon: vrpDepot[0],
        lat: vrpDepot[1],
        label: 'D',
        title: 'Depot Armada',
        color: '#0f172a',
        shape: 'square',
      });
      vrpJobs.forEach((j, idx) => {
        mk.push({
          id: `job-${j.id}`,
          lon: j.location[0],
          lat: j.location[1],
          label: String(idx + 1),
          title: `${j.description} (Muatan: ${j.delivery})`,
          color: '#475569',
        });
      });
      const routes = (vrpResult?.routes as Record<string, unknown>[] | undefined) ?? [];
      routes.forEach((r, rIdx) => {
        const color = VEHICLE_COLORS[rIdx % VEHICLE_COLORS.length];
        const coords = r.geojson_coordinates as [number, number][] | undefined;
        if (coords && coords.length >= 2) {
          pl.push({
            id: `vrp-route-${r.vehicle}`,
            coordinates: coords,
            color,
            weight: 4,
            popupText: `Armada #${r.vehicle} · ${formatDistance(Number(r.distance ?? 0))} · ${formatDuration(Number(r.duration ?? 0))}`,
          });
        }
        const steps = (r.steps as { type: string; id?: number; location: [number, number] }[]) ?? [];
        steps.forEach((s) => {
          if (s.type === 'job' && s.id !== undefined) {
            const target = mk.find((m) => m.id === `job-${s.id}`);
            if (target) target.color = color;
          }
        });
      });
    } else if (activeService === 'geocode') {
      if (geoMode !== 'search') {
        mk.push({
          id: 'geo-anchor',
          lon: reverseCoord[0],
          lat: reverseCoord[1],
          label: 'T',
          title: 'Titik Kueri',
          color: '#0f172a',
          shape: 'square',
        });
      }
      geoFeatures.forEach((f, idx) => {
        const geom = f.geometry as { coordinates?: [number, number] };
        const props = f.properties as Record<string, unknown>;
        if (!geom?.coordinates) return;
        const name = String(
          props.name ?? (props.osm_tags as Record<string, string> | undefined)?.name ?? 'Lokasi OSM',
        );
        const subtitle = String(
          props.label ?? props.category ?? (props.osm_tags as Record<string, string> | undefined)?.['addr:street'] ?? '',
        );
        mk.push({
          id: `geo-${idx}`,
          lon: geom.coordinates[0],
          lat: geom.coordinates[1],
          label: String(idx + 1),
          title: name,
          color: props.custom_source ? '#059669' : '#2563eb',
          popupHtml: `<div style="font-size:12px"><strong>${escapeHtml(name)}</strong><br/><span style="color:#475569">${escapeHtml(subtitle)}</span></div>`,
        });
      });
    }

    if (selectedSpatialPin) {
      mk.push({
        id: `spatial-pin-${selectedSpatialPin.id}`,
        lon: selectedSpatialPin.lon,
        lat: selectedSpatialPin.lat,
        label: '★',
        title: selectedSpatialPin.name,
        color: '#059669',
        shape: 'square',
        popupHtml: `<div style="font-size:12px"><strong>${escapeHtml(selectedSpatialPin.name)}</strong><br/><span style="color:#475569">${escapeHtml(selectedSpatialPin.category)} · ${escapeHtml(selectedSpatialPin.label)}</span></div>`,
      });
    }

    return { markers: mk, polylines: pl, polygons: pg };
  }, [
    activeService,
    dirResult,
    dirWaypoints,
    geoFeatures,
    geoMode,
    isoCenter,
    isoRangeType,
    isoResult,
    matrixPoints,
    reverseCoord,
    selectedSpatialPin,
    vrpDepot,
    vrpJobs,
    vrpResult,
  ]);

  const dirFeature = (dirResult?.features as Record<string, unknown>[] | undefined)?.[0];
  const dirProps = dirFeature?.properties as
    | {
        summary?: { distance: number; duration: number };
        has_ferry?: boolean;
        ferry_segments?: [number, number][];
        segments?: {
          distance: number;
          duration: number;
          steps: {
            distance: number;
            duration: number;
            instruction: string;
            name: string;
            ferry?: boolean;
          }[];
        }[];
      }
    | undefined;

  const matrixDurations = matrixResult?.durations as (number | null)[][] | undefined;
  const matrixDistances = matrixResult?.distances as (number | null)[][] | undefined;
  const isoFeatures = (isoResult?.features as Record<string, unknown>[] | undefined) ?? [];
  const vrpSummary = vrpResult?.summary as Record<string, number> | undefined;
  const vrpRoutes = (vrpResult?.routes as Record<string, unknown>[] | undefined) ?? [];

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 flex flex-col md:flex-row min-h-0">
        {/* Left Control & Results Sidebar */}
        <aside className="order-2 md:order-1 w-full md:w-[360px] lg:w-[420px] shrink-0 bg-white border-t md:border-t-0 md:border-r border-slate-200 flex flex-col min-h-0">
          {/* Service Segmented Control */}
          <div className="p-3 border-b border-slate-200 bg-slate-50">
            <div className="grid grid-cols-5 gap-1 p-1 bg-slate-200/70 rounded-md">
              {SERVICE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onServiceChange(tab.id)}
                  className={`py-1.5 px-1 text-xs font-medium rounded transition-colors truncate cursor-pointer ${
                    activeService === tab.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {dataset && (
              <div className="mt-2.5 px-1 flex items-center gap-1.5 text-xs text-slate-500 truncate">
                <span className="font-medium text-slate-700 truncate">{dataset.name}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums shrink-0">
                  {dataset.stats.routableNodes} node
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums shrink-0">
                  {dataset.stats.routableEdges} edge
                </span>
              </div>
            )}
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-5">
            {/* Profile Selector (applicable to routing services) */}
            {activeService !== 'geocode' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Profil Transportasi
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {PROFILE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setProfile(opt.id)}
                      className={`px-3 py-2 text-left rounded-md border transition-colors cursor-pointer ${
                        profile === opt.id
                          ? 'border-blue-600 bg-blue-50/70 text-blue-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-semibold truncate">{opt.label}</div>
                      <div className="text-[11px] font-mono text-slate-500 truncate">{opt.id}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
                {errorMsg}
              </div>
            )}

            {/* DIRECTIONS CONTROLS & RESULTS */}
            {activeService === 'directions' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">
                    Titik Rute ({dirWaypoints.length})
                  </span>
                  {dataset?.id === 'nusantara-lintas-pulau-sample' && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          const pts: [number, number][] = [
                            [105.2582, -5.4241],
                            [116.1228, -8.5892],
                          ];
                          setDirWaypoints(pts);
                          void runDirections(pts);
                        }}
                        className="text-blue-600 hover:underline cursor-pointer"
                      >
                        Lampung–Mataram (3 Feri)
                      </button>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          const pts: [number, number][] = [
                            [105.2582, -5.4241],
                            [106.827153, -6.175392],
                          ];
                          setDirWaypoints(pts);
                          void runDirections(pts);
                        }}
                        className="text-blue-600 hover:underline cursor-pointer"
                      >
                        Selat Sunda
                      </button>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          const pts: [number, number][] = [
                            [106.827153, -6.175392],
                            [115.2215, -8.6632],
                          ];
                          setDirWaypoints(pts);
                          void runDirections(pts);
                        }}
                        className="text-blue-600 hover:underline cursor-pointer"
                      >
                        Jakarta–Bali
                      </button>
                    </div>
                  )}
                  {dataset?.id === 'jakarta-pusat-sample' && (
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          const pts: [number, number][] = [
                            [106.827153, -6.175392],
                            [106.823052, -6.194957],
                            [106.823472, -6.202389],
                          ];
                          setDirWaypoints(pts);
                          void runDirections(pts);
                        }}
                        className="text-blue-600 hover:underline cursor-pointer"
                      >
                        Preset Thamrin
                      </button>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          const pts: [number, number][] = [
                            [106.810833, -6.185694],
                            [106.84688, -6.19724],
                          ];
                          setDirWaypoints(pts);
                          void runDirections(pts);
                        }}
                        className="text-blue-600 hover:underline cursor-pointer"
                      >
                        Tanah Abang–RSCM
                      </button>
                    </div>
                  )}
                </div>

                <div className="border border-slate-200 rounded-md divide-y divide-slate-200">
                  {dirWaypoints.map((pt, idx) => (
                    <div key={`${idx}-${pt[0]}`} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-semibold text-slate-900 w-4">{idx + 1}.</span>
                        <span className="font-mono tabular-nums text-slate-700 truncate">
                          {pt[0].toFixed(5)}, {pt[1].toFixed(5)}
                        </span>
                      </div>
                      {dirWaypoints.length > 2 && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = dirWaypoints.filter((_, i) => i !== idx);
                            setDirWaypoints(next);
                          }}
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Preferensi Rute
                    </label>
                    <select
                      value={dirPreference}
                      onChange={(e) => setDirPreference(e.target.value as typeof dirPreference)}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                    >
                      <option value="fastest">Tercepat (fastest)</option>
                      <option value="shortest">Terpendek (shortest)</option>
                      <option value="recommended">Direkomendasikan</option>
                    </select>
                  </div>
                  <div className="flex flex-col justify-end gap-1.5 text-xs text-slate-700">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={avoidTollways}
                        onChange={(e) => setAvoidTollways(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      <span>Hindari Jalan Tol</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={avoidHighways}
                        onChange={(e) => setAvoidHighways(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      <span>Hindari Jalan Bebas Hambatan</span>
                    </label>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void runDirections()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  <span>{loading ? 'Menghitung Rute...' : 'Hitung Petunjuk Arah'}</span>
                </button>

                {dirProps?.summary && (
                  <div className="border border-slate-200 rounded-md overflow-hidden">
                    <div className="grid grid-cols-2 divide-x divide-slate-200 bg-slate-50 border-b border-slate-200">
                      <div className="p-3">
                        <div className="text-[11px] text-slate-500">Total Jarak</div>
                        <div className="text-base font-semibold font-mono tabular-nums text-slate-900">
                          {formatDistance(dirProps.summary.distance)}
                        </div>
                      </div>
                      <div className="p-3">
                        <div className="text-[11px] text-slate-500">Estimasi Durasi</div>
                        <div className="text-base font-semibold font-mono tabular-nums text-slate-900">
                          {formatDuration(dirProps.summary.duration)}
                        </div>
                      </div>
                    </div>

                    {dirProps.has_ferry && (
                      <div className="px-3 py-2 bg-cyan-50/70 border-b border-slate-200 flex items-center gap-2 text-xs text-cyan-900">
                        <Ship className="w-3.5 h-3.5 text-cyan-700 shrink-0" />
                        <span>
                          Rute mencakup {dirProps.ferry_segments?.length ?? 1} penyeberangan feri lintas pulau
                        </span>
                      </div>
                    )}

                    <div className="divide-y divide-slate-200 max-h-72 overflow-y-auto">
                      {dirProps.segments?.flatMap((seg, sIdx) =>
                        seg.steps.map((st, stIdx) => (
                          <div
                            key={`${sIdx}-${stIdx}`}
                            className={`px-3 py-2.5 flex items-start justify-between gap-3 text-xs ${
                              st.ferry ? 'bg-cyan-50/40' : ''
                            }`}
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              {st.ferry && (
                                <Ship className="w-3.5 h-3.5 text-cyan-700 shrink-0 mt-0.5" />
                              )}
                              <span
                                className={
                                  st.ferry ? 'text-cyan-900 font-medium' : 'text-slate-800'
                                }
                              >
                                {st.instruction}
                              </span>
                            </div>
                            <div className="font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                              {st.distance > 0 ? formatDistance(st.distance) : '—'}
                            </div>
                          </div>
                        )),
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* MATRIX CONTROLS & RESULTS */}
            {activeService === 'matrix' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">
                    Daftar Lokasi ({matrixPoints.length})
                  </span>
                  {dataset?.isBuiltIn && (
                    <button
                      type="button"
                      onClick={() =>
                        setMatrixPoints(
                          dataset.id === 'nusantara-lintas-pulau-sample'
                            ? [
                                { label: 'B. Lampung', coord: [105.2582, -5.4241] },
                                { label: 'Jakarta', coord: [106.827153, -6.175392] },
                                { label: 'Surabaya', coord: [112.7521, -7.2575] },
                                { label: 'Denpasar', coord: [115.2126, -8.6705] },
                              ]
                            : [
                                { label: 'Monas', coord: [106.827153, -6.175392] },
                                { label: 'St. Gambir', coord: [106.830594, -6.176656] },
                                { label: 'Bundaran HI', coord: [106.823052, -6.194957] },
                                { label: 'RSCM Salemba', coord: [106.84688, -6.19724] },
                              ],
                        )
                      }
                      className="text-xs text-blue-600 hover:underline cursor-pointer"
                    >
                      {dataset.id === 'nusantara-lintas-pulau-sample'
                        ? 'Reset 4 Pulau'
                        : 'Reset Preset 4 Hub'}
                    </button>
                  )}
                </div>

                <div className="border border-slate-200 rounded-md divide-y divide-slate-200 max-h-40 overflow-y-auto">
                  {matrixPoints.map((pt, idx) => (
                    <div key={`${pt.label}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-semibold text-slate-900">
                          {String.fromCharCode(65 + (idx % 26))}
                        </span>
                        <span className="font-medium text-slate-800 truncate">{pt.label}</span>
                        <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                          ({pt.coord[0].toFixed(3)}, {pt.coord[1].toFixed(3)})
                        </span>
                      </div>
                      {matrixPoints.length > 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setMatrixPoints((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void runMatrix()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer"
                >
                  <Route className="w-3.5 h-3.5" />
                  <span>{loading ? 'Menghitung Matriks...' : 'Hitung Matriks Jarak & Waktu'}</span>
                </button>

                {matrixDurations && (
                  <div className="border border-slate-200 rounded-md overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <th className="py-2 px-2.5">Asal \ Tujuan</th>
                          {matrixDurations[0]?.map((_, cIdx) => (
                            <th key={cIdx} className="py-2 px-2.5 text-right">
                              {String.fromCharCode(65 + (cIdx % 26))}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {matrixDurations.map((row, rIdx) => (
                          <tr key={rIdx}>
                            <td className="py-2 px-2.5 font-semibold text-slate-900 bg-slate-50">
                              {String.fromCharCode(65 + (rIdx % 26))}
                            </td>
                            {row.map((dur, cIdx) => {
                              const dist = matrixDistances?.[rIdx]?.[cIdx];
                              return (
                                <td key={cIdx} className="py-2 px-2.5 text-right">
                                  <div className="text-slate-900 font-medium">
                                    {dur !== null ? formatDuration(dur) : '—'}
                                  </div>
                                  {dist !== null && dist !== undefined && (
                                    <div className="text-[10px] text-slate-500">
                                      {formatDistance(dist)}
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* ISOCHRONES CONTROLS & RESULTS */}
            {activeService === 'isochrones' && (
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-700">
                      Koordinat Pusat [lon, lat]
                    </label>
                    {dataset?.isBuiltIn && (
                      <div className="flex items-center gap-2 text-xs">
                        {dataset.id === 'nusantara-lintas-pulau-sample' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                const c: [number, number] = [106.827153, -6.175392];
                                setIsoCenter(c);
                                void runIsochrones(c);
                              }}
                              className="text-blue-600 hover:underline cursor-pointer"
                            >
                              Monas Jakarta
                            </button>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <button
                              type="button"
                              onClick={() => {
                                const c: [number, number] = [115.2126, -8.6705];
                                setIsoCenter(c);
                                void runIsochrones(c);
                              }}
                              className="text-blue-600 hover:underline cursor-pointer"
                            >
                              Denpasar
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                const c: [number, number] = [106.823472, -6.202389];
                                setIsoCenter(c);
                                void runIsochrones(c);
                              }}
                              className="text-blue-600 hover:underline cursor-pointer"
                            >
                              St. Sudirman
                            </button>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <button
                              type="button"
                              onClick={() => {
                                const c: [number, number] = [106.827153, -6.175392];
                                setIsoCenter(c);
                                void runIsochrones(c);
                              }}
                              className="text-blue-600 hover:underline cursor-pointer"
                            >
                              Monas
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="px-3 py-2 border border-slate-300 rounded-md bg-slate-50 font-mono text-xs tabular-nums text-slate-900">
                    {isoCenter[0].toFixed(6)}, {isoCenter[1].toFixed(6)}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Tipe Jangkauan
                    </label>
                    <select
                      value={isoRangeType}
                      onChange={(e) => {
                        const t = e.target.value as 'time' | 'distance';
                        setIsoRangeType(t);
                        setIsoRangeInput(t === 'time' ? '180, 360, 540' : '500, 1000, 1500');
                      }}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                    >
                      <option value="time">Waktu (detik)</option>
                      <option value="distance">Jarak (meter)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Arah Analisis
                    </label>
                    <select
                      value={isoLocationType}
                      onChange={(e) => setIsoLocationType(e.target.value as 'start' | 'destination')}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                    >
                      <option value="start">Dari Titik Pusat (Start)</option>
                      <option value="destination">Menuju Pusat (Destination)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Interval {isoRangeType === 'time' ? '(detik, dipisah koma)' : '(meter, dipisah koma)'}
                  </label>
                  <input
                    type="text"
                    value={isoRangeInput}
                    onChange={(e) => setIsoRangeInput(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900"
                  />
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void runIsochrones()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer"
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>{loading ? 'Memetakan Isokron...' : 'Hitung Poligon Isokron'}</span>
                </button>

                {isoFeatures.length > 0 && (
                  <div className="border border-slate-200 rounded-md overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-sans">
                          <th className="py-2 px-3">Batas</th>
                          <th className="py-2 px-3 text-right">Luas</th>
                          <th className="py-2 px-3 text-right">Reach</th>
                          <th className="py-2 px-3 text-right">Est. Populasi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {isoFeatures.map((f, idx) => {
                          const p = f.properties as {
                            value: number;
                            area: number;
                            reachfactor: number;
                            total_pop?: number;
                          };
                          return (
                            <tr key={idx}>
                              <td className="py-2 px-3 flex items-center gap-2">
                                <span
                                  className="w-2.5 h-2.5 rounded-sm shrink-0"
                                  style={{ backgroundColor: ISO_COLORS[idx % ISO_COLORS.length] }}
                                />
                                <span>
                                  {isoRangeType === 'time'
                                    ? `${Math.round(p.value / 60)} mnt`
                                    : `${p.value} m`}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right">
                                {(p.area / 1_000_000).toFixed(2)} km²
                              </td>
                              <td className="py-2 px-3 text-right">{p.reachfactor}</td>
                              <td className="py-2 px-3 text-right">
                                {p.total_pop?.toLocaleString('id-ID') ?? '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* OPTIMIZATION (VRP) CONTROLS & RESULTS */}
            {activeService === 'optimization' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Jumlah Armada
                    </label>
                    <select
                      value={vrpVehicleCount}
                      onChange={(e) => setVrpVehicleCount(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                    >
                      {[1, 2, 3, 4].map((n) => (
                        <option key={n} value={n}>
                          {n} Kendaraan
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Kapasitas / Armada
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={vrpCapacity}
                      onChange={(e) => setVrpCapacity(Math.max(1, Number(e.target.value)))}
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-medium text-slate-700">
                      Daftar Titik Pengiriman ({vrpJobs.length})
                    </span>
                    <span className="text-[11px] text-slate-500">Klik peta untuk tambah</span>
                  </div>
                  <div className="border border-slate-200 rounded-md divide-y divide-slate-200 max-h-44 overflow-y-auto">
                    {vrpJobs.map((j, idx) => (
                      <div key={j.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-slate-900 mr-1.5">
                            #{idx + 1}
                          </span>
                          <span className="font-medium text-slate-800">{j.description}</span>
                          <span className="ml-2 text-[11px] font-mono text-slate-500">
                            muatan {j.delivery}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setVrpJobs((prev) => prev.filter((item) => item.id !== j.id))
                          }
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void runOptimization()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer"
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>{loading ? 'Mengoptimalkan Armada...' : 'Hitung Optimasi Rute (VRP)'}</span>
                </button>

                {vrpSummary && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 border border-slate-200 rounded-md divide-x divide-slate-200 bg-slate-50">
                      <div className="p-2.5">
                        <div className="text-[11px] text-slate-500">Rute Aktif</div>
                        <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                          {vrpSummary.routes} armada
                        </div>
                      </div>
                      <div className="p-2.5">
                        <div className="text-[11px] text-slate-500">Total Jarak</div>
                        <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                          {formatDistance(vrpSummary.distance)}
                        </div>
                      </div>
                      <div className="p-2.5">
                        <div className="text-[11px] text-slate-500">Tidak Terjadwal</div>
                        <div
                          className={`text-sm font-semibold font-mono tabular-nums ${
                            vrpSummary.unassigned > 0 ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {vrpSummary.unassigned} titik
                        </div>
                      </div>
                    </div>

                    {vrpRoutes.map((r, rIdx) => {
                      const steps = (r.steps as {
                        type: string;
                        id?: number;
                        description?: string;
                        arrival: number;
                      }[]) ?? [];
                      return (
                        <div
                          key={String(r.vehicle)}
                          className="border border-slate-200 rounded-md overflow-hidden"
                        >
                          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                            <div className="flex items-center gap-2 font-semibold text-slate-900">
                              <span
                                className="w-2.5 h-2.5 rounded-sm shrink-0"
                                style={{
                                  backgroundColor: VEHICLE_COLORS[rIdx % VEHICLE_COLORS.length],
                                }}
                              />
                              <span>Armada #{String(r.vehicle)}</span>
                            </div>
                            <span className="font-mono tabular-nums text-slate-600">
                              {formatDistance(Number(r.distance ?? 0))} ·{' '}
                              {formatDuration(Number(r.duration ?? 0))}
                            </span>
                          </div>
                          <div className="divide-y divide-slate-200 text-xs">
                            {steps.map((s, sIdx) => (
                              <div key={sIdx} className="px-3 py-1.5 flex items-center justify-between">
                                <span className="text-slate-700">
                                  {s.type === 'start'
                                    ? 'Berangkat dari Depot'
                                    : s.type === 'end'
                                      ? 'Kembali ke Depot'
                                      : s.description || `Job #${s.id}`}
                                </span>
                                <span className="font-mono tabular-nums text-slate-500">
                                  T+{formatDuration(s.arrival)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* GEOCODE & POI CONTROLS & RESULTS */}
            {activeService === 'geocode' && (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-md">
                  {(
                    [
                      { id: 'search', label: 'Cari Alamat' },
                      { id: 'reverse', label: 'Reverse' },
                      { id: 'pois', label: 'Cari POI' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setGeoMode(m.id)}
                      className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                        geoMode === m.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {geoMode === 'search' && (
                  <div className="space-y-2.5">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={geoQuery}
                        onChange={(e) => setGeoQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void runGeocode('search');
                        }}
                        placeholder="Cari jalan, stasiun, rumah sakit..."
                        className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void runGeocode('search')}
                        className="px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <Search className="w-3.5 h-3.5" />
                        <span>Cari</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs text-slate-600">
                      {(dataset?.id === 'nusantara-lintas-pulau-sample'
                        ? ['Pelabuhan', 'Surabaya', 'Denpasar', 'Mataram']
                        : ['Stasiun', 'Rumah Sakit', 'Thamrin', 'Monas']
                      ).map((kw) => (
                        <button
                          key={kw}
                          type="button"
                          onClick={() => {
                            setGeoQuery(kw);
                            void callApi(
                              'GET',
                              `/geocode/search?text=${encodeURIComponent(kw)}&size=12`,
                            ).then((d) => {
                              if (d?.features) setGeoFeatures(d.features);
                            });
                          }}
                          className="text-blue-600 hover:underline cursor-pointer"
                        >
                          {kw}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {geoMode === 'reverse' && (
                  <div className="space-y-3">
                    <div className="px-3 py-2 border border-slate-300 rounded-md bg-slate-50 font-mono text-xs tabular-nums text-slate-900">
                      Titik: {reverseCoord[0].toFixed(6)}, {reverseCoord[1].toFixed(6)}
                    </div>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void runGeocode('reverse')}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      <span>Cari Lokasi Terdekat (Reverse Geocode)</span>
                    </button>
                  </div>
                )}

                {geoMode === 'pois' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Kategori POI
                        </label>
                        <select
                          value={poiCategoryId}
                          onChange={(e) =>
                            setPoiCategoryId(
                              e.target.value === 'all' ? 'all' : Number(e.target.value),
                            )
                          }
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                        >
                          <option value="all">Semua Kategori</option>
                          {poiCategories.length > 0 ? (
                            poiCategories.map((cat) => (
                              <option key={cat.categoryId} value={cat.categoryId}>
                                {cat.name} ({cat.categoryId})
                              </option>
                            ))
                          ) : (
                            <>
                              <option value={584}>Stasiun (584)</option>
                              <option value={206}>Rumah Sakit (206)</option>
                              <option value={280}>Taman Kota (280)</option>
                              <option value={596}>SPBU (596)</option>
                              <option value={446}>Pusat Perbelanjaan (446)</option>
                              <option value={410}>Tempat Ibadah (410)</option>
                            </>
                          )}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Radius Buffer
                        </label>
                        <select
                          value={poiBufferM}
                          onChange={(e) => setPoiBufferM(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                        >
                          <option value={1000}>1.000 meter</option>
                          <option value={2500}>2.500 meter</option>
                          <option value={5000}>5.000 meter</option>
                        </select>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void runGeocode('pois')}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Kueri POI di Radius Sekitar</span>
                    </button>
                  </div>
                )}

                {/* Geocode & POI Result List */}
                <div className="border border-slate-200 rounded-md divide-y divide-slate-200 max-h-72 overflow-y-auto">
                  {geoFeatures.length === 0 ? (
                    <div className="p-4 text-xs text-slate-500 text-center">
                      Belum ada hasil. Jalankan pencarian atau klik titik pada peta.
                    </div>
                  ) : (
                    geoFeatures.map((f, idx) => {
                      const props = f.properties as Record<string, unknown>;
                      const geom = f.geometry as { coordinates: [number, number] };
                      const osmTags = props.osm_tags as Record<string, string> | undefined;
                      const title = String(props.name ?? osmTags?.name ?? 'Titik OSM');
                      const subtitle = String(
                        props.label ?? osmTags?.['addr:street'] ?? props.layer ?? 'OpenStreetMap',
                      );
                      const customSource = props.custom_source as string | undefined;
                      return (
                        <div key={idx} className="px-3 py-2.5 text-xs space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-900">
                              {idx + 1}. {title}
                              {customSource === 'custom' && (
                                <span className="ml-1.5 text-[11px] font-normal text-emerald-700">
                                  · Kustom
                                </span>
                              )}
                              {customSource === 'override' && (
                                <span className="ml-1.5 text-[11px] font-normal text-blue-700">
                                  · Diedit
                                </span>
                              )}
                            </span>
                            {props.distance !== undefined && (
                              <span className="font-mono tabular-nums text-slate-500 shrink-0">
                                {geoMode === 'pois'
                                  ? `${props.distance} m`
                                  : `${Number(props.distance).toFixed(2)} km`}
                              </span>
                            )}
                          </div>
                          <div className="text-slate-500 truncate">{subtitle}</div>
                          <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                            [{geom.coordinates[0].toFixed(5)}, {geom.coordinates[1].toFixed(5)}]
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* Right Interactive Vector Map + Spatial Search + API Exchange Inspector */}
        <main className="order-1 md:order-2 flex-1 flex flex-col min-w-0 min-h-[420px] md:min-h-0">
          {/* Integrated Spatial Search Toolbar */}
          <div className="relative bg-white border-b border-slate-200 px-3 py-2 flex flex-wrap items-center gap-2 z-20 shrink-0">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={spatialQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSpatialQuery(val);
                  if (!val.trim()) {
                    setSpatialResults([]);
                    setSpatialOpen(false);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runSpatialSearch();
                  }
                }}
                placeholder="Cari POI, nama jalan, pelabuhan, atau stasiun di dataset..."
                className="w-full pl-8 pr-7 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              {spatialQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSpatialQuery('');
                    setSpatialResults([]);
                    setSpatialOpen(false);
                    setSelectedSpatialPin(null);
                  }}
                  aria-label="Bersihkan pencarian"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
              {(
                [
                  { id: 'all', label: 'Semua' },
                  { id: 'poi', label: 'POI' },
                  { id: 'street', label: 'Jalan' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setSpatialType(t.id);
                    if (spatialQuery.trim()) void runSpatialSearch(spatialQuery, t.id);
                  }}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                    spatialType === t.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={spatialLoading}
              onClick={() => void runSpatialSearch()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer shrink-0"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{spatialLoading ? 'Mencari...' : 'Cari Spasial'}</span>
            </button>

            {spatialOpen && (
              <div className="absolute left-3 right-3 top-full mt-1 bg-white border border-slate-200 rounded-md shadow-lg max-h-72 overflow-y-auto divide-y divide-slate-100 z-30">
                {spatialLoading ? (
                  <div className="p-4 text-xs text-slate-500 text-center">
                    Mencari POI &amp; jaringan jalan...
                  </div>
                ) : spatialResults.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 text-center">
                    Tidak ditemukan hasil untuk &ldquo;{spatialQuery}&rdquo; pada dataset aktif.
                  </div>
                ) : (
                  spatialResults.map((item) => (
                    <div
                      key={`${item.id}:${item.lon}:${item.lat}`}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => handleFocusSpatialItem(item)}
                        className="min-w-0 text-left flex-1 cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900 truncate">{item.name}</span>
                          <span className="text-[11px] text-slate-500 shrink-0">
                            · {item.category}
                          </span>
                          {item.source !== 'osm' && (
                            <span className="text-[11px] font-medium text-emerald-700 shrink-0">
                              · {item.source === 'custom' ? 'Kustom' : 'Override'}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate mt-0.5">
                          {item.label}{' '}
                          <span className="font-mono text-slate-400 tabular-nums">
                            ({item.lon.toFixed(5)}, {item.lat.toFixed(5)})
                          </span>
                        </div>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleFocusSpatialItem(item)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          <Crosshair className="w-3 h-3" />
                          <span>Lihat</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUseSpatialItemInService(item)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100 cursor-pointer"
                        >
                          <MapPin className="w-3 h-3" />
                          <span>Pakai Titik</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <MapCanvas
            dataset={dataset}
            activeService={activeService}
            markers={markers}
            polylines={polylines}
            polygons={polygons}
            onMapClick={handleMapClick}
            focusCenter={focusCenter}
            customLayersVersion={customLayersVersion}
            pmtilesRefreshKey={pmtilesRefreshKey}
            authToken={authToken}
          />
          <ApiInspectorDrawer exchange={exchange} />
        </main>
      </div>
    </div>
  );
}
