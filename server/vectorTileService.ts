import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import GeoJSONVT from 'geojson-vt';
import type { Pool } from 'pg';
import vtPbf from 'vt-pbf';
import { cacheStore } from './cacheStore.ts';
import { customOverlayStore } from './customOverlayStore.ts';
import {
  INDONESIA_LANDCOVER_FC,
  INDONESIA_LANDMASS_FC,
  INDONESIA_PLACES_FC,
  INDONESIA_WATER_FC,
} from './indonesiaLandmass.ts';
import { PostgresRoutingGraph } from './pbf/postgresGraph.ts';
import type { BoundingBox, RoutingGraphStore } from './types.ts';

type GeoJsonVtIndex = InstanceType<typeof GeoJSONVT>;

interface DiskTileIndexBundle {
  key: string;
  roads: GeoJsonVtIndex;
  pois: GeoJsonVtIndex;
  streets: GeoJsonVtIndex;
}

const landTileIndex = new GeoJSONVT(INDONESIA_LANDMASS_FC, {
  maxZoom: 18,
  tolerance: 0.8,
  extent: 4096,
  buffer: 256,
});

const landcoverTileIndex = new GeoJSONVT(INDONESIA_LANDCOVER_FC, {
  maxZoom: 18,
  tolerance: 0.8,
  extent: 4096,
  buffer: 256,
});

const waterTileIndex = new GeoJSONVT(INDONESIA_WATER_FC, {
  maxZoom: 18,
  tolerance: 0.8,
  extent: 4096,
  buffer: 256,
});

const placesTileIndex = new GeoJSONVT(INDONESIA_PLACES_FC, {
  maxZoom: 18,
  tolerance: 0,
  extent: 4096,
  buffer: 256,
});

let cachedDiskIndex: DiskTileIndexBundle | null = null;
let diskIndexBuildPromise: Promise<DiskTileIndexBundle> | null = null;

function tile2LonLatBbox(z: number, x: number, y: number): BoundingBox {
  const n = Math.pow(2, z);
  const lon1 = (x / n) * 360 - 180;
  const lon2 = ((x + 1) / n) * 360 - 180;
  const latRad1 = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n)));
  const latRad2 = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  return {
    minLon: lon1,
    minLat: (latRad1 * 180) / Math.PI,
    maxLon: lon2,
    maxLat: (latRad2 * 180) / Math.PI,
  };
}

function bboxesOverlap(a: BoundingBox, b: BoundingBox): boolean {
  return !(a.maxLon < b.minLon || a.minLon > b.maxLon || a.maxLat < b.minLat || a.minLat > b.maxLat);
}

function encodeVtPbfLayers(layers: Record<string, unknown>): Buffer {
  if (Object.keys(layers).length === 0) return Buffer.alloc(0);
  const pbf = (
    vtPbf.fromGeojsonVt as unknown as (
      layers: Record<string, unknown>,
      options?: { version?: number; extent?: number },
    ) => Uint8Array
  )(layers, { version: 2, extent: 4096 });
  return Buffer.from(pbf);
}

export function buildMapStyleJson(
  origin: string,
  theme: 'light' | 'dark' = 'light',
  datasetId?: string,
) {
  const isDark = theme === 'dark';
  const dsSuffix = datasetId ? `?ds=${encodeURIComponent(datasetId)}&v=4` : '?v=4';
  const tileUrl = `${origin}/tiles/{z}/{x}/{y}.pbf${dsSuffix}`;

  return {
    version: 8,
    name: isDark ? 'NusantaraRoute OSM Vektor Gelap' : 'NusantaraRoute OSM Vektor Terang',
    sources: {
      'nusantara-vector': {
        type: 'vector',
        tiles: [tileUrl],
        minzoom: 0,
        maxzoom: 18,
        attribution: 'NusantaraRoute Self-Hosted PostGIS Vector Tiles · OpenStreetMap',
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': isDark ? '#0b192c' : '#aad3df',
        },
      },
      {
        id: 'land-fill',
        type: 'fill',
        source: 'nusantara-vector',
        'source-layer': 'land',
        paint: {
          'fill-color': isDark ? '#182232' : '#f2efe9',
        },
      },
      {
        id: 'landcover-urban',
        type: 'fill',
        source: 'nusantara-vector',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'kind'], 'urban'],
        paint: {
          'fill-color': isDark ? '#1f293b' : '#e6e2da',
          'fill-opacity': 0.85,
        },
      },
      {
        id: 'landcover-forest',
        type: 'fill',
        source: 'nusantara-vector',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'kind'], 'forest'],
        paint: {
          'fill-color': isDark ? '#143326' : '#add19e',
          'fill-opacity': 0.78,
        },
      },
      {
        id: 'landcover-park',
        type: 'fill',
        source: 'nusantara-vector',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'kind'], 'park'],
        paint: {
          'fill-color': isDark ? '#173f2d' : '#c8facc',
          'fill-opacity': 0.88,
        },
      },
      {
        id: 'water-lakes',
        type: 'fill',
        source: 'nusantara-vector',
        'source-layer': 'water',
        filter: ['==', ['get', 'kind'], 'lake'],
        paint: {
          'fill-color': isDark ? '#0b192c' : '#aad3df',
        },
      },
      {
        id: 'water-rivers',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'water',
        filter: ['==', ['get', 'kind'], 'river'],
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': isDark ? '#1d4f73' : '#aad3df',
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1.2, 10, 2.5, 15, 6],
        },
      },
      {
        id: 'land-coast',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'land',
        paint: {
          'line-color': isDark ? '#2d4b6e' : '#78b3c6',
          'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.9, 12, 1.6],
        },
      },

      // === OSM ROAD HIERARCHY (CASINGS + FILLS) ===
      {
        id: 'roads-local-casing',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 3,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          [
            '!',
            [
              'match',
              ['get', 'highway'],
              [
                'motorway',
                'motorway_link',
                'trunk',
                'trunk_link',
                'primary',
                'primary_link',
                'secondary',
                'secondary_link',
                'tertiary',
                'tertiary_link',
              ],
              true,
              false,
            ],
          ],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#334155' : '#bdb6ac',
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 2.2, 10, 3.6, 15, 8],
        },
      },
      {
        id: 'roads-local',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 3,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          [
            '!',
            [
              'match',
              ['get', 'highway'],
              [
                'motorway',
                'motorway_link',
                'trunk',
                'trunk_link',
                'primary',
                'primary_link',
                'secondary',
                'secondary_link',
                'tertiary',
                'tertiary_link',
              ],
              true,
              false,
            ],
          ],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#475569' : '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1.2, 10, 2.2, 15, 5.5],
        },
      },
      {
        id: 'roads-secondary-casing',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 2,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          [
            'match',
            ['get', 'highway'],
            ['secondary', 'secondary_link', 'tertiary', 'tertiary_link'],
            true,
            false,
          ],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#475569' : '#a89948',
          'line-width': ['interpolate', ['linear'], ['zoom'], 3, 2.4, 10, 4.4, 15, 9],
        },
      },
      {
        id: 'roads-secondary',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 2,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          [
            'match',
            ['get', 'highway'],
            ['secondary', 'secondary_link', 'tertiary', 'tertiary_link'],
            true,
            false,
          ],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#64748b' : '#f7fabf',
          'line-width': ['interpolate', ['linear'], ['zoom'], 3, 1.4, 10, 2.8, 15, 6.5],
        },
      },
      {
        id: 'roads-arterial-casing',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 0,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          [
            'match',
            ['get', 'highway'],
            ['trunk', 'trunk_link', 'primary', 'primary_link'],
            true,
            false,
          ],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#92400e' : '#b8682e',
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3.2, 10, 5.4, 15, 10.5],
        },
      },
      {
        id: 'roads-arterial',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 0,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          [
            'match',
            ['get', 'highway'],
            ['trunk', 'trunk_link', 'primary', 'primary_link'],
            true,
            false,
          ],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'highway'],
            ['trunk', 'trunk_link'],
            isDark ? '#ea580c' : '#f9b29c',
            isDark ? '#d97706' : '#fcd6a4',
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 2.0, 10, 3.6, 15, 7.8],
        },
      },
      {
        id: 'roads-motorway-casing',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 0,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          ['match', ['get', 'highway'], ['motorway', 'motorway_link'], true, false],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#be123c' : '#c8234d',
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3.8, 10, 6.2, 15, 11.5],
        },
      },
      {
        id: 'roads-motorway',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 0,
        filter: [
          'all',
          ['!=', ['get', 'ferry'], true],
          ['match', ['get', 'highway'], ['motorway', 'motorway_link'], true, false],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#f43f5e' : '#e892a2',
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 2.4, 10, 4.2, 15, 8.6],
        },
      },
      {
        id: 'roads-toll',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 6,
        filter: ['all', ['!=', ['get', 'ferry'], true], ['==', ['get', 'toll'], true]],
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#fecdd3' : '#9f1239',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.9, 14, 1.8],
          'line-dasharray': [3, 3],
        },
      },
      {
        id: 'ferries',
        type: 'line',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 0,
        filter: ['==', ['get', 'ferry'], true],
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#38bdf8' : '#3b73a8',
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 2.0, 14, 3.4],
          'line-dasharray': [5, 3],
        },
      },
      {
        id: 'streets-circle',
        type: 'circle',
        source: 'nusantara-vector',
        'source-layer': 'streets',
        minzoom: 5,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3, 16, 6.5],
          'circle-color': '#7c3aed',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
        },
      },
      {
        id: 'pois-circle',
        type: 'circle',
        source: 'nusantara-vector',
        'source-layer': 'pois',
        minzoom: 4,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 3.5, 10, 4.5, 16, 6.5],
          'circle-color': [
            'match',
            ['get', 'source'],
            'custom',
            '#059669',
            'override',
            '#d97706',
            isDark ? '#38bdf8' : '#0284c7',
          ],
          'circle-stroke-color': isDark ? '#0f172a' : '#ffffff',
          'circle-stroke-width': 1.5,
        },
      },

      // === SELF-HOSTED LABELS ===
      {
        id: 'places-sea-labels',
        type: 'symbol',
        source: 'nusantara-vector',
        'source-layer': 'places',
        minzoom: 3,
        maxzoom: 9,
        filter: ['==', ['get', 'kind'], 'sea'],
        layout: {
          'text-field': ['get', 'name'],
          'text-size': 11,
          'text-letter-spacing': 0.14,
        },
        paint: {
          'text-color': isDark ? '#5a8bbd' : '#3a6f8f',
          'text-halo-color': isDark ? '#0b192c' : '#aad3df',
          'text-halo-width': 1,
        },
      },
      {
        id: 'places-island-labels',
        type: 'symbol',
        source: 'nusantara-vector',
        'source-layer': 'places',
        minzoom: 3,
        maxzoom: 8,
        filter: ['==', ['get', 'kind'], 'island'],
        layout: {
          'text-field': ['get', 'name'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 6, 13],
          'text-letter-spacing': 0.16,
        },
        paint: {
          'text-color': isDark ? '#94a3b8' : '#6b655c',
          'text-halo-color': isDark ? '#182232' : '#f2efe9',
          'text-halo-width': 1.5,
        },
      },
      {
        id: 'places-city-labels',
        type: 'symbol',
        source: 'nusantara-vector',
        'source-layer': 'places',
        minzoom: 4,
        filter: ['==', ['get', 'kind'], 'city'],
        layout: {
          'text-field': ['get', 'name'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 4, 10.5, 10, 14],
          'text-padding': 4,
        },
        paint: {
          'text-color': isDark ? '#f1f5f9' : '#1e293b',
          'text-halo-color': isDark ? '#0f172a' : '#ffffff',
          'text-halo-width': 1.6,
        },
      },
      {
        id: 'roads-labels',
        type: 'symbol',
        source: 'nusantara-vector',
        'source-layer': 'roads',
        minzoom: 9,
        layout: {
          'symbol-placement': 'line',
          'text-field': ['get', 'name'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 9, 10, 15, 12],
          'symbol-spacing': 260,
        },
        paint: {
          'text-color': isDark ? '#e2e8f0' : '#334155',
          'text-halo-color': isDark ? '#0f172a' : '#ffffff',
          'text-halo-width': 1.5,
        },
      },
      {
        id: 'pois-labels',
        type: 'symbol',
        source: 'nusantara-vector',
        'source-layer': 'pois',
        minzoom: 8,
        layout: {
          'text-field': ['get', 'name'],
          'text-size': 11,
          'text-offset': [0, 1.15],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': isDark ? '#bae6fd' : '#0369a1',
          'text-halo-color': isDark ? '#0f172a' : '#ffffff',
          'text-halo-width': 1.5,
        },
      },
    ],
  };
}

async function generatePostgisMvtTile(
  pool: Pool,
  datasetId: string,
  z: number,
  x: number,
  y: number,
): Promise<Buffer> {
  const hasRoadFilter = z < 9;
  const simplifyTolerance = z < 6 ? 120 : z < 9 ? 30 : z < 12 ? 8 : 0;

  const roadHighwayFilter =
    z < 5
      ? `AND (re.is_ferry = TRUE OR re.highway IN ('motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link'))`
      : z < 8
        ? `AND (re.is_ferry = TRUE OR re.highway IN ('motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link'))`
        : '';

  const hasStreetOverrides = customOverlayStore.hasActiveStreetOverrides();

  const roadGeomSql =
    simplifyTolerance > 0
      ? `ST_AsMVTGeom(ST_SimplifyPreserveTopology(ST_Transform(re.geom, 3857), ${simplifyTolerance}), bounds.geom3857, 4096, 256, true)`
      : `ST_AsMVTGeom(ST_Transform(re.geom, 3857), bounds.geom3857, 4096, 256, true)`;

  let roadsMvtBuf: Buffer = Buffer.alloc(0);

  if (!hasStreetOverrides) {
    const roadsRes = await pool.query<{ mvt: Buffer | null }>(
      `
      WITH bounds AS (
        SELECT
          ST_TileEnvelope($1, $2, $3) AS geom3857,
          ST_Transform(ST_TileEnvelope($1, $2, $3), 4326) AS geom4326
      ),
      road_rows AS (
        SELECT
          re.id,
          re.name,
          COALESCE(NULLIF(re.highway, ''), 'road') AS highway,
          re.speed_kmh AS maxspeed,
          re.is_toll AS toll,
          re.is_ferry AS ferry,
          re.osm_way_id,
          ${roadGeomSql} AS geom
        FROM road_edges re, bounds
        WHERE re.dataset_id = $4
          AND re.source < re.target
          AND re.geom && bounds.geom4326
          ${roadHighwayFilter}
        LIMIT ${hasRoadFilter ? 8000 : 14000}
      )
      SELECT ST_AsMVT(road_rows, 'roads', 4096, 'geom') AS mvt
      FROM road_rows
      WHERE geom IS NOT NULL
      `,
      [z, x, y, datasetId],
    );
    roadsMvtBuf = roadsRes.rows[0]?.mvt ?? Buffer.alloc(0);
  } else {
    const rawRoadsRes = await pool.query<{
      id: string;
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
      WITH bounds AS (
        SELECT ST_Transform(ST_TileEnvelope($1, $2, $3), 4326) AS geom4326
      )
      SELECT
        re.id::text AS id,
        re.osm_way_id::text AS osm_way_id,
        re.name,
        COALESCE(NULLIF(re.highway, ''), 'road') AS highway,
        re.speed_kmh,
        re.is_toll,
        re.is_ferry,
        ST_X(ST_StartPoint(re.geom)) AS x1,
        ST_Y(ST_StartPoint(re.geom)) AS y1,
        ST_X(ST_EndPoint(re.geom)) AS x2,
        ST_Y(ST_EndPoint(re.geom)) AS y2
      FROM road_edges re, bounds
      WHERE re.dataset_id = $4
        AND re.source < re.target
        AND re.geom && bounds.geom4326
        ${roadHighwayFilter}
      LIMIT ${hasRoadFilter ? 8000 : 14000}
      `,
      [z, x, y, datasetId],
    );

    if (rawRoadsRes.rows.length > 0) {
      const roadFeatures = rawRoadsRes.rows.map((r) => {
        const wayId = r.osm_way_id ? Number(r.osm_way_id) : undefined;
        return {
          type: 'Feature' as const,
          properties: {
            name: customOverlayStore.resolveEdgeStreetName(r.name, wayId, r.x1, r.y1),
            highway: r.highway || 'road',
            maxspeed: r.speed_kmh,
            toll: Boolean(r.is_toll),
            ferry: Boolean(r.is_ferry),
          },
          geometry: {
            type: 'LineString' as const,
            coordinates: [
              [r.x1, r.y1],
              [r.x2, r.y2],
            ],
          },
        };
      });
      const idx = new GeoJSONVT({ type: 'FeatureCollection', features: roadFeatures }, {
        maxZoom: 18,
        tolerance: 1,
        extent: 4096,
        buffer: 256,
      });
      const tile = idx.getTile(z, x, y);
      if (tile) {
        roadsMvtBuf = encodeVtPbfLayers({ roads: tile });
      }
    }
  }

  let poisMvtBuf: Buffer = Buffer.alloc(0);
  if (z >= 4) {
    const tileBbox = tile2LonLatBbox(z, x, y);
    const pad = 0.02;
    const osmRes = await pool.query<{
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
        AND geom && ST_MakeEnvelope($2, $3, $4, $5, 4326)
      LIMIT 1500
      `,
      [datasetId, tileBbox.minLon - pad, tileBbox.minLat - pad, tileBbox.maxLon + pad, tileBbox.maxLat + pad],
    );

    const osmPois = osmRes.rows.map((r) => ({
      id: r.id,
      osmId: Number(r.osm_id),
      osmType: (r.osm_type === 'way' ? 'way' : 'node') as 'node' | 'way',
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
    }));

    const mergedPois = customOverlayStore.mergePois(osmPois, {
      bbox: [
        [tileBbox.minLon - pad, tileBbox.minLat - pad],
        [tileBbox.maxLon + pad, tileBbox.maxLat + pad],
      ],
    });

    if (mergedPois.length > 0) {
      const poiFeatures = mergedPois.slice(0, 1500).map((p) => ({
        type: 'Feature' as const,
        properties: {
          id: p.id,
          name: p.name,
          category: p.categoryName,
          categoryGroup: p.categoryGroup,
          source: p.customSource ?? 'osm',
          street: p.street ?? '',
          city: p.city ?? '',
        },
        geometry: {
          type: 'Point' as const,
          coordinates: [p.lon, p.lat],
        },
      }));
      const poiIdx = new GeoJSONVT({ type: 'FeatureCollection', features: poiFeatures }, {
        maxZoom: 18,
        tolerance: 0,
        extent: 4096,
        buffer: 128,
      });
      const tile = poiIdx.getTile(z, x, y);
      if (tile) {
        poisMvtBuf = encodeVtPbfLayers({ pois: tile });
      }
    }
  }

  let streetsMvtBuf: Buffer = Buffer.alloc(0);
  if (z >= 5) {
    const customStreets = customOverlayStore
      .listStreets({ kind: 'all' })
      .filter((s) => !s.isDeleted);
    if (customStreets.length > 0) {
      const streetFeatures = customStreets.map((s) => ({
        type: 'Feature' as const,
        properties: {
          id: s.id,
          name: s.name,
          highway: s.highway,
          source: s.recordKind,
          city: s.city ?? '',
        },
        geometry: {
          type: 'Point' as const,
          coordinates: [s.lon, s.lat],
        },
      }));
      const streetIdx = new GeoJSONVT({ type: 'FeatureCollection', features: streetFeatures }, {
        maxZoom: 18,
        tolerance: 0,
        extent: 4096,
        buffer: 128,
      });
      const tile = streetIdx.getTile(z, x, y);
      if (tile) {
        streetsMvtBuf = encodeVtPbfLayers({ streets: tile });
      }
    }
  }

  return Buffer.concat([roadsMvtBuf, poisMvtBuf, streetsMvtBuf]);
}

async function getDiskTileIndex(graph: RoutingGraphStore): Promise<DiskTileIndexBundle> {
  const key = `${graph.metadata.id}:${cacheStore.getOverlayVersion()}:${cacheStore.getStreetVersion()}`;
  if (cachedDiskIndex && cachedDiskIndex.key === key) {
    return cachedDiskIndex;
  }
  if (diskIndexBuildPromise) {
    const inFlight = await diskIndexBuildPromise;
    if (inFlight.key === key) return inFlight;
  }

  const buildPromise = (async (): Promise<DiskTileIndexBundle> => {
    const [networkFc, mergedPois] = await Promise.all([
      graph.getNetworkGeoJson(graph.metadata.bbox, 25000),
      graph.getPois(),
    ]);
    const customStreets = customOverlayStore
      .listStreets({ kind: 'all' })
      .filter((s) => !s.isDeleted);

    const rawFeatures = (networkFc as unknown as FeatureCollection<Geometry, GeoJsonProperties>)
      .features;
    const normalizedRoadFeatures = rawFeatures.map((f) => {
      const props = (f.properties ?? {}) as Record<string, unknown>;
      return {
        ...f,
        properties: {
          name: typeof props.name === 'string' && props.name ? props.name : 'Ruas Jalan',
          highway: typeof props.highway === 'string' && props.highway ? props.highway : 'road',
          maxspeed: typeof props.maxspeed === 'number' ? props.maxspeed : 40,
          toll: Boolean(props.toll),
          ferry: Boolean(props.ferry),
        },
      };
    });

    const roadsFc: FeatureCollection<Geometry, GeoJsonProperties> = {
      type: 'FeatureCollection',
      features: normalizedRoadFeatures,
    };

    const poisFc: FeatureCollection<Geometry, GeoJsonProperties> = {
      type: 'FeatureCollection',
      features: mergedPois.slice(0, 8000).map((p) => ({
        type: 'Feature',
        properties: {
          id: p.id,
          name: p.name,
          category: p.categoryName,
          categoryGroup: p.categoryGroup,
          source: p.customSource ?? 'osm',
          street: p.street ?? '',
          city: p.city ?? '',
        },
        geometry: {
          type: 'Point',
          coordinates: [p.lon, p.lat],
        },
      })),
    };
    const streetsFc: FeatureCollection<Geometry, GeoJsonProperties> = {
      type: 'FeatureCollection',
      features: customStreets.map((s) => ({
        type: 'Feature',
        properties: {
          id: s.id,
          name: s.name,
          highway: s.highway,
          source: s.recordKind,
          city: s.city ?? '',
        },
        geometry: {
          type: 'Point',
          coordinates: [s.lon, s.lat],
        },
      })),
    };

    const bundle: DiskTileIndexBundle = {
      key,
      roads: new GeoJSONVT(roadsFc, { maxZoom: 18, tolerance: 1, extent: 4096, buffer: 256 }),
      pois: new GeoJSONVT(poisFc, { maxZoom: 18, tolerance: 0, extent: 4096, buffer: 128 }),
      streets: new GeoJSONVT(streetsFc, { maxZoom: 18, tolerance: 0, extent: 4096, buffer: 128 }),
    };
    cachedDiskIndex = bundle;
    return bundle;
  })();

  diskIndexBuildPromise = buildPromise;
  try {
    return await buildPromise;
  } finally {
    if (diskIndexBuildPromise === buildPromise) {
      diskIndexBuildPromise = null;
    }
  }
}

function getBaseGeoLayers(z: number, x: number, y: number): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  const landTile = landTileIndex.getTile(z, x, y);
  if (landTile && landTile.features && landTile.features.length > 0) {
    base.land = landTile;
  }
  const landcoverTile = landcoverTileIndex.getTile(z, x, y);
  if (landcoverTile && landcoverTile.features && landcoverTile.features.length > 0) {
    base.landcover = landcoverTile;
  }
  const waterTile = waterTileIndex.getTile(z, x, y);
  if (waterTile && waterTile.features && waterTile.features.length > 0) {
    base.water = waterTile;
  }
  const placesTile = placesTileIndex.getTile(z, x, y);
  if (placesTile && placesTile.features && placesTile.features.length > 0) {
    base.places = placesTile;
  }
  return base;
}

export async function generateVectorTile(
  graph: RoutingGraphStore,
  pool: Pool | null,
  z: number,
  x: number,
  y: number,
): Promise<Buffer> {
  if (!Number.isInteger(z) || z < 0 || z > 18) {
    throw new Error('Zoom level vektor tile wajib 0 hingga 18.');
  }
  const maxCoord = Math.pow(2, z);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= maxCoord || y >= maxCoord) {
    throw new Error('Koordinat X/Y tile tidak valid untuk level zoom ini.');
  }

  const baseLayers = getBaseGeoLayers(z, x, y);
  const tileBbox = tile2LonLatBbox(z, x, y);
  const overlapsGraph = bboxesOverlap(tileBbox, graph.metadata.bbox);

  if (!overlapsGraph) {
    return encodeVtPbfLayers(baseLayers);
  }

  if (pool && graph instanceof PostgresRoutingGraph) {
    const baseBuf = encodeVtPbfLayers(baseLayers);
    const pgBuf = await generatePostgisMvtTile(pool, graph.metadata.id, z, x, y);
    return Buffer.concat([baseBuf, pgBuf]);
  }

  const bundle = await getDiskTileIndex(graph);
  const layers: Record<string, unknown> = { ...baseLayers };

  const roadTile = bundle.roads.getTile(z, x, y);
  if (roadTile && roadTile.features && roadTile.features.length > 0) {
    layers.roads = roadTile;
  }
  if (z >= 4) {
    const poiTile = bundle.pois.getTile(z, x, y);
    if (poiTile && poiTile.features && poiTile.features.length > 0) {
      layers.pois = poiTile;
    }
  }
  if (z >= 5) {
    const streetTile = bundle.streets.getTile(z, x, y);
    if (streetTile && streetTile.features && streetTile.features.length > 0) {
      layers.streets = streetTile;
    }
  }

  return encodeVtPbfLayers(layers);
}
