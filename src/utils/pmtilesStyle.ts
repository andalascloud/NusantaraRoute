import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { PmtilesFileInfo } from '../types/api';

export type BasemapTheme = 'light' | 'dark';

export const OSM_RASTER_SOURCE = 'osm-raster';
export const PMTILES_SOURCE = 'nr-pmtiles';

export function buildOsmBasemapStyle(theme: BasemapTheme): StyleSpecification {
  const isDim = theme === 'dark';
  return {
    version: 8,
    name: isDim ? 'OpenStreetMap (Mode Redup)' : 'OpenStreetMap Standar',
    sources: {
      [OSM_RASTER_SOURCE]: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 19,
        attribution: '© OpenStreetMap contributors',
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': isDim ? '#0f172a' : '#e2e8f0',
        },
      },
      {
        id: 'osm-tiles',
        type: 'raster',
        source: OSM_RASTER_SOURCE,
        minzoom: 0,
        maxzoom: 20,
        paint: isDim
          ? {
              'raster-opacity': 0.88,
              'raster-brightness-max': 0.72,
              'raster-saturation': -0.25,
              'raster-contrast': 0.14,
            }
          : {
              'raster-opacity': 1,
            },
      },
    ],
  };
}

function paletteFor(theme: BasemapTheme) {
  if (theme === 'dark') {
    return {
      bg: '#0f172a',
      earth: '#162032',
      water: '#0b2540',
      park: '#152e27',
      building: '#1e293b',
      roadMinor: '#283548',
      roadMajor: '#3b4f69',
      highway: '#4f6a8e',
      boundary: '#475569',
    };
  }
  return {
    bg: '#dbeafe',
    earth: '#f1f5f9',
    water: '#bfdbfe',
    park: '#dcfce7',
    building: '#e2e8f0',
    roadMinor: '#ffffff',
    roadMajor: '#fef3c7',
    highway: '#fdba74',
    boundary: '#94a3b8',
  };
}

export function buildPmtilesStyle(
  file: PmtilesFileInfo,
  theme: BasemapTheme,
): StyleSpecification {
  const origin =
    typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : '';
  const absoluteArchiveUrl = file.url.startsWith('http') ? file.url : `${origin}${file.url}`;
  const pmtilesUrl = `pmtiles://${absoluteArchiveUrl}`;
  const p = paletteFor(theme);

  if (file.schemaHint === 'raster') {
    return {
      version: 8,
      name: `PMTiles Raster (${file.filename})`,
      sources: {
        [PMTILES_SOURCE]: {
          type: 'raster',
          url: pmtilesUrl,
          tileSize: 256,
          minzoom: file.minZoom,
          maxzoom: file.maxZoom,
          attribution: '© OpenStreetMap contributors · PMTiles',
        },
      },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': p.bg } },
        {
          id: 'pmtiles-raster',
          type: 'raster',
          source: PMTILES_SOURCE,
          paint:
            theme === 'dark'
              ? {
                  'raster-opacity': 0.9,
                  'raster-brightness-max': 0.72,
                  'raster-saturation': -0.25,
                }
              : { 'raster-opacity': 1 },
        },
      ],
    };
  }

  const layers: LayerSpecification[] = [
    { id: 'background', type: 'background', paint: { 'background-color': p.bg } },
  ];

  const hasLayer = (id: string) => file.vectorLayerIds.includes(id);

  if (file.schemaHint === 'protomaps') {
    if (hasLayer('earth')) {
      layers.push({
        id: 'pm-earth',
        type: 'fill',
        source: PMTILES_SOURCE,
        'source-layer': 'earth',
        paint: { 'fill-color': p.earth },
      });
    }
    if (hasLayer('landuse')) {
      layers.push({
        id: 'pm-landuse',
        type: 'fill',
        source: PMTILES_SOURCE,
        'source-layer': 'landuse',
        paint: { 'fill-color': p.park, 'fill-opacity': 0.6 },
      });
    }
    if (hasLayer('water')) {
      layers.push({
        id: 'pm-water',
        type: 'fill',
        source: PMTILES_SOURCE,
        'source-layer': 'water',
        paint: { 'fill-color': p.water },
      });
    }
    if (hasLayer('buildings')) {
      layers.push({
        id: 'pm-buildings',
        type: 'fill',
        source: PMTILES_SOURCE,
        'source-layer': 'buildings',
        minzoom: 12,
        paint: { 'fill-color': p.building, 'fill-opacity': 0.85 },
      });
    }
    if (hasLayer('roads')) {
      layers.push({
        id: 'pm-roads-minor',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'roads',
        minzoom: 10,
        filter: ['!', ['in', ['get', 'pmap:kind'], ['literal', ['highway', 'major_road']]]],
        paint: {
          'line-color': p.roadMinor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.7, 16, 4],
        },
      });
      layers.push({
        id: 'pm-roads-major',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'roads',
        filter: ['==', 'pmap:kind', 'major_road'],
        paint: {
          'line-color': p.roadMajor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.8, 16, 6],
        },
      });
      layers.push({
        id: 'pm-roads-highway',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'roads',
        filter: ['==', 'pmap:kind', 'highway'],
        paint: {
          'line-color': p.highway,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.2, 16, 8],
        },
      });
    }
    if (hasLayer('boundaries')) {
      layers.push({
        id: 'pm-boundaries',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'boundaries',
        paint: { 'line-color': p.boundary, 'line-width': 0.8, 'line-dasharray': [3, 2] },
      });
    }
  } else if (file.schemaHint === 'openmaptiles') {
    layers.push({
      id: 'omt-earth-bg',
      type: 'background',
      paint: { 'background-color': p.earth },
    });
    if (hasLayer('landuse') || hasLayer('park')) {
      const layerId = hasLayer('park') ? 'park' : 'landuse';
      layers.push({
        id: 'omt-park',
        type: 'fill',
        source: PMTILES_SOURCE,
        'source-layer': layerId,
        paint: { 'fill-color': p.park, 'fill-opacity': 0.65 },
      });
    }
    if (hasLayer('water')) {
      layers.push({
        id: 'omt-water',
        type: 'fill',
        source: PMTILES_SOURCE,
        'source-layer': 'water',
        paint: { 'fill-color': p.water },
      });
    }
    if (hasLayer('waterway')) {
      layers.push({
        id: 'omt-waterway',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'waterway',
        paint: { 'line-color': p.water, 'line-width': 1.2 },
      });
    }
    if (hasLayer('building')) {
      layers.push({
        id: 'omt-building',
        type: 'fill',
        source: PMTILES_SOURCE,
        'source-layer': 'building',
        minzoom: 12,
        paint: { 'fill-color': p.building, 'fill-opacity': 0.85 },
      });
    }
    if (hasLayer('transportation')) {
      layers.push({
        id: 'omt-roads-minor',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'transportation',
        minzoom: 10,
        filter: [
          '!',
          ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        ],
        paint: {
          'line-color': p.roadMinor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.7, 16, 4],
        },
      });
      layers.push({
        id: 'omt-roads-major',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary']]],
        paint: {
          'line-color': p.roadMajor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.8, 16, 6],
        },
      });
      layers.push({
        id: 'omt-roads-highway',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk']]],
        paint: {
          'line-color': p.highway,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.2, 16, 8],
        },
      });
    }
    if (hasLayer('boundary')) {
      layers.push({
        id: 'omt-boundary',
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': 'boundary',
        paint: { 'line-color': p.boundary, 'line-width': 0.8, 'line-dasharray': [3, 2] },
      });
    }
  } else {
    // Generic vector PMTiles fallback: style first few discovered vector layers neutrally
    file.vectorLayerIds.slice(0, 8).forEach((layerId, idx) => {
      layers.push({
        id: `pm-generic-line-${idx}`,
        type: 'line',
        source: PMTILES_SOURCE,
        'source-layer': layerId,
        paint: {
          'line-color': idx % 2 === 0 ? p.roadMajor : p.boundary,
          'line-width': 1,
          'line-opacity': 0.75,
        },
      });
    });
  }

  return {
    version: 8,
    name: `PMTiles Vector (${file.filename})`,
    sources: {
      [PMTILES_SOURCE]: {
        type: 'vector',
        url: pmtilesUrl,
        minzoom: file.minZoom,
        maxzoom: file.maxZoom,
        attribution: '© OpenStreetMap contributors · PMTiles',
      },
    },
    layers,
  };
}
