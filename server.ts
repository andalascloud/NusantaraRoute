import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { apiKeyStore } from './server/apiKeyStore.ts';
import {
  extractBearerToken,
  getAuthStatus,
  loginWithCredentials,
  requireAdminAuth,
  requireAdminOrApiKey,
  requireAuth,
  requireRole,
  resolveRequestAuthContext,
  revokeUserToken,
  setupInitialAdmin,
  type RequestAuthContext,
} from './server/auth.ts';
import { cacheStore } from './server/cacheStore.ts';
import { customLayerStore } from './server/customLayerStore.ts';
import { customOverlayStore } from './server/customOverlayStore.ts';
import { BASE_PBF_DIR, datasetManager } from './server/datasetManager.ts';
import { dropLegacyRoutingTables, inspectLegacyRoutingTables } from './server/db/schema.ts';
import { queryPois, reverseGeocode, searchGeocode } from './server/engine/geocodePois.ts';
import { computeDirections, computeMatrix } from './server/engine/graphRouter.ts';
import { computeIsochrones } from './server/engine/isochrones.ts';
import { solveOptimization } from './server/engine/vrpSolver.ts';
import { parseCustomLayerFile } from './server/layerImporter.ts';
import { systemLogStore } from './server/logStore.ts';
import { metricsCollector } from './server/metricsCollector.ts';
import { pmtilesService } from './server/pmtilesService.ts';
import { normalizeApiRoute, requestStatsStore } from './server/requestStatsStore.ts';
import { buildSpatialV1Router } from './server/spatialApiRouter.ts';
import type {
  ApiStatCategory,
  BoundingBox,
  LogLevel,
  LogService,
  OrsProfile,
  UserRole,
} from './server/types.ts';
import { userStore } from './server/userStore.ts';
import {
  computeDirectionsValhalla,
  computeIsochronesValhalla,
  computeMatrixValhalla,
  computeOptimizationValhalla,
  computeSnapValhalla,
  probeValhallaStatus,
  shouldUseValhalla,
} from './server/valhallaClient.ts';
import { buildMapStyleJson, generateVectorTile } from './server/vectorTileService.ts';

const PORT = 3000;

const QGIS_PROFILE_ALIASES: Record<string, OrsProfile> = {
  'driving-car': 'driving-car',
  'driving-hgv': 'driving-hgv',
  'cycling-regular': 'cycling-regular',
  'cycling-road': 'cycling-regular',
  'cycling-mountain': 'cycling-regular',
  'cycling-electric': 'cycling-regular',
  'foot-walking': 'foot-walking',
  'foot-hiking': 'foot-walking',
  wheelchair: 'foot-walking',
};

function assertProfile(raw: string): OrsProfile {
  const mapped = QGIS_PROFILE_ALIASES[raw];
  if (!mapped) {
    throw new Error(
      `Profil "${raw}" tidak didukung. Gunakan salah satu dari: ${Object.keys(QGIS_PROFILE_ALIASES).join(', ')}.`,
    );
  }
  return mapped;
}

function getEngineVersion(): string {
  return datasetManager.getStorageStatus().storageMode === 'postgres-pgrouting'
    ? '8.1.0-nusantararoute-pgrouting'
    : '8.1.0-nusantararoute-csr';
}

function hashCacheKey(tag: string, payload: unknown): string {
  const digest = crypto
    .createHash('sha1')
    .update(JSON.stringify(payload))
    .digest('hex');
  return `${tag}:${digest}`;
}

function resolveLogService(category: ApiStatCategory): LogService {
  if (
    category === 'routing' ||
    category === 'matrix' ||
    category === 'isochrones' ||
    category === 'snap' ||
    category === 'export' ||
    category === 'optimization'
  ) {
    return 'routing';
  }
  if (category === 'geocode' || category === 'pois' || category === 'spatial_api') {
    return 'spatial';
  }
  if (category === 'tiles') return 'tiles';
  if (category === 'datasets') return 'datasets';
  if (category === 'admin') return 'auth';
  if (category === 'stats') return 'monitoring';
  return 'system';
}

function isRoutingTimeoutError(err: unknown): boolean {
  const pgCode = (err as { code?: string } | null)?.code;
  if (pgCode === '57014') return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('batas waktu pgrouting') || msg.includes('statement timeout');
}

function sendOrsError(res: express.Response, status: number, code: number, message: string) {
  res.locals.errorMessage = message.slice(0, 300);
  res.locals.orsErrorCode = code;
  res.status(status).json({
    error: {
      code,
      message,
    },
    info: {
      engine: { version: getEngineVersion() },
      timestamp: Date.now(),
    },
  });
}

function buildOrsRouter(options: { isSubMount?: boolean } = {}): express.Router {
  const router = express.Router();

  // Wildcard CORS strictly for open ORS v2 / QGIS ORS Tools endpoints
  router.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Accept, X-Requested-With, Origin, User-Agent, x-api-key',
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  if (options.isSubMount) {
    router.get('/', (_req, res) => {
      const graph = datasetManager.getActiveGraph();
      res.json({
        status: 'ready',
        service: 'NusantaraRoute ORS v2',
        engine: { version: getEngineVersion() },
        dataset: graph.metadata.id,
      });
    });
  }

  const sendHealth = (_req: express.Request, res: express.Response) => {
    res.json({ status: 'ready' });
  };
  router.get('/v2/health', sendHealth);
  router.get('/health', sendHealth);

  const sendStatus = (_req: express.Request, res: express.Response) => {
    const graph = datasetManager.getActiveGraph();
    res.json({
      engine: {
        version: getEngineVersion(),
        build_date: graph.metadata.loadedAt,
      },
      storage: datasetManager.getStorageStatus(),
      services: ['routing', 'isochrones', 'matrix', 'snap', 'optimization', 'geocode', 'pois'],
      languages: ['id', 'en'],
      profiles: Object.keys(QGIS_PROFILE_ALIASES).reduce<Record<string, unknown>>((acc, p) => {
        acc[p] = {
          profiles: p,
          creation_date: graph.metadata.loadedAt,
          limits: {
            maximum_waypoints: 50,
            maximum_routes: 1,
          },
        };
        return acc;
      }, {}),
      dataset: graph.metadata,
    });
  };
  router.get('/v2/status', sendStatus);
  router.get('/status', sendStatus);

  // 1. Directions (with Redis Cache)
  const handleDirectionsGet = async (req: express.Request, res: express.Response) => {
    try {
      const profile = assertProfile(req.params.profile);
      const startStr = String(req.query.start || '');
      const endStr = String(req.query.end || '');
      const parsePair = (s: string): [number, number] => {
        const parts = s.split(',').map((n) => Number(n.trim()));
        if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
          throw new Error('Parameter query start dan end wajib berformat "lon,lat".');
        }
        return [parts[0], parts[1]];
      };
      const language = typeof req.query.language === 'string' ? req.query.language : 'id';
      const coordinates = [parsePair(startStr), parsePair(endStr)];
      const graph = datasetManager.getActiveGraph();

      const useValhalla = await shouldUseValhalla();
      const cacheKey = hashCacheKey('dir-get', {
        engine: useValhalla ? 'valhalla' : 'disk-csr',
        ds: graph.metadata.id,
        profile,
        coordinates,
        language,
      });
      const cached = await cacheStore.getJson<Record<string, unknown>>('route', cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
        res.json(cached);
        return;
      }

      let result: unknown;
      if (useValhalla) {
        const vRes = await computeDirectionsValhalla(profile, { coordinates, language }, 'geojson');
        result = vRes.result;
        res.locals.perfMeta = vRes.timing;
      } else {
        result = await computeDirections(
          graph,
          profile,
          { coordinates, language },
          'geojson',
          (timing) => {
            res.locals.perfMeta = timing;
          },
        );
      }
      await cacheStore.setJson('route', cacheKey, result, 300);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.json(result);
    } catch (err) {
      if (isRoutingTimeoutError(err)) {
        sendOrsError(res, 504, 2004, (err as Error).message);
      } else {
        sendOrsError(res, 400, 2000, (err as Error).message);
      }
    }
  };
  router.get('/v2/directions/:profile', handleDirectionsGet);
  router.get('/v2/directions/:profile/geojson', handleDirectionsGet);

  function escapeXml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  const handleDirectionsPost = (format: 'json' | 'geojson' | 'gpx') => {
    return async (req: express.Request, res: express.Response) => {
      try {
        const profile = assertProfile(req.params.profile);
        const graph = datasetManager.getActiveGraph();
        const targetFormat = format === 'gpx' ? 'geojson' : format;
        const useValhalla = await shouldUseValhalla();
        const cacheKey = hashCacheKey('dir-post', {
          engine: useValhalla ? 'valhalla' : 'disk-csr',
          ds: graph.metadata.id,
          profile,
          format: targetFormat,
          body: req.body ?? {},
        });

        let result = await cacheStore.getJson<unknown>('route', cacheKey);
        if (result) {
          res.setHeader('X-Cache', 'HIT');
        } else {
          if (useValhalla) {
            const vRes = await computeDirectionsValhalla(profile, req.body ?? {}, targetFormat);
            result = vRes.result;
            res.locals.perfMeta = vRes.timing;
          } else {
            result = await computeDirections(
              graph,
              profile,
              req.body ?? {},
              targetFormat,
              (timing) => {
                res.locals.perfMeta = timing;
              },
            );
          }
          await cacheStore.setJson('route', cacheKey, result, 300);
          res.setHeader('X-Cache', 'MISS');
        }

        if (format === 'gpx') {
          const fc = result as {
            features?: Array<{
              geometry?: { coordinates?: [number, number][] };
              properties?: {
                segments?: Array<{
                  steps?: Array<{
                    instruction?: string;
                    name?: string;
                    way_points?: [number, number];
                  }>;
                }>;
              };
            }>;
          };
          const feat = fc.features?.[0];
          const coords = feat?.geometry?.coordinates ?? [];
          const steps = feat?.properties?.segments?.flatMap((s) => s.steps ?? []) ?? [];
          const rtepts = steps
            .map((st) => {
              const wpIdx = st.way_points?.[0] ?? 0;
              const pt = coords[wpIdx];
              if (!pt) return '';
              return `    <rtept lat="${pt[1]}" lon="${pt[0]}"><name>${escapeXml(st.name || '-')}</name><desc>${escapeXml(st.instruction || '')}</desc></rtept>`;
            })
            .filter(Boolean)
            .join('\n');
          const trkpts = coords
            .map(([lon, lat]) => `      <trkpt lat="${lat}" lon="${lon}"/>`)
            .join('\n');
          const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="NusantaraRoute" xmlns="http://www.topografix.com/GPX/1/1">\n  <metadata><name>NusantaraRoute ${escapeXml(profile)}</name><time>${new Date().toISOString()}</time></metadata>\n  <rte>\n    <name>${escapeXml(profile)}</name>\n${rtepts}\n  </rte>\n  <trk>\n    <name>Route Track</name>\n    <trkseg>\n${trkpts}\n    </trkseg>\n  </trk>\n</gpx>`;
          res.setHeader('Content-Type', 'application/gpx+xml; charset=utf-8');
          res.send(gpx);
          return;
        }
        if (format === 'geojson') {
          res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
        }
        res.json(result);
      } catch (err) {
        if (isRoutingTimeoutError(err)) {
          sendOrsError(res, 504, 2004, (err as Error).message);
        } else {
          sendOrsError(res, 400, 2003, (err as Error).message);
        }
      }
    };
  };

  router.post('/v2/directions/:profile', handleDirectionsPost('json'));
  router.post('/v2/directions/:profile/json', handleDirectionsPost('json'));
  router.post('/v2/directions/:profile/geojson', handleDirectionsPost('geojson'));
  router.post('/v2/directions/:profile/gpx', handleDirectionsPost('gpx'));

  // 1b. Export (/v2/export/{profile}, /json, /topojson)
  const handleExport = (format: 'json' | 'topojson') => {
    return async (req: express.Request, res: express.Response) => {
      try {
        const profile = assertProfile(req.params.profile);
        const graph = datasetManager.getActiveGraph();
        const body = req.body ?? {};
        let bbox: BoundingBox | undefined;
        if (Array.isArray(body.bbox)) {
          if (
            body.bbox.length === 2 &&
            Array.isArray(body.bbox[0]) &&
            Array.isArray(body.bbox[1])
          ) {
            const minLon = Number(body.bbox[0][0]);
            const minLat = Number(body.bbox[0][1]);
            const maxLon = Number(body.bbox[1][0]);
            const maxLat = Number(body.bbox[1][1]);
            if ([minLon, minLat, maxLon, maxLat].every((n) => Number.isFinite(n))) {
              bbox = { minLon, minLat, maxLon, maxLat };
            }
          } else if (body.bbox.length === 4) {
            const nums = body.bbox.map((n: unknown) => Number(n));
            if (nums.every((n: number) => Number.isFinite(n))) {
              bbox = { minLon: nums[0], minLat: nums[1], maxLon: nums[2], maxLat: nums[3] };
            }
          }
        }
        if (!bbox) {
          const [cLon, cLat] = graph.metadata.center;
          bbox = {
            minLon: cLon - 0.05,
            minLat: cLat - 0.05,
            maxLon: cLon + 0.05,
            maxLat: cLat + 0.05,
          };
        }

        const network = await graph.getNetworkGeoJson(bbox, 4000);
        const nodeIdByCoord = new Map<string, number>();
        const nodes: { nodeId: number; location: [number, number] }[] = [];
        const edges: {
          fromId: number;
          toId: number;
          weight: number;
          extra: Record<string, unknown>;
        }[] = [];
        const arcs: [number, number][][] = [];
        const geometries: Record<string, unknown>[] = [];

        const getOrAddNode = (lon: number, lat: number): number => {
          const key = `${lon.toFixed(6)},${lat.toFixed(6)}`;
          const existing = nodeIdByCoord.get(key);
          if (existing !== undefined) return existing;
          const id = nodes.length + 1;
          nodeIdByCoord.set(key, id);
          nodes.push({ nodeId: id, location: [Number(lon.toFixed(6)), Number(lat.toFixed(6))] });
          return id;
        };

        for (const feat of network.features) {
          const geom = feat.geometry as { coordinates?: [number, number][] } | undefined;
          const props = (feat.properties as Record<string, unknown>) ?? {};
          const coords = geom?.coordinates;
          if (!coords || coords.length < 2) continue;
          const hw = String(props.highway ?? '');
          if (profile === 'driving-car' && (hw === 'footway' || hw === 'steps' || hw === 'cycleway')) {
            continue;
          }
          if (profile === 'foot-walking' && hw === 'motorway') {
            continue;
          }
          const startPt = coords[0];
          const endPt = coords[coords.length - 1];
          const fromId = getOrAddNode(startPt[0], startPt[1]);
          const toId = getOrAddNode(endPt[0], endPt[1]);
          const arcIdx = arcs.length;
          arcs.push(coords);
          geometries.push({
            type: 'LineString',
            arcs: [arcIdx],
            properties: props,
          });
          edges.push({
            fromId,
            toId,
            weight: 1,
            extra: props,
          });
        }

        if (format === 'topojson') {
          res.json({
            type: 'Topology',
            bbox: [bbox.minLon, bbox.minLat, bbox.maxLon, bbox.maxLat],
            objects: {
              network: {
                type: 'GeometryCollection',
                geometries,
              },
            },
            arcs,
          });
          return;
        }

        res.json({
          nodes,
          edges,
          nodesCount: nodes.length,
          edgesCount: edges.length,
          metadata: {
            attribution: 'openrouteservice.org | OpenStreetMap contributors',
            service: 'export',
            profile,
            timestamp: Date.now(),
            bbox,
            engine: {
              version: getEngineVersion(),
              build_date: graph.metadata.loadedAt,
              graph_date: graph.metadata.loadedAt,
            },
          },
        });
      } catch (err) {
        sendOrsError(res, 400, 7003, (err as Error).message);
      }
    };
  };
  router.post('/v2/export/:profile', handleExport('json'));
  router.post('/v2/export/:profile/json', handleExport('json'));
  router.post('/v2/export/:profile/topojson', handleExport('topojson'));

  // 2. Matrix (with Redis Cache)
  const handleMatrix = async (req: express.Request, res: express.Response) => {
    try {
      const profile = assertProfile(req.params.profile);
      const graph = datasetManager.getActiveGraph();
      const useValhalla = await shouldUseValhalla();
      const cacheKey = hashCacheKey('matrix', {
        engine: useValhalla ? 'valhalla' : 'disk-csr',
        ds: graph.metadata.id,
        profile,
        body: req.body ?? {},
      });
      const cached = await cacheStore.getJson<Record<string, unknown>>('route', cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.json(cached);
        return;
      }

      const result = useValhalla
        ? await computeMatrixValhalla(profile, req.body ?? {})
        : await computeMatrix(graph, profile, req.body ?? {});
      await cacheStore.setJson('route', cacheKey, result, 300);
      res.setHeader('X-Cache', 'MISS');
      res.json(result);
    } catch (err) {
      sendOrsError(res, 400, 6003, (err as Error).message);
    }
  };
  router.post('/v2/matrix/:profile', handleMatrix);
  router.post('/v2/matrix/:profile/json', handleMatrix);

  // 3. Isochrones (with Redis Cache)
  const handleIsochrones = async (req: express.Request, res: express.Response) => {
    try {
      const profile = assertProfile(req.params.profile);
      const graph = datasetManager.getActiveGraph();
      const useValhalla = await shouldUseValhalla();
      const cacheKey = hashCacheKey('iso', {
        engine: useValhalla ? 'valhalla' : 'disk-csr',
        ds: graph.metadata.id,
        profile,
        body: req.body ?? {},
      });
      const cached = await cacheStore.getJson<Record<string, unknown>>('route', cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
        res.json(cached);
        return;
      }

      const result = useValhalla
        ? await computeIsochronesValhalla(profile, req.body ?? {})
        : await computeIsochrones(graph, profile, req.body ?? {});
      await cacheStore.setJson('route', cacheKey, result, 300);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.json(result);
    } catch (err) {
      sendOrsError(res, 400, 3003, (err as Error).message);
    }
  };
  router.post('/v2/isochrones/:profile', handleIsochrones);
  router.post('/v2/isochrones/:profile/json', handleIsochrones);
  router.post('/v2/isochrones/:profile/geojson', handleIsochrones);

  // 3b. Snap (used by QGIS ORS Tools v2.0+)
  const handleSnap = (format: 'json' | 'geojson') => {
    return async (req: express.Request, res: express.Response) => {
      try {
        const profile = assertProfile(req.params.profile);
        const body = req.body ?? {};
        const locations = body.locations;
        if (!Array.isArray(locations) || locations.length === 0 || locations.length > 5000) {
          throw new Error('Parameter locations wajib berupa daftar koordinat [lon, lat].');
        }
        const rawRadius = Number(body.radius);
        const maxRadiusM = Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 5000;
        const graph = datasetManager.getActiveGraph();

        const useValhalla = await shouldUseValhalla();
        let snappedResults: (
          | { location: [number, number]; name: string; snapped_distance: number }
          | null
        )[];

        if (useValhalla) {
          const vSnap = await computeSnapValhalla(
            profile,
            locations as [number, number][],
            maxRadiusM,
          );
          snappedResults = vSnap.locations;
        } else {
          snappedResults = [];
          for (let i = 0; i < locations.length; i++) {
            const pt = locations[i];
            if (!Array.isArray(pt) || pt.length < 2) {
              snappedResults.push(null);
              continue;
            }
            const lon = Number(pt[0]);
            const lat = Number(pt[1]);
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
              snappedResults.push(null);
              continue;
            }
            const snap = await graph.snapToNearestNode(lon, lat, profile);
            if (!snap || snap.distanceMeters > maxRadiusM) {
              snappedResults.push(null);
              continue;
            }
            const node = await graph.getNode(snap.nodeIndex);
            const edges = await graph.getEdges(snap.nodeIndex);
            const firstNamed = edges.find((e) => e.name && e.name !== 'Jalan Tanpa Nama');
            snappedResults.push({
              location: [Number(node.lon.toFixed(6)), Number(node.lat.toFixed(6))],
              name: firstNamed?.name ?? '',
              snapped_distance: Number(snap.distanceMeters.toFixed(2)),
            });
          }
        }

        const metadata = {
          attribution: useValhalla
            ? 'Valhalla Routing Engine | OpenStreetMap contributors'
            : 'openrouteservice.org | OpenStreetMap contributors',
          service: 'snap',
          timestamp: Date.now(),
          query: {
            locations,
            profile,
            format,
            radius: maxRadiusM,
            ...(body.id !== undefined ? { id: body.id } : {}),
          },
          engine: {
            version: useValhalla ? 'valhalla-direct-pbf' : getEngineVersion(),
            build_date: graph.metadata.loadedAt,
            graph_date: graph.metadata.loadedAt,
          },
        };

        if (format === 'geojson') {
          res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
          const features = snappedResults.map((item, idx) =>
            item
              ? {
                  type: 'Feature',
                  geometry: { type: 'Point', coordinates: item.location },
                  properties: {
                    source_id: idx,
                    name: item.name,
                    snapped_distance: item.snapped_distance,
                  },
                }
              : {
                  type: 'Feature',
                  geometry: null,
                  properties: { source_id: idx },
                },
          );
          res.json({ type: 'FeatureCollection', features, metadata });
          return;
        }

        res.json({ locations: snappedResults, metadata });
      } catch (err) {
        sendOrsError(res, 400, 8003, (err as Error).message);
      }
    };
  };
  router.post('/v2/snap/:profile', handleSnap('json'));
  router.post('/v2/snap/:profile/json', handleSnap('json'));
  router.post('/v2/snap/:profile/geojson', handleSnap('geojson'));

  // 4. Optimization (VRP)
  const handleOptimization = async (req: express.Request, res: express.Response) => {
    try {
      const useValhalla = await shouldUseValhalla();
      const result = useValhalla
        ? await computeOptimizationValhalla(req.body ?? {})
        : await solveOptimization(datasetManager.getActiveGraph(), req.body ?? {});
      res.json(result);
    } catch (err) {
      sendOrsError(res, 400, 5003, (err as Error).message);
    }
  };
  router.post('/optimization', handleOptimization);
  router.post('/v2/optimization', handleOptimization);
  router.post('/vroom/v0', handleOptimization);

  // 5. Geocode (ORS / Pelias v1 Search, Autocomplete, Structured, Reverse - with Redis Cache)
  const handleGeocodeSearch = async (req: express.Request, res: express.Response) => {
    try {
      const text = String(req.query.text ?? req.body?.text ?? '').trim();
      const graph = datasetManager.getActiveGraph();
      if (!text) {
        res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
        res.json({
          geocoding: {
            version: '0.2',
            attribution: 'openrouteservice.org | OpenStreetMap contributors',
            query: { text: '', size: 10 },
            timestamp: Date.now(),
          },
          type: 'FeatureCollection',
          features: [],
          bbox: [
            graph.metadata.bbox.minLon,
            graph.metadata.bbox.minLat,
            graph.metadata.bbox.maxLon,
            graph.metadata.bbox.maxLat,
          ],
        });
        return;
      }
      const size = Number(req.query.size ?? req.body?.size ?? 10);
      const rawFocusLon = req.query['focus.point.lon'] ?? req.body?.['focus.point.lon'];
      const rawFocusLat = req.query['focus.point.lat'] ?? req.body?.['focus.point.lat'];
      const parsedFocusLon = rawFocusLon !== undefined && rawFocusLon !== '' ? Number(rawFocusLon) : NaN;
      const parsedFocusLat = rawFocusLat !== undefined && rawFocusLat !== '' ? Number(rawFocusLat) : NaN;
      const focusLon = Number.isFinite(parsedFocusLon) ? parsedFocusLon : undefined;
      const focusLat = Number.isFinite(parsedFocusLat) ? parsedFocusLat : undefined;
      const layersRaw = req.query.layers
        ? String(req.query.layers)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

      const safeSize = Number.isFinite(size) ? size : 10;
      const cacheKey = hashCacheKey('geo-search', {
        ds: graph.metadata.id,
        text: text.toLowerCase(),
        size: safeSize,
        focusLon: focusLon !== undefined ? Number(focusLon.toFixed(3)) : null,
        focusLat: focusLat !== undefined ? Number(focusLat.toFixed(3)) : null,
        layers: layersRaw ?? null,
      });

      const cached = await cacheStore.getJson<Record<string, unknown>>('geocode', cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
        res.json(cached);
        return;
      }

      const result = await searchGeocode(graph, text, {
        size: safeSize,
        focusLon,
        focusLat,
        layers: layersRaw,
      });
      await cacheStore.setJson('geocode', cacheKey, result, 300);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.json(result);
    } catch (err) {
      sendOrsError(res, 400, 4001, (err as Error).message);
    }
  };
  const handleGeocodeStructured = async (req: express.Request, res: express.Response) => {
    const parts = [
      req.query.address ?? req.body?.address,
      req.query.neighbourhood ?? req.body?.neighbourhood,
      req.query.borough ?? req.body?.borough,
      req.query.locality ?? req.body?.locality,
      req.query.county ?? req.body?.county,
      req.query.region ?? req.body?.region,
      req.query.country ?? req.body?.country,
      req.query.text ?? req.body?.text,
    ]
      .map((v) => (typeof v === 'string' ? v.trim() : ''))
      .filter(Boolean);
    req.query.text = parts.join(' ');
    return handleGeocodeSearch(req, res);
  };
  router.get('/geocode/search', handleGeocodeSearch);
  router.post('/geocode/search', handleGeocodeSearch);
  router.get('/v2/geocode/search', handleGeocodeSearch);
  router.post('/v2/geocode/search', handleGeocodeSearch);
  router.get('/geocode/search/structured', handleGeocodeStructured);
  router.post('/geocode/search/structured', handleGeocodeStructured);
  router.get('/v2/geocode/search/structured', handleGeocodeStructured);
  router.post('/v2/geocode/search/structured', handleGeocodeStructured);
  router.get('/geocode/autocomplete', handleGeocodeSearch);
  router.post('/geocode/autocomplete', handleGeocodeSearch);
  router.get('/v2/geocode/autocomplete', handleGeocodeSearch);
  router.post('/v2/geocode/autocomplete', handleGeocodeSearch);
  router.get('/pelias/v1/search', handleGeocodeSearch);
  router.post('/pelias/v1/search', handleGeocodeSearch);
  router.get('/pelias/v1/autocomplete', handleGeocodeSearch);
  router.post('/pelias/v1/autocomplete', handleGeocodeSearch);
  router.get('/pelias/v1/search/structured', handleGeocodeStructured);
  router.post('/pelias/v1/search/structured', handleGeocodeStructured);

  const handleGeocodeReverse = async (req: express.Request, res: express.Response) => {
    try {
      const lon = Number(req.query['point.lon'] ?? req.query.lon ?? req.body?.['point.lon']);
      const lat = Number(req.query['point.lat'] ?? req.query.lat ?? req.body?.['point.lat']);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
        throw new Error('Parameter point.lon dan point.lat wajib berupa koordinat valid.');
      }
      const size = Number(req.query.size ?? req.body?.size ?? 5);
      const radiusKm = Number(req.query['boundary.circle.radius'] ?? req.body?.['boundary.circle.radius'] ?? 3);
      const graph = datasetManager.getActiveGraph();
      const safeSize = Number.isFinite(size) ? size : 5;
      const safeRadiusKm = Number.isFinite(radiusKm) ? radiusKm : 3;

      const cacheKey = hashCacheKey('geo-rev', {
        ds: graph.metadata.id,
        lon: Number(lon.toFixed(5)),
        lat: Number(lat.toFixed(5)),
        size: safeSize,
        radiusKm: safeRadiusKm,
      });
      const cached = await cacheStore.getJson<Record<string, unknown>>('geocode', cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
        res.json(cached);
        return;
      }

      const result = await reverseGeocode(graph, lon, lat, {
        size: safeSize,
        radiusKm: safeRadiusKm,
      });
      await cacheStore.setJson('geocode', cacheKey, result, 300);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.json(result);
    } catch (err) {
      sendOrsError(res, 400, 4002, (err as Error).message);
    }
  };
  router.get('/geocode/reverse', handleGeocodeReverse);
  router.post('/geocode/reverse', handleGeocodeReverse);
  router.get('/v2/geocode/reverse', handleGeocodeReverse);
  router.post('/v2/geocode/reverse', handleGeocodeReverse);
  router.get('/pelias/v1/reverse', handleGeocodeReverse);
  router.post('/pelias/v1/reverse', handleGeocodeReverse);

  // 6. POIs (ORS + OpenPOIService v0 - with Redis Cache)
  const handlePois = async (req: express.Request, res: express.Response) => {
    try {
      const graph = datasetManager.getActiveGraph();
      const body = req.body ?? { request: 'pois' };
      const cacheKey = hashCacheKey('pois', { ds: graph.metadata.id, body });
      const cached = await cacheStore.getJson<Record<string, unknown>>('geocode', cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
        res.json(cached);
        return;
      }

      const result = await queryPois(graph, body);
      await cacheStore.setJson('geocode', cacheKey, result, 300);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.json(result);
    } catch (err) {
      sendOrsError(res, 400, 4003, (err as Error).message);
    }
  };
  router.post('/pois', handlePois);
  router.post('/v2/pois', handlePois);
  router.post('/openpoiservice/v0/pois', handlePois);

  if (options.isSubMount) {
    router.use((req, res) => {
      sendOrsError(res, 404, 404, `Endpoint ORS tidak ditemukan: ${req.method} ${req.originalUrl}`);
    });
  }

  return router;
}

async function startServer() {
  await datasetManager.init();

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '5mb' }));

  // Normalize duplicate slashes and accidental /v2/v2 prefix from custom QGIS Base URLs
  app.use((req, _res, next) => {
    const qIdx = req.url.indexOf('?');
    const rawPath = qIdx >= 0 ? req.url.slice(0, qIdx) : req.url;
    const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
    let cleanPath = rawPath.replace(/\/{2,}/g, '/');
    cleanPath = cleanPath.replace(/^\/ors\/openrouteservice(\/|$)/, '/openrouteservice$1');
    cleanPath = cleanPath.replace(/^\/openrouteservice\/openrouteservice(\/|$)/, '/openrouteservice$1');
    cleanPath = cleanPath.replace(/^\/openrouteservice\/v2\/v2(\/|$)/, '/openrouteservice/v2$1');
    cleanPath = cleanPath.replace(/^\/ors\/v2\/v2(\/|$)/, '/ors/v2$1');
    cleanPath = cleanPath.replace(/^\/v2\/v2(\/|$)/, '/v2$1');
    if (cleanPath !== rawPath) {
      req.url = cleanPath + query;
    }
    next();
  });

  // Persistent API request telemetry + centralized structured logging middleware
  app.use((req, res, next) => {
    const routeMeta = normalizeApiRoute(req.method, req.originalUrl || req.url);
    if (!routeMeta) {
      next();
      return;
    }
    const requestId = crypto.randomUUID().slice(0, 12);
    res.setHeader('X-Request-Id', requestId);
    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const existingCtx = res.locals.authContext as RequestAuthContext | undefined;
      const resolvedCtx = existingCtx ?? resolveRequestAuthContext(req);
      if (!existingCtx && resolvedCtx.kind === 'api_key' && resolvedCtx.apiKeyId) {
        apiKeyStore.recordUsage(resolvedCtx.apiKeyId);
      }

      metricsCollector.recordHttpSample(elapsedMs, res.statusCode);
      requestStatsStore.record({
        method: req.method,
        endpointKey: routeMeta.endpointKey,
        category: routeMeta.category,
        statusCode: res.statusCode,
        durationMs: elapsedMs,
        authKind: resolvedCtx.kind,
      });

      const cleanPath = (req.originalUrl || req.url).split('?')[0];
      const isPollingNoise =
        res.statusCode < 400 &&
        req.method === 'GET' &&
        (cleanPath.startsWith('/api/monitoring/') ||
          cleanPath.startsWith('/api/stats/') ||
          cleanPath === '/api/datasets/compile-status' ||
          cleanPath === '/api/auth/status' ||
          cleanPath === '/metrics');

      if (!isPollingNoise) {
        const level: LogLevel =
          res.statusCode >= 500
            ? 'error'
            : res.statusCode >= 400 || elapsedMs > 1500
              ? 'warn'
              : 'info';
        const actor =
          resolvedCtx.user?.username ??
          (resolvedCtx.apiKeyName ? `key:${resolvedCtx.apiKeyName}` : 'public');
        const cacheHeader = res.getHeader('X-Cache');
        const statusSummary =
          res.statusCode === 504
            ? 'Timeout mesin routing'
            : res.statusCode >= 500
              ? 'Kesalahan server'
              : res.statusCode >= 400
                ? 'Permintaan ditolak / tidak valid'
                : elapsedMs > 1500
                  ? 'Respons lambat'
                  : 'OK';

        const perfMeta = res.locals.perfMeta as Record<string, unknown> | undefined;
        const errorMessage = res.locals.errorMessage as string | undefined;
        const orsErrorCode = res.locals.orsErrorCode as number | undefined;
        systemLogStore.record({
          level,
          service: resolveLogService(routeMeta.category),
          message: `${req.method} ${routeMeta.endpointKey} -> HTTP ${res.statusCode} (${statusSummary})`,
          requestId,
          method: req.method,
          path: cleanPath,
          statusCode: res.statusCode,
          durationMs: elapsedMs,
          actor,
          meta: {
            category: routeMeta.category,
            endpointKey: routeMeta.endpointKey,
            ...(cacheHeader ? { cache: String(cacheHeader) } : {}),
            ...(perfMeta ? { timing: perfMeta } : {}),
            ...(errorMessage ? { error: errorMessage } : {}),
            ...(orsErrorCode !== undefined ? { errorCode: orsErrorCode } : {}),
          },
        });
      }
    });
    next();
  });

  // Prometheus text exposition endpoint
  app.get('/metrics', async (_req, res) => {
    try {
      const body = await metricsCollector.renderPrometheusMetrics();
      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(body);
    } catch (err) {
      systemLogStore.error('monitoring', `Gagal merender Prometheus metrics: ${(err as Error).message}`);
      res.status(500).type('text/plain').send('# error collecting metrics\n');
    }
  });

  const upload = multer({
    dest: datasetManager.getTempDir(),
    limits: {
      fileSize: 25 * 1024 * 1024, // 25 MB max HTTP browser upload; larger files placed in data/pbf/
    },
  });

  // =========================================================================
  // SELF-HOSTED MVT VECTOR TILE SERVER (/tiles/* - zero external tile deps)
  // =========================================================================
  app.use('/tiles', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const maplibreWorkerPath = path.resolve(
    process.cwd(),
    'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs',
  );
  app.get('/tiles/maplibre-gl-worker.mjs', (_req, res) => {
    if (!fs.existsSync(maplibreWorkerPath)) {
      res.status(404).type('text/plain').send('MapLibre worker script not found');
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(maplibreWorkerPath);
  });

  app.get('/tiles/style.json', (req, res) => {
    const theme = req.query.theme === 'dark' ? 'dark' : 'light';
    const datasetId = typeof req.query.ds === 'string' && req.query.ds.trim() ? req.query.ds.trim() : undefined;

    let origin: string | null = null;
    if (typeof req.query.origin === 'string' && req.query.origin.trim()) {
      try {
        const parsed = new URL(req.query.origin.trim());
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          origin = parsed.origin;
        }
      } catch {
        origin = null;
      }
    }

    if (!origin) {
      const fwdProto = req.headers['x-forwarded-proto'];
      const proto =
        typeof fwdProto === 'string' && fwdProto.trim()
          ? fwdProto.split(',')[0].trim()
          : req.protocol || 'http';
      const fwdHost = req.headers['x-forwarded-host'];
      const host =
        typeof fwdHost === 'string' && fwdHost.trim()
          ? fwdHost.split(',')[0].trim()
          : req.get('host') || `localhost:${PORT}`;
      origin = `${proto}://${host}`;
    }

    res.setHeader('Cache-Control', 'no-cache');
    res.json(buildMapStyleJson(origin, theme, datasetId));
  });

  app.get('/tiles/:z/:x/:y.pbf', async (req, res) => {
    try {
      const z = Number(req.params.z);
      const x = Number(req.params.x);
      const y = Number(req.params.y);
      if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) {
        res.status(400).json({ error: 'Koordinat tile z/x/y wajib bilangan bulat.' });
        return;
      }

      const graph = datasetManager.getActiveGraph();
      const tileKey = `${graph.metadata.id}:${z}:${x}:${y}`;
      const cachedBuf = await cacheStore.getBuffer('tile', tileKey);
      if (cachedBuf) {
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('Content-Type', 'application/vnd.mapbox-vector-tile');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(cachedBuf);
        return;
      }

      const tileBuf = await generateVectorTile(graph, datasetManager.getPgPool(), z, x, y);
      await cacheStore.setBuffer('tile', tileKey, tileBuf, 600);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Content-Type', 'application/vnd.mapbox-vector-tile');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(tileBuf);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Public ORS v2, OpenPOIService, VROOM, and Pelias endpoints (open for QGIS ORS Tools)
  app.use('/openrouteservice', buildOrsRouter({ isSubMount: true }));
  app.use('/ors', buildOrsRouter({ isSubMount: true }));
  app.use('/', buildOrsRouter({ isSubMount: false }));
  app.use(['/v2', '/pelias', '/openpoiservice', '/vroom'], (req, res) => {
    sendOrsError(res, 404, 404, `Endpoint ORS tidak ditemukan: ${req.method} ${req.originalUrl}`);
  });

  // =========================================================================
  // MULTI-USER AUTH & SESSION ENDPOINTS
  // =========================================================================
  app.get('/api/auth/status', async (req, res) => {
    try {
      const token = extractBearerToken(req);
      const status = await getAuthStatus(token);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/setup', async (req, res) => {
    try {
      const username = typeof req.body?.username === 'string' ? req.body.username : 'admin';
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName : undefined;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const clientKey = req.ip || 'local';
      const issued = await setupInitialAdmin({ username, displayName, password }, clientKey);
      systemLogStore.info('auth', `Akun Administrator awal "${issued.user.username}" berhasil dibuat.`, {
        actor: issued.user.username,
      });
      res.status(201).json(issued);
    } catch (err) {
      const msg = (err as Error).message;
      systemLogStore.warn('auth', `Gagal setup admin awal: ${msg}`);
      const code = msg.includes('sudah') ? 409 : 400;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const rawUser = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    try {
      const username = typeof req.body?.username === 'string' ? req.body.username : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const clientKey = req.ip || 'local';
      const issued = await loginWithCredentials({ username, password }, clientKey);
      systemLogStore.info('auth', `Login berhasil untuk "${issued.user.username}" (${issued.user.role}).`, {
        actor: issued.user.username,
      });
      res.json(issued);
    } catch (err) {
      systemLogStore.warn('auth', `Login gagal untuk "${rawUser || '-'}": ${(err as Error).message}`, {
        actor: rawUser || 'anonymous',
      });
      res.status(401).json({ error: (err as Error).message });
    }
  });

  app.get('/api/auth/me', requireAuth, (_req, res) => {
    const ctx = res.locals.authContext as RequestAuthContext;
    res.json({ user: ctx.user });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractBearerToken(req);
    revokeUserToken(token);
    res.json({ ok: true });
  });

  // =========================================================================
  // INTEGRATED SPATIAL SEARCH FOR MAPLIBRE CONSOLE (Auth Required + Cached)
  // =========================================================================
  app.get('/api/spatial/search', requireAuth, async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const typeRaw = typeof req.query.type === 'string' ? req.query.type : 'all';
      const type =
        typeRaw === 'poi' || typeRaw === 'street' || typeRaw === 'osm' ? typeRaw : 'all';
      const limit = Math.min(40, Math.max(1, Number(req.query.limit ?? 20) || 20));
      const rawFocusLon = req.query.focusLon;
      const rawFocusLat = req.query.focusLat;
      const focusLon =
        rawFocusLon !== undefined && rawFocusLon !== '' && Number.isFinite(Number(rawFocusLon))
          ? Number(rawFocusLon)
          : undefined;
      const focusLat =
        rawFocusLat !== undefined && rawFocusLat !== '' && Number.isFinite(Number(rawFocusLat))
          ? Number(rawFocusLat)
          : undefined;

      if (!q) {
        res.json({ query: '', type, total: 0, items: [] });
        return;
      }

      const graph = datasetManager.getActiveGraph();
      const cacheKey = hashCacheKey('spatial-search', {
        ds: graph.metadata.id,
        q: q.toLowerCase(),
        type,
        limit,
        focusLon: focusLon !== undefined ? Number(focusLon.toFixed(3)) : null,
        focusLat: focusLat !== undefined ? Number(focusLat.toFixed(3)) : null,
      });

      const cached = await cacheStore.getJson<Record<string, unknown>>('geocode', cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.json(cached);
        return;
      }

      const layers =
        type === 'poi'
          ? ['venue']
          : type === 'street'
            ? ['street']
            : undefined;

      const locMatches = await graph.searchLocations(q, {
        size: limit,
        focusLon,
        focusLat,
        layers,
      });

      type SpatialResultItem = {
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
      };

      const items: SpatialResultItem[] = [];
      const seenKeys = new Set<string>();

      for (const m of locMatches) {
        const rec = m.record;
        if (type === 'osm' && rec.customSource === 'custom') continue;
        const kind: SpatialResultItem['kind'] =
          rec.layer === 'street' ? 'street' : rec.layer === 'address' ? 'address' : 'poi';
        const dedupeKey = `${kind}:${rec.name.toLowerCase()}:${rec.lon.toFixed(3)},${rec.lat.toFixed(3)}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        items.push({
          id: rec.id,
          kind,
          name: rec.name,
          label: rec.label,
          lon: rec.lon,
          lat: rec.lat,
          category: rec.categoryName || (kind === 'street' ? 'Jalan' : 'Lokasi'),
          source: rec.customSource ?? 'osm',
          score: m.score,
          highway: rec.tags?.highway,
          street: rec.street,
          city: rec.city,
        });
      }

      if ((type === 'all' || type === 'street' || type === 'osm') && items.length < limit) {
        const streetCandidates = (await graph.lookupRawOsmStreets?.(q, Math.min(15, limit))) ?? [];
        for (const st of streetCandidates) {
          const resolvedName = customOverlayStore.resolveEdgeStreetName(
            st.name,
            st.osmWayId,
            st.lon,
            st.lat,
          );
          const isOverridden = resolvedName !== st.name;
          const dedupeKey = `street:${resolvedName.toLowerCase()}:${st.lon.toFixed(3)},${st.lat.toFixed(3)}`;
          if (seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);
          items.push({
            id: st.osmWayId ? `osm:way:${st.osmWayId}` : `street:${resolvedName}:${st.lon.toFixed(4)}`,
            kind: 'street',
            name: resolvedName,
            label: `${resolvedName} (${st.highway})`,
            lon: st.lon,
            lat: st.lat,
            category: `Jalan (${st.highway})`,
            source: isOverridden ? 'override' : 'osm',
            score: resolvedName.toLowerCase().startsWith(q.toLowerCase()) ? 0.82 : 0.64,
            highway: st.highway,
            street: resolvedName,
          });
        }
      }

      items.sort((a, b) => b.score - a.score);
      const payload = {
        query: q,
        type,
        total: Math.min(limit, items.length),
        items: items.slice(0, limit),
      };
      await cacheStore.setJson('geocode', cacheKey, payload, 180);
      res.setHeader('X-Cache', 'MISS');
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // =========================================================================
  // DATASETS & COMPILER ROUTES (Mandatory Login; Admin-Only Mutations)
  // =========================================================================
  app.get('/api/datasets', requireAuth, async (_req, res) => {
    const ctx = res.locals.authContext as RequestAuthContext;
    const isAdmin = ctx.user?.role === 'admin';
    const activeGraph = datasetManager.getActiveGraph();
    const datasets = await datasetManager.listDatasets();
    const activeSamplePoints = await activeGraph.getSamplePoints();

    if (!isAdmin) {
      res.json({
        active: {
          ...activeGraph.metadata,
          samplePoints: activeSamplePoints,
        },
        datasets,
        storage: datasetManager.getStorageStatus(),
      });
      return;
    }

    const localFiles = await datasetManager.scanLocalPbfFiles();
    res.json({
      active: {
        ...activeGraph.metadata,
        samplePoints: activeSamplePoints,
      },
      datasets,
      localFiles,
      compileStatus: datasetManager.getCompileStatus(),
      pbfDirectory: BASE_PBF_DIR,
      storage: datasetManager.getStorageStatus(),
    });
  });

  app.get('/api/datasets/local-files', requireRole('admin'), async (_req, res) => {
    const localFiles = await datasetManager.scanLocalPbfFiles();
    res.json({
      pbfDirectory: BASE_PBF_DIR,
      localFiles,
    });
  });

  app.post('/api/datasets/compile-local', requireRole('admin'), async (req, res) => {
    try {
      const filename = typeof req.body?.filename === 'string' ? req.body.filename : '';
      const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
      if (!filename) {
        res.status(400).json({ error: 'Parameter filename wajib diisi.' });
        return;
      }
      const status = await datasetManager.startCompileLocalFile(filename, name);
      res.status(202).json({ status });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/datasets/compile-status', requireRole('admin'), (_req, res) => {
    res.json({ status: datasetManager.getCompileStatus() });
  });

  app.get('/api/datasets/active/network', requireAuth, async (req, res) => {
    try {
      let bbox: BoundingBox | undefined;
      if (typeof req.query.bbox === 'string') {
        const parts = req.query.bbox.split(',').map((n) => Number(n.trim()));
        if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
          bbox = {
            minLon: parts[0],
            minLat: parts[1],
            maxLon: parts[2],
            maxLat: parts[3],
          };
        }
      }
      const geojson = await datasetManager.getActiveNetworkGeoJson(bbox);
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.json(geojson);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/datasets/sample/download', requireAuth, (req, res) => {
    const kind = req.query.kind === 'interisland' ? 'interisland' : 'jakarta';
    const filePath = datasetManager.getSampleFilePath(kind);
    const filename =
      kind === 'interisland' ? 'nusantara-lintas-pulau.osm.pbf' : 'jakarta-pusat.osm.pbf';
    res.download(filePath, filename);
  });

  app.post('/api/datasets/upload', requireRole('admin'), upload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Tidak ada file .osm.pbf yang diunggah.' });
      return;
    }
    try {
      const customName = typeof req.body?.name === 'string' ? req.body.name : undefined;
      const metadata = await datasetManager.uploadAndActivate(
        file.path,
        file.originalname,
        customName,
      );
      res.status(201).json({ dataset: metadata });
    } catch (err) {
      await fs.promises.unlink(file.path).catch(() => undefined);
      res.status(400).json({
        error: (err as Error).message || 'Gagal mengurai file .osm.pbf.',
      });
    }
  });

  app.post('/api/datasets/:id/activate', requireRole('admin'), async (req, res) => {
    try {
      const metadata = await datasetManager.activateDataset(req.params.id);
      res.json({ dataset: metadata });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/datasets/:id', requireRole('admin'), async (req, res) => {
    try {
      await datasetManager.deleteDataset(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Active POI category catalog for logged-in Console filter dropdowns
  app.get('/api/poi-categories', requireAuth, (_req, res) => {
    res.json({ categories: customOverlayStore.listCategories(false) });
  });

  // =========================================================================
  // ADMIN USER MANAGEMENT (RBAC: Admin Only) & CACHE CONTROL
  // =========================================================================
  app.get('/api/admin/users', requireRole('admin'), (_req, res) => {
    res.json({ users: userStore.listUsers() });
  });

  app.post('/api/admin/users', requireRole('admin'), async (req, res) => {
    try {
      const username = typeof req.body?.username === 'string' ? req.body.username : '';
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName : undefined;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const role = req.body?.role as UserRole;
      const user = await userStore.createUser({ username, displayName, password, role });
      res.status(201).json({ user });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('sudah terdaftar') ? 409 : 400).json({ error: msg });
    }
  });

  app.patch('/api/admin/users/:id', requireRole('admin'), async (req, res) => {
    try {
      const actor = (res.locals.authContext as RequestAuthContext).user;
      const id = decodeURIComponent(req.params.id);
      const user = await userStore.updateUser(
        id,
        {
          displayName: typeof req.body?.displayName === 'string' ? req.body.displayName : undefined,
          role: req.body?.role as UserRole | undefined,
          isActive: typeof req.body?.isActive === 'boolean' ? req.body.isActive : undefined,
          password: typeof req.body?.password === 'string' ? req.body.password : undefined,
        },
        actor?.id,
      );
      res.json({ user });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/admin/users/:id', requireRole('admin'), async (req, res) => {
    try {
      const actor = (res.locals.authContext as RequestAuthContext).user;
      await userStore.deleteUser(decodeURIComponent(req.params.id), actor?.id);
      res.json({ ok: true });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/admin/cache/flush', requireRole('admin'), async (_req, res) => {
    const actor = (res.locals.authContext as RequestAuthContext).user?.username ?? 'admin';
    await cacheStore.flushAll();
    systemLogStore.info('cache', `Cache Tile MVT, Geocode, dan Routing di-flush oleh ${actor}.`, {
      actor,
    });
    res.json({ ok: true, cache: cacheStore.getStats() });
  });

  // Protected OSM Lookup (raw PBF POIs & streets for Admin/Editor/API Key)
  app.get('/api/admin/osm-lookup', requireAdminOrApiKey('spatial:read'), async (req, res) => {
    try {
      const type = req.query.type === 'street' ? 'street' : 'poi';
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const limit = Math.min(60, Math.max(1, Number(req.query.limit ?? 30) || 30));
      const activeGraph = datasetManager.getActiveGraph();

      if (type === 'street') {
        const rawStreets = (await activeGraph.lookupRawOsmStreets?.(q, limit)) ?? [];
        const savedStreets = customOverlayStore.listStreets({ kind: 'all' });
        const items = rawStreets.map((st) => {
          const override = savedStreets.find(
            (s) =>
              s.recordKind === 'override' &&
              ((st.osmWayId && s.targetOsmWayId === st.osmWayId) ||
                (s.targetOriginalName?.toLowerCase() === st.name.toLowerCase())),
          );
          return {
            ...st,
            overrideStatus: override ? (override.isDeleted ? 'hidden' : 'overridden') : 'none',
            overrideRecord: override ?? null,
          };
        });
        res.json({ type: 'street', items });
        return;
      }

      const rawPois = (await activeGraph.lookupRawOsmPois?.(q, limit)) ?? [];
      const savedPois = customOverlayStore.listPois({ kind: 'all' });
      const items = rawPois.map((p) => {
        const override = savedPois.find(
          (cp) =>
            cp.recordKind === 'override' &&
            cp.targetOsmType === p.osmType &&
            cp.targetOsmId === p.osmId,
        );
        return {
          ...p,
          overrideStatus: override ? (override.isDeleted ? 'hidden' : 'overridden') : 'none',
          overrideRecord: override ?? null,
        };
      });
      res.json({ type: 'poi', items });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Protected API Key Management (Admin role only)
  app.get('/api/admin/api-keys', requireAdminAuth, (_req, res) => {
    res.json({ apiKeys: apiKeyStore.listKeys() });
  });

  app.post('/api/admin/api-keys', requireAdminAuth, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const scope = req.body?.scope === 'spatial:read' ? 'spatial:read' : 'spatial:write';
      const created = await apiKeyStore.createKey(name, scope);
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/api-keys/:id/revoke', requireAdminAuth, async (req, res) => {
    try {
      const keyRecord = await apiKeyStore.revokeKey(decodeURIComponent(req.params.id));
      res.json({ keyRecord });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/api-keys/:id', requireAdminAuth, async (req, res) => {
    try {
      await apiKeyStore.deleteKey(decodeURIComponent(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  // API Request Statistics (Open summary + Detailed Admin/API Key endpoint)
  app.get('/api/stats/summary', (req, res) => {
    const daysRaw = req.query.days;
    const days =
      daysRaw === 'all'
        ? null
        : daysRaw === '30'
          ? 30
          : daysRaw === '1'
            ? 1
            : 7;
    res.json(requestStatsStore.getSummary(days));
  });

  app.get('/api/stats/requests', requireAdminOrApiKey('spatial:read'), (req, res) => {
    const daysRaw = req.query.days;
    const days =
      daysRaw === 'all'
        ? null
        : daysRaw === '30'
          ? 30
          : daysRaw === '1'
            ? 1
            : 7;
    res.json(requestStatsStore.getAdminDetails(days));
  });

  app.post('/api/stats/reset', requireAdminAuth, async (_req, res) => {
    try {
      const actor = (res.locals.authContext as RequestAuthContext).user?.username ?? 'admin';
      await requestStatsStore.reset();
      systemLogStore.info('monitoring', `Statistik API di-reset oleh ${actor}.`, { actor });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // =========================================================================
  // CENTRALIZED MONITORING & LOGGING ENDPOINTS (Authenticated Users; Clear/Export Admin)
  // =========================================================================
  app.get('/api/monitoring/system', requireAuth, async (_req, res) => {
    try {
      const snapshot = await metricsCollector.collectSnapshot();
      res.json(snapshot);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/monitoring/logs', requireAuth, (req, res) => {
    const levelRaw = typeof req.query.level === 'string' ? req.query.level : 'all';
    const level: LogLevel | 'all' =
      levelRaw === 'info' || levelRaw === 'warn' || levelRaw === 'error' ? levelRaw : 'all';
    const serviceRaw = typeof req.query.service === 'string' ? req.query.service : 'all';
    const allowedServices = new Set<LogService | 'all'>([
      'all',
      'routing',
      'spatial',
      'datasets',
      'auth',
      'cache',
      'tiles',
      'monitoring',
      'system',
    ]);
    const service = allowedServices.has(serviceRaw as LogService | 'all')
      ? (serviceRaw as LogService | 'all')
      : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const since = typeof req.query.since === 'string' ? req.query.since : undefined;
    const limit = Number(req.query.limit ?? 120) || 120;
    const offset = Number(req.query.offset ?? 0) || 0;

    res.json(systemLogStore.query({ level, service, search, since, limit, offset }));
  });

  app.get('/api/monitoring/logs/export', requireRole('admin'), (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const levelRaw = typeof req.query.level === 'string' ? req.query.level : 'all';
    const level: LogLevel | 'all' =
      levelRaw === 'info' || levelRaw === 'warn' || levelRaw === 'error' ? levelRaw : 'all';
    const serviceRaw = typeof req.query.service === 'string' ? req.query.service : 'all';
    const service =
      serviceRaw === 'routing' ||
      serviceRaw === 'spatial' ||
      serviceRaw === 'datasets' ||
      serviceRaw === 'auth' ||
      serviceRaw === 'cache' ||
      serviceRaw === 'tiles' ||
      serviceRaw === 'monitoring' ||
      serviceRaw === 'system'
        ? serviceRaw
        : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';

    const payload = systemLogStore.exportLogs(format, { level, service, search });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="nusantararoute-logs-${stamp}.csv"`,
      );
      res.send(payload);
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nusantararoute-logs-${stamp}.json"`,
    );
    res.send(payload);
  });

  app.post('/api/monitoring/logs/clear', requireRole('admin'), async (_req, res) => {
    try {
      const actor = (res.locals.authContext as RequestAuthContext).user?.username ?? 'admin';
      await systemLogStore.clearLogs(actor);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Programmatic Spatial Data REST API (/api/v1/*)
  app.use('/api/v1', buildSpatialV1Router());

  // Protected Custom POI Categories CRUD (Admin/Editor Session or API Key)
  app.get('/api/custom/categories', requireAdminOrApiKey('spatial:read'), (_req, res) => {
    res.json({ categories: customOverlayStore.listCategories(true) });
  });

  app.post('/api/custom/categories', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const cat = await customOverlayStore.createCategory({
        categoryId:
          typeof req.body?.categoryId === 'number' ? req.body.categoryId : undefined,
        groupId: typeof req.body?.groupId === 'number' ? req.body.groupId : undefined,
        groupName: String(req.body?.groupName ?? 'custom'),
        name: String(req.body?.name ?? ''),
      });
      res.status(201).json({ category: cat });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.put('/api/custom/categories/:categoryId', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const categoryId = Number(req.params.categoryId);
      const cat = await customOverlayStore.updateCategory(categoryId, {
        name: String(req.body?.name ?? ''),
        groupName: typeof req.body?.groupName === 'string' ? req.body.groupName : undefined,
        groupId: typeof req.body?.groupId === 'number' ? req.body.groupId : undefined,
      });
      res.json({ category: cat });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/custom/categories/:categoryId', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const categoryId = Number(req.params.categoryId);
      await customOverlayStore.deleteCategory(categoryId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/custom/categories/:categoryId/restore', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const categoryId = Number(req.params.categoryId);
      const cat = await customOverlayStore.restoreCategory(categoryId);
      res.json({ category: cat });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Protected Custom POIs & OSM POI Overrides CRUD (Admin/Editor Session or API Key)
  app.get('/api/custom/pois', requireAdminOrApiKey('spatial:read'), (req, res) => {
    const kindRaw = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    const kind =
      kindRaw === 'custom' || kindRaw === 'override' || kindRaw === 'hidden' ? kindRaw : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    res.json({ pois: customOverlayStore.listPois({ kind, search }) });
  });

  app.post('/api/custom/pois', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const poi = await customOverlayStore.upsertPoi({
        recordKind: req.body?.recordKind === 'override' ? 'override' : 'custom',
        targetOsmType: req.body?.targetOsmType === 'way' ? 'way' : req.body?.targetOsmType === 'node' ? 'node' : null,
        targetOsmId:
          typeof req.body?.targetOsmId === 'number' ? req.body.targetOsmId : null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        street: typeof req.body?.street === 'string' ? req.body.street : undefined,
        housenumber:
          typeof req.body?.housenumber === 'string' ? req.body.housenumber : undefined,
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        country: typeof req.body?.country === 'string' ? req.body.country : undefined,
        categoryId: Number(req.body?.categoryId),
        tags: req.body?.tags,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.status(201).json({ poi });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.put('/api/custom/pois/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const poi = await customOverlayStore.upsertPoi({
        id: decodeURIComponent(req.params.id),
        recordKind: req.body?.recordKind === 'override' ? 'override' : 'custom',
        targetOsmType: req.body?.targetOsmType === 'way' ? 'way' : req.body?.targetOsmType === 'node' ? 'node' : null,
        targetOsmId:
          typeof req.body?.targetOsmId === 'number' ? req.body.targetOsmId : null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        street: typeof req.body?.street === 'string' ? req.body.street : undefined,
        housenumber:
          typeof req.body?.housenumber === 'string' ? req.body.housenumber : undefined,
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        country: typeof req.body?.country === 'string' ? req.body.country : undefined,
        categoryId: Number(req.body?.categoryId),
        tags: req.body?.tags,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.json({ poi });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/custom/pois/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      await customOverlayStore.deletePoi(decodeURIComponent(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Protected Custom Streets & OSM Street Name Overrides CRUD (Admin/Editor Session or API Key)
  app.get('/api/custom/streets', requireAdminOrApiKey('spatial:read'), (req, res) => {
    const kindRaw = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    const kind =
      kindRaw === 'custom' || kindRaw === 'override' || kindRaw === 'hidden' ? kindRaw : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    res.json({ streets: customOverlayStore.listStreets({ kind, search }) });
  });

  app.post('/api/custom/streets', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const street = await customOverlayStore.upsertStreet({
        recordKind: req.body?.recordKind === 'override' ? 'override' : 'custom',
        targetOsmWayId:
          typeof req.body?.targetOsmWayId === 'number' ? req.body.targetOsmWayId : null,
        targetOriginalName:
          typeof req.body?.targetOriginalName === 'string' ? req.body.targetOriginalName : null,
        matchLon: typeof req.body?.matchLon === 'number' ? req.body.matchLon : null,
        matchLat: typeof req.body?.matchLat === 'number' ? req.body.matchLat : null,
        matchRadiusM:
          typeof req.body?.matchRadiusM === 'number' ? req.body.matchRadiusM : null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        highway: typeof req.body?.highway === 'string' ? req.body.highway : undefined,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.status(201).json({ street });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.put('/api/custom/streets/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const street = await customOverlayStore.upsertStreet({
        id: decodeURIComponent(req.params.id),
        recordKind: req.body?.recordKind === 'override' ? 'override' : 'custom',
        targetOsmWayId:
          typeof req.body?.targetOsmWayId === 'number' ? req.body.targetOsmWayId : null,
        targetOriginalName:
          typeof req.body?.targetOriginalName === 'string' ? req.body.targetOriginalName : null,
        matchLon: typeof req.body?.matchLon === 'number' ? req.body.matchLon : null,
        matchLat: typeof req.body?.matchLat === 'number' ? req.body.matchLat : null,
        matchRadiusM:
          typeof req.body?.matchRadiusM === 'number' ? req.body.matchRadiusM : null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        highway: typeof req.body?.highway === 'string' ? req.body.highway : undefined,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.json({ street });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/custom/streets/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      await customOverlayStore.deleteStreet(decodeURIComponent(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // =========================================================================
  // ENGINE STATUS, PMTILES BASEMAP, LEGACY CLEANUP & CUSTOM LAYERS (POSTGIS)
  // =========================================================================
  app.get('/api/engine/status', requireAuth, async (_req, res) => {
    try {
      const [valhalla, pmtiles, customLayersCount] = await Promise.all([
        probeValhallaStatus(),
        pmtilesService.getStatus(),
        customLayerStore.getCount(),
      ]);
      res.json({
        valhalla,
        storage: datasetManager.getStorageStatus(),
        postgisConnected: Boolean(datasetManager.getPgPool()),
        pmtiles: {
          activeFile: pmtiles.activeFile,
          activeMode: pmtiles.activeMode,
          totalFiles: pmtiles.files.length,
        },
        customLayersCount,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/pmtiles/status', async (_req, res) => {
    try {
      const status = await pmtilesService.getStatus();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.options('/api/pmtiles/file/:filename', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
    res.status(204).end();
  });

  app.get('/api/pmtiles/file/:filename', (req, res) => {
    const resolved = pmtilesService.resolveSafeFilePath(req.params.filename);
    if (!resolved) {
      res.status(404).json({ error: 'Arsip .pmtiles tidak ditemukan.' });
      return;
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.sendFile(resolved.filename, {
      root: path.dirname(resolved.fullPath),
      dotfiles: 'deny',
    });
  });

  app.post('/api/pmtiles/select', requireRole('admin'), async (req, res) => {
    try {
      const filename =
        typeof req.body?.filename === 'string' && req.body.filename.trim().length > 0
          ? req.body.filename.trim()
          : null;
      const status = await pmtilesService.selectFile(filename);
      systemLogStore.info(
        'tiles',
        `Basemap diubah ke ${status.activeMode === 'pmtiles' ? status.activeFile : 'OpenStreetMap Raster Fallback'}`,
      );
      res.json(status);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/admin/legacy-routing-tables', requireRole('admin'), async (_req, res) => {
    try {
      const status = await inspectLegacyRoutingTables(datasetManager.getPgPool());
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/legacy-routing-tables/drop', requireRole('admin'), async (_req, res) => {
    try {
      const pool = datasetManager.getPgPool();
      if (!pool) {
        res.status(400).json({ error: 'PostgreSQL/PostGIS tidak terhubung pada instance ini.' });
        return;
      }
      const result = await dropLegacyRoutingTables(pool);
      systemLogStore.warn(
        'datasets',
        `Tabel routing lama PostGIS dihapus: ${result.droppedTables.join(', ') || '(tidak ada)'}`,
        {
          meta: {
            droppedTables: result.droppedTables,
            reclaimedBytes: result.reclaimedBytes,
            deletedDatasetRows: result.deletedDatasetRows,
          },
        },
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  const layerUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  app.get('/api/custom-layers', requireAuth, async (_req, res) => {
    try {
      const layers = await customLayerStore.listLayers();
      res.json({
        layers,
        storageBackend: datasetManager.getPgPool() ? 'postgis' : 'disk',
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/custom-layers/:id/geojson', requireAuth, async (req, res) => {
    try {
      let bbox: [number, number, number, number] | undefined;
      if (typeof req.query.bbox === 'string') {
        const parts = req.query.bbox.split(',').map((v) => Number(v.trim()));
        if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
          bbox = [parts[0], parts[1], parts[2], parts[3]];
        }
      }
      const geojson = await customLayerStore.getLayerGeoJson(req.params.id, bbox);
      if (!geojson) {
        res.status(404).json({ error: 'Custom layer tidak ditemukan.' });
        return;
      }
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.json(geojson);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/custom-layers/:id/export', requireAuth, async (req, res) => {
    try {
      const geojson = await customLayerStore.getLayerGeoJson(req.params.id);
      if (!geojson) {
        res.status(404).json({ error: 'Custom layer tidak ditemukan.' });
        return;
      }
      const safeSlug = geojson.layer.name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .slice(0, 48);
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeSlug || 'custom-layer'}.geojson"`,
      );
      res.json({
        type: 'FeatureCollection',
        name: geojson.layer.name,
        features: geojson.features,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/custom-layers/preview',
    requireRole('admin', 'editor'),
    layerUpload.single('file'),
    async (req, res) => {
      try {
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Pilih file layer terlebih dahulu.' });
          return;
        }
        const parsed = await parseCustomLayerFile({
          buffer: file.buffer,
          originalName: file.originalname,
          latColumn: typeof req.body?.latColumn === 'string' ? req.body.latColumn : undefined,
          lonColumn: typeof req.body?.lonColumn === 'string' ? req.body.lonColumn : undefined,
          nameColumn: typeof req.body?.nameColumn === 'string' ? req.body.nameColumn : undefined,
        });
        res.json({ preview: parsed.preview });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    },
  );

  app.post(
    '/api/custom-layers/import',
    requireRole('admin', 'editor'),
    layerUpload.single('file'),
    async (req, res) => {
      try {
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Pilih file layer untuk diimpor.' });
          return;
        }
        const parsed = await parseCustomLayerFile({
          buffer: file.buffer,
          originalName: file.originalname,
          latColumn: typeof req.body?.latColumn === 'string' ? req.body.latColumn : undefined,
          lonColumn: typeof req.body?.lonColumn === 'string' ? req.body.lonColumn : undefined,
          nameColumn: typeof req.body?.nameColumn === 'string' ? req.body.nameColumn : undefined,
        });
        const name =
          typeof req.body?.name === 'string' && req.body.name.trim().length > 0
            ? req.body.name.trim()
            : parsed.preview.suggestedName;
        const created = await customLayerStore.createLayer({
          name,
          description:
            typeof req.body?.description === 'string' ? req.body.description : undefined,
          sourceFormat: parsed.preview.format,
          sourceFilename: parsed.preview.sourceFilename,
          geometryType: parsed.preview.geometryType,
          bbox: parsed.preview.bbox,
          propertyKeys: parsed.preview.propertyKeys,
          color: typeof req.body?.color === 'string' ? req.body.color : undefined,
          opacity: req.body?.opacity !== undefined ? Number(req.body.opacity) : undefined,
          lineWidth: req.body?.lineWidth !== undefined ? Number(req.body.lineWidth) : undefined,
          pointRadius:
            req.body?.pointRadius !== undefined ? Number(req.body.pointRadius) : undefined,
          features: parsed.features,
        });
        systemLogStore.info(
          'spatial',
          `Custom layer diimpor (${created.sourceFormat}): ${created.name} (${created.featureCount} fitur)`,
          { meta: { layerId: created.id, storageBackend: created.storageBackend } },
        );
        res.status(201).json({
          layer: created,
          skippedCount: parsed.preview.skippedCount,
        });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    },
  );

  app.patch('/api/custom-layers/:id', requireRole('admin', 'editor'), async (req, res) => {
    try {
      const updated = await customLayerStore.updateLayer(req.params.id, {
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        description:
          typeof req.body?.description === 'string' ? req.body.description : undefined,
        color: typeof req.body?.color === 'string' ? req.body.color : undefined,
        opacity: req.body?.opacity !== undefined ? Number(req.body.opacity) : undefined,
        lineWidth: req.body?.lineWidth !== undefined ? Number(req.body.lineWidth) : undefined,
        pointRadius:
          req.body?.pointRadius !== undefined ? Number(req.body.pointRadius) : undefined,
        visible: typeof req.body?.visible === 'boolean' ? req.body.visible : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: 'Custom layer tidak ditemukan.' });
        return;
      }
      res.json({ layer: updated });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/custom-layers/:id', requireRole('admin', 'editor'), async (req, res) => {
    try {
      const ok = await customLayerStore.deleteLayer(req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Custom layer tidak ditemukan.' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const status = datasetManager.getStorageStatus();
    console.log(
      `NusantaraRoute (${status.storageMode}) running at http://localhost:${PORT}`,
    );
  });
}

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception in NusantaraRoute server:', err);
  systemLogStore.error('system', `Uncaught exception: ${err.message}`, {
    meta: { name: err.name },
  });
  datasetManager.markCrashInterrupted(err);
  void systemLogStore.flush().finally(() => process.exit(1));
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection in NusantaraRoute server:', reason);
  systemLogStore.error('system', `Unhandled rejection: ${String(reason)}`);
  datasetManager.markCrashInterrupted(reason);
});

process.on('SIGTERM', () => {
  datasetManager.markCrashInterrupted(new Error('Proses server dihentikan (SIGTERM)'));
  systemLogStore.info('system', 'Server menerima sinyal SIGTERM, menyimpan log dan statistik.');
  void Promise.allSettled([
    requestStatsStore.flush(),
    systemLogStore.flush(),
    apiKeyStore.flushUsageCounters(),
  ]).finally(() => {
    process.exit(0);
  });
});

startServer().catch((err) => {
  console.error('Failed to start NusantaraRoute server:', err);
  process.exit(1);
});
