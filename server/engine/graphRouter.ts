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

  peekKey(): number {
    return this.items.length > 0 ? this.items[0].key : Infinity;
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

function profileMaskFromProfile(profile: OrsProfile): number {
  switch (profile) {
    case 'driving-car':
      return 1 << 13;
    case 'driving-hgv':
      return 1 << 14;
    case 'cycling-regular':
      return 1 << 15;
    case 'foot-walking':
      return 1 << 16;
  }
}

function avoidMaskFromFeatures(avoidFeatures: string[]): number {
  let mask = 0;
  for (let i = 0; i < avoidFeatures.length; i++) {
    const avoid = avoidFeatures[i];
    if (avoid === 'highways') mask |= 1 << 19;
    else if (avoid === 'tollways') mask |= 1 << 17;
  }
  return mask;
}

function isRawEdgeAllowed(flags: number, profileMask: number, avoidMask: number): boolean {
  if ((flags & (1 << 18)) !== 0) return true;
  if ((flags & profileMask) === 0) return false;
  return (flags & avoidMask) === 0;
}

function rawEdgeSpeedKmh(flags: number, profile: OrsProfile): number {
  const maxSpeedKmh = (flags >>> 5) & 0xff;
  if ((flags & (1 << 18)) !== 0) {
    return Math.min(30, Math.max(16, maxSpeedKmh || 22));
  }
  switch (profile) {
    case 'driving-car':
      return Math.min(95, Math.max(12, maxSpeedKmh * 0.8));
    case 'driving-hgv':
      return Math.min(65, Math.max(10, maxSpeedKmh * 0.65));
    case 'cycling-regular': {
      const hwCode = flags & 0x1f;
      if (hwCode === 15) return 19; // cycleway
      if (hwCode === 11 || hwCode === 12) return 16; // residential, living_street
      if (hwCode === 16 || hwCode === 14) return 12; // path, track
      return 15;
    }
    case 'foot-walking':
      return (flags & 0x1f) === 19 ? 3.2 : 5.0; // steps = 19
  }
}

function rawEdgeDurationSeconds(distanceMeters: number, flags: number, profile: OrsProfile): number {
  const speedMps = (rawEdgeSpeedKmh(flags, profile) * 1000) / 3600;
  return distanceMeters / speedMps;
}

function rawEdgeWeight(
  distanceMeters: number,
  flags: number,
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended',
): number {
  if (preference === 'shortest') return distanceMeters;
  const dur = rawEdgeDurationSeconds(distanceMeters, flags, profile);
  if (preference === 'recommended') {
    const hwCode = flags & 0x1f;
    if (profile === 'cycling-regular') {
      if (hwCode === 2 || hwCode === 4) return dur * 1.35; // trunk, primary
      if (hwCode === 15) return dur * 0.85; // cycleway
    } else if (profile === 'foot-walking') {
      if (hwCode === 18 || hwCode === 17) return dur * 0.88; // pedestrian, footway
    }
  }
  return dur;
}

function resolveRawGraphPath(
  graph: RoutingGraphStore,
  hops: Array<{ from: number; to: number; dist: number }>,
): GraphEdge[] {
  const out: GraphEdge[] = new Array(hops.length);
  for (let i = 0; i < hops.length; i++) {
    const h = hops[i];
    const edges = graph.getEdgesSync!(h.from);
    let chosen = edges[0];
    for (let j = 0; j < edges.length; j++) {
      const e = edges[j];
      if (e.to === h.to) {
        chosen = e;
        if (e.distanceMeters === h.dist) break;
      }
    }
    out[i] = chosen;
  }
  return out;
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

function makeNodeReader(graph: RoutingGraphStore) {
  const cache = new Map<number, { lon: number; lat: number }>();
  const hasSync = typeof graph.getNodeSync === 'function';
  return {
    readSyncOrCached(idx: number): { lon: number; lat: number } | null {
      const hit = cache.get(idx);
      if (hit) return hit;
      if (hasSync) {
        const n = graph.getNodeSync!(idx);
        const pt = { lon: n.lon, lat: n.lat };
        if (cache.size < 250000) cache.set(idx, pt);
        return pt;
      }
      return null;
    },
    async read(idx: number): Promise<{ lon: number; lat: number }> {
      const hit = cache.get(idx);
      if (hit) return hit;
      const n = hasSync ? graph.getNodeSync!(idx) : await graph.getNode(idx);
      const pt = { lon: n.lon, lat: n.lat };
      if (cache.size < 250000) cache.set(idx, pt);
      return pt;
    },
  };
}

function getEdgesFast(graph: RoutingGraphStore, idx: number): GraphEdge[] | Promise<GraphEdge[]> {
  return typeof graph.getEdgesSync === 'function' ? graph.getEdgesSync(idx) : graph.getEdges(idx);
}

/**
 * Bi-Directional A* on the arterial+ferry overlay graph between two overlay nodes.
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

  const maxHeuristicSpeedMps =
    preference === 'shortest'
      ? 1
      : profile === 'foot-walking'
        ? 5 / 3.6
        : profile === 'cycling-regular'
          ? 20 / 3.6
          : 95 / 3.6;

  // Ultra-fast synchronous CSR path using preloaded Int32 coords + raw edge callbacks
  if (ov.ovCoordsE7 && ov.forEachOverlayEdgeSync) {
    const coords = ov.ovCoordsE7;
    const sLonE7 = coords[startOv * 2];
    const sLatE7 = coords[startOv * 2 + 1];
    const eLonE7 = coords[endOv * 2];
    const eLatE7 = coords[endOv * 2 + 1];
    const midLatRad = (((sLatE7 + eLatE7) * 0.5) * 1e-7 * Math.PI) / 180;
    const lonScale = 111319.49 * Math.cos(midLatRad) * 1e-7;
    const latScale = 111132.95 * 1e-7;
    const hWeight = preference === 'shortest' ? 1.0 : 1.12;
    const invSpeed = hWeight / maxHeuristicSpeedMps;

    const hF = (ovIdx: number): number => {
      const dx = (coords[ovIdx * 2] - eLonE7) * lonScale;
      const dy = (coords[ovIdx * 2 + 1] - eLatE7) * latScale;
      return Math.hypot(dx, dy) * invSpeed;
    };
    const hB = (ovIdx: number): number => {
      const dx = (coords[ovIdx * 2] - sLonE7) * lonScale;
      const dy = (coords[ovIdx * 2 + 1] - sLatE7) * latScale;
      return Math.hypot(dx, dy) * invSpeed;
    };

    const profileMask = profileMaskFromProfile(profile);
    const avoidMask = avoidMaskFromFeatures(avoidFeatures);

    const gF = new Map<number, number>([[startOv, 0]]);
    const prevF = new Map<number, { fromOv: number; toOv: number; dist: number }>();
    const closedF = new Set<number>();
    const pqF = new MinHeap<number>();
    pqF.push(hF(startOv), startOv);

    const gB = new Map<number, number>([[endOv, 0]]);
    const nextB = new Map<number, { fromOv: number; toOv: number; dist: number }>();
    const closedB = new Set<number>();
    const pqB = new MinHeap<number>();
    const canBiDir = typeof ov.forEachIncomingOverlayEdgeSync === 'function';
    if (canBiDir) {
      pqB.push(hB(endOv), endOv);
    }

    let bestMu = Infinity;
    let meetNode = -1;

    while (pqF.size > 0 && (!canBiDir || pqB.size > 0 || meetNode !== -1)) {
      if (meetNode !== -1) {
        const topF = pqF.peekKey();
        const topB = canBiDir ? pqB.peekKey() : Infinity;
        if (topF >= bestMu && topB >= bestMu) break;
      }

      const expandForward = !canBiDir || pqB.size === 0 || pqF.peekKey() <= pqB.peekKey();
      if (expandForward) {
        const popped = pqF.pop();
        if (!popped) break;
        const u = popped.value;
        if (closedF.has(u)) continue;
        closedF.add(u);

        const uCost = gF.get(u) ?? Infinity;
        if (u === endOv && uCost < bestMu) {
          bestMu = uCost;
          meetNode = endOv;
        }
        if (uCost >= bestMu) continue;

        ov.forEachOverlayEdgeSync(u, (toOv, dist, _nameId, flags) => {
          if (!isRawEdgeAllowed(flags, profileMask, avoidMask)) return;
          if (closedF.has(toOv)) return;
          const tentative = uCost + rawEdgeWeight(dist, flags, profile, preference);
          if (tentative < (gF.get(toOv) ?? Infinity)) {
            gF.set(toOv, tentative);
            prevF.set(toOv, { fromOv: u, toOv, dist });
            const bCost = gB.get(toOv);
            if (bCost !== undefined && tentative + bCost < bestMu) {
              bestMu = tentative + bCost;
              meetNode = toOv;
            }
            pqF.push(tentative + hF(toOv), toOv);
          }
        });
      } else {
        const popped = pqB.pop();
        if (!popped) break;
        const v = popped.value;
        if (closedB.has(v)) continue;
        closedB.add(v);

        const vCost = gB.get(v) ?? Infinity;
        if (v === startOv && vCost < bestMu) {
          bestMu = vCost;
          meetNode = startOv;
        }
        if (vCost >= bestMu) continue;

        ov.forEachIncomingOverlayEdgeSync!(v, (fromOv, dist, _nameId, flags) => {
          if (!isRawEdgeAllowed(flags, profileMask, avoidMask)) return;
          if (closedB.has(fromOv)) return;
          const tentative = vCost + rawEdgeWeight(dist, flags, profile, preference);
          if (tentative < (gB.get(fromOv) ?? Infinity)) {
            gB.set(fromOv, tentative);
            nextB.set(fromOv, { fromOv, toOv: v, dist });
            const fCost = gF.get(fromOv);
            if (fCost !== undefined && fCost + tentative < bestMu) {
              bestMu = fCost + tentative;
              meetNode = fromOv;
            }
            pqB.push(tentative + hB(fromOv), fromOv);
          }
        });
      }
    }

    if (meetNode === -1) return null;

    const hopHops: Array<{ fromOv: number; toOv: number; dist: number }> = [];
    let currF = meetNode;
    while (currF !== startOv) {
      const h = prevF.get(currF);
      if (!h) break;
      hopHops.push(h);
      currF = h.fromOv;
    }
    hopHops.reverse();

    let currB = meetNode;
    while (currB !== endOv) {
      const h = nextB.get(currB);
      if (!h) break;
      hopHops.push(h);
      currB = h.toOv;
    }

    const out: OverlayEdge[] = new Array(hopHops.length);
    for (let i = 0; i < hopHops.length; i++) {
      const h = hopHops[i];
      const candidates = ov.getOverlayEdges(h.fromOv);
      let chosen = candidates[0];
      for (let j = 0; j < candidates.length; j++) {
        const c = candidates[j];
        if (c.toOverlay === h.toOv) {
          chosen = c;
          if (c.distanceMeters === h.dist) break;
        }
      }
      out[i] = chosen;
    }
    return out;
  }

  // Fallback path for non-CSR / legacy v1 overlay graphs
  const nodes = makeNodeReader(graph);
  const startNode = await nodes.read(ov.overlayToFull[startOv]);
  const endNode = await nodes.read(ov.overlayToFull[endOv]);

  const hForward = async (ovIdx: number): Promise<number> => {
    const fullId = ov.overlayToFull[ovIdx];
    const cached = nodes.readSyncOrCached(fullId);
    const n = cached ?? (await nodes.read(fullId));
    return haversineMeters(n.lon, n.lat, endNode.lon, endNode.lat) / maxHeuristicSpeedMps;
  };

  const hBackward = async (ovIdx: number): Promise<number> => {
    const fullId = ov.overlayToFull[ovIdx];
    const cached = nodes.readSyncOrCached(fullId);
    const n = cached ?? (await nodes.read(fullId));
    return haversineMeters(n.lon, n.lat, startNode.lon, startNode.lat) / maxHeuristicSpeedMps;
  };

  const gF = new Map<number, number>([[startOv, 0]]);
  const prevF = new Map<number, OverlayEdge>();
  const closedF = new Set<number>();
  const pqF = new MinHeap<number>();
  pqF.push(await hForward(startOv), startOv);

  const gB = new Map<number, number>([[endOv, 0]]);
  const nextB = new Map<number, OverlayEdge>();
  const closedB = new Set<number>();
  const pqB = new MinHeap<number>();
  const canBiDir = typeof ov.getIncomingOverlayEdges === 'function';
  if (canBiDir) {
    pqB.push(await hBackward(endOv), endOv);
  }

  let bestMu = Infinity;
  let meetNode = -1;

  while (pqF.size > 0 && (!canBiDir || pqB.size > 0 || meetNode !== -1)) {
    if (meetNode !== -1) {
      const topF = pqF.peekKey();
      const topB = canBiDir ? pqB.peekKey() : Infinity;
      if (topF >= bestMu && topB >= bestMu) {
        break;
      }
    }

    const expandForward = !canBiDir || pqB.size === 0 || pqF.peekKey() <= pqB.peekKey();

    if (expandForward) {
      const popped = pqF.pop();
      if (!popped) break;
      const u = popped.value;
      if (closedF.has(u)) continue;
      closedF.add(u);

      const uCost = gF.get(u) ?? Infinity;
      if (u === endOv && uCost < bestMu) {
        bestMu = uCost;
        meetNode = endOv;
      }
      if (uCost >= bestMu) continue;

      const edges = ov.getOverlayEdges(u);
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (!isEdgeAllowed(e, profile, avoidFeatures)) continue;
        if (closedF.has(e.toOverlay)) continue;

        const tentative = uCost + edgeWeight(e, profile, preference);
        if (tentative < (gF.get(e.toOverlay) ?? Infinity)) {
          gF.set(e.toOverlay, tentative);
          prevF.set(e.toOverlay, e);
          const bCost = gB.get(e.toOverlay);
          if (bCost !== undefined && tentative + bCost < bestMu) {
            bestMu = tentative + bCost;
            meetNode = e.toOverlay;
          }
          pqF.push(tentative + (await hForward(e.toOverlay)), e.toOverlay);
        }
      }
    } else {
      const popped = pqB.pop();
      if (!popped) break;
      const v = popped.value;
      if (closedB.has(v)) continue;
      closedB.add(v);

      const vCost = gB.get(v) ?? Infinity;
      if (v === startOv && vCost < bestMu) {
        bestMu = vCost;
        meetNode = startOv;
      }
      if (vCost >= bestMu) continue;

      const inEdges = ov.getIncomingOverlayEdges!(v);
      for (let i = 0; i < inEdges.length; i++) {
        const e = inEdges[i];
        if (!isEdgeAllowed(e, profile, avoidFeatures)) continue;
        if (closedB.has(e.fromOverlay)) continue;

        const tentative = vCost + edgeWeight(e, profile, preference);
        if (tentative < (gB.get(e.fromOverlay) ?? Infinity)) {
          gB.set(e.fromOverlay, tentative);
          nextB.set(e.fromOverlay, e);
          const fCost = gF.get(e.fromOverlay);
          if (fCost !== undefined && fCost + tentative < bestMu) {
            bestMu = fCost + tentative;
            meetNode = e.fromOverlay;
          }
          pqB.push(tentative + (await hBackward(e.fromOverlay)), e.fromOverlay);
        }
      }
    }
  }

  if (meetNode === -1) return null;

  const prefix: OverlayEdge[] = [];
  let currF = meetNode;
  while (currF !== startOv) {
    const e = prevF.get(currF);
    if (!e) break;
    prefix.push(e);
    currF = e.fromOverlay;
  }
  prefix.reverse();

  const suffix: OverlayEdge[] = [];
  let currB = meetNode;
  while (currB !== endOv) {
    const e = nextB.get(currB);
    if (!e) break;
    suffix.push(e);
    currB = e.toOverlay;
  }

  return [...prefix, ...suffix];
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
  maxExpansions = 25000,
): Promise<{ portalOverlayIdx: number; path: GraphEdge[] } | null> {
  const ov = graph.getOverlay();
  if (!ov) return null;

  const existingOv = ov.findOverlayIndex(startIdx);
  if (existingOv !== -1) {
    return { portalOverlayIdx: existingOv, path: [] };
  }

  // Synchronous zero-alloc raw CSR fast path
  if (typeof graph.forEachRawEdgeSync === 'function' && typeof graph.getEdgesSync === 'function') {
    const profileMask = profileMaskFromProfile(profile);
    const avoidMask = avoidMaskFromFeatures(avoidFeatures);
    const dist = new Map<number, number>([[startIdx, 0]]);
    const prevHop = new Map<number, { from: number; to: number; dist: number }>();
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
        const hops: Array<{ from: number; to: number; dist: number }> = [];
        let curr = u;
        while (curr !== startIdx) {
          const h = prevHop.get(curr);
          if (!h) break;
          hops.push(h);
          curr = reverseMode ? h.to : h.from;
        }
        if (!reverseMode) hops.reverse();
        return { portalOverlayIdx: ovIdx, path: resolveRawGraphPath(graph, hops) };
      }

      const uCost = dist.get(u) ?? Infinity;
      graph.forEachRawEdgeSync(u, (nbr, eDist, _nameId, flags) => {
        if (visited.has(nbr)) return;
        if (reverseMode) {
          let bestDist = -1;
          let bestWeight = Infinity;
          graph.forEachRawEdgeSync!(nbr, (reTo, reDist, _reNameId, reFlags) => {
            if (reTo === u && isRawEdgeAllowed(reFlags, profileMask, avoidMask)) {
              const w = rawEdgeWeight(reDist, reFlags, profile, preference);
              if (w < bestWeight) {
                bestWeight = w;
                bestDist = reDist;
              }
            }
          });
          if (bestDist === -1) return;
          const nextCost = uCost + bestWeight;
          if (nextCost < (dist.get(nbr) ?? Infinity)) {
            dist.set(nbr, nextCost);
            prevHop.set(nbr, { from: nbr, to: u, dist: bestDist });
            pq.push(nextCost, nbr);
          }
        } else {
          if (!isRawEdgeAllowed(flags, profileMask, avoidMask)) return;
          const nextCost = uCost + rawEdgeWeight(eDist, flags, profile, preference);
          if (nextCost < (dist.get(nbr) ?? Infinity)) {
            dist.set(nbr, nextCost);
            prevHop.set(nbr, { from: u, to: nbr, dist: eDist });
            pq.push(nextCost, nbr);
          }
        }
      });
    }
    return null;
  }

  const dist = new Map<number, number>([[startIdx, 0]]);
  const prevEdge = new Map<number, GraphEdge>();
  const visited = new Set<number>();
  const pq = new MinHeap<number>();
  pq.push(0, startIdx);

  const hasSync = typeof graph.getEdgesSync === 'function';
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
    const edges = hasSync ? graph.getEdgesSync!(u) : await graph.getEdges(u);
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (visited.has(e.to)) continue;
      if (reverseMode) {
        const revEdges = hasSync ? graph.getEdgesSync!(e.to) : await graph.getEdges(e.to);
        let matching: GraphEdge | undefined;
        for (let j = 0; j < revEdges.length; j++) {
          const re = revEdges[j];
          if (re.to === u && isEdgeAllowed(re, profile, avoidFeatures)) {
            matching = re;
            break;
          }
        }
        if (!matching) continue;
        const nextCost = uCost + edgeWeight(matching, profile, preference);
        if (nextCost < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nextCost);
          prevEdge.set(e.to, matching);
          pq.push(nextCost, e.to);
        }
      } else {
        if (!isEdgeAllowed(e, profile, avoidFeatures)) continue;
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
 * Full-graph Bi-Directional A* using sparse Maps (zero O(V) allocation -> safe on 45M+ national nodes).
 * Uses synchronous raw CSR accessors when supported to eliminate Promise microtasks and JS object churn.
 */
async function aStarFullGraph(
  graph: RoutingGraphStore,
  startIdx: number,
  endIdx: number,
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended' = 'fastest',
  avoidFeatures: string[] = [],
  maxExpansions = 800000,
): Promise<GraphEdge[] | null> {
  if (startIdx === endIdx) return [];

  const maxHeuristicSpeedMps =
    preference === 'shortest'
      ? 1
      : profile === 'foot-walking'
        ? 5 / 3.6
        : profile === 'cycling-regular'
          ? 20 / 3.6
          : 95 / 3.6;

  // Synchronous zero-alloc raw CSR fast path
  if (
    typeof graph.getNodeCoordsE7Sync === 'function' &&
    typeof graph.forEachRawEdgeSync === 'function' &&
    typeof graph.getEdgesSync === 'function'
  ) {
    const [sLonE7, sLatE7] = graph.getNodeCoordsE7Sync(startIdx);
    const [eLonE7, eLatE7] = graph.getNodeCoordsE7Sync(endIdx);
    const midLatRad = (((sLatE7 + eLatE7) * 0.5) * 1e-7 * Math.PI) / 180;
    const lonScale = 111319.49 * Math.cos(midLatRad) * 1e-7;
    const latScale = 111132.95 * 1e-7;
    const invSpeed = 1 / maxHeuristicSpeedMps;

    const hF = (idx: number): number => {
      const [lonE7, latE7] = graph.getNodeCoordsE7Sync!(idx);
      return Math.hypot((lonE7 - eLonE7) * lonScale, (latE7 - eLatE7) * latScale) * invSpeed;
    };
    const hB = (idx: number): number => {
      const [lonE7, latE7] = graph.getNodeCoordsE7Sync!(idx);
      return Math.hypot((lonE7 - sLonE7) * lonScale, (latE7 - sLatE7) * latScale) * invSpeed;
    };

    const profileMask = profileMaskFromProfile(profile);
    const avoidMask = avoidMaskFromFeatures(avoidFeatures);

    const gF = new Map<number, number>([[startIdx, 0]]);
    const prevF = new Map<number, { from: number; to: number; dist: number }>();
    const closedF = new Set<number>();
    const pqF = new MinHeap<number>();
    pqF.push(hF(startIdx), startIdx);

    const gB = new Map<number, number>([[endIdx, 0]]);
    const nextB = new Map<number, { from: number; to: number; dist: number }>();
    const closedB = new Set<number>();
    const pqB = new MinHeap<number>();
    pqB.push(hB(endIdx), endIdx);

    let bestMu = Infinity;
    let meetNode = -1;
    let expansions = 0;

    while (pqF.size > 0 && expansions < maxExpansions) {
      if (meetNode !== -1) {
        const topF = pqF.peekKey();
        const topB = pqB.size > 0 ? pqB.peekKey() : Infinity;
        if (topF >= bestMu && topB >= bestMu) break;
      }

      const expandForward = pqB.size === 0 || pqF.peekKey() <= pqB.peekKey();
      if (expandForward) {
        const popped = pqF.pop();
        if (!popped) break;
        const u = popped.value;
        if (closedF.has(u)) continue;
        closedF.add(u);
        expansions++;

        const uCost = gF.get(u) ?? Infinity;
        if (u === endIdx && uCost < bestMu) {
          bestMu = uCost;
          meetNode = endIdx;
        }
        if (uCost >= bestMu) continue;

        graph.forEachRawEdgeSync(u, (to, dist, _nameId, flags) => {
          if (!isRawEdgeAllowed(flags, profileMask, avoidMask)) return;
          if (closedF.has(to)) return;
          const tentative = uCost + rawEdgeWeight(dist, flags, profile, preference);
          if (tentative < (gF.get(to) ?? Infinity)) {
            gF.set(to, tentative);
            prevF.set(to, { from: u, to, dist });
            const bCost = gB.get(to);
            if (bCost !== undefined && tentative + bCost < bestMu) {
              bestMu = tentative + bCost;
              meetNode = to;
            }
            pqF.push(tentative + hF(to), to);
          }
        });
      } else {
        const popped = pqB.pop();
        if (!popped) break;
        const v = popped.value;
        if (closedB.has(v)) continue;
        closedB.add(v);
        expansions++;

        const vCost = gB.get(v) ?? Infinity;
        if (v === startIdx && vCost < bestMu) {
          bestMu = vCost;
          meetNode = startIdx;
        }
        if (vCost >= bestMu) continue;

        graph.forEachRawEdgeSync(v, (nbr) => {
          if (closedB.has(nbr)) return;
          let bestDist = -1;
          let bestWeight = Infinity;
          graph.forEachRawEdgeSync!(nbr, (reTo, reDist, _reNameId, reFlags) => {
            if (reTo === v && isRawEdgeAllowed(reFlags, profileMask, avoidMask)) {
              const w = rawEdgeWeight(reDist, reFlags, profile, preference);
              if (w < bestWeight) {
                bestWeight = w;
                bestDist = reDist;
              }
            }
          });
          if (bestDist === -1) return;

          const tentative = vCost + bestWeight;
          if (tentative < (gB.get(nbr) ?? Infinity)) {
            gB.set(nbr, tentative);
            nextB.set(nbr, { from: nbr, to: v, dist: bestDist });
            const fCost = gF.get(nbr);
            if (fCost !== undefined && fCost + tentative < bestMu) {
              bestMu = fCost + tentative;
              meetNode = nbr;
            }
            pqB.push(tentative + hB(nbr), nbr);
          }
        });
      }
    }

    if (meetNode === -1) return null;

    const hops: Array<{ from: number; to: number; dist: number }> = [];
    let currF = meetNode;
    while (currF !== startIdx) {
      const h = prevF.get(currF);
      if (!h) break;
      hops.push(h);
      currF = h.from;
    }
    hops.reverse();

    let currB = meetNode;
    while (currB !== endIdx) {
      const h = nextB.get(currB);
      if (!h) break;
      hops.push(h);
      currB = h.to;
    }

    return resolveRawGraphPath(graph, hops);
  }

  const hasSyncNode = typeof graph.getNodeSync === 'function';
  const hasSyncEdge = typeof graph.getEdgesSync === 'function';
  const nodes = makeNodeReader(graph);

  const startNode = await nodes.read(startIdx);
  const endNode = await nodes.read(endIdx);

  const hF = async (idx: number): Promise<number> => {
    const n = hasSyncNode ? graph.getNodeSync!(idx) : await nodes.read(idx);
    return haversineMeters(n.lon, n.lat, endNode.lon, endNode.lat) / maxHeuristicSpeedMps;
  };
  const hB = async (idx: number): Promise<number> => {
    const n = hasSyncNode ? graph.getNodeSync!(idx) : await nodes.read(idx);
    return haversineMeters(n.lon, n.lat, startNode.lon, startNode.lat) / maxHeuristicSpeedMps;
  };

  const gF = new Map<number, number>([[startIdx, 0]]);
  const prevF = new Map<number, GraphEdge>();
  const closedF = new Set<number>();
  const pqF = new MinHeap<number>();
  pqF.push(await hF(startIdx), startIdx);

  const gB = new Map<number, number>([[endIdx, 0]]);
  const nextB = new Map<number, GraphEdge>();
  const closedB = new Set<number>();
  const pqB = new MinHeap<number>();
  pqB.push(await hB(endIdx), endIdx);

  let bestMu = Infinity;
  let meetNode = -1;
  let expansions = 0;

  while (pqF.size > 0 && expansions < maxExpansions) {
    if (meetNode !== -1) {
      const topF = pqF.peekKey();
      const topB = pqB.size > 0 ? pqB.peekKey() : Infinity;
      if (topF >= bestMu && topB >= bestMu) {
        break;
      }
    }

    const expandForward = pqB.size === 0 || pqF.peekKey() <= pqB.peekKey();

    if (expandForward) {
      const popped = pqF.pop();
      if (!popped) break;
      const u = popped.value;
      if (closedF.has(u)) continue;
      closedF.add(u);
      expansions++;

      const uCost = gF.get(u) ?? Infinity;
      if (u === endIdx && uCost < bestMu) {
        bestMu = uCost;
        meetNode = endIdx;
      }
      if (uCost >= bestMu) continue;

      const edges = hasSyncEdge ? graph.getEdgesSync!(u) : await getEdgesFast(graph, u);
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (!isEdgeAllowed(e, profile, avoidFeatures)) continue;
        if (closedF.has(e.to)) continue;

        const tentative = uCost + edgeWeight(e, profile, preference);
        if (tentative < (gF.get(e.to) ?? Infinity)) {
          gF.set(e.to, tentative);
          prevF.set(e.to, e);
          const bCost = gB.get(e.to);
          if (bCost !== undefined && tentative + bCost < bestMu) {
            bestMu = tentative + bCost;
            meetNode = e.to;
          }
          pqF.push(tentative + (await hF(e.to)), e.to);
        }
      }
    } else {
      const popped = pqB.pop();
      if (!popped) break;
      const v = popped.value;
      if (closedB.has(v)) continue;
      closedB.add(v);
      expansions++;

      const vCost = gB.get(v) ?? Infinity;
      if (v === startIdx && vCost < bestMu) {
        bestMu = vCost;
        meetNode = startIdx;
      }
      if (vCost >= bestMu) continue;

      const edges = hasSyncEdge ? graph.getEdgesSync!(v) : await getEdgesFast(graph, v);
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (closedB.has(e.to)) continue;
        const revEdges = hasSyncEdge ? graph.getEdgesSync!(e.to) : await getEdgesFast(graph, e.to);
        let matching: GraphEdge | undefined;
        for (let j = 0; j < revEdges.length; j++) {
          const re = revEdges[j];
          if (re.to === v && isEdgeAllowed(re, profile, avoidFeatures)) {
            matching = re;
            break;
          }
        }
        if (!matching) continue;

        const tentative = vCost + edgeWeight(matching, profile, preference);
        if (tentative < (gB.get(e.to) ?? Infinity)) {
          gB.set(e.to, tentative);
          nextB.set(e.to, matching);
          const fCost = gF.get(e.to);
          if (fCost !== undefined && fCost + tentative < bestMu) {
            bestMu = fCost + tentative;
            meetNode = e.to;
          }
          pqB.push(tentative + (await hB(e.to)), e.to);
        }
      }
    }
  }

  if (meetNode === -1) return null;

  const prefix: GraphEdge[] = [];
  let currF = meetNode;
  while (currF !== startIdx) {
    const e = prevF.get(currF);
    if (!e) break;
    prefix.push(e);
    currF = e.from;
  }
  prefix.reverse();

  const suffix: GraphEdge[] = [];
  let currB = meetNode;
  while (currB !== endIdx) {
    const e = nextB.get(currB);
    if (!e) break;
    suffix.push(e);
    currB = e.to;
  }

  return [...prefix, ...suffix];
}

/**
 * Hierarchical router:
 * - For Disk CSR >= 5 km (or inter-island), routes on Arterial+Ferry Overlay with Bi-Directional full-graph A* fallback.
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

  const hasSyncNode = typeof graph.getNodeSync === 'function';
  const nStart = hasSyncNode ? graph.getNodeSync!(startIdx) : await graph.getNode(startIdx);
  const nEnd = hasSyncNode ? graph.getNodeSync!(endIdx) : await graph.getNode(endIdx);
  const straightDist = haversineMeters(nStart.lon, nStart.lat, nEnd.lon, nEnd.lat);

  if (straightDist > 5000 && graph.getOverlay() && !avoidFeatures.includes('highways')) {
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
        const n0 =
          typeof graph.getNodeSync === 'function'
            ? graph.getNodeSync(startIdx)
            : await graph.getNode(startIdx);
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
    const hasSyncNode = typeof graph.getNodeSync === 'function';

    for (let eIdx = 0; eIdx < edges.length; eIdx++) {
      const e = edges[eIdx];
      let fromLon = e.fromLon;
      let fromLat = e.fromLat;
      if (fromLon === undefined || fromLat === undefined) {
        const fn = hasSyncNode ? graph.getNodeSync!(e.from) : await graph.getNode(e.from);
        fromLon = fn.lon;
        fromLat = fn.lat;
      }
      let toLon = e.toLon;
      let toLat = e.toLat;
      if (toLon === undefined || toLat === undefined) {
        const tn = hasSyncNode ? graph.getNodeSync!(e.to) : await graph.getNode(e.to);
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
    storageEngine: 'disk-csr',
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
      version: '8.2.0-nusantararoute-csr',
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
  } else if (maxSpanMeters < 20000) {
    // Fast bounded 1-to-Many Dijkstra with sparse Maps on local Disk CSR (sync when supported)
    const hasRawSync = typeof graph.forEachRawEdgeSync === 'function';
    const hasSyncEdge = typeof graph.getEdgesSync === 'function';
    const profileMask = profileMaskFromProfile(profile);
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
      const maxExpansions = 250000;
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
        if (hasRawSync) {
          graph.forEachRawEdgeSync!(u, (to, dist, _nameId, flags) => {
            if (!isRawEdgeAllowed(flags, profileMask, 0)) return;
            const altDur = uDur + rawEdgeDurationSeconds(dist, flags, profile);
            if (altDur < (durations.get(to) ?? Infinity)) {
              durations.set(to, altDur);
              distances.set(to, uDist + dist);
              pq.push(altDur, to);
            }
          });
        } else {
          const edges = hasSyncEdge ? graph.getEdgesSync!(u) : await graph.getEdges(u);
          for (let i = 0; i < edges.length; i++) {
            const e = edges[i];
            if (!isEdgeAllowed(e, profile)) continue;
            const altDur = uDur + edgeDurationSeconds(e, profile);
            if (altDur < (durations.get(e.to) ?? Infinity)) {
              durations.set(e.to, altDur);
              distances.set(e.to, uDist + e.distanceMeters);
              pq.push(altDur, e.to);
            }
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
    // 1-to-Many Dijkstra on Arterial+Ferry Overlay with local full-graph fallback
    const ov = graph.getOverlay();
    const srcPortals = new Map<
      number,
      { portalOverlayIdx: number; dur: number; dist: number } | null
    >();
    const dstPortals = new Map<
      number,
      { portalOverlayIdx: number; dur: number; dist: number } | null
    >();

    if (ov) {
      for (const sIdx of sourceIndices) {
        const nodeIdx = snapped[sIdx].nodeIndex;
        if (srcPortals.has(nodeIdx)) continue;
        const p = await findNearestOverlayPortal(graph, nodeIdx, profile, 'fastest', [], false);
        if (!p) {
          srcPortals.set(nodeIdx, null);
        } else {
          let dur = 0;
          let dist = 0;
          for (const e of p.path) {
            dur += edgeDurationSeconds(e, profile);
            dist += e.distanceMeters;
          }
          srcPortals.set(nodeIdx, { portalOverlayIdx: p.portalOverlayIdx, dur, dist });
        }
      }

      for (const dIdx of destIndices) {
        const nodeIdx = snapped[dIdx].nodeIndex;
        if (dstPortals.has(nodeIdx)) continue;
        const p = await findNearestOverlayPortal(graph, nodeIdx, profile, 'fastest', [], true);
        if (!p) {
          dstPortals.set(nodeIdx, null);
        } else {
          let dur = 0;
          let dist = 0;
          for (const e of p.path) {
            dur += edgeDurationSeconds(e, profile);
            dist += e.distanceMeters;
          }
          dstPortals.set(nodeIdx, { portalOverlayIdx: p.portalOverlayIdx, dur, dist });
        }
      }
    }

    const destOvTargets = new Set<number>();
    for (const p of dstPortals.values()) {
      if (p) destOvTargets.add(p.portalOverlayIdx);
    }

    const ovDijkstraCache = new Map<
      number,
      { durations: Map<number, number>; distances: Map<number, number> }
    >();

    if (ov && destOvTargets.size > 0) {
      const hasOvSync = typeof ov.forEachOverlayEdgeSync === 'function';
      const profileMask = profileMaskFromProfile(profile);
      for (const sPortal of srcPortals.values()) {
        if (!sPortal) continue;
        const startOv = sPortal.portalOverlayIdx;
        if (ovDijkstraCache.has(startOv)) continue;

        const durations = new Map<number, number>([[startOv, 0]]);
        const distances = new Map<number, number>([[startOv, 0]]);
        const visited = new Set<number>();
        const pq = new MinHeap<number>();
        pq.push(0, startOv);

        let found = 0;
        while (pq.size > 0) {
          const popped = pq.pop();
          if (!popped) break;
          const u = popped.value;
          if (visited.has(u)) continue;
          visited.add(u);

          if (destOvTargets.has(u)) {
            found++;
            if (found >= destOvTargets.size) break;
          }

          const uDur = durations.get(u) ?? Infinity;
          const uDist = distances.get(u) ?? Infinity;
          if (hasOvSync) {
            ov.forEachOverlayEdgeSync!(u, (toOv, dist, _nameId, flags) => {
              if (!isRawEdgeAllowed(flags, profileMask, 0)) return;
              const altDur = uDur + rawEdgeDurationSeconds(dist, flags, profile);
              if (altDur < (durations.get(toOv) ?? Infinity)) {
                durations.set(toOv, altDur);
                distances.set(toOv, uDist + dist);
                pq.push(altDur, toOv);
              }
            });
          } else {
            const edges = ov.getOverlayEdges(u);
            for (let i = 0; i < edges.length; i++) {
              const e = edges[i];
              if (!isEdgeAllowed(e, profile)) continue;
              const altDur = uDur + edgeDurationSeconds(e, profile);
              if (altDur < (durations.get(e.toOverlay) ?? Infinity)) {
                durations.set(e.toOverlay, altDur);
                distances.set(e.toOverlay, uDist + e.distanceMeters);
                pq.push(altDur, e.toOverlay);
              }
            }
          }
        }
        ovDijkstraCache.set(startOv, { durations, distances });
      }
    }

    for (const sIdx of sourceIndices) {
      const durRow: (number | null)[] = [];
      const distRow: (number | null)[] = [];
      const srcNode = snapped[sIdx].nodeIndex;
      const sp = srcPortals.get(srcNode) ?? null;

      for (const dIdx of destIndices) {
        const dstNode = snapped[dIdx].nodeIndex;
        if (srcNode === dstNode) {
          durRow.push(0);
          distRow.push(0);
          continue;
        }

        const directDist = haversineMeters(
          snapped[sIdx].location[0],
          snapped[sIdx].location[1],
          snapped[dIdx].location[0],
          snapped[dIdx].location[1],
        );

        const dp = dstPortals.get(dstNode) ?? null;
        if (directDist > 5000 && sp && dp) {
          const ovRes = ovDijkstraCache.get(sp.portalOverlayIdx);
          const ovDur = ovRes?.durations.get(dp.portalOverlayIdx);
          const ovDist = ovRes?.distances.get(dp.portalOverlayIdx);
          if (ovDur !== undefined && ovDist !== undefined) {
            durRow.push(Number((sp.dur + ovDur + dp.dur).toFixed(1)));
            distRow.push(convertDistance(sp.dist + ovDist + dp.dist, units));
            continue;
          }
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
        version: '8.2.0-nusantararoute-csr',
        build_date: graph.metadata.loadedAt,
        graph_date: graph.metadata.loadedAt,
      },
    },
  };

  if (metrics.includes('duration')) response.durations = durationsMatrix;
  if (metrics.includes('distance')) response.distances = distancesMatrix;

  return response;
}
