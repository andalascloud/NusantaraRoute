import fs from 'node:fs';
import path from 'node:path';
import type {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  LineString,
  Point,
  Polygon,
} from 'geojson';

interface NusantaraGeoBase {
  land: FeatureCollection<Polygon, GeoJsonProperties>;
  lakes: FeatureCollection<Polygon, GeoJsonProperties>;
  rivers: FeatureCollection<LineString, GeoJsonProperties>;
  urban: FeatureCollection<Polygon, GeoJsonProperties>;
}

function loadNusantaraGeoBase(): NusantaraGeoBase {
  const candidates = [
    path.resolve(process.cwd(), 'server/data/nusantaraGeoBase.json'),
    path.resolve(import.meta.dirname ?? '.', 'data/nusantaraGeoBase.json'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as NusantaraGeoBase;
    }
  }
  return {
    land: { type: 'FeatureCollection', features: [] },
    lakes: { type: 'FeatureCollection', features: [] },
    rivers: { type: 'FeatureCollection', features: [] },
    urban: { type: 'FeatureCollection', features: [] },
  };
}

const GEO_BASE = loadNusantaraGeoBase();

/**
 * Self-hosted 1:10m Natural Earth Nusantara landmass & islands (721 polygons)
 * covering Indonesia, Malaysia, Singapore, Brunei, Timor-Leste, and PNG.
 */
export const INDONESIA_LANDMASS_FC: FeatureCollection<Polygon, GeoJsonProperties> = GEO_BASE.land;

const ORGANIC_PARKS_AND_FORESTS: Feature<Polygon, GeoJsonProperties>[] = [
  // Jakarta city parks
  {
    type: 'Feature',
    properties: { name: 'Taman Medan Merdeka (Monas)', kind: 'park' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [106.8232, -6.1716], [106.8299, -6.1716], [106.8301, -6.1798],
        [106.8231, -6.1799], [106.8232, -6.1716],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'Lapangan Banteng', kind: 'park' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [106.8338, -6.1702], [106.8375, -6.1702], [106.8375, -6.1730],
        [106.8338, -6.1730], [106.8338, -6.1702],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'Kompleks Gelora Bung Karno', kind: 'park' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [106.7988, -6.2158], [106.8068, -6.2162], [106.8072, -6.2242],
        [106.7992, -6.2238], [106.7988, -6.2158],
      ]],
    },
  },
  // Organic National Parks & Reserves (non-rectangular multi-vertex boundaries)
  {
    type: 'Feature',
    properties: { name: 'TN Gunung Leuser', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [96.95, 4.18], [97.45, 4.25], [97.88, 3.92], [98.08, 3.42],
        [97.72, 3.08], [97.28, 3.12], [96.98, 3.55], [96.95, 4.18],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Kerinci Seblat', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [101.18, -1.45], [101.65, -1.42], [101.95, -1.95], [102.28, -2.55],
        [101.92, -2.85], [101.55, -2.58], [101.22, -1.98], [101.18, -1.45],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Bukit Barisan Selatan', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [103.92, -4.92], [104.35, -4.88], [104.58, -5.28], [104.55, -5.58],
        [104.22, -5.55], [103.95, -5.22], [103.92, -4.92],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Gunung Gede Pangrango & Halimun', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [106.48, -6.68], [106.85, -6.65], [107.08, -6.78], [106.98, -7.02],
        [106.62, -6.98], [106.44, -6.82], [106.48, -6.68],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Bromo Tengger Semeru', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [112.82, -7.88], [113.06, -7.86], [113.16, -8.04], [113.05, -8.22],
        [112.82, -8.18], [112.76, -8.01], [112.82, -7.88],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Gunung Rinjani', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [116.33, -8.33], [116.52, -8.35], [116.56, -8.46], [116.44, -8.52],
        [116.30, -8.44], [116.33, -8.33],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Betung Kerihun', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [112.45, 1.32], [113.25, 1.48], [113.82, 1.25], [113.68, 0.72],
        [112.95, 0.65], [112.42, 0.95], [112.45, 1.32],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Lore Lindu', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [119.98, -1.18], [120.32, -1.16], [120.46, -1.45], [120.35, -1.72],
        [120.02, -1.68], [119.95, -1.38], [119.98, -1.18],
      ]],
    },
  },
  {
    type: 'Feature',
    properties: { name: 'TN Lorentz', kind: 'forest' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [136.95, -4.05], [137.85, -3.98], [138.38, -4.25], [138.22, -4.95],
        [137.45, -4.98], [136.85, -4.55], [136.95, -4.05],
      ]],
    },
  },
];

export const INDONESIA_LANDCOVER_FC: FeatureCollection<Polygon, GeoJsonProperties> = {
  type: 'FeatureCollection',
  features: [...GEO_BASE.urban.features, ...ORGANIC_PARKS_AND_FORESTS],
};

export const INDONESIA_WATER_FC: FeatureCollection<Polygon | LineString, GeoJsonProperties> = {
  type: 'FeatureCollection',
  features: [
    ...GEO_BASE.lakes.features,
    ...GEO_BASE.rivers.features,
    {
      type: 'Feature',
      properties: { name: 'Kanal Banjir Barat & Ciliwung', kind: 'river' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [106.855, -6.225], [106.842, -6.208], [106.826, -6.203],
          [106.814, -6.195], [106.809, -6.182], [106.806, -6.164],
        ],
      },
    },
  ],
};

export const INDONESIA_PLACES_FC: FeatureCollection<Point, GeoJsonProperties> = {
  type: 'FeatureCollection',
  features: [
    // Seas & Straits
    { type: 'Feature', properties: { name: 'Laut Jawa', kind: 'sea' }, geometry: { type: 'Point', coordinates: [110.5, -5.1] } },
    { type: 'Feature', properties: { name: 'Selat Sunda', kind: 'sea' }, geometry: { type: 'Point', coordinates: [105.75, -6.08] } },
    { type: 'Feature', properties: { name: 'Selat Makassar', kind: 'sea' }, geometry: { type: 'Point', coordinates: [118.2, -2.2] } },
    { type: 'Feature', properties: { name: 'Laut Banda', kind: 'sea' }, geometry: { type: 'Point', coordinates: [127.0, -5.8] } },

    // Major Islands
    { type: 'Feature', properties: { name: 'SUMATERA', kind: 'island' }, geometry: { type: 'Point', coordinates: [101.6, -0.8] } },
    { type: 'Feature', properties: { name: 'JAWA', kind: 'island' }, geometry: { type: 'Point', coordinates: [110.1, -7.45] } },
    { type: 'Feature', properties: { name: 'KALIMANTAN', kind: 'island' }, geometry: { type: 'Point', coordinates: [113.9, 0.1] } },
    { type: 'Feature', properties: { name: 'SULAWESI', kind: 'island' }, geometry: { type: 'Point', coordinates: [120.7, -1.8] } },
    { type: 'Feature', properties: { name: 'PAPUA', kind: 'island' }, geometry: { type: 'Point', coordinates: [137.5, -4.4] } },
    { type: 'Feature', properties: { name: 'BALI', kind: 'island' }, geometry: { type: 'Point', coordinates: [115.1, -8.35] } },
    { type: 'Feature', properties: { name: 'LOMBOK', kind: 'island' }, geometry: { type: 'Point', coordinates: [116.32, -8.58] } },

    // Major Cities
    { type: 'Feature', properties: { name: 'Jakarta', kind: 'city' }, geometry: { type: 'Point', coordinates: [106.827, -6.175] } },
    { type: 'Feature', properties: { name: 'Bandung', kind: 'city' }, geometry: { type: 'Point', coordinates: [107.619, -6.917] } },
    { type: 'Feature', properties: { name: 'Cirebon', kind: 'city' }, geometry: { type: 'Point', coordinates: [108.552, -6.732] } },
    { type: 'Feature', properties: { name: 'Semarang', kind: 'city' }, geometry: { type: 'Point', coordinates: [110.420, -6.993] } },
    { type: 'Feature', properties: { name: 'Yogyakarta', kind: 'city' }, geometry: { type: 'Point', coordinates: [110.369, -7.795] } },
    { type: 'Feature', properties: { name: 'Surakarta', kind: 'city' }, geometry: { type: 'Point', coordinates: [110.828, -7.575] } },
    { type: 'Feature', properties: { name: 'Surabaya', kind: 'city' }, geometry: { type: 'Point', coordinates: [112.752, -7.257] } },
    { type: 'Feature', properties: { name: 'Malang', kind: 'city' }, geometry: { type: 'Point', coordinates: [112.630, -7.966] } },
    { type: 'Feature', properties: { name: 'Denpasar', kind: 'city' }, geometry: { type: 'Point', coordinates: [115.212, -8.670] } },
    { type: 'Feature', properties: { name: 'Mataram', kind: 'city' }, geometry: { type: 'Point', coordinates: [116.116, -8.583] } },
    { type: 'Feature', properties: { name: 'Bandar Lampung', kind: 'city' }, geometry: { type: 'Point', coordinates: [105.266, -5.429] } },
    { type: 'Feature', properties: { name: 'Palembang', kind: 'city' }, geometry: { type: 'Point', coordinates: [104.775, -2.976] } },
    { type: 'Feature', properties: { name: 'Padang', kind: 'city' }, geometry: { type: 'Point', coordinates: [100.354, -0.949] } },
    { type: 'Feature', properties: { name: 'Medan', kind: 'city' }, geometry: { type: 'Point', coordinates: [98.672, 3.595] } },
    { type: 'Feature', properties: { name: 'Pontianak', kind: 'city' }, geometry: { type: 'Point', coordinates: [109.342, -0.026] } },
    { type: 'Feature', properties: { name: 'Banjarmasin', kind: 'city' }, geometry: { type: 'Point', coordinates: [114.590, -3.319] } },
    { type: 'Feature', properties: { name: 'Balikpapan', kind: 'city' }, geometry: { type: 'Point', coordinates: [116.831, -1.237] } },
    { type: 'Feature', properties: { name: 'Makassar', kind: 'city' }, geometry: { type: 'Point', coordinates: [119.432, -5.147] } },
    { type: 'Feature', properties: { name: 'Manado', kind: 'city' }, geometry: { type: 'Point', coordinates: [124.842, 1.474] } },
    { type: 'Feature', properties: { name: 'Ambon', kind: 'city' }, geometry: { type: 'Point', coordinates: [128.175, -3.695] } },
    { type: 'Feature', properties: { name: 'Jayapura', kind: 'city' }, geometry: { type: 'Point', coordinates: [140.718, -2.533] } },
  ],
};
