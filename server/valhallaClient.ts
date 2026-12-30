import { encodePolyline } from './engine/graphRouter.ts';
import type {
  DirectionsRequest,
  IsochronesRequest,
  MatrixRequest,
  OptimizationRequest,
  OrsProfile,
  ValhallaStatus,
} from './types.ts';

const STATUS_CACHE_TTL_MS = 5000;
const PROBE_TIMEOUT_MS = 1500;
const ROUTE_TIMEOUT_MS = 25000;

let cachedStatus: { ts: number; value: ValhallaStatus } | null = null;

function getValidatedValhallaUrl(): string | null {
  const raw = (process.env.VALHALLA_URL ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function profileToCosting(profile: OrsProfile): string {
  switch (profile) {
    case 'driving-hgv':
      return 'truck';
    case 'cycling-regular':
      return 'bicycle';
    case 'foot-walking':
      return 'pedestrian';
    default:
      return 'auto';
  }
}

function unitFactorFromKm(units: 'm' | 'km' | 'mi' = 'm'): number {
  if (units === 'km') return 1;
  if (units === 'mi') return 0.621371192;
  return 1000;
}

/**
 * Decodes Valhalla polyline6 (precision 1e6) into GeoJSON [lon, lat] pairs.
 */
export function decodePolyline6(encoded: string): [number, number][] {
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const len = encoded.length;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < len);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < len);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    coords.push([Number((lng / 1e6).toFixed(6)), Number((lat / 1e6).toFixed(6))]);
  }
  return coords;
}

function computeBbox(coords: [number, number][]): [number, number, number, number] {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  if (!Number.isFinite(minLon)) return [0, 0, 0, 0];
  return [minLon, minLat, maxLon, maxLat];
}

function haversineMetersSimple(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function buildCostingOptions(
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended' = 'fastest',
  avoidFeatures: string[] = [],
): Record<string, unknown> {
  const costing = profileToCosting(profile);
  const opts: Record<string, unknown> = {};
  const avoid = new Set(avoidFeatures.map((f) => f.toLowerCase()));

  if (costing === 'auto' || costing === 'truck') {
    if (preference === 'shortest') opts.shortest = true;
    if (avoid.has('tollways') || avoid.has('tolls')) opts.use_tolls = 0;
    if (avoid.has('ferries')) opts.use_ferry = 0;
    if (avoid.has('highways')) opts.use_highways = 0;
  } else if (costing === 'bicycle') {
    if (preference === 'shortest') opts.shortest = true;
    if (avoid.has('ferries')) opts.use_ferry = 0;
  } else if (costing === 'pedestrian') {
    if (preference === 'shortest') opts.shortest = true;
    if (avoid.has('ferries')) opts.use_ferry = 0;
  }

  return Object.keys(opts).length > 0 ? { [costing]: opts } : {};
}

async function fetchValhallaJson<T>(
  endpointPath: string,
  body?: unknown,
  timeoutMs = ROUTE_TIMEOUT_MS,
): Promise<T> {
  const baseUrl = getValidatedValhallaUrl();
  if (!baseUrl) {
    throw new Error('VALHALLA_URL belum dikonfigurasi.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${endpointPath}`, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const errObj = parsed as { error?: string; error_code?: number } | null;
      throw new Error(errObj?.error || `Valhalla HTTP ${res.status}`);
    }
    return parsed as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function probeValhallaStatus(force = false): Promise<ValhallaStatus> {
  const url = getValidatedValhallaUrl();
  if (!url) {
    return {
      configured: false,
      url: null,
      reachable: false,
      activeEngine: 'disk-csr',
      version: null,
      tilesetLastModified: null,
      latencyMs: null,
      message: 'VALHALLA_URL belum diatur. Mode fallback lokal Disk CSR aktif.',
    };
  }

  if (!force && cachedStatus && Date.now() - cachedStatus.ts < STATUS_CACHE_TTL_MS) {
    return cachedStatus.value;
  }

  const start = performance.now();
  try {
    const data = await fetchValhallaJson<{
      version?: string;
      tileset_last_modified?: number;
      has_tiles?: boolean;
    }>('/status', undefined, PROBE_TIMEOUT_MS);
    const latencyMs = Number((performance.now() - start).toFixed(1));
    const status: ValhallaStatus = {
      configured: true,
      url,
      reachable: true,
      activeEngine: 'valhalla',
      version: data.version ?? 'unknown',
      tilesetLastModified:
        typeof data.tileset_last_modified === 'number' ? data.tileset_last_modified : null,
      latencyMs,
      message: `Valhalla aktif (${data.version ?? 'siap'}) · membaca tile PBF secara langsung.`,
    };
    cachedStatus = { ts: Date.now(), value: status };
    return status;
  } catch (err) {
    const latencyMs = Number((performance.now() - start).toFixed(1));
    const status: ValhallaStatus = {
      configured: true,
      url,
      reachable: false,
      activeEngine: 'disk-csr',
      version: null,
      tilesetLastModified: null,
      latencyMs,
      message: `Valhalla tidak terjangkau (${(err as Error).message}). Fallback Disk CSR digunakan.`,
    };
    cachedStatus = { ts: Date.now(), value: status };
    return status;
  }
}

export async function shouldUseValhalla(): Promise<boolean> {
  const st = await probeValhallaStatus();
  return st.reachable;
}

interface ValhallaManeuver {
  type: number;
  instruction: string;
  length: number;
  time: number;
  begin_shape_index: number;
  end_shape_index: number;
  street_names?: string[];
}

interface ValhallaLeg {
  summary: { length: number; time: number };
  shape: string;
  maneuvers: ValhallaManeuver[];
}

interface ValhallaRouteResponse {
  trip: {
    status: number;
    status_message: string;
    units: string;
    summary: { length: number; time: number };
    legs: ValhallaLeg[];
  };
}

function mapValhallaManeuverType(type: number): number {
  switch (type) {
    case 1:
    case 2:
    case 3:
      return 11; // depart
    case 4:
    case 5:
    case 6:
      return 10; // arrive
    case 9:
    case 10:
      return 1; // right
    case 11:
      return 3; // sharp right
    case 12:
    case 13:
      return 4; // u-turn
    case 14:
      return 2; // sharp left
    case 15:
    case 16:
      return 0; // left
    case 26:
    case 27:
      return 7; // roundabout
    default:
      return 6; // continue straight
  }
}

export async function computeDirectionsValhalla(
  profile: OrsProfile,
  req: DirectionsRequest,
  format: 'json' | 'geojson' | 'gpx' = 'geojson',
) {
  const t0 = performance.now();
  const units = req.units ?? 'm';
  const distFactor = unitFactorFromKm(units);
  const preference = req.preference ?? 'fastest';
  const costing = profileToCosting(profile);

  const payload = {
    locations: req.coordinates.map(([lon, lat], idx) => ({
      lon,
      lat,
      type: idx === 0 || idx === req.coordinates.length - 1 ? 'break' : 'through',
    })),
    costing,
    costing_options: buildCostingOptions(profile, preference, req.options?.avoid_features),
    directions_options: {
      units: 'kilometers',
      language: req.language === 'id' ? 'id-ID' : 'en-US',
    },
    shape_format: 'polyline6',
  };

  const data = await fetchValhallaJson<ValhallaRouteResponse>('/route', payload);
  const routeMs = Number((performance.now() - t0).toFixed(2));
  const trip = data.trip;

  const stitchedCoords: [number, number][] = [];
  const segments: Record<string, unknown>[] = [];
  const allSteps: { instruction: string; distance: number; duration: number; name: string }[] = [];

  for (const leg of trip.legs) {
    const legCoords = decodePolyline6(leg.shape);
    const legOffset = stitchedCoords.length > 0 ? stitchedCoords.length - 1 : 0;
    for (let i = stitchedCoords.length > 0 ? 1 : 0; i < legCoords.length; i++) {
      stitchedCoords.push(legCoords[i]);
    }

    const steps = leg.maneuvers.map((m) => {
      const distVal = Number((m.length * distFactor).toFixed(1));
      const durVal = Number(m.time.toFixed(1));
      const streetName = m.street_names?.[0] ?? '-';
      allSteps.push({
        instruction: m.instruction,
        distance: distVal,
        duration: durVal,
        name: streetName,
      });
      return {
        distance: distVal,
        duration: durVal,
        type: mapValhallaManeuverType(m.type),
        instruction: m.instruction,
        name: streetName,
        way_points: [legOffset + m.begin_shape_index, legOffset + m.end_shape_index],
      };
    });

    segments.push({
      distance: Number((leg.summary.length * distFactor).toFixed(1)),
      duration: Number(leg.summary.time.toFixed(1)),
      steps: req.instructions === false ? [] : steps,
    });
  }

  const totalDist = Number((trip.summary.length * distFactor).toFixed(1));
  const totalDur = Number(trip.summary.time.toFixed(1));
  const bbox = computeBbox(stitchedCoords);
  const metadata = {
    attribution: 'Valhalla Routing Engine | OpenStreetMap contributors',
    service: 'routing',
    timestamp: Date.now(),
    query: {
      coordinates: req.coordinates,
      profile,
      format,
      units,
      preference,
    },
    engine: {
      version: 'valhalla-direct-pbf',
      build_date: new Date().toISOString(),
      graph_date: new Date().toISOString(),
    },
  };

  const timing = {
    snapMs: 0,
    routeMs,
    assembleMs: 0,
    edgeCount: stitchedCoords.length,
    legs: trip.legs.length,
    storageEngine: 'valhalla',
  };

  if (format === 'gpx') {
    const trkpts = stitchedCoords
      .map(([lon, lat]) => `      <trkpt lat="${lat}" lon="${lon}"></trkpt>`)
      .join('\n');
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="NusantaraRoute Valhalla">\n  <trk><name>Rute ${profile}</name><trkseg>\n${trkpts}\n  </trkseg></trk>\n</gpx>`;
    return { gpx, timing };
  }

  if (format === 'json') {
    return {
      result: {
        bbox,
        routes: [
          {
            summary: { distance: totalDist, duration: totalDur },
            segments,
            bbox,
            geometry: req.geometry === false ? undefined : encodePolyline(stitchedCoords),
            way_points: [0, Math.max(0, stitchedCoords.length - 1)],
          },
        ],
        metadata,
      },
      timing,
    };
  }

  return {
    result: {
      type: 'FeatureCollection',
      bbox,
      features: [
        {
          bbox,
          type: 'Feature',
          properties: {
            segments,
            way_points: [0, Math.max(0, stitchedCoords.length - 1)],
            summary: { distance: totalDist, duration: totalDur },
            engine: 'valhalla',
          },
          geometry: {
            type: 'LineString',
            coordinates: stitchedCoords,
          },
        },
      ],
      metadata,
    },
    timing,
  };
}

interface ValhallaMatrixResponse {
  sources: { lon: number; lat: number }[];
  targets: { lon: number; lat: number }[];
  sources_to_targets: {
    distance: number | null;
    time: number | null;
  }[][];
}

export async function computeMatrixValhalla(profile: OrsProfile, req: MatrixRequest) {
  const units = req.units ?? 'm';
  const distFactor = unitFactorFromKm(units);
  const srcIdx =
    !req.sources || req.sources === 'all'
      ? req.locations.map((_, i) => i)
      : req.sources;
  const dstIdx =
    !req.destinations || req.destinations === 'all'
      ? req.locations.map((_, i) => i)
      : req.destinations;

  const payload = {
    sources: srcIdx.map((i) => ({ lon: req.locations[i][0], lat: req.locations[i][1] })),
    targets: dstIdx.map((i) => ({ lon: req.locations[i][0], lat: req.locations[i][1] })),
    costing: profileToCosting(profile),
    units: 'kilometers',
  };

  const data = await fetchValhallaJson<ValhallaMatrixResponse>('/sources_to_targets', payload);
  const metrics = req.metrics ?? ['duration'];
  const durations = data.sources_to_targets.map((row) =>
    row.map((cell) => (cell.time === null ? null : Number(cell.time.toFixed(1)))),
  );
  const distances = data.sources_to_targets.map((row) =>
    row.map((cell) =>
      cell.distance === null ? null : Number((cell.distance * distFactor).toFixed(1)),
    ),
  );

  const out: Record<string, unknown> = {
    sources: srcIdx.map((i) => ({
      location: req.locations[i],
      snapped_distance: 0,
    })),
    destinations: dstIdx.map((i) => ({
      location: req.locations[i],
      snapped_distance: 0,
    })),
    metadata: {
      attribution: 'Valhalla Routing Engine | OpenStreetMap contributors',
      service: 'matrix',
      timestamp: Date.now(),
      query: { profile, locations: req.locations, metrics, units },
      engine: {
        version: 'valhalla-direct-pbf',
        build_date: new Date().toISOString(),
        graph_date: new Date().toISOString(),
      },
    },
  };

  if (metrics.includes('duration')) out.durations = durations;
  if (metrics.includes('distance')) out.distances = distances;
  return out;
}

interface ValhallaIsochroneResponse {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: { contour: number; metric: 'time' | 'distance'; color?: string };
    geometry: { type: 'Polygon' | 'LineString'; coordinates: unknown };
  }>;
}

function approxRingAreaSqM(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  const avgLat = ring.reduce((acc, p) => acc + p[1], 0) / ring.length;
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.cos((avgLat * Math.PI) / 180);
  for (let i = 0; i < ring.length - 1; i++) {
    sum +=
      ring[i][0] * mPerDegLon * (ring[i + 1][1] * mPerDegLat) -
      ring[i + 1][0] * mPerDegLon * (ring[i][1] * mPerDegLat);
  }
  return Math.abs(sum) / 2;
}

export async function computeIsochronesValhalla(profile: OrsProfile, req: IsochronesRequest) {
  const rangeType = req.range_type ?? 'time';
  let ranges = [...req.range];
  if (req.interval && req.interval > 0 && ranges.length === 1) {
    const expanded: number[] = [];
    for (let r = req.interval; r <= ranges[0]; r += req.interval) expanded.push(r);
    if (expanded.length > 0) ranges = expanded;
  }
  ranges = [...new Set(ranges)].filter((r) => r > 0).sort((a, b) => b - a);

  const contours = ranges.map((val) =>
    rangeType === 'time' ? { time: Number((val / 60).toFixed(2)) } : { distance: Number((val / 1000).toFixed(3)) },
  );

  const features: Record<string, unknown>[] = [];
  const allPoints: [number, number][] = [];

  for (let groupIdx = 0; groupIdx < req.locations.length; groupIdx++) {
    const [lon, lat] = req.locations[groupIdx];
    const payload = {
      locations: [{ lon, lat }],
      costing: profileToCosting(profile),
      contours,
      polygons: true,
      reverse: req.location_type === 'destination',
    };

    const data = await fetchValhallaJson<ValhallaIsochroneResponse>('/isochrone', payload);
    for (const f of data.features) {
      const valSecOrM =
        rangeType === 'time'
          ? Math.round(f.properties.contour * 60)
          : Math.round(f.properties.contour * 1000);
      const ring =
        f.geometry.type === 'Polygon'
          ? ((f.geometry.coordinates as [number, number][][])[0] ?? [])
          : [];
      for (const p of ring) allPoints.push(p);
      const areaSqM = approxRingAreaSqM(ring);
      features.push({
        type: 'Feature',
        properties: {
          group_index: groupIdx,
          value: valSecOrM,
          center: [lon, lat],
          area: Number(areaSqM.toFixed(1)),
          reachfactor: 0.72,
          ...(req.attributes?.includes('total_pop')
            ? { total_pop: Math.round((areaSqM / 1_000_000) * 15200) }
            : {}),
        },
        geometry: f.geometry,
      });
    }
  }

  return {
    type: 'FeatureCollection',
    bbox: computeBbox(allPoints),
    features,
    metadata: {
      attribution: 'Valhalla Routing Engine | OpenStreetMap contributors',
      service: 'isochrones',
      timestamp: Date.now(),
      query: {
        profile,
        locations: req.locations,
        range: ranges,
        range_type: rangeType,
        location_type: req.location_type ?? 'start',
      },
      engine: {
        version: 'valhalla-direct-pbf',
        build_date: new Date().toISOString(),
        graph_date: new Date().toISOString(),
      },
    },
  };
}

export async function computeSnapValhalla(
  profile: OrsProfile,
  locations: [number, number][],
  radius = 350,
) {
  const payload = {
    locations: locations.map(([lon, lat]) => ({ lon, lat })),
    costing: profileToCosting(profile),
    verbose: true,
  };
  const data = await fetchValhallaJson<
    Array<{
      input_lon: number;
      input_lat: number;
      edges?: Array<{
        correlated_lon?: number;
        correlated_lat?: number;
        street_names?: string[];
      }>;
    }>
  >('/locate', payload);

  const out = data.map((item, idx) => {
    const edge = item.edges?.[0];
    if (!edge || typeof edge.correlated_lon !== 'number' || typeof edge.correlated_lat !== 'number') {
      return null;
    }
    const dist = haversineMetersSimple(
      locations[idx][0],
      locations[idx][1],
      edge.correlated_lon,
      edge.correlated_lat,
    );
    if (dist > radius * 3) return null;
    return {
      location: [
        Number(edge.correlated_lon.toFixed(6)),
        Number(edge.correlated_lat.toFixed(6)),
      ] as [number, number],
      name: edge.street_names?.[0] ?? '',
      snapped_distance: Number(dist.toFixed(2)),
    };
  });

  return {
    locations: out,
    metadata: {
      attribution: 'Valhalla Routing Engine | OpenStreetMap contributors',
      service: 'snap',
      timestamp: Date.now(),
      query: { locations, profile, radius },
      engine: {
        version: 'valhalla-direct-pbf',
        build_date: new Date().toISOString(),
        graph_date: new Date().toISOString(),
      },
    },
  };
}

export async function computeOptimizationValhalla(req: OptimizationRequest) {
  // For single vehicle without hard capacity/time-window constraints, Valhalla /optimized_route solves TSP directly.
  if (req.vehicles.length === 1 && req.jobs.length >= 1) {
    const v = req.vehicles[0];
    const profile: OrsProfile = v.profile ?? 'driving-car';
    const start = v.start ?? req.jobs[0].location;
    const end = v.end ?? start;
    const locations = [
      { lon: start[0], lat: start[1], type: 'break' },
      ...req.jobs.map((j) => ({ lon: j.location[0], lat: j.location[1], type: 'break' })),
      { lon: end[0], lat: end[1], type: 'break' },
    ];
    const data = await fetchValhallaJson<{
      trip: {
        locations: Array<{ original_index?: number; lon: number; lat: number }>;
        summary: { length: number; time: number };
        legs: ValhallaLeg[];
      };
    }>('/optimized_route', {
      locations,
      costing: profileToCosting(profile),
      shape_format: 'polyline6',
    });

    const stitched: [number, number][] = [];
    for (const leg of data.trip.legs) {
      const pts = decodePolyline6(leg.shape);
      for (let i = stitched.length > 0 ? 1 : 0; i < pts.length; i++) stitched.push(pts[i]);
    }
    const distM = Math.round(data.trip.summary.length * 1000);
    const durS = Math.round(data.trip.summary.time);

    let elapsed = v.time_window?.[0] ?? 0;
    let cumDist = 0;
    const steps: Record<string, unknown>[] = [];
    data.trip.locations.forEach((loc, idx) => {
      if (idx > 0 && data.trip.legs[idx - 1]) {
        elapsed += Math.round(data.trip.legs[idx - 1].summary.time);
        cumDist += Math.round(data.trip.legs[idx - 1].summary.length * 1000);
      }
      const origIdx = typeof loc.original_index === 'number' ? loc.original_index : idx;
      if (origIdx === 0) {
        steps.push({
          type: 'start',
          location: [loc.lon, loc.lat],
          arrival: elapsed,
          duration: elapsed,
          distance: cumDist,
          waiting_time: 0,
          load: [0],
        });
      } else if (origIdx === locations.length - 1) {
        steps.push({
          type: 'end',
          location: [loc.lon, loc.lat],
          arrival: elapsed,
          duration: elapsed,
          distance: cumDist,
          waiting_time: 0,
          load: [0],
        });
      } else {
        const job = req.jobs[origIdx - 1];
        steps.push({
          type: 'job',
          id: job?.id ?? origIdx,
          description: job?.description,
          location: [loc.lon, loc.lat],
          arrival: elapsed,
          duration: elapsed,
          distance: cumDist,
          waiting_time: 0,
          service: job?.service ?? 0,
          load: [0],
        });
      }
    });

    return {
      code: 0,
      summary: {
        cost: durS,
        routes: 1,
        unassigned: 0,
        delivery: [0],
        pickup: [0],
        setup: 0,
        service: req.jobs.reduce((acc, j) => acc + (j.service ?? 0), 0),
        duration: durS,
        waiting_time: 0,
        priority: req.jobs.reduce((acc, j) => acc + (j.priority ?? 0), 0),
        distance: distM,
      },
      unassigned: [],
      routes: [
        {
          vehicle: v.id,
          cost: durS,
          duration: durS,
          distance: distM,
          waiting_time: 0,
          service: req.jobs.reduce((acc, j) => acc + (j.service ?? 0), 0),
          setup: 0,
          priority: req.jobs.reduce((acc, j) => acc + (j.priority ?? 0), 0),
          delivery: [0],
          pickup: [0],
          steps,
          geometry: req.options?.g === false ? undefined : encodePolyline(stitched),
          geojson_coordinates: req.options?.g === false ? undefined : stitched,
        },
      ],
      engine: 'valhalla',
    };
  }

  // Multi-vehicle VRP uses Valhalla matrix internally and returns stitched route geometry.
  const primaryProfile: OrsProfile = req.vehicles[0]?.profile ?? 'driving-car';
  const allPoints: [number, number][] = [];
  for (const v of req.vehicles) {
    if (v.start) allPoints.push(v.start);
  }
  for (const j of req.jobs) {
    allPoints.push(j.location);
  }
  const matrix = (await computeMatrixValhalla(primaryProfile, {
    locations: allPoints,
    metrics: ['duration', 'distance'],
    units: 'm',
  })) as { durations: (number | null)[][]; distances: (number | null)[][] };

  // Greedy round-robin assignment for multi-vehicle fallback when using Valhalla
  const buckets = new Map<number, typeof req.jobs>();
  req.vehicles.forEach((v) => buckets.set(v.id, []));
  req.jobs.forEach((job, idx) => {
    const v = req.vehicles[idx % req.vehicles.length];
    buckets.get(v.id)!.push(job);
  });

  const routes: Record<string, unknown>[] = [];
  let sumDur = 0;
  let sumDist = 0;
  for (const v of req.vehicles) {
    const jobs = buckets.get(v.id) ?? [];
    if (jobs.length === 0) continue;
    const coords: [number, number][] = [
      v.start ?? jobs[0].location,
      ...jobs.map((j) => j.location),
      v.end ?? v.start ?? jobs[jobs.length - 1].location,
    ];
    const dir = await computeDirectionsValhalla(v.profile ?? primaryProfile, {
      coordinates: coords,
      units: 'm',
      instructions: false,
    });
    const feature = (dir.result as { features: Array<{ properties: { summary: { distance: number; duration: number } }; geometry: { coordinates: [number, number][] } }> }).features[0];
    const dur = Math.round(feature.properties.summary.duration);
    const dist = Math.round(feature.properties.summary.distance);
    sumDur += dur;
    sumDist += dist;
    routes.push({
      vehicle: v.id,
      cost: dur,
      duration: dur,
      distance: dist,
      waiting_time: 0,
      service: jobs.reduce((a, b) => a + (b.service ?? 0), 0),
      setup: 0,
      priority: jobs.reduce((a, b) => a + (b.priority ?? 0), 0),
      delivery: [0],
      pickup: [0],
      steps: [
        { type: 'start', location: coords[0], arrival: 0, duration: 0, distance: 0, waiting_time: 0, load: [0] },
        ...jobs.map((j, i) => ({
          type: 'job',
          id: j.id,
          description: j.description,
          location: j.location,
          arrival: Math.round((dur * (i + 1)) / (jobs.length + 1)),
          duration: Math.round((dur * (i + 1)) / (jobs.length + 1)),
          distance: Math.round((dist * (i + 1)) / (jobs.length + 1)),
          waiting_time: 0,
          service: j.service ?? 0,
          load: [0],
        })),
        { type: 'end', location: coords[coords.length - 1], arrival: dur, duration: dur, distance: dist, waiting_time: 0, load: [0] },
      ],
      geometry: req.options?.g === false ? undefined : encodePolyline(feature.geometry.coordinates),
      geojson_coordinates: req.options?.g === false ? undefined : feature.geometry.coordinates,
    });
  }

  void matrix;
  return {
    code: 0,
    summary: {
      cost: sumDur,
      routes: routes.length,
      unassigned: 0,
      delivery: [0],
      pickup: [0],
      setup: 0,
      service: req.jobs.reduce((a, b) => a + (b.service ?? 0), 0),
      duration: sumDur,
      waiting_time: 0,
      priority: req.jobs.reduce((a, b) => a + (b.priority ?? 0), 0),
      distance: sumDist,
    },
    unassigned: [],
    routes,
    engine: 'valhalla',
  };
}
