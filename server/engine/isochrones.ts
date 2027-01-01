import { haversineMeters } from '../pbf/diskCompiler.ts';
import type {
  GraphEdge,
  IsochronesRequest,
  OrsProfile,
  RoutingGraphStore,
} from '../types.ts';
import { edgeDurationSeconds, isEdgeAllowed } from './graphRouter.ts';

class SimpleMinQueue {
  private items: { cost: number; node: number }[] = [];

  get size() {
    return this.items.length;
  }

  push(cost: number, node: number) {
    this.items.push({ cost, node });
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[i].cost >= this.items[p].cost) break;
      [this.items[i], this.items[p]] = [this.items[p], this.items[i]];
      i = p;
    }
  }

  pop(): { cost: number; node: number } | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last) {
      this.items[0] = last;
      let i = 0;
      const len = this.items.length;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let s = i;
        if (l < len && this.items[l].cost < this.items[s].cost) s = l;
        if (r < len && this.items[r].cost < this.items[s].cost) s = r;
        if (s === i) break;
        [this.items[i], this.items[s]] = [this.items[s], this.items[i]];
        i = s;
      }
    }
    return top;
  }
}

function polygonAreaSqMeters(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  const avgLat = ring.reduce((acc, p) => acc + p[1], 0) / ring.length;
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.cos((avgLat * Math.PI) / 180);

  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0] * mPerDegLon;
    const y1 = ring[i][1] * mPerDegLat;
    const x2 = ring[i + 1][0] * mPerDegLon;
    const y2 = ring[i + 1][1] * mPerDegLat;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function chaikinSmooth(ring: [number, number][], iterations = 2): [number, number][] {
  let pts = ring.slice(0, -1);
  for (let it = 0; it < iterations; it++) {
    if (pts.length < 3) break;
    const next: [number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % pts.length];
      next.push([
        Number((0.75 * p0[0] + 0.25 * p1[0]).toFixed(6)),
        Number((0.75 * p0[1] + 0.25 * p1[1]).toFixed(6)),
      ]);
      next.push([
        Number((0.25 * p0[0] + 0.75 * p1[0]).toFixed(6)),
        Number((0.25 * p0[1] + 0.75 * p1[1]).toFixed(6)),
      ]);
    }
    pts = next;
  }
  if (pts.length > 0) pts.push(pts[0]);
  return pts;
}

function buildFallbackCircle(lon: number, lat: number, radiusMeters: number): [number, number][] {
  const ring: [number, number][] = [];
  const dLat = radiusMeters / 111320;
  const dLon = radiusMeters / (111320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i < 16; i++) {
    const theta = (i / 16) * Math.PI * 2;
    ring.push([
      Number((lon + Math.cos(theta) * dLon).toFixed(6)),
      Number((lat + Math.sin(theta) * dLat).toFixed(6)),
    ]);
  }
  ring.push(ring[0]);
  return ring;
}

function buildStreetHullPolygon(
  samples: { lon: number; lat: number }[],
  centerLon: number,
  centerLat: number,
  bufferMeters: number,
): [number, number][] {
  if (samples.length < 3) {
    return buildFallbackCircle(centerLon, centerLat, Math.max(180, bufferMeters));
  }

  let minLon = centerLon;
  let maxLon = centerLon;
  let minLat = centerLat;
  let maxLat = centerLat;

  for (const s of samples) {
    if (s.lon < minLon) minLon = s.lon;
    if (s.lon > maxLon) maxLon = s.lon;
    if (s.lat < minLat) minLat = s.lat;
    if (s.lat > maxLat) maxLat = s.lat;
  }

  const degLatPad = (bufferMeters * 1.8) / 111320;
  const degLonPad =
    (bufferMeters * 1.8) / (111320 * Math.cos((centerLat * Math.PI) / 180));

  minLon -= degLonPad;
  maxLon += degLonPad;
  minLat -= degLatPad;
  maxLat += degLatPad;

  const gridSize = 68;
  const cellLon = (maxLon - minLon) / gridSize;
  const cellLat = (maxLat - minLat) / gridSize;

  const grid = new Uint8Array(gridSize * gridSize);

  const cellWidthM = haversineMeters(minLon, centerLat, minLon + cellLon, centerLat);
  const cellHeightM = haversineMeters(centerLon, minLat, centerLon, minLat + cellLat);
  const rx = Math.max(1, Math.min(8, Math.ceil(bufferMeters / Math.max(1, cellWidthM))));
  const ry = Math.max(1, Math.min(8, Math.ceil(bufferMeters / Math.max(1, cellHeightM))));

  for (const s of samples) {
    const cx = Math.floor((s.lon - minLon) / cellLon);
    const cy = Math.floor((s.lat - minLat) / cellLat);
    for (let dy = -ry; dy <= ry; dy++) {
      for (let dx = -rx; dx <= rx; dx++) {
        if ((dx * dx) / (rx * rx + 0.1) + (dy * dy) / (ry * ry + 0.1) > 1.05) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx >= 1 && nx < gridSize - 1 && ny >= 1 && ny < gridSize - 1) {
          grid[ny * gridSize + nx] = 1;
        }
      }
    }
  }

  const closed = new Uint8Array(grid);
  for (let y = 1; y < gridSize - 1; y++) {
    for (let x = 1; x < gridSize - 1; x++) {
      if (grid[y * gridSize + x] === 0) {
        let count = 0;
        if (grid[y * gridSize + x - 1]) count++;
        if (grid[y * gridSize + x + 1]) count++;
        if (grid[(y - 1) * gridSize + x]) count++;
        if (grid[(y + 1) * gridSize + x]) count++;
        if (count >= 3) closed[y * gridSize + x] = 1;
      }
    }
  }

  const segments: [[number, number], [number, number]][] = [];
  for (let y = 0; y < gridSize - 1; y++) {
    for (let x = 0; x < gridSize - 1; x++) {
      const tl = closed[(y + 1) * gridSize + x];
      const tr = closed[(y + 1) * gridSize + x + 1];
      const br = closed[y * gridSize + x + 1];
      const bl = closed[y * gridSize + x];
      const mask = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (mask === 0 || mask === 15) continue;

      const top: [number, number] = [x + 0.5, y + 1];
      const right: [number, number] = [x + 1, y + 0.5];
      const bottom: [number, number] = [x + 0.5, y];
      const left: [number, number] = [x, y + 0.5];

      switch (mask) {
        case 1:
        case 14:
          segments.push([left, bottom]);
          break;
        case 2:
        case 13:
          segments.push([bottom, right]);
          break;
        case 3:
        case 12:
          segments.push([left, right]);
          break;
        case 4:
        case 11:
          segments.push([right, top]);
          break;
        case 5:
          segments.push([left, top], [bottom, right]);
          break;
        case 6:
        case 9:
          segments.push([bottom, top]);
          break;
        case 7:
        case 8:
          segments.push([left, top]);
          break;
        case 10:
          segments.push([left, bottom], [right, top]);
          break;
      }
    }
  }

  if (segments.length < 3) {
    return buildFallbackCircle(centerLon, centerLat, Math.max(200, bufferMeters));
  }

  const keyOf = (p: [number, number]) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
  const adjMap = new Map<string, [number, number][]>();
  for (const [a, b] of segments) {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (!adjMap.has(ka)) adjMap.set(ka, []);
    if (!adjMap.has(kb)) adjMap.set(kb, []);
    adjMap.get(ka)!.push(b);
    adjMap.get(kb)!.push(a);
  }

  const visitedEdges = new Set<string>();
  const edgeKey = (a: [number, number], b: [number, number]) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
  };

  let bestRing: [number, number][] = [];
  for (const [startPt] of segments) {
    const neighbors = adjMap.get(keyOf(startPt)) ?? [];
    for (const nextPt of neighbors) {
      const ek = edgeKey(startPt, nextPt);
      if (visitedEdges.has(ek)) continue;

      const loop: [number, number][] = [startPt, nextPt];
      visitedEdges.add(ek);
      let curr = nextPt;

      for (let guard = 0; guard < 5000; guard++) {
        const cNeighbors = adjMap.get(keyOf(curr)) ?? [];
        let advanced = false;
        for (const cand of cNeighbors) {
          const cek = edgeKey(curr, cand);
          if (!visitedEdges.has(cek)) {
            visitedEdges.add(cek);
            loop.push(cand);
            curr = cand;
            advanced = true;
            break;
          }
        }
        if (!advanced || keyOf(curr) === keyOf(startPt)) break;
      }

      if (loop.length > bestRing.length) bestRing = loop;
    }
  }

  if (bestRing.length < 4) {
    return buildFallbackCircle(centerLon, centerLat, Math.max(200, bufferMeters));
  }

  const geoRing: [number, number][] = bestRing.map(([gx, gy]) => [
    Number((minLon + gx * cellLon).toFixed(6)),
    Number((minLat + gy * cellLat).toFixed(6)),
  ]);

  if (
    geoRing[0][0] !== geoRing[geoRing.length - 1][0] ||
    geoRing[0][1] !== geoRing[geoRing.length - 1][1]
  ) {
    geoRing.push(geoRing[0]);
  }

  return chaikinSmooth(geoRing, 2);
}

export async function computeIsochrones(
  graph: RoutingGraphStore,
  profile: OrsProfile,
  req: IsochronesRequest,
) {
  const locations = req.locations;
  if (!Array.isArray(locations) || locations.length === 0 || locations.length > 5) {
    throw new Error('Parameter locations wajib berisi 1 hingga 5 koordinat [lon, lat].');
  }

  let ranges = req.range;
  if (!Array.isArray(ranges) || ranges.length === 0) {
    throw new Error('Parameter range wajib diisi (misalnya [300, 600, 900]).');
  }

  if (req.interval && req.interval > 0 && ranges.length === 1) {
    const maxRange = ranges[0];
    const expanded: number[] = [];
    for (let r = req.interval; r <= maxRange; r += req.interval) {
      expanded.push(r);
    }
    if (expanded.length > 0) ranges = expanded;
  }

  const rangeType = req.range_type ?? 'time';
  ranges = [...new Set(ranges)].filter((r) => r > 0).sort((a, b) => b - a);
  if (ranges.length === 0 || ranges.length > 10) {
    throw new Error('Jumlah interval isokron harus antara 1 hingga 10.');
  }

  const maxAllowed = rangeType === 'time' ? 7200 : 100000;
  if (ranges[0] > maxAllowed) {
    throw new Error(
      rangeType === 'time'
        ? 'Batas maksimum jangkauan waktu isokron adalah 7200 detik (2 jam).'
        : 'Batas maksimum jangkauan jarak isokron adalah 100.000 meter (100 km).',
    );
  }

  const maxRange = ranges[0];
  const locationType = req.location_type ?? 'start';

  const features: Record<string, unknown>[] = [];
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  const bufferMeters =
    profile === 'foot-walking' ? 160 : profile === 'cycling-regular' ? 210 : 260;

  for (let groupIdx = 0; groupIdx < locations.length; groupIdx++) {
    const [lon, lat] = locations[groupIdx];
    const snapped = await graph.snapToNearestNode(lon, lat, profile);
    if (!snapped) {
      throw new Error(`Titik pusat [${lon}, ${lat}] di luar cakupan jaringan jalan PBF.`);
    }

    const startNode = snapped.nodeIndex;
    let centerCoord: [number, number];
    const samplesByRange = new Map<number, { lon: number; lat: number }[]>();

    const nativeSamples = graph.computeIsochroneSamplesNative
      ? await graph.computeIsochroneSamplesNative(
          startNode,
          profile,
          ranges,
          rangeType,
          locationType,
        )
      : null;

    if (nativeSamples) {
      centerCoord = nativeSamples.center;
      for (const [k, v] of nativeSamples.samplesByRange.entries()) {
        samplesByRange.set(k, v);
      }
    } else {
      const hasSyncNode = typeof graph.getNodeSync === 'function';
      const hasSyncEdge = typeof graph.getEdgesSync === 'function';
      const startNodeData = hasSyncNode ? graph.getNodeSync!(startNode) : await graph.getNode(startNode);
      centerCoord = [
        Number(startNodeData.lon.toFixed(6)),
        Number(startNodeData.lat.toFixed(6)),
      ];

      const costs = new Map<number, number>([[startNode, 0]]);
      const visited = new Set<number>();
      const pq = new SimpleMinQueue();
      pq.push(0, startNode);

      const reachableEdges: { edge: GraphEdge; minCost: number; maxCost: number }[] = [];
      const maxExpansions = 250000;
      let expansions = 0;

      while (pq.size > 0 && expansions < maxExpansions) {
        const top = pq.pop();
        if (!top) break;
        const u = top.node;
        if (visited.has(u)) continue;
        visited.add(u);
        expansions++;

        const uCost = costs.get(u) ?? Infinity;
        if (uCost > maxRange) break;

        const edges = hasSyncEdge ? graph.getEdgesSync!(u) : await graph.getEdges(u);
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          if (locationType === 'destination') {
            const revEdges = hasSyncEdge ? graph.getEdgesSync!(e.to) : await graph.getEdges(e.to);
            let rev: GraphEdge | undefined;
            for (let j = 0; j < revEdges.length; j++) {
              const re = revEdges[j];
              if (re.to === u && isEdgeAllowed(re, profile)) {
                rev = re;
                break;
              }
            }
            if (!rev) continue;
            const stepCost =
              rangeType === 'distance' ? rev.distanceMeters : edgeDurationSeconds(rev, profile);
            const nextCost = uCost + stepCost;
            reachableEdges.push({ edge: e, minCost: uCost, maxCost: nextCost });
            if (nextCost <= maxRange && nextCost < (costs.get(e.to) ?? Infinity)) {
              costs.set(e.to, nextCost);
              pq.push(nextCost, e.to);
            }
          } else {
            if (!isEdgeAllowed(e, profile)) continue;
            const stepCost =
              rangeType === 'distance' ? e.distanceMeters : edgeDurationSeconds(e, profile);
            const nextCost = uCost + stepCost;
            reachableEdges.push({ edge: e, minCost: uCost, maxCost: nextCost });
            if (nextCost <= maxRange && nextCost < (costs.get(e.to) ?? Infinity)) {
              costs.set(e.to, nextCost);
              pq.push(nextCost, e.to);
            }
          }
        }
      }

      for (const rVal of ranges) {
        const samples: { lon: number; lat: number }[] = [
          { lon: centerCoord[0], lat: centerCoord[1] },
        ];

        for (const [nodeIdx, cVal] of costs.entries()) {
          if (cVal <= rVal) {
            const n = hasSyncNode ? graph.getNodeSync!(nodeIdx) : await graph.getNode(nodeIdx);
            samples.push({ lon: n.lon, lat: n.lat });
          }
        }

        for (const item of reachableEdges) {
          if (item.minCost <= rVal) {
            const fromNode = hasSyncNode
              ? graph.getNodeSync!(item.edge.from)
              : await graph.getNode(item.edge.from);
            const toNode = hasSyncNode
              ? graph.getNodeSync!(item.edge.to)
              : await graph.getNode(item.edge.to);
            const edgeCostSpan = Math.max(0.001, item.maxCost - item.minCost);
            const frac = Math.min(1, (rVal - item.minCost) / edgeCostSpan);
            const steps = Math.max(1, Math.min(8, Math.ceil((item.edge.distanceMeters * frac) / 60)));
            for (let s = 1; s <= steps; s++) {
              const t = (s / steps) * frac;
              samples.push({
                lon: fromNode.lon + (toNode.lon - fromNode.lon) * t,
                lat: fromNode.lat + (toNode.lat - fromNode.lat) * t,
              });
            }
          }
        }

        samplesByRange.set(rVal, samples);
      }
    }

    for (const rVal of ranges) {
      const samples = samplesByRange.get(rVal) ?? [{ lon: centerCoord[0], lat: centerCoord[1] }];
      const ring = buildStreetHullPolygon(
        samples,
        centerCoord[0],
        centerCoord[1],
        bufferMeters,
      );

      for (const [pLon, pLat] of ring) {
        if (pLon < minLon) minLon = pLon;
        if (pLat < minLat) minLat = pLat;
        if (pLon > maxLon) maxLon = pLon;
        if (pLat > maxLat) maxLat = pLat;
      }

      const areaSqM = polygonAreaSqMeters(ring);
      const speedMps =
        profile === 'foot-walking' ? 1.39 : profile === 'cycling-regular' ? 4.44 : 11.1;
      const theoreticalMaxArea =
        rangeType === 'distance'
          ? Math.PI * rVal * rVal
          : Math.PI * Math.pow(rVal * speedMps, 2);
      const reachFactor = Math.min(
        1,
        Number((areaSqM / Math.max(1, theoreticalMaxArea)).toFixed(4)),
      );

      const props: Record<string, unknown> = {
        group_index: groupIdx,
        value: rVal,
        center: centerCoord,
        area: Number(areaSqM.toFixed(1)),
        reachfactor: reachFactor,
      };

      if (req.attributes?.includes('total_pop')) {
        props.total_pop = Math.round((areaSqM / 1_000_000) * 15200);
      }

      features.push({
        type: 'Feature',
        properties: props,
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      });
    }
  }

  return {
    type: 'FeatureCollection',
    bbox: [minLon, minLat, maxLon, maxLat],
    features,
    metadata: {
      attribution: 'openrouteservice.org | OpenStreetMap contributors',
      service: 'isochrones',
      timestamp: Date.now(),
      query: {
        profile,
        locations,
        range: ranges,
        range_type: rangeType,
        location_type: locationType,
      },
      engine: {
        version: '8.2.0-nusantararoute-csr',
        build_date: graph.metadata.loadedAt,
        graph_date: graph.metadata.loadedAt,
      },
    },
  };
}
