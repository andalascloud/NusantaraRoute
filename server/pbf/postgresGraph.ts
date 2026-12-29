import type { Pool } from 'pg';
import { customOverlayStore } from '../customOverlayStore.ts';
import type {
  BoundingBox,
  GraphEdge,
  GraphNode,
  OrsProfile,
  OsmDatasetMetadata,
  OsmStreetCandidate,
  OverlayGraphData,
  RoutingGraphStore,
  SpatialLocationRecord,
} from '../types.ts';
import { haversineMeters } from './diskCompiler.ts';

const SAFE_DATASET_ID_RE = /^[a-z0-9_-]{1,80}$/;

function assertSafeDatasetId(id: string): string {
  if (!SAFE_DATASET_ID_RE.test(id)) {
    throw new Error(`Dataset ID "${id}" tidak valid.`);
  }
  return id;
}

function profileSqlPredicate(profile: OrsProfile, avoidFeatures: string[]): string {
  let permClause: string;
  switch (profile) {
    case 'driving-car':
      permClause = '(is_ferry = TRUE OR allow_car = TRUE)';
      break;
    case 'driving-hgv':
      permClause = '(is_ferry = TRUE OR allow_hgv = TRUE)';
      break;
    case 'cycling-regular':
      permClause = '(is_ferry = TRUE OR allow_bike = TRUE)';
      break;
    case 'foot-walking':
      permClause = '(is_ferry = TRUE OR allow_foot = TRUE)';
      break;
  }

  const avoidClauses: string[] = [];
  for (const feat of avoidFeatures) {
    if (feat === 'highways') avoidClauses.push('(is_ferry = TRUE OR is_motorway = FALSE)');
    if (feat === 'tollways') avoidClauses.push('(is_ferry = TRUE OR is_toll = FALSE)');
  }

  return avoidClauses.length > 0 ? `${permClause} AND ${avoidClauses.join(' AND ')}` : permClause;
}

function durationSqlExpr(profile: OrsProfile): string {
  switch (profile) {
    case 'driving-car':
      return `CASE WHEN is_ferry THEN distance_m / (LEAST(30, GREATEST(16, COALESCE(NULLIF(speed_kmh, 0), 22))) * 1000.0 / 3600.0) ELSE distance_m / (LEAST(95, GREATEST(12, speed_kmh * 0.8)) * 1000.0 / 3600.0) END`;
    case 'driving-hgv':
      return `CASE WHEN is_ferry THEN distance_m / (LEAST(30, GREATEST(16, COALESCE(NULLIF(speed_kmh, 0), 22))) * 1000.0 / 3600.0) ELSE distance_m / (LEAST(65, GREATEST(10, speed_kmh * 0.65)) * 1000.0 / 3600.0) END`;
    case 'cycling-regular':
      return `CASE WHEN is_ferry THEN distance_m / (LEAST(30, GREATEST(16, COALESCE(NULLIF(speed_kmh, 0), 22))) * 1000.0 / 3600.0) WHEN highway = 'cycleway' THEN distance_m / (19.0 * 1000.0 / 3600.0) WHEN highway IN ('residential', 'living_street') THEN distance_m / (16.0 * 1000.0 / 3600.0) WHEN highway IN ('path', 'track') THEN distance_m / (12.0 * 1000.0 / 3600.0) ELSE distance_m / (15.0 * 1000.0 / 3600.0) END`;
    case 'foot-walking':
      return `CASE WHEN is_ferry THEN distance_m / (LEAST(30, GREATEST(16, COALESCE(NULLIF(speed_kmh, 0), 22))) * 1000.0 / 3600.0) WHEN highway = 'steps' THEN distance_m / (3.2 * 1000.0 / 3600.0) ELSE distance_m / (5.0 * 1000.0 / 3600.0) END`;
  }
}

function weightSqlExpr(
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended',
): string {
  if (preference === 'shortest') {
    return 'distance_m';
  }
  const dur = durationSqlExpr(profile);
  if (preference === 'recommended') {
    if (profile === 'cycling-regular') {
      return `(${dur}) * CASE WHEN highway IN ('trunk', 'primary') THEN 1.35 WHEN highway = 'cycleway' THEN 0.85 ELSE 1.0 END`;
    }
    if (profile === 'foot-walking') {
      return `(${dur}) * CASE WHEN highway IN ('pedestrian', 'footway') THEN 0.88 ELSE 1.0 END`;
    }
  }
  return dur;
}

function aStarFactor(
  profile: OrsProfile,
  preference: 'fastest' | 'shortest' | 'recommended',
): number {
  if (preference === 'shortest') return 109000;
  switch (profile) {
    case 'foot-walking':
      // Ferry edges can reach 30 km/h (8.33 m/s), so keep factor admissible across islands
      return 12500;
    case 'cycling-regular':
      return 12500;
    case 'driving-hgv':
      return 5800;
    case 'driving-car':
      return 4000;
  }
}

function envelopeLiteral(minLon: number, minLat: number, maxLon: number, maxLat: number): string {
  const vals = [minLon, minLat, maxLon, maxLat];
  if (!vals.every((v) => Number.isFinite(v))) {
    throw new Error('Koordinat envelope spasial tidak valid.');
  }
  return `ST_MakeEnvelope(${minLon.toFixed(6)}, ${minLat.toFixed(6)}, ${maxLon.toFixed(6)}, ${maxLat.toFixed(6)}, 4326)`;
}

export class PostgresRoutingGraph implements RoutingGraphStore {
  metadata: OsmDatasetMetadata;
  nodeCount: number;
  edgeCount: number;

  private pool: Pool;
  private safeDatasetId: string;
  private nodeCache = new Map<number, GraphNode>();

  constructor(pool: Pool, metadata: OsmDatasetMetadata) {
    this.pool = pool;
    this.safeDatasetId = assertSafeDatasetId(metadata.id);
    this.metadata = metadata;
    this.nodeCount = metadata.stats.routableNodes;
    this.edgeCount = metadata.stats.routableEdges;
  }

  private cacheNode(node: GraphNode): void {
    if (this.nodeCache.size >= 100000) {
      const firstKey = this.nodeCache.keys().next().value;
      if (firstKey !== undefined) this.nodeCache.delete(firstKey);
    }
    this.nodeCache.set(node.index, node);
  }

  async getNode(index: number): Promise<GraphNode> {
    const cached = this.nodeCache.get(index);
    if (cached) return cached;

    const res = await this.pool.query<{ lon: number; lat: number }>(
      `SELECT lon, lat FROM road_nodes WHERE dataset_id = $1 AND node_idx = $2 LIMIT 1`,
      [this.safeDatasetId, String(Math.trunc(index))],
    );
    const row = res.rows[0];
    if (!row) {
      return { index, lon: this.metadata.center[0], lat: this.metadata.center[1] };
    }
    const node: GraphNode = { index, lon: row.lon, lat: row.lat };
    this.cacheNode(node);
    return node;
  }

  async getEdges(index: number): Promise<GraphEdge[]> {
    const res = await this.pool.query<{
      osm_way_id: string | null;
      target: string;
      distance_m: number;
      speed_kmh: number;
      name: string;
      highway: string;
      allow_car: boolean;
      allow_hgv: boolean;
      allow_bike: boolean;
      allow_foot: boolean;
      is_toll: boolean;
      is_ferry: boolean;
      is_motorway: boolean;
      is_roundabout: boolean;
      x1: number;
      y1: number;
    }>(
      `
      SELECT
        osm_way_id::text AS osm_way_id,
        target::text AS target, distance_m, speed_kmh, name, highway,
        allow_car, allow_hgv, allow_bike, allow_foot,
        is_toll, is_ferry, is_motorway, is_roundabout,
        ST_X(ST_StartPoint(geom)) AS x1,
        ST_Y(ST_StartPoint(geom)) AS y1
      FROM road_edges
      WHERE dataset_id = $1 AND source = $2
      `,
      [this.safeDatasetId, String(Math.trunc(index))],
    );

    return res.rows.map((r) => {
      const wayId = r.osm_way_id ? Number(r.osm_way_id) : undefined;
      return {
        from: index,
        to: Number(r.target),
        distanceMeters: r.distance_m,
        nameId: 0,
        name: customOverlayStore.resolveEdgeStreetName(r.name, wayId, r.x1, r.y1),
        osmWayId: wayId,
        highway: r.highway,
        maxSpeedKmh: r.speed_kmh,
        toll: r.is_toll,
        ferry: r.is_ferry,
        motorway: r.is_motorway,
        roundabout: r.is_roundabout,
        allowCar: r.allow_car,
        allowHgv: r.allow_hgv,
        allowBike: r.allow_bike,
        allowFoot: r.allow_foot,
      };
    });
  }

  async snapToNearestNode(
    lon: number,
    lat: number,
    profile: OrsProfile,
    maxDistanceMeters = 25000,
  ): Promise<{ nodeIndex: number; distanceMeters: number } | null> {
    if (this.nodeCount === 0 || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;

    const perm = profileSqlPredicate(profile, []);
    const client = await this.pool.connect();
    let row: { node_idx: string; lon: number; lat: number; dist_m: number } | undefined;
    try {
      const radii = [0.005, 0.03, 0.25];
      for (const radiusDeg of radii) {
        await client.query('BEGIN');
        await client.query('SET LOCAL statement_timeout = 8000');
        const res = await client.query<{
          node_idx: string;
          lon: number;
          lat: number;
          dist_m: number;
        }>(
          `
          SELECT
            rn.node_idx::text AS node_idx,
            rn.lon,
            rn.lat,
            ST_DistanceSphere(rn.geom, ST_SetSRID(ST_MakePoint($2, $3), 4326)) AS dist_m
          FROM road_nodes rn
          WHERE rn.dataset_id = $1
            AND rn.geom && ST_Expand(ST_SetSRID(ST_MakePoint($2, $3), 4326), $4)
            AND EXISTS (
              SELECT 1 FROM road_edges re
              WHERE re.dataset_id = $1
                AND re.source = rn.node_idx
                AND ${perm}
            )
          ORDER BY rn.geom <-> ST_SetSRID(ST_MakePoint($2, $3), 4326)
          LIMIT 1
          `,
          [this.safeDatasetId, lon, lat, radiusDeg],
        );
        await client.query('COMMIT');
        if (res.rows[0]) {
          row = res.rows[0];
          break;
        }
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    if (!row || row.dist_m > maxDistanceMeters) return null;

    const nodeIndex = Number(row.node_idx);
    this.cacheNode({ index: nodeIndex, lon: row.lon, lat: row.lat });
    return {
      nodeIndex,
      distanceMeters: row.dist_m,
    };
  }

  getOverlay(): OverlayGraphData | null {
    return null;
  }

  private async runPgrAStarQuery(
    edgesSql: string,
    startIdx: number,
    endIdx: number,
    factor: number,
    timeoutMs: number,
  ): Promise<{ edges: GraphEdge[] | null; timedOut: boolean }> {
    const safeTimeoutMs = Math.max(1000, Math.min(60000, Math.trunc(timeoutMs)));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = ${safeTimeoutMs}`);
      const res = await client.query<{
        edge: string;
        node: string;
        osm_way_id: string | null;
        source: string;
        target: string;
        distance_m: number;
        speed_kmh: number;
        name: string;
        highway: string;
        allow_car: boolean;
        allow_hgv: boolean;
        allow_bike: boolean;
        allow_foot: boolean;
        is_toll: boolean;
        is_ferry: boolean;
        is_motorway: boolean;
        is_roundabout: boolean;
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      }>(
        `
        SELECT
          p.edge::text AS edge,
          p.node::text AS node,
          e.osm_way_id::text AS osm_way_id,
          e.source::text AS source,
          e.target::text AS target,
          e.distance_m,
          e.speed_kmh,
          e.name,
          e.highway,
          e.allow_car,
          e.allow_hgv,
          e.allow_bike,
          e.allow_foot,
          e.is_toll,
          e.is_ferry,
          e.is_motorway,
          e.is_roundabout,
          ST_X(ST_StartPoint(e.geom)) AS x1,
          ST_Y(ST_StartPoint(e.geom)) AS y1,
          ST_X(ST_EndPoint(e.geom)) AS x2,
          ST_Y(ST_EndPoint(e.geom)) AS y2
        FROM pgr_aStar(
          $1,
          $2::bigint,
          $3::bigint,
          directed := TRUE,
          heuristic := 4,
          factor := $4::double precision
        ) p
        JOIN road_edges e ON e.dataset_id = $5 AND e.id = p.edge
        WHERE p.edge > 0
        ORDER BY p.seq
        `,
        [edgesSql, String(startIdx), String(endIdx), factor, this.safeDatasetId],
      );
      await client.query('COMMIT');

      if (res.rows.length === 0) return { edges: null, timedOut: false };

      const edges = this.mapPathRows(res.rows);
      return { edges, timedOut: false };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const pgCode = (err as { code?: string }).code;
      if (pgCode === '57014') {
        return { edges: null, timedOut: true };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async runPgrDijkstraQuery(
    edgesSql: string,
    startIdx: number,
    endIdx: number,
    timeoutMs: number,
  ): Promise<{ edges: GraphEdge[] | null; timedOut: boolean }> {
    const safeTimeoutMs = Math.max(1000, Math.min(60000, Math.trunc(timeoutMs)));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = ${safeTimeoutMs}`);
      const res = await client.query<{
        edge: string;
        node: string;
        osm_way_id: string | null;
        source: string;
        target: string;
        distance_m: number;
        speed_kmh: number;
        name: string;
        highway: string;
        allow_car: boolean;
        allow_hgv: boolean;
        allow_bike: boolean;
        allow_foot: boolean;
        is_toll: boolean;
        is_ferry: boolean;
        is_motorway: boolean;
        is_roundabout: boolean;
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      }>(
        `
        SELECT
          p.edge::text AS edge,
          p.node::text AS node,
          e.osm_way_id::text AS osm_way_id,
          e.source::text AS source,
          e.target::text AS target,
          e.distance_m,
          e.speed_kmh,
          e.name,
          e.highway,
          e.allow_car,
          e.allow_hgv,
          e.allow_bike,
          e.allow_foot,
          e.is_toll,
          e.is_ferry,
          e.is_motorway,
          e.is_roundabout,
          ST_X(ST_StartPoint(e.geom)) AS x1,
          ST_Y(ST_StartPoint(e.geom)) AS y1,
          ST_X(ST_EndPoint(e.geom)) AS x2,
          ST_Y(ST_EndPoint(e.geom)) AS y2
        FROM pgr_dijkstra(
          $1,
          $2::bigint,
          $3::bigint,
          directed := TRUE
        ) p
        JOIN road_edges e ON e.dataset_id = $4 AND e.id = p.edge
        WHERE p.edge > 0
        ORDER BY p.seq
        `,
        [edgesSql, String(startIdx), String(endIdx), this.safeDatasetId],
      );
      await client.query('COMMIT');

      if (res.rows.length === 0) return { edges: null, timedOut: false };
      return { edges: this.mapPathRows(res.rows), timedOut: false };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const pgCode = (err as { code?: string }).code;
      if (pgCode === '57014') {
        return { edges: null, timedOut: true };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private mapPathRows(
    rows: Array<{
      osm_way_id: string | null;
      source: string;
      target: string;
      distance_m: number;
      speed_kmh: number;
      name: string;
      highway: string;
      allow_car: boolean;
      allow_hgv: boolean;
      allow_bike: boolean;
      allow_foot: boolean;
      is_toll: boolean;
      is_ferry: boolean;
      is_motorway: boolean;
      is_roundabout: boolean;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }>,
  ): GraphEdge[] {
    const edges: GraphEdge[] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const from = Number(r.source);
      const to = Number(r.target);
      const wayId = r.osm_way_id ? Number(r.osm_way_id) : undefined;
      this.cacheNode({ index: from, lon: r.x1, lat: r.y1 });
      this.cacheNode({ index: to, lon: r.x2, lat: r.y2 });

      edges[i] = {
        from,
        to,
        distanceMeters: r.distance_m,
        nameId: 0,
        name: customOverlayStore.resolveEdgeStreetName(r.name, wayId, r.x1, r.y1),
        osmWayId: wayId,
        highway: r.highway,
        maxSpeedKmh: r.speed_kmh,
        toll: r.is_toll,
        ferry: r.is_ferry,
        motorway: r.is_motorway,
        roundabout: r.is_roundabout,
        allowCar: r.allow_car,
        allowHgv: r.allow_hgv,
        allowBike: r.allow_bike,
        allowFoot: r.allow_foot,
        fromLon: r.x1,
        fromLat: r.y1,
        toLon: r.x2,
        toLat: r.y2,
      };
    }
    return edges;
  }

  private buildCorridorUnionSql(
    permSql: string,
    costExpr: string,
    corridorEnv: string,
    startEnv: string,
    endEnv: string,
    highwayListSql: string,
    includeCoords = true,
  ): string {
    const coordCols = includeCoords
      ? `,
        ST_X(ST_StartPoint(e.geom)) AS x1,
        ST_Y(ST_StartPoint(e.geom)) AS y1,
        ST_X(ST_EndPoint(e.geom)) AS x2,
        ST_Y(ST_EndPoint(e.geom)) AS y2`
      : '';
    return `
      WITH candidate_ids AS (
        SELECT id
        FROM road_edges
        WHERE dataset_id = '${this.safeDatasetId}'
          AND ${permSql}
          AND geom && ${corridorEnv}
          AND (is_ferry = TRUE OR highway IN (${highwayListSql}))
        UNION
        SELECT id
        FROM road_edges
        WHERE dataset_id = '${this.safeDatasetId}'
          AND ${permSql}
          AND geom && ${startEnv}
        UNION
        SELECT id
        FROM road_edges
        WHERE dataset_id = '${this.safeDatasetId}'
          AND ${permSql}
          AND geom && ${endEnv}
      )
      SELECT
        e.id,
        e.source,
        e.target,
        (${costExpr})::double precision AS cost,
        -1.0::double precision AS reverse_cost${coordCols}
      FROM road_edges e
      JOIN candidate_ids c ON c.id = e.id
      WHERE e.dataset_id = '${this.safeDatasetId}'
    `;
  }

  async findShortestPathNative(
    startIdx: number,
    endIdx: number,
    profile: OrsProfile,
    preference: 'fastest' | 'shortest' | 'recommended',
    avoidFeatures: string[],
  ): Promise<GraphEdge[] | null> {
    if (startIdx === endIdx) return [];

    const nStart = await this.getNode(startIdx);
    const nEnd = await this.getNode(endIdx);
    const straightDistM = haversineMeters(nStart.lon, nStart.lat, nEnd.lon, nEnd.lat);
    const spanDeg = Math.max(0.004, straightDistM / 111320);

    const permSql = profileSqlPredicate(profile, avoidFeatures);
    const costExpr = weightSqlExpr(profile, preference);
    const factor = aStarFactor(profile, preference);

    const minLon = Math.min(nStart.lon, nEnd.lon);
    const maxLon = Math.max(nStart.lon, nEnd.lon);
    const minLat = Math.min(nStart.lat, nEnd.lat);
    const maxLat = Math.max(nStart.lat, nEnd.lat);

    const baseSelect = `
      SELECT
        id,
        source,
        target,
        (${costExpr})::double precision AS cost,
        -1.0::double precision AS reverse_cost,
        ST_X(ST_StartPoint(geom)) AS x1,
        ST_Y(ST_StartPoint(geom)) AS y1,
        ST_X(ST_EndPoint(geom)) AS x2,
        ST_Y(ST_EndPoint(geom)) AS y2
      FROM road_edges
      WHERE dataset_id = '${this.safeDatasetId}'
        AND ${permSql}
    `;

    let sawTimeout = false;
    const useRegionalDijkstra = straightDistM <= 80000;

    // Tier 1: Tight primary/secondary arterial + ferry backbone for regional & long routes (> 20 km)
    if (straightDistM > 20000 && !avoidFeatures.includes('highways')) {
      const corridorPad = Math.max(0.18, Math.min(3.5, spanDeg * 0.35));
      const localPad = straightDistM <= 60000 ? 0.035 : 0.06;
      const corridorEnv = envelopeLiteral(
        Math.max(-180, minLon - corridorPad),
        Math.max(-85, minLat - corridorPad),
        Math.min(180, maxLon + corridorPad),
        Math.min(85, maxLat + corridorPad),
      );
      const startEnv = envelopeLiteral(
        nStart.lon - localPad,
        nStart.lat - localPad,
        nStart.lon + localPad,
        nStart.lat + localPad,
      );
      const endEnv = envelopeLiteral(
        nEnd.lon - localPad,
        nEnd.lat - localPad,
        nEnd.lon + localPad,
        nEnd.lat + localPad,
      );

      const primarySql = this.buildCorridorUnionSql(
        permSql,
        costExpr,
        corridorEnv,
        startEnv,
        endEnv,
        `'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link'`,
        !useRegionalDijkstra,
      );

      const tier1 = useRegionalDijkstra
        ? await this.runPgrDijkstraQuery(primarySql, startIdx, endIdx, 12000)
        : await this.runPgrAStarQuery(primarySql, startIdx, endIdx, factor, 15000);
      if (tier1.edges) return tier1.edges;
      if (tier1.timedOut) sawTimeout = true;
    }

    // Tier 2: Expanded arterial + tertiary + ferry corridor (> 20 km)
    if (straightDistM > 20000 && !avoidFeatures.includes('highways')) {
      const corridorPad = Math.max(0.35, Math.min(5.0, spanDeg * 0.45));
      const localPad = straightDistM <= 60000 ? 0.09 : 0.14;
      const corridorEnv = envelopeLiteral(
        Math.max(-180, minLon - corridorPad),
        Math.max(-85, minLat - corridorPad),
        Math.min(180, maxLon + corridorPad),
        Math.min(85, maxLat + corridorPad),
      );
      const startEnv = envelopeLiteral(
        nStart.lon - localPad,
        nStart.lat - localPad,
        nStart.lon + localPad,
        nStart.lat + localPad,
      );
      const endEnv = envelopeLiteral(
        nEnd.lon - localPad,
        nEnd.lat - localPad,
        nEnd.lon + localPad,
        nEnd.lat + localPad,
      );

      const arterialSql = this.buildCorridorUnionSql(
        permSql,
        costExpr,
        corridorEnv,
        startEnv,
        endEnv,
        `'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link'`,
        !useRegionalDijkstra,
      );

      const tier2 = useRegionalDijkstra
        ? await this.runPgrDijkstraQuery(arterialSql, startIdx, endIdx, 20000)
        : await this.runPgrAStarQuery(arterialSql, startIdx, endIdx, factor, 25000);
      if (tier2.edges) return tier2.edges;
      if (tier2.timedOut) sawTimeout = true;
    }

    // Tier 3: Progressive full-detail corridor boxes; use coordinate-free pgr_dijkstra for short routes
    // so PostGIS skips 4x ST_StartPoint/ST_EndPoint calls per scanned edge.
    if (straightDistM <= 150000 || !sawTimeout) {
      const spanDeg = Math.max(0.004, straightDistM / 111320);
      const useDijkstra = straightDistM <= 15000;
      const pads = useDijkstra
        ? [
            Math.max(0.008, Math.min(0.04, spanDeg * 0.45)),
            Math.max(0.03, Math.min(0.12, spanDeg * 1.1)),
            Math.max(0.12, Math.min(0.35, spanDeg * 2.2)),
          ]
        : [Math.max(0.08, Math.min(2.5, spanDeg * 0.35))];

      for (let i = 0; i < pads.length; i++) {
        const detailPad = pads[i];
        const detailEnv = envelopeLiteral(
          Math.max(-180, minLon - detailPad),
          Math.max(-85, minLat - detailPad),
          Math.min(180, maxLon + detailPad),
          Math.min(85, maxLat + detailPad),
        );

        const timeoutMs = i === 0 && useDijkstra ? 10000 : 25000;
        const tier3 = useDijkstra
          ? await this.runPgrDijkstraQuery(
              `
              SELECT
                id,
                source,
                target,
                (${costExpr})::double precision AS cost,
                -1.0::double precision AS reverse_cost
              FROM road_edges
              WHERE dataset_id = '${this.safeDatasetId}'
                AND ${permSql}
                AND geom && ${detailEnv}
              `,
              startIdx,
              endIdx,
              timeoutMs,
            )
          : await this.runPgrAStarQuery(
              `${baseSelect} AND geom && ${detailEnv}`,
              startIdx,
              endIdx,
              factor,
              timeoutMs,
            );
        if (tier3.edges) return tier3.edges;
        if (tier3.timedOut) {
          sawTimeout = true;
          break;
        }
      }
    }

    // Tier 4: Dataset-wide fallback only for smaller graphs to avoid scanning millions of rows
    if (this.edgeCount <= 400_000) {
      const tier4 = await this.runPgrAStarQuery(baseSelect, startIdx, endIdx, factor, 25000);
      if (tier4.edges) return tier4.edges;
      if (tier4.timedOut) sawTimeout = true;
    }

    if (sawTimeout) {
      throw new Error(
        `Pencarian rute (${Math.round(straightDistM / 1000)} km) melewati batas waktu pgRouting. Pastikan indeks spasial PostGIS telah diperbarui dan coba rute yang lebih dekat atau gunakan profil kendaraan lain.`,
      );
    }

    return null;
  }

  async computeMatrixNative(
    profile: OrsProfile,
    snappedNodeIndices: number[],
    sourcePositions: number[],
    destPositions: number[],
  ): Promise<{ durations: (number | null)[][]; distances: (number | null)[][] } | null> {
    const uniqueSrcIds = [...new Set(sourcePositions.map((i) => snappedNodeIndices[i]))];
    const uniqueDstIds = [...new Set(destPositions.map((i) => snappedNodeIndices[i]))];
    const allIds = [...new Set([...uniqueSrcIds, ...uniqueDstIds])];

    if (allIds.length === 1) {
      const durations = sourcePositions.map(() => destPositions.map(() => 0));
      const distances = sourcePositions.map(() => destPositions.map(() => 0));
      return { durations, distances };
    }

    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;

    for (const nid of allIds) {
      const n = await this.getNode(nid);
      if (n.lon < minLon) minLon = n.lon;
      if (n.lat < minLat) minLat = n.lat;
      if (n.lon > maxLon) maxLon = n.lon;
      if (n.lat > maxLat) maxLat = n.lat;
    }

    const maxSpanM = haversineMeters(minLon, minLat, maxLon, maxLat);
    if (maxSpanM >= 35000) {
      // Cross-island / national matrices delegate to hierarchical findShortestPathNative per pair
      return null;
    }

    const permSql = profileSqlPredicate(profile, []);
    const durExpr = durationSqlExpr(profile);
    const matrixPad = Math.max(0.025, Math.min(0.35, (maxSpanM / 111320) * 0.6));
    const env = envelopeLiteral(
      minLon - matrixPad,
      minLat - matrixPad,
      maxLon + matrixPad,
      maxLat + matrixPad,
    );

    const durEdgesSql = `
      SELECT id, source, target, (${durExpr})::double precision AS cost, -1.0::double precision AS reverse_cost
      FROM road_edges
      WHERE dataset_id = '${this.safeDatasetId}' AND ${permSql} AND geom && ${env}
    `;
    const distEdgesSql = `
      SELECT id, source, target, distance_m::double precision AS cost, -1.0::double precision AS reverse_cost
      FROM road_edges
      WHERE dataset_id = '${this.safeDatasetId}' AND ${permSql} AND geom && ${env}
    `;

    const idStrings = allIds.map((v) => String(Math.trunc(v)));
    const [durRes, distRes] = await Promise.all([
      this.pool.query<{ start_vid: string; end_vid: string; agg_cost: number }>(
        `SELECT start_vid::text AS start_vid, end_vid::text AS end_vid, agg_cost FROM pgr_dijkstraCostMatrix($1, $2::bigint[], TRUE)`,
        [durEdgesSql, idStrings],
      ),
      this.pool.query<{ start_vid: string; end_vid: string; agg_cost: number }>(
        `SELECT start_vid::text AS start_vid, end_vid::text AS end_vid, agg_cost FROM pgr_dijkstraCostMatrix($1, $2::bigint[], TRUE)`,
        [distEdgesSql, idStrings],
      ),
    ]);

    const durLookup = new Map<string, number>();
    for (const r of durRes.rows) {
      durLookup.set(`${r.start_vid}:${r.end_vid}`, r.agg_cost);
    }
    const distLookup = new Map<string, number>();
    for (const r of distRes.rows) {
      distLookup.set(`${r.start_vid}:${r.end_vid}`, r.agg_cost);
    }

    const durations: (number | null)[][] = [];
    const distances: (number | null)[][] = [];

    for (const sPos of sourcePositions) {
      const sNode = snappedNodeIndices[sPos];
      const durRow: (number | null)[] = [];
      const distRow: (number | null)[] = [];
      for (const dPos of destPositions) {
        const dNode = snappedNodeIndices[dPos];
        if (sNode === dNode) {
          durRow.push(0);
          distRow.push(0);
        } else {
          const key = `${sNode}:${dNode}`;
          const dv = durLookup.get(key);
          const distV = distLookup.get(key);
          durRow.push(dv !== undefined && Number.isFinite(dv) ? dv : null);
          distRow.push(distV !== undefined && Number.isFinite(distV) ? distV : null);
        }
      }
      durations.push(durRow);
      distances.push(distRow);
    }

    return { durations, distances };
  }

  async computeIsochroneSamplesNative(
    startIdx: number,
    profile: OrsProfile,
    ranges: number[],
    rangeType: 'time' | 'distance',
    locationType: 'start' | 'destination',
  ): Promise<{
    center: [number, number];
    samplesByRange: Map<number, { lon: number; lat: number }[]>;
  } | null> {
    if (ranges.length === 0) return null;

    const centerNode = await this.getNode(startIdx);
    const center: [number, number] = [
      Number(centerNode.lon.toFixed(6)),
      Number(centerNode.lat.toFixed(6)),
    ];

    const maxRange = Math.max(...ranges);
    const maxDistM = rangeType === 'distance' ? maxRange : maxRange * 28;
    const padDeg = Math.min(2.0, Math.max(0.02, (maxDistM / 111320) * 1.4));
    const env = envelopeLiteral(
      centerNode.lon - padDeg,
      centerNode.lat - padDeg,
      centerNode.lon + padDeg,
      centerNode.lat + padDeg,
    );

    const permSql = profileSqlPredicate(profile, []);
    const costExpr = rangeType === 'distance' ? 'distance_m' : durationSqlExpr(profile);

    const edgesSql =
      locationType === 'destination'
        ? `SELECT id, target AS source, source AS target, (${costExpr})::double precision AS cost, -1.0::double precision AS reverse_cost FROM road_edges WHERE dataset_id = '${this.safeDatasetId}' AND ${permSql} AND geom && ${env}`
        : `SELECT id, source, target, (${costExpr})::double precision AS cost, -1.0::double precision AS reverse_cost FROM road_edges WHERE dataset_id = '${this.safeDatasetId}' AND ${permSql} AND geom && ${env}`;

    const res = await this.pool.query<{
      node: string;
      agg_cost: number;
      lon: number;
      lat: number;
    }>(
      `
      SELECT d.node::text AS node, d.agg_cost, rn.lon, rn.lat
      FROM pgr_drivingDistance($1, $2::bigint, $3::double precision, TRUE) d
      JOIN road_nodes rn ON rn.dataset_id = $4 AND rn.node_idx = d.node
      `,
      [edgesSql, String(Math.trunc(startIdx)), maxRange, this.safeDatasetId],
    );

    const samplesByRange = new Map<number, { lon: number; lat: number }[]>();
    for (const rVal of ranges) {
      const list: { lon: number; lat: number }[] = [{ lon: center[0], lat: center[1] }];
      for (const row of res.rows) {
        if (row.agg_cost <= rVal) {
          list.push({ lon: row.lon, lat: row.lat });
        }
      }
      samplesByRange.set(rVal, list);
    }

    return { center, samplesByRange };
  }

  private mapLocationRow(r: {
    id: string;
    osm_id: string;
    osm_type: string;
    name: string;
    label: string;
    lon: number;
    lat: number;
    layer: string;
    street: string | null;
    housenumber: string | null;
    district: string | null;
    city: string | null;
    country: string | null;
    category_group: string;
    category_id: number;
    category_name: string;
    tags: Record<string, string>;
  }): SpatialLocationRecord {
    return {
      id: r.id,
      osmId: Number(r.osm_id),
      osmType: r.osm_type === 'way' ? 'way' : 'node',
      name: r.name,
      label: r.label,
      lon: r.lon,
      lat: r.lat,
      layer: r.layer,
      street: r.street ?? undefined,
      housenumber: r.housenumber ?? undefined,
      district: r.district ?? undefined,
      city: r.city ?? undefined,
      country: r.country ?? undefined,
      categoryGroup: r.category_group,
      categoryId: r.category_id,
      categoryName: r.category_name,
      tags: r.tags ?? {},
    };
  }

  async searchLocations(
    query: string,
    options: {
      size?: number;
      focusLon?: number;
      focusLat?: number;
      layers?: string[];
    } = {},
  ): Promise<{ record: SpatialLocationRecord; score: number }[]> {
    const clean = query.trim().toLowerCase();
    if (!clean) return [];
    const size = Math.min(50, Math.max(1, options.size ?? 10));
    const layers = options.layers?.length ? options.layers : null;
    const hasFocus =
      options.focusLon !== undefined &&
      options.focusLat !== undefined &&
      Number.isFinite(options.focusLon) &&
      Number.isFinite(options.focusLat);

    const res = await this.pool.query<{
      id: string;
      osm_id: string;
      osm_type: string;
      name: string;
      label: string;
      lon: number;
      lat: number;
      layer: string;
      street: string | null;
      housenumber: string | null;
      district: string | null;
      city: string | null;
      country: string | null;
      category_group: string;
      category_id: number;
      category_name: string;
      tags: Record<string, string>;
      score: number;
    }>(
      `
      SELECT
        id, osm_id::text AS osm_id, osm_type, name, label, lon, lat, layer,
        street, housenumber, district, city, country,
        category_group, category_id, category_name, tags,
        LEAST(1.0,
          (CASE
            WHEN lower(name) = $2 THEN 1.0
            WHEN lower(name) LIKE $3 THEN 0.88
            WHEN lower(name) LIKE $4 THEN 0.72
            ELSE 0.52
          END)
          + CASE WHEN layer IN ('venue', 'locality') THEN 0.08 ELSE 0.0 END
          + CASE
              WHEN $6::boolean THEN GREATEST(0.0, 0.12 - (ST_DistanceSphere(geom, ST_SetSRID(ST_MakePoint($7, $8), 4326)) / 1000.0) * 0.005)
              ELSE 0.0
            END
        ) AS score
      FROM locations
      WHERE dataset_id = $1
        AND (lower(name) LIKE $4 OR lower(label) LIKE $4)
        AND ($5::text[] IS NULL OR layer = ANY($5::text[]))
      ORDER BY score DESC
      LIMIT $9
      `,
      [
        this.safeDatasetId,
        clean,
        `${clean}%`,
        `%${clean}%`,
        layers,
        hasFocus,
        hasFocus ? options.focusLon : 0,
        hasFocus ? options.focusLat : 0,
        Math.min(100, size * 2),
      ],
    );

    const osmResults = res.rows.map((r) => ({
      record: this.mapLocationRow(r),
      score: Number(r.score.toFixed(3)),
    }));
    return customOverlayStore.mergeSearchLocations(osmResults, query, options);
  }

  async reverseLocations(
    lon: number,
    lat: number,
    options: {
      size?: number;
      radiusKm?: number;
      layers?: string[];
    } = {},
  ): Promise<{ record: SpatialLocationRecord; distM: number }[]> {
    const size = Math.min(25, Math.max(1, options.size ?? 5));
    const radiusM = (options.radiusKm ?? 3) * 1000;
    const expandDeg = Math.max(0.02, (radiusM / 111320) * 1.4);
    const layers = options.layers?.length ? options.layers : null;

    const res = await this.pool.query<{
      id: string;
      osm_id: string;
      osm_type: string;
      name: string;
      label: string;
      lon: number;
      lat: number;
      layer: string;
      street: string | null;
      housenumber: string | null;
      district: string | null;
      city: string | null;
      country: string | null;
      category_group: string;
      category_id: number;
      category_name: string;
      tags: Record<string, string>;
      dist_m: number;
    }>(
      `
      SELECT
        id, osm_id::text AS osm_id, osm_type, name, label, lon, lat, layer,
        street, housenumber, district, city, country,
        category_group, category_id, category_name, tags,
        ST_DistanceSphere(geom, ST_SetSRID(ST_MakePoint($2, $3), 4326)) AS dist_m
      FROM locations
      WHERE dataset_id = $1
        AND geom && ST_Expand(ST_SetSRID(ST_MakePoint($2, $3), 4326), $4)
        AND ($5::text[] IS NULL OR layer = ANY($5::text[]))
      ORDER BY geom <-> ST_SetSRID(ST_MakePoint($2, $3), 4326)
      LIMIT $6
      `,
      [this.safeDatasetId, lon, lat, expandDeg, layers, size * 3],
    );

    const osmResults = res.rows
      .filter((r) => r.dist_m <= radiusM)
      .map((r) => ({
        record: this.mapLocationRow(r),
        distM: r.dist_m,
      }));
    return customOverlayStore.mergeReverseLocations(osmResults, lon, lat, options);
  }

  async getPois(
    filter: {
      bbox?: [[number, number], [number, number]];
      categoryIds?: number[];
      categoryGroupIds?: number[];
      names?: string[];
    } = {},
  ): Promise<SpatialLocationRecord[]> {
    const hasBbox = Boolean(filter.bbox);
    const [[minLon, minLat], [maxLon, maxLat]] = filter.bbox ?? [
      [-180, -85],
      [180, 85],
    ];
    const catIds = filter.categoryIds?.length ? filter.categoryIds : null;
    const grpIds = filter.categoryGroupIds?.length ? filter.categoryGroupIds : null;
    const namePatterns = filter.names?.length
      ? filter.names.map((n) => `%${n.toLowerCase()}%`)
      : null;

    const res = await this.pool.query<{
      id: string;
      osm_id: string;
      osm_type: string;
      name: string;
      label: string;
      lon: number;
      lat: number;
      layer: string;
      street: string | null;
      housenumber: string | null;
      district: string | null;
      city: string | null;
      country: string | null;
      category_group: string;
      category_id: number;
      category_name: string;
      tags: Record<string, string>;
    }>(
      `
      SELECT
        id, osm_id::text AS osm_id, osm_type, name, label, lon, lat, layer,
        street, housenumber, district, city, country,
        category_group, category_id, category_name, tags
      FROM locations
      WHERE dataset_id = $1
        AND layer = 'venue'
        AND ($2::boolean = FALSE OR geom && ST_MakeEnvelope($3, $4, $5, $6, 4326))
        AND ($7::integer[] IS NULL OR category_id = ANY($7::integer[]))
        AND ($8::integer[] IS NULL OR ((category_id / 10) * 10) = ANY($8::integer[]))
        AND ($9::text[] IS NULL OR lower(name) LIKE ANY($9::text[]))
      LIMIT 1500
      `,
      [
        this.safeDatasetId,
        hasBbox,
        minLon,
        minLat,
        maxLon,
        maxLat,
        catIds,
        grpIds,
        namePatterns,
      ],
    );

    const osmPois = res.rows.map((r) => this.mapLocationRow(r));
    return customOverlayStore.mergePois(osmPois, filter);
  }

  async lookupRawOsmPois(query: string, limit = 30): Promise<SpatialLocationRecord[]> {
    const clean = query.trim().toLowerCase();
    const safeLimit = Math.min(60, Math.max(1, limit));
    const res = await this.pool.query<{
      id: string;
      osm_id: string;
      osm_type: string;
      name: string;
      label: string;
      lon: number;
      lat: number;
      layer: string;
      street: string | null;
      housenumber: string | null;
      district: string | null;
      city: string | null;
      country: string | null;
      category_group: string;
      category_id: number;
      category_name: string;
      tags: Record<string, string>;
    }>(
      `
      SELECT
        id, osm_id::text AS osm_id, osm_type, name, label, lon, lat, layer,
        street, housenumber, district, city, country,
        category_group, category_id, category_name, tags
      FROM locations
      WHERE dataset_id = $1
        AND layer = 'venue'
        AND ($2 = '' OR lower(name) LIKE $3 OR lower(label) LIKE $3)
      ORDER BY CASE WHEN $2 <> '' AND lower(name) LIKE $4 THEN 0 ELSE 1 END, name ASC
      LIMIT $5
      `,
      [this.safeDatasetId, clean, `%${clean}%`, `${clean}%`, safeLimit],
    );
    return res.rows.map((r) => this.mapLocationRow(r));
  }

  async lookupRawOsmStreets(query: string, limit = 30): Promise<OsmStreetCandidate[]> {
    const clean = query.trim().toLowerCase();
    const safeLimit = Math.min(60, Math.max(1, limit));
    const res = await this.pool.query<{
      osm_way_id: string | null;
      name: string;
      highway: string;
      lon: number;
      lat: number;
    }>(
      `
      SELECT DISTINCT ON (COALESCE(osm_way_id, 0), name)
        osm_way_id::text AS osm_way_id,
        name,
        highway,
        ST_X(ST_StartPoint(geom)) AS lon,
        ST_Y(ST_StartPoint(geom)) AS lat
      FROM road_edges
      WHERE dataset_id = $1
        AND is_ferry = FALSE
        AND name <> ''
        AND ($2 = '' OR lower(name) LIKE $3)
      ORDER BY COALESCE(osm_way_id, 0), name, id
      LIMIT $4
      `,
      [this.safeDatasetId, clean, `%${clean}%`, safeLimit],
    );

    return res.rows.map((r) => ({
      osmWayId: r.osm_way_id ? Number(r.osm_way_id) : null,
      name: r.name,
      highway: r.highway,
      lon: Number(r.lon.toFixed(6)),
      lat: Number(r.lat.toFixed(6)),
    }));
  }

  async getNetworkGeoJson(
    bbox?: BoundingBox,
    limitEdges = 2500,
  ): Promise<{ type: 'FeatureCollection'; features: Record<string, unknown>[] }> {
    const target = bbox ?? this.metadata.bbox;
    const spanDeg = Math.max(target.maxLon - target.minLon, target.maxLat - target.minLat);
    const arterialOnly = spanDeg > 5.0;

    const res = await this.pool.query<{
      osm_way_id: string | null;
      name: string;
      highway: string;
      speed_kmh: number;
      is_toll: boolean;
      is_ferry: boolean;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }>(
      `
      SELECT
        osm_way_id::text AS osm_way_id,
        name, highway, speed_kmh, is_toll, is_ferry,
        ST_X(ST_StartPoint(geom)) AS x1,
        ST_Y(ST_StartPoint(geom)) AS y1,
        ST_X(ST_EndPoint(geom)) AS x2,
        ST_Y(ST_EndPoint(geom)) AS y2
      FROM road_edges
      WHERE dataset_id = $1
        AND source < target
        AND geom && ST_MakeEnvelope($2, $3, $4, $5, 4326)
        AND ($6::boolean = FALSE OR is_ferry = TRUE OR highway IN ('motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary'))
      LIMIT $7
      `,
      [
        this.safeDatasetId,
        target.minLon,
        target.minLat,
        target.maxLon,
        target.maxLat,
        arterialOnly,
        Math.min(5000, Math.max(50, limitEdges)),
      ],
    );

    return {
      type: 'FeatureCollection',
      features: res.rows.map((r) => {
        const wayId = r.osm_way_id ? Number(r.osm_way_id) : undefined;
        return {
          type: 'Feature',
          properties: {
            name: customOverlayStore.resolveEdgeStreetName(r.name, wayId, r.x1, r.y1),
            osmWayId: wayId ?? null,
            highway: r.highway,
            maxspeed: r.speed_kmh,
            toll: r.is_toll,
            ferry: r.is_ferry,
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [r.x1, r.y1],
              [r.x2, r.y2],
            ],
          },
        };
      }),
    };
  }

  async getSamplePoints(): Promise<[number, number][]> {
    if (this.metadata.samplePoints && this.metadata.samplePoints.length > 0) {
      return this.metadata.samplePoints;
    }
    return [this.metadata.center];
  }

  close(): void {
    this.nodeCache.clear();
  }
}
