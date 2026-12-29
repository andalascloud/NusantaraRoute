import { haversineMeters } from '../pbf/diskCompiler.ts';
import type {
  DirectionsRequest,
  GraphEdge,
  MatrixRequest,
  OrsProfile,
  OverlayEdge,
  RoutingGraphStore,
} from '../types.ts';

class MinHeap<T> {
  private items: { key: number; value: T }[] = [];

  get size(): number {
    return this.items.length;
  }

  push(key: number, value: T): void {
    this.items.push({ key, value });
    this.bubbleUp(this.items.length - 1);
  }

  pop(): { key: number; value: T } | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(idx: number): void {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[idx].key >= this.items[parent].key) break;
      [this.items[idx], this.items[parent]] = [this.items[parent], this.items[idx]];
      idx = parent;
    }
  }

  private sinkDown(idx: number): void {
    const len = this.items.length;
    while (true) {
      const left = (idx << 1) + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && this.items[left].key < this.items[smallest].key) {
        smallest = left;
      }
      if (right < len && this.items[right].key < this.items[smallest].key) {
        smallest = right;
      }
      if (smallest === idx) break;
      [this.items[idx], this.items[smallest]] = [this.items[smallest], this.items[idx]];
      idx = smallest;
    }
  }
}

export function isEdgeAllowed(
  edge: Pick<
    GraphEdge,
    'allowCar' | 'allowHgv' | 'allowBike' | 'allowFoot' | 'motorway' | 'toll' | 'ferry'
  >,
  profile: OrsProfile,
  avoidFeatures: string[] = [],
): boolean {
  // Inter-island ferry routes are mandatory/always enabled across all profiles
  if (edge.ferry) {
    return true;
  }
  if (profile === 'driving-car' && !edge.allowCar) return false;
  if (profile === 'driving-hgv' && !edge.allowHgv) return false;
  if (profile === 'cycling-regular' && !edge.allowBike) return false;
  if (profile === 'foot-walking' && !edge.allowFoot) return false;

  for (const avoid of avoidFeatures) {
    if (avoid === 'highways' && edge.motorway) return false;
    if (avoid === 'tollways' && edge.toll) return false;
  }
  return true;
}

export function edgeSpeedKmh(
  edge: Pick<GraphEdge, 'highway' | 'maxSpeedKmh' | 'ferry'>,
  profile: OrsProfile,
): number {
  if (edge.ferry) {
    return Math.min(30, Math.max(16, edge.maxSpeedKmh || 22));
  }
  switch (profile) {
    case 'driving-car':
      return Math.min(95, Math.max(12, edge.maxSpeedKmh * 0.8));
    case 'driving-hgv':
      return Math.min(65, Math.max(10, edge.maxSpeedKmh * 0.65));
    case 'cycling-regular':
      if (edge.highway === 'cycleway') return 19;
      if (edge.highway === 'residential' || edge.highway === 'living_street') return 16;
      if (edge.highway === 'path' || edge.highway === 'track') return 12;
      return 15;
    case 'foot-walking':
      return edge.highway === 'steps' ? 3.2 : 5.0;
  }
}

export function edgeDurationSeconds(
  edge: Pick<GraphEdge, 'distanceMeters' | 'highway' | 'maxSpeedKmh' | 'ferry'>,
  profile: OrsProfile,
): number {
  const speedMps = (edgeSpeedKmh(edge, profile) * 1000) / 3600;
  return edge.distanceMeters / speedMps;
}

export function edgeWeight(
  edge: Pick<GraphEdge, 'distanceMeters' | 'highway' | 'maxSpeedKmh' | 'ferry'>,
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended' = 'fastest',
): number {
  if (preference === 'shortest') {
    return edge.distanceMeters;
  }
  const dur = edgeDurationSeconds(edge, profile);
  if (preference === 'recommended') {
    if (profile === 'cycling-regular' && (edge.highway === 'trunk' || edge.highway === 'primary')) {
      return dur * 1.35;
    }
    if (profile === 'cycling-regular' && edge.highway === 'cycleway') {
      return dur * 0.85;
    }
    if (profile === 'foot-walking' && (edge.highway === 'pedestrian' || edge.highway === 'footway')) {
      return dur * 0.88;
    }
  }
  return dur;
}

export function encodePolyline(coords: [number, number][], precision = 5): string {
  const factor = Math.pow(10, precision);
  let lastLat = 0;
  let lastLon = 0;
  let output = '';

  const encodeValue = (val: number) => {
    let v = val < 0 ? ~(val << 1) : val << 1;
    while (v >= 0x20) {
      output += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    output += String.fromCharCode(v + 63);
  };

  for (const [lon, lat] of coords) {
    const iLat = Math.round(lat * factor);
    const iLon = Math.round(lon * factor);
    encodeValue(iLat - lastLat);
    encodeValue(iLon - lastLon);
    lastLat = iLat;
    lastLon = iLon;
  }

  return output;
}

function bearingDeg(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const toRad = Math.PI / 180;
  const phi1 = lat1 * toRad;
  const phi2 = lat2 * toRad;
  const dLambda = (lon2 - lon1) * toRad;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function turnInstruction(
  deltaDeg: number,
  streetName: string,
  isRoundabout: boolean,
  isFerry: boolean,
  lang: string,
): { type: number; text: string } {
  const isId = !lang || lang.toLowerCase().startsWith('id');
  if (isFerry) {
    return {
      type: 6,
      text: isId
        ? `Naik kapal feri lintas pulau melalui ${streetName}`
        : `Board ferry crossing via ${streetName}`,
    };
  }
  if (isRoundabout) {
    return {
      type: 7,
      text: isId ? `Masuk bundaran ke ${streetName}` : `Enter roundabout onto ${streetName}`,
    };
  }
  const normalized = ((deltaDeg + 540) % 360) - 180;
  if (Math.abs(normalized) < 22) {
    return {
      type: 6,
      text: isId ? `Lurus terus ke ${streetName}` : `Continue straight onto ${streetName}`,
    };
  }
  if (normalized >= 22 && normalized < 60) {
    return {
      type: 5,
      text: isId ? `Belok serong kanan ke ${streetName}` : `Turn slight right onto ${streetName}`,
    };
  }
  if (normalized >= 60 && normalized < 130) {
    return {
      type: 1,
      text: isId ? `Belok kanan ke ${streetName}` : `Turn right onto ${streetName}`,
    };
  }
  if (normalized >= 130) {
    return {
      type: 3,
      text: isId ? `Belok tajam ke kanan ke ${streetName}` : `Turn sharp right onto ${streetName}`,
    };
  }
  if (normalized <= -22 && normalized > -60) {
    return {
      type: 4,
      text: isId ? `Belok serong kiri ke ${streetName}` : `Turn slight left onto ${streetName}`,
    };
  }
  if (normalized <= -60 && normalized > -130) {
    return {
      type: 0,
      text: isId ? `Belok kiri ke ${streetName}` : `Turn left onto ${streetName}`,
    };
  }
  return {
    type: 2,
    text: isId ? `Belok tajam ke kiri ke ${streetName}` : `Turn sharp left onto ${streetName}`,
  };
}

/**
 * Finds the shortest path on the arterial+ferry overlay graph between two overlay nodes.
 */
async function aStarOverlay(
  graph: RoutingGraphStore,
  startOv: number,
  endOv: number,
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended',
  avoidFeatures: string[],
): Promise<OverlayEdge[] | null> {
  const ov = graph.getOverlay();
  if (!ov) return null;
  if (startOv === endOv) return [];

  const gScore = new Map<number, number>([[startOv, 0]]);
  const prevEdge = new Map<number, OverlayEdge>();
  const closed = new Set<number>();

  const endNode = await graph.getNode(ov.overlayToFull[endOv]);
  const maxHeuristicSpeedMps =
    preference === 'shortest'
      ? 1
      : profile === 'foot-walking'
        ? 5 / 3.6
        : profile === 'cycling-regular'
          ? 20 / 3.6
          : 95 / 3.6;

  const heuristic = async (ovIdx: number): Promise<number> => {
    const n = await graph.getNode(ov.overlayToFull[ovIdx]);
    return haversineMeters(n.lon, n.lat, endNode.lon, endNode.lat) / maxHeuristicSpeedMps;
  };

  const pq = new MinHeap<number>();
  pq.push(await heuristic(startOv), startOv);

  while (pq.size > 0) {
    const popped = pq.pop();
    if (!popped) break;
    const u = popped.value;

    if (u === endOv) {
      const path: OverlayEdge[] = [];
      let curr = endOv;
      while (curr !== startOv) {
        const e = prevEdge.get(curr);
        if (!e) break;
        path.push(e);
        curr = e.fromOverlay;
      }
      path.reverse();
      return path;
    }

    if (closed.has(u)) continue;
    closed.add(u);

    const edges = ov.getOverlayEdges(u);
    const uCost = gScore.get(u) ?? Infinity;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!isEdgeAllowed(e, profile, avoidFeatures)) continue;
      if (closed.has(e.toOverlay)) continue;

      const w = edgeWeight(e, profile, preference);
      const tentative = uCost + w;
      if (tentative < (gScore.get(e.toOverlay) ?? Infinity)) {
        gScore.set(e.toOverlay, tentative);
        prevEdge.set(e.toOverlay, e);
        pq.push(tentative + (await heuristic(e.toOverlay)), e.toOverlay);
      }
    }
  }

  return null;
}

/**
 * Local bounded Dijkstra from startIdx to nearest node present in the arterial-ferry overlay.
 */
async function findNearestOverlayPortal(
  graph: RoutingGraphStore,
  startIdx: number,
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended',
  avoidFeatures: string[],
  reverseMode: boolean,
  maxExpansions = 4000,
): Promise<{ portalOverlayIdx: number; path: GraphEdge[] } | null> {
  const ov = graph.getOverlay();
  if (!ov) return null;

  const existingOv = ov.findOverlayIndex(startIdx);
  if (existingOv !== -1) {
    return { portalOverlayIdx: existingOv, path: [] };
  }

  const dist = new Map<number, number>([[startIdx, 0]]);
  const prevEdge = new Map<number, GraphEdge>();
  const visited = new Set<number>();
  const pq = new MinHeap<number>();
  pq.push(0, startIdx);

  let expansions = 0;
  while (pq.size > 0 && expansions < maxExpansions) {
    const popped = pq.pop();
    if (!popped) break;
    const u = popped.value;
    if (visited.has(u)) continue;
    visited.add(u);
    expansions++;

    const ovIdx = ov.findOverlayIndex(u);
    if (ovIdx !== -1) {
      const path: GraphEdge[] = [];
      let curr = u;
      while (curr !== startIdx) {
        const e = prevEdge.get(curr);
        if (!e) break;
        path.push(e);
        curr = reverseMode ? e.to : e.from;
      }
      if (!reverseMode) path.reverse();
      return { portalOverlayIdx: ovIdx, path };
    }

    const uCost = dist.get(u) ?? Infinity;
    const edges = await graph.getEdges(u);
    for (const e of edges) {
      if (reverseMode) {
        // Verify reverse edge exists from e.to -> u
        const revEdges = await graph.getEdges(e.to);
        const matching = revEdges.find((re) => re.to === u && isEdgeAllowed(re, profile, avoidFeatures));
        if (!matching || visited.has(e.to)) continue;
        const nextCost = uCost + edgeWeight(matching, profile, preference);
        if (nextCost < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nextCost);
          prevEdge.set(e.to, matching);
          pq.push(nextCost, e.to);
        }
      } else {
        if (!isEdgeAllowed(e, profile, avoidFeatures) || visited.has(e.to)) continue;
        const nextCost = uCost + edgeWeight(e, profile, preference);
        if (nextCost < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nextCost);
          prevEdge.set(e.to, e);
          pq.push(nextCost, e.to);
        }
      }
    }
  }

  return null;
}

/**
 * Full-graph A* using sparse Maps (zero O(V) array allocation -> safe on 20M+ national nodes).
 */
async function aStarFullGraph(
  graph: RoutingGraphStore,
  startIdx: number,
  endIdx: number,
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended' = 'fastest',
  avoidFeatures: string[] = [],
  maxExpansions = 250000,
): Promise<GraphEdge[] | null> {
  if (startIdx === endIdx) return [];

  const gScore = new Map<number, number>([[startIdx, 0]]);
  const prevEdge = new Map<number, GraphEdge>();
  const closed = new Set<number>();

  const endNode = await graph.getNode(endIdx);
  const maxHeuristicSpeedMps =
    preference === 'shortest'
      ? 1
      : profile === 'foot-walking'
        ? 5 / 3.6
        : profile === 'cycling-regular'
          ? 20 / 3.6
          : 95 / 3.6;

  const heuristic = async (idx: number): Promise<number> => {
    const node = await graph.getNode(idx);
    return haversineMeters(node.lon, node.lat, endNode.lon, endNode.lat) / maxHeuristicSpeedMps;
  };

  const pq = new MinHeap<number>();
  pq.push(await heuristic(startIdx), startIdx);

  let expansions = 0;
  while (pq.size > 0 && expansions < maxExpansions) {
    const popped = pq.pop();
    if (!popped) break;
    const u = popped.value;

    if (u === endIdx) {
      const path: GraphEdge[] = [];
      let curr = endIdx;
      while (curr !== startIdx) {
        const e = prevEdge.get(curr);
        if (!e) break;
        path.push(e);
        curr = e.from;
      }
      path.reverse();
      return path;
    }

    if (closed.has(u)) continue;
    closed.add(u);
    expansions++;

    const uCost = gScore.get(u) ?? Infinity;
    const edges = await graph.getEdges(u);
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!isEdgeAllowed(e, profile, avoidFeatures)) continue;
      if (closed.has(e.to)) continue;

      const tentative = uCost + edgeWeight(e, profile, preference);
      if (tentative < (gScore.get(e.to) ?? Infinity)) {
        gScore.set(e.to, tentative);
        prevEdge.set(e.to, e);
        pq.push(tentative + (await heuristic(e.to)), e.to);
      }
    }
  }

  return null;
}

/**
 * Hierarchical router:
 * - Delegates directly to native pgRouting (PostGIS) when active.
 * - For Disk CSR > 25 km (or inter-island), routes on Arterial+Ferry Overlay with full-graph A* fallback.
 */
export async function findShortestPath(
  graph: RoutingGraphStore,
  startIdx: number,
  endIdx: number,
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended' = 'fastest',
  avoidFeatures: string[] = [],
): Promise<GraphEdge[] | null> {
  if (startIdx === endIdx) return [];

  if (graph.findShortestPathNative) {
    return graph.findShortestPathNative(startIdx, endIdx, profile, preference, avoidFeatures);
  }

  const nStart = await graph.getNode(startIdx);
  const nEnd = await graph.getNode(endIdx);
  const straightDist = haversineMeters(nStart.lon, nStart.lat, nEnd.lon, nEnd.lat);

  if (straightDist > 25000 && graph.getOverlay() && !avoidFeatures.includes('highways')) {
    const pStart = await findNearestOverlayPortal(
      graph,
      startIdx,
      profile,
      preference,
      avoidFeatures,
      false,
    );
    const pEnd = await findNearestOverlayPortal(
      graph,
      endIdx,
      profile,
      preference,
      avoidFeatures,
      true,
    );
    if (pStart && pEnd) {
      const ovEdges = await aStarOverlay(
        graph,
        pStart.portalOverlayIdx,
        pEnd.portalOverlayIdx,
        profile,
        preference,
        avoidFeatures,
      );
      if (ovEdges) {
        const middle: GraphEdge[] = ovEdges.map((oe) => ({
          from: oe.fullFrom,
          to: oe.fullTo,
          distanceMeters: oe.distanceMeters,
          nameId: 0,
          name: oe.name,
          highway: oe.highway,
          maxSpeedKmh: oe.maxSpeedKmh,
          toll: oe.toll,
          ferry: oe.ferry,
          motorway: oe.motorway,
          roundabout: oe.roundabout,
          allowCar: oe.allowCar,
          allowHgv: oe.allowHgv,
          allowBike: oe.allowBike,
          allowFoot: oe.allowFoot,
        }));
        return [...pStart.path, ...middle, ...pEnd.path];
      }
    }
  }

  return aStarFullGraph(graph, startIdx, endIdx, profile, preference, avoidFeatures);
}

function convertDistance(meters: number, units: 'm' | 'km' | 'mi'): number {
  if (units === 'km') return Number((meters / 1000).toFixed(3));
  if (units === 'mi') return Number((meters / 1609.344).toFixed(3));
  return Number(meters.toFixed(1));
}

export interface DirectionsTimingMeta {
  snapMs: number;
  routeMs: number;
  assembleMs: number;
  edgeCount: number;
  legs: number;
  storageEngine: string;
}

export async function computeDirections(
  graph: RoutingGraphStore,
  profile: OrsProfile,
  req: DirectionsRequest,
  format: 'json' | 'geojson' = 'json',
  onTiming?: (meta: DirectionsTimingMeta) => void,
) {
  const coords = req.coordinates;
  if (!Array.isArray(coords) || coords.length < 2 || coords.length > 50) {
    throw new Error('Parameter coordinates wajib berisi 2 hingga 50 titik [lon, lat].');
  }

  const preference = req.preference ?? 'fastest';
  const units = req.units ?? 'm';
  const lang = req.language ?? 'id';
  const includeInstructions = req.instructions !== false;
  const includeGeometry = req.geometry !== false;
  const avoidFeatures = req.options?.avoid_features ?? [];

  const tSnapStart = performance.now();
  const snappedIndices: number[] = [];
  for (let i = 0; i < coords.length; i++) {
    const pt = coords[i];
    if (!Array.isArray(pt) || pt.length < 2) {
      throw new Error(`Koordinat ke-${i + 1} tidak valid.`);
    }
    const snapped = await graph.snapToNearestNode(pt[0], pt[1], profile);
    if (!snapped) {
      throw new Error(
        `Titik koordinat [${pt[0]}, ${pt[1]}] berada di luar jangkauan jaringan jalan PBF untuk profil ${profile}.`,
      );
    }
    snappedIndices.push(snapped.nodeIndex);
  }
  const snapMs = Number((performance.now() - tSnapStart).toFixed(2));

  let routeMsAcc = 0;
  let assembleMsAcc = 0;
  let totalEdgeCount = 0;

  const allCoords: [number, number][] = [];
  const wayPoints: number[] = [0];
  const ferryWayPoints: [number, number][] = [];
  let hasFerry = false;

  const segments: {
    distance: number;
    duration: number;
    steps: {
      distance: number;
      duration: number;
      type: number;
      instruction: string;
      name: string;
      ferry: boolean;
      way_points: [number, number];
    }[];
  }[] = [];

  let totalMeters = 0;
  let totalSeconds = 0;

  const legCount = snappedIndices.length - 1;
  const legEdgesList: (GraphEdge[] | null)[] = new Array(legCount).fill(null);
  const tRouteStart = performance.now();
  const maxConcurrency = Math.min(4, Math.max(1, legCount));
  let nextLeg = 0;
  const workers = Array.from({ length: maxConcurrency }, async () => {
    while (nextLeg < legCount) {
      const leg = nextLeg++;
      const startIdx = snappedIndices[leg];
      const endIdx = snappedIndices[leg + 1];
      legEdgesList[leg] = await findShortestPath(
        graph,
        startIdx,
        endIdx,
        profile,
        preference,
        avoidFeatures,
      );
    }
  });
  await Promise.all(workers);
  routeMsAcc = performance.now() - tRouteStart;

  for (let leg = 0; leg < legCount; leg++) {
    const startIdx = snappedIndices[leg];
    const edges = legEdgesList[leg];

    if (!edges) {
      throw new Error(
        `Tidak ditemukan rute yang terhubung antara titik ${leg + 1} dan titik ${leg + 2} untuk profil ${profile}.`,
      );
    }

    totalEdgeCount += edges.length;
    const tAssembleStart = performance.now();

    if (allCoords.length === 0) {
      const firstEdge = edges[0];
      if (
        firstEdge &&
        firstEdge.fromLon !== undefined &&
        firstEdge.fromLat !== undefined
      ) {
        allCoords.push([Number(firstEdge.fromLon.toFixed(6)), Number(firstEdge.fromLat.toFixed(6))]);
      } else {
        const n0 = await graph.getNode(startIdx);
        allCoords.push([Number(n0.lon.toFixed(6)), Number(n0.lat.toFixed(6))]);
      }
    }

    let legMeters = 0;
    let legSeconds = 0;

    interface RawStep {
      name: string;
      distanceMeters: number;
      durationSeconds: number;
      type: number;
      instruction: string;
      ferry: boolean;
      startWp: number;
      endWp: number;
    }

    const rawSteps: RawStep[] = [];
    let currentStep: RawStep | null = null;
    let prevBearing: number | null = null;
    const isId = !lang.toLowerCase().startsWith('id') ? false : true;

    for (let eIdx = 0; eIdx < edges.length; eIdx++) {
      const e = edges[eIdx];
      let fromLon = e.fromLon;
      let fromLat = e.fromLat;
      if (fromLon === undefined || fromLat === undefined) {
        const fn = await graph.getNode(e.from);
        fromLon = fn.lon;
        fromLat = fn.lat;
      }
      let toLon = e.toLon;
      let toLat = e.toLat;
      if (toLon === undefined || toLat === undefined) {
        const tn = await graph.getNode(e.to);
        toLon = tn.lon;
        toLat = tn.lat;
      }
      const ptIdxBefore = allCoords.length - 1;
      allCoords.push([Number(toLon.toFixed(6)), Number(toLat.toFixed(6))]);
      const ptIdxAfter = allCoords.length - 1;

      const eDur = edgeDurationSeconds(e, profile);
      legMeters += e.distanceMeters;
      legSeconds += eDur;
      if (e.ferry) hasFerry = true;

      const brg = bearingDeg(fromLon, fromLat, toLon, toLat);

      if (!currentStep) {
        currentStep = {
          name: e.name,
          distanceMeters: e.distanceMeters,
          durationSeconds: eDur,
          type: e.ferry ? 6 : 11,
          instruction: e.ferry
            ? isId
              ? `Naik kapal feri lintas pulau melalui ${e.name}`
              : `Board ferry crossing via ${e.name}`
            : isId
              ? `Mulai bergerak melalui ${e.name}`
              : `Head onto ${e.name}`,
          ferry: e.ferry,
          startWp: ptIdxBefore,
          endWp: ptIdxAfter,
        };
      } else {
        const delta = prevBearing !== null ? brg - prevBearing : 0;
        const normalizedDelta = ((delta + 540) % 360) - 180;
        const nameChanged = e.name !== currentStep.name || e.ferry !== currentStep.ferry;
        const significantTurn = !e.ferry && Math.abs(normalizedDelta) >= 35;

        if (nameChanged || significantTurn) {
          rawSteps.push(currentStep);
          if (currentStep.ferry) {
            ferryWayPoints.push([currentStep.startWp, currentStep.endWp]);
          }
          const turn = turnInstruction(delta, e.name, e.roundabout, e.ferry, lang);
          currentStep = {
            name: e.name,
            distanceMeters: e.distanceMeters,
            durationSeconds: eDur,
            type: turn.type,
            instruction: turn.text,
            ferry: e.ferry,
            startWp: ptIdxBefore,
            endWp: ptIdxAfter,
          };
        } else {
          currentStep.distanceMeters += e.distanceMeters;
          currentStep.durationSeconds += eDur;
          currentStep.endWp = ptIdxAfter;
        }
      }
      prevBearing = brg;
    }

    if (currentStep) {
      rawSteps.push(currentStep);
      if (currentStep.ferry) {
        ferryWayPoints.push([currentStep.startWp, currentStep.endWp]);
      }
    }

    const lastWp = allCoords.length - 1;
    rawSteps.push({
      name: '-',
      distanceMeters: 0,
      durationSeconds: 0,
      type: 10,
      instruction: isId
        ? leg === snappedIndices.length - 2
          ? 'Tiba di tujuan akhir'
          : `Tiba di titik singgah ${leg + 1}`
        : 'Arrive at destination',
      ferry: false,
      startWp: lastWp,
      endWp: lastWp,
    });

    totalMeters += legMeters;
    totalSeconds += legSeconds;
    wayPoints.push(lastWp);

    segments.push({
      distance: convertDistance(legMeters, units),
      duration: Number(legSeconds.toFixed(1)),
      steps: includeInstructions
        ? rawSteps.map((s) => ({
            distance: convertDistance(s.distanceMeters, units),
            duration: Number(s.durationSeconds.toFixed(1)),
            type: s.type,
            instruction: s.instruction,
            name: s.name,
            ferry: s.ferry,
            way_points: [s.startWp, s.endWp] as [number, number],
          }))
        : [],
    });
    assembleMsAcc += performance.now() - tAssembleStart;
  }

  onTiming?.({
    snapMs,
    routeMs: Number(routeMsAcc.toFixed(2)),
    assembleMs: Number(assembleMsAcc.toFixed(2)),
    edgeCount: totalEdgeCount,
    legs: snappedIndices.length - 1,
    storageEngine: graph.findShortestPathNative ? 'postgres-pgrouting' : 'disk-csr',
  });

  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of allCoords) {
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  const bbox: [number, number, number, number] = [minLon, minLat, maxLon, maxLat];

  const summary = {
    distance: convertDistance(totalMeters, units),
    duration: Number(totalSeconds.toFixed(1)),
  };

  const metadata = {
    attribution: 'openrouteservice.org | OpenStreetMap contributors',
    service: 'routing',
    timestamp: Date.now(),
    query: {
      coordinates: coords,
      profile,
      format,
      units,
      preference,
      language: lang,
    },
    engine: {
      version: graph.findShortestPathNative
        ? '8.1.0-nusantararoute-pgrouting'
        : '8.1.0-nusantararoute-csr',
      build_date: graph.metadata.loadedAt,
      graph_date: graph.metadata.loadedAt,
    },
  };

  if (format === 'geojson') {
    return {
      type: 'FeatureCollection',
      bbox,
      features: [
        {
          bbox,
          type: 'Feature',
          properties: {
            segments,
            way_points: wayPoints,
            summary,
            has_ferry: hasFerry,
            ferry_segments: ferryWayPoints,
          },
          geometry: includeGeometry
            ? {
                coordinates: allCoords,
                type: 'LineString',
              }
            : null,
        },
      ],
      metadata,
    };
  }

  return {
    bbox,
    routes: [
      {
        summary,
        segments,
        bbox,
        has_ferry: hasFerry,
        ferry_segments: ferryWayPoints,
        geometry: includeGeometry ? encodePolyline(allCoords) : undefined,
        way_points: wayPoints,
      },
    ],
    metadata,
  };
}

export async function computeMatrix(
  graph: RoutingGraphStore,
  profile: OrsProfile,
  req: MatrixRequest,
) {
  const locations = req.locations;
  if (!Array.isArray(locations) || locations.length < 2 || locations.length > 100) {
    throw new Error('Parameter locations wajib berisi 2 hingga 100 koordinat [lon, lat].');
  }

  const units = req.units ?? 'm';
  const metrics = req.metrics && req.metrics.length > 0 ? req.metrics : ['duration'];

  const sourceIndices: number[] =
    req.sources === undefined || req.sources === 'all'
      ? locations.map((_, idx) => idx)
      : req.sources;

  const destIndices: number[] =
    req.destinations === undefined || req.destinations === 'all'
      ? locations.map((_, idx) => idx)
      : req.destinations;

  const snapped = await Promise.all(
    locations.map(async ([lon, lat]) => {
      const s = await graph.snapToNearestNode(lon, lat, profile);
      if (!s) {
        throw new Error(`Lokasi [${lon}, ${lat}] di luar cakupan jaringan jalan PBF.`);
      }
      const n = await graph.getNode(s.nodeIndex);
      return {
        nodeIndex: s.nodeIndex,
        location: [Number(n.lon.toFixed(6)), Number(n.lat.toFixed(6))] as [number, number],
        snapped_distance: Number(s.distanceMeters.toFixed(2)),
      };
    }),
  );

  // Check if all points are within ~35km (urban 1-to-Many) or wide national/inter-island
  let maxSpanMeters = 0;
  for (const sIdx of sourceIndices) {
    for (const dIdx of destIndices) {
      const a = snapped[sIdx].location;
      const b = snapped[dIdx].location;
      const d = haversineMeters(a[0], a[1], b[0], b[1]);
      if (d > maxSpanMeters) maxSpanMeters = d;
    }
  }

  let durationsMatrix: (number | null)[][] = [];
  let distancesMatrix: (number | null)[][] = [];

  const nativeMatrix = graph.computeMatrixNative
    ? await graph.computeMatrixNative(
        profile,
        snapped.map((s) => s.nodeIndex),
        sourceIndices,
        destIndices,
      )
    : null;

  if (nativeMatrix) {
    durationsMatrix = nativeMatrix.durations.map((row) =>
      row.map((v) => (v !== null ? Number(v.toFixed(1)) : null)),
    );
    distancesMatrix = nativeMatrix.distances.map((row) =>
      row.map((v) => (v !== null ? convertDistance(v, units) : null)),
    );
  } else if (maxSpanMeters < 35000 && !graph.findShortestPathNative) {
    // Fast bounded 1-to-Many Dijkstra with sparse Maps on local Disk CSR
    const destNodeSet = new Set(destIndices.map((i) => snapped[i].nodeIndex));
    const cache = new Map<
      number,
      { durations: Map<number, number>; distances: Map<number, number> }
    >();

    for (const sIdx of sourceIndices) {
      const srcNodeIdx = snapped[sIdx].nodeIndex;
      if (cache.has(srcNodeIdx)) continue;

      const durations = new Map<number, number>([[srcNodeIdx, 0]]);
      const distances = new Map<number, number>([[srcNodeIdx, 0]]);
      const visited = new Set<number>();
      const pq = new MinHeap<number>();
      pq.push(0, srcNodeIdx);

      let foundTargets = 0;
      const maxExpansions = 150000;
      let expansions = 0;

      while (pq.size > 0 && expansions < maxExpansions) {
        const popped = pq.pop();
        if (!popped) break;
        const u = popped.value;
        if (visited.has(u)) continue;
        visited.add(u);
        expansions++;

        if (destNodeSet.has(u)) {
          foundTargets++;
          if (foundTargets >= destNodeSet.size) break;
        }

        const uDur = durations.get(u) ?? Infinity;
        const uDist = distances.get(u) ?? Infinity;
        const edges = await graph.getEdges(u);
        for (const e of edges) {
          if (!isEdgeAllowed(e, profile)) continue;
          const altDur = uDur + edgeDurationSeconds(e, profile);
          if (altDur < (durations.get(e.to) ?? Infinity)) {
            durations.set(e.to, altDur);
            distances.set(e.to, uDist + e.distanceMeters);
            pq.push(altDur, e.to);
          }
        }
      }
      cache.set(srcNodeIdx, { durations, distances });
    }

    for (const sIdx of sourceIndices) {
      const cached = cache.get(snapped[sIdx].nodeIndex)!;
      const durRow: (number | null)[] = [];
      const distRow: (number | null)[] = [];
      for (const dIdx of destIndices) {
        const dstNode = snapped[dIdx].nodeIndex;
        const dur = cached.durations.get(dstNode);
        const dist = cached.distances.get(dstNode);
        durRow.push(dur !== undefined ? Number(dur.toFixed(1)) : null);
        distRow.push(dist !== undefined ? convertDistance(dist, units) : null);
      }
      durationsMatrix.push(durRow);
      distancesMatrix.push(distRow);
    }
  } else {
    // Hierarchical cross-island / national pairwise routing
    for (const sIdx of sourceIndices) {
      const durRow: (number | null)[] = [];
      const distRow: (number | null)[] = [];
      for (const dIdx of destIndices) {
        const srcNode = snapped[sIdx].nodeIndex;
        const dstNode = snapped[dIdx].nodeIndex;
        if (srcNode === dstNode) {
          durRow.push(0);
          distRow.push(0);
          continue;
        }
        const edges = await findShortestPath(graph, srcNode, dstNode, profile, 'fastest');
        if (!edges) {
          durRow.push(null);
          distRow.push(null);
        } else {
          let totDur = 0;
          let totDist = 0;
          for (const e of edges) {
            totDur += edgeDurationSeconds(e, profile);
            totDist += e.distanceMeters;
          }
          durRow.push(Number(totDur.toFixed(1)));
          distRow.push(convertDistance(totDist, units));
        }
      }
      durationsMatrix.push(durRow);
      distancesMatrix.push(distRow);
    }
  }

  const response: Record<string, unknown> = {
    sources: sourceIndices.map((i) => ({
      location: snapped[i].location,
      snapped_distance: snapped[i].snapped_distance,
    })),
    destinations: destIndices.map((i) => ({
      location: snapped[i].location,
      snapped_distance: snapped[i].snapped_distance,
    })),
    metadata: {
      attribution: 'openrouteservice.org | OpenStreetMap contributors',
      service: 'matrix',
      timestamp: Date.now(),
      query: {
        locations,
        profile,
        sources: sourceIndices,
        destinations: destIndices,
        metrics,
        units,
      },
      engine: {
        version: graph.computeMatrixNative
          ? '8.1.0-nusantararoute-pgrouting'
          : '8.1.0-nusantararoute-csr',
        build_date: graph.metadata.loadedAt,
        graph_date: graph.metadata.loadedAt,
      },
    },
  };

  if (metrics.includes('duration')) response.durations = durationsMatrix;
  if (metrics.includes('distance')) response.distances = distancesMatrix;

  return response;
}
