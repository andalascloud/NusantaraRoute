import { Crosshair, Layers, Map as MapIcon, Moon, Sun, X } from 'lucide-react';
import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  addProtocol,
  setWorkerUrl,
  type GeoJSONSource,
  type MapMouseEvent,
} from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ConsoleService,
  CustomLayerRecord,
  OsmDatasetMetadata,
  PmtilesFileInfo,
  PmtilesStatus,
} from '../types/api';
import {
  OSM_RASTER_SOURCE,
  PMTILES_SOURCE,
  buildOsmBasemapStyle,
  buildPmtilesStyle,
  type BasemapTheme,
} from '../utils/pmtilesStyle';

let pmtilesProtocolRegistered = false;
function ensurePmtilesProtocol() {
  if (pmtilesProtocolRegistered || typeof window === 'undefined') return;
  const protocol = new Protocol();
  addProtocol('pmtiles', protocol.tile);
  pmtilesProtocolRegistered = true;
}

export interface MapMarkerInput {
  id: string;
  lon: number;
  lat: number;
  label: string;
  title: string;
  color: string;
  shape?: 'circle' | 'square';
  popupHtml?: string;
}

export interface MapPolylineInput {
  id: string;
  coordinates: [number, number][];
  color: string;
  weight?: number;
  opacity?: number;
  dashArray?: string;
  popupText?: string;
}

export interface MapPolygonInput {
  id: string;
  coordinates: [number, number][][];
  color: string;
  fillOpacity?: number;
  popupText?: string;
}

interface MapCanvasProps {
  dataset: OsmDatasetMetadata | null;
  activeService: ConsoleService;
  markers: MapMarkerInput[];
  polylines: MapPolylineInput[];
  polygons: MapPolygonInput[];
  onMapClick: (lon: number, lat: number) => void;
  hintText?: string;
  focusCenter?: [number, number] | null;
  customLayersVersion?: number;
  pmtilesRefreshKey?: number;
  authToken?: string | null;
}

type OsmTheme = BasemapTheme;

interface LayerToggleState {
  routes: boolean;
  ferries: boolean;
  pois: boolean;
}

interface InspectedFeature {
  layerName: string;
  title: string;
  subtitle: string;
}

const OVERLAY_POLY_SOURCE = 'nr-route-polygons';
const OVERLAY_LINE_SOURCE = 'nr-route-polylines';
const OVERLAY_POI_SOURCE = 'nr-dataset-pois';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseDashArray(dash?: string): number[] | undefined {
  if (!dash) return undefined;
  const nums = dash
    .trim()
    .split(/[\s,]+/)
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0);
  return nums.length > 0 ? nums : undefined;
}

export function MapCanvas({
  dataset,
  activeService,
  markers,
  polylines,
  polygons,
  onMapClick,
  hintText,
  focusCenter,
  customLayersVersion = 0,
  pmtilesRefreshKey = 0,
  authToken = null,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerInstancesRef = useRef<Marker[]>([]);
  const hoverPopupRef = useRef<Popup | null>(null);
  const lastFittedDatasetIdRef = useRef<string | null>(null);
  const mountedStyleKeyRef = useRef<string>('osm:light');
  const poiOverlayRef = useRef<GeoJSON.FeatureCollection<GeoJSON.Point>>({
    type: 'FeatureCollection',
    features: [],
  });
  const customLayersDataRef = useRef<
    Array<{ layer: CustomLayerRecord; geojson: GeoJSON.FeatureCollection }>
  >([]);

  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const polygonsRef = useRef(polygons);
  polygonsRef.current = polygons;
  const polylinesRef = useRef(polylines);
  polylinesRef.current = polylines;

  const [theme, setTheme] = useState<OsmTheme>('light');
  const [activePmtiles, setActivePmtiles] = useState<PmtilesFileInfo | null>(null);
  const [pmtilesFallbackNotice, setPmtilesFallbackNotice] = useState<string | null>(null);
  const [customLayers, setCustomLayers] = useState<CustomLayerRecord[]>([]);
  const [showLayerMenu, setShowLayerMenu] = useState(false);
  const [layersVisible, setLayersVisible] = useState<LayerToggleState>({
    routes: true,
    ferries: true,
    pois: true,
  });
  const layersVisibleRef = useRef<LayerToggleState>(layersVisible);
  layersVisibleRef.current = layersVisible;
  const [inspectedFeature, setInspectedFeature] = useState<InspectedFeature | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);

  const applyLayerVisibility = useCallback((map: MapLibreMap, state: LayerToggleState) => {
    const toggle = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    };
    toggle('nr-route-polygons-fill', state.routes);
    toggle('nr-route-polygons-outline', state.routes);
    toggle('nr-route-polylines-casing', state.routes || state.ferries);
    toggle('nr-route-polylines-solid', state.routes);
    toggle('nr-route-polylines-dashed', state.ferries);
    toggle('nr-dataset-pois-circle', state.pois);
    toggle('nr-dataset-pois-label', state.pois);
  }, []);

  const syncOverlays = useCallback((map: MapLibreMap) => {
    try {
      const style = map.getStyle();
      if (!style || !style.sources || (!style.sources[OSM_RASTER_SOURCE] && !style.sources[PMTILES_SOURCE])) return;

      // 0. Custom Layers (PostGIS)
      const activeCustomIds = new Set<string>();
      for (const entry of customLayersDataRef.current) {
        const { layer, geojson } = entry;
        if (!layer.visible) continue;
        const srcId = `nr-custom-layer-${layer.id}`;
        activeCustomIds.add(srcId);
        const existingSrc = map.getSource(srcId) as GeoJSONSource | undefined;
        if (existingSrc) {
          existingSrc.setData(geojson);
        } else {
          map.addSource(srcId, { type: 'geojson', data: geojson });
          map.addLayer({
            id: `${srcId}-fill`,
            type: 'fill',
            source: srcId,
            filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
            paint: {
              'fill-color': layer.color,
              'fill-opacity': Math.min(0.85, Math.max(0.1, layer.opacity * 0.55)),
            },
          });
          map.addLayer({
            id: `${srcId}-line`,
            type: 'line',
            source: srcId,
            filter: [
              'in',
              ['geometry-type'],
              ['literal', ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']],
            ],
            paint: {
              'line-color': layer.color,
              'line-width': layer.lineWidth,
              'line-opacity': layer.opacity,
            },
          });
          map.addLayer({
            id: `${srcId}-point`,
            type: 'circle',
            source: srcId,
            filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
            paint: {
              'circle-radius': layer.pointRadius,
              'circle-color': layer.color,
              'circle-opacity': layer.opacity,
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': 1.5,
            },
          });
        }
      }

      // Remove stale custom layer sources no longer visible
      for (const sourceId of Object.keys(style.sources)) {
        if (sourceId.startsWith('nr-custom-layer-') && !activeCustomIds.has(sourceId)) {
          [`${sourceId}-fill`, `${sourceId}-line`, `${sourceId}-point`].forEach((lid) => {
            if (map.getLayer(lid)) map.removeLayer(lid);
          });
          if (map.getSource(sourceId)) map.removeSource(sourceId);
        }
      }

      // 1. Isochrone / area polygons
      const polyGeoJson: GeoJSON.FeatureCollection<GeoJSON.Polygon> = {
        type: 'FeatureCollection',
        features: polygonsRef.current
          .filter((pg) => pg.coordinates.length > 0)
          .map((pg) => ({
            type: 'Feature',
            properties: {
              id: pg.id,
              color: pg.color,
              fillOpacity: pg.fillOpacity ?? 0.22,
              popupText: pg.popupText ?? '',
            },
            geometry: {
              type: 'Polygon',
              coordinates: pg.coordinates,
            },
          })),
      };

      const existingPolySrc = map.getSource(OVERLAY_POLY_SOURCE) as GeoJSONSource | undefined;
      if (existingPolySrc) {
        existingPolySrc.setData(polyGeoJson);
      } else {
        map.addSource(OVERLAY_POLY_SOURCE, { type: 'geojson', data: polyGeoJson });
        map.addLayer({
          id: 'nr-route-polygons-fill',
          type: 'fill',
          source: OVERLAY_POLY_SOURCE,
          paint: {
            'fill-color': ['get', 'color'],
            'fill-opacity': ['get', 'fillOpacity'],
          },
        });
        map.addLayer({
          id: 'nr-route-polygons-outline',
          type: 'line',
          source: OVERLAY_POLY_SOURCE,
          paint: {
            'line-color': ['get', 'color'],
            'line-width': 2,
            'line-opacity': 0.9,
          },
        });
      }

      // 2. Route & ferry polylines
      const lineFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      for (const line of polylinesRef.current) {
        if (line.coordinates.length < 2) continue;
        const dash = parseDashArray(line.dashArray);
        lineFeatures.push({
          type: 'Feature',
          properties: {
            id: line.id,
            color: line.color,
            weight: line.weight ?? 5,
            opacity: line.opacity ?? 0.92,
            isDashed: Boolean(dash),
            popupText: line.popupText ?? '',
          },
          geometry: {
            type: 'LineString',
            coordinates: line.coordinates,
          },
        });
      }

      const lineGeoJson: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
        type: 'FeatureCollection',
        features: lineFeatures,
      };

      const existingLineSrc = map.getSource(OVERLAY_LINE_SOURCE) as GeoJSONSource | undefined;
      if (existingLineSrc) {
        existingLineSrc.setData(lineGeoJson);
      } else {
        map.addSource(OVERLAY_LINE_SOURCE, { type: 'geojson', data: lineGeoJson });
        map.addLayer({
          id: 'nr-route-polylines-casing',
          type: 'line',
          source: OVERLAY_LINE_SOURCE,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': '#ffffff',
            'line-width': ['+', ['get', 'weight'], 3],
            'line-opacity': 0.88,
          },
        });
        map.addLayer({
          id: 'nr-route-polylines-solid',
          type: 'line',
          source: OVERLAY_LINE_SOURCE,
          filter: ['!=', ['get', 'isDashed'], true],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['get', 'weight'],
            'line-opacity': ['get', 'opacity'],
          },
        });
        map.addLayer({
          id: 'nr-route-polylines-dashed',
          type: 'line',
          source: OVERLAY_LINE_SOURCE,
          filter: ['==', ['get', 'isDashed'], true],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['get', 'weight'],
            'line-opacity': ['get', 'opacity'],
            'line-dasharray': [2, 2],
          },
        });
      }

      // 3. Dataset / Custom POI Overlay Points
      const existingPoiSrc = map.getSource(OVERLAY_POI_SOURCE) as GeoJSONSource | undefined;
      if (existingPoiSrc) {
        existingPoiSrc.setData(poiOverlayRef.current);
      } else {
        map.addSource(OVERLAY_POI_SOURCE, { type: 'geojson', data: poiOverlayRef.current });
        map.addLayer({
          id: 'nr-dataset-pois-circle',
          type: 'circle',
          source: OVERLAY_POI_SOURCE,
          minzoom: 5,
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 11, 5, 16, 7],
            'circle-color': [
              'match',
              ['get', 'source'],
              'custom',
              '#059669',
              'override',
              '#d97706',
              '#0284c7',
            ],
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 1.5,
          },
        });
        map.addLayer({
          id: 'nr-dataset-pois-label',
          type: 'symbol',
          source: OVERLAY_POI_SOURCE,
          minzoom: 11,
          layout: {
            'text-field': ['get', 'name'],
            'text-size': 11,
            'text-offset': [0, 1.15],
            'text-anchor': 'top',
            'text-optional': true,
          },
          paint: {
            'text-color': '#0f172a',
            'text-halo-color': '#ffffff',
            'text-halo-width': 1.5,
          },
        });
      }
    } catch {
      // style transition in progress; styledata/idle will retry
    }
  }, []);

  // Load POI overlay GeoJSON for active dataset
  useEffect(() => {
    if (!dataset?.id) {
      poiOverlayRef.current = { type: 'FeatureCollection', features: [] };
      if (mapRef.current) syncOverlays(mapRef.current);
      return;
    }

    const controller = new AbortController();
    fetch('/pois', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request: 'pois', limit: 200 }),
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.features)) return;
        const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
        for (const raw of data.features as Array<{
          geometry?: { type?: string; coordinates?: [number, number] };
          properties?: {
            source?: string;
            category_ids?: Record<string, { category_name?: string; category_group?: string }>;
            osm_tags?: Record<string, string>;
          };
        }>) {
          const coords = raw.geometry?.coordinates;
          if (!Array.isArray(coords) || coords.length < 2) continue;
          const props = raw.properties ?? {};
          const catObj = props.category_ids ? Object.values(props.category_ids)[0] : undefined;
          const name = props.osm_tags?.name || catObj?.category_name || 'POI';
          features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [coords[0], coords[1]] },
            properties: {
              name,
              category: catObj?.category_name || 'POI',
              source: props.source || 'osm',
            },
          });
        }
        poiOverlayRef.current = { type: 'FeatureCollection', features };
        if (mapRef.current) syncOverlays(mapRef.current);
      })
      .catch(() => {
        // Ignore abort / network noise
      });

    return () => controller.abort();
  }, [dataset?.id, syncOverlays]);

  // Fetch active PMTiles basemap status
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/pmtiles/status', { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<PmtilesStatus>) : null))
      .then((status) => {
        if (!status) {
          setActivePmtiles(null);
          return;
        }
        const active = status.activeFile
          ? status.files.find((f) => f.filename === status.activeFile && !f.error) ?? null
          : null;
        setActivePmtiles(active);
        setPmtilesFallbackNotice(null);
      })
      .catch(() => {
        setActivePmtiles(null);
      });
    return () => controller.abort();
  }, [pmtilesRefreshKey]);

  // Load Custom Layers metadata and GeoJSON for visible layers
  useEffect(() => {
    if (!authToken) {
      setCustomLayers([]);
      customLayersDataRef.current = [];
      if (mapRef.current) syncOverlays(mapRef.current);
      return;
    }
    const controller = new AbortController();
    const headers: HeadersInit = { Authorization: `Bearer ${authToken}` };
    fetch('/api/custom-layers', { headers, signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then(async (data: { layers?: CustomLayerRecord[] } | null) => {
        const list = Array.isArray(data?.layers) ? data.layers : [];
        setCustomLayers(list);
        const visibleLayers = list.filter((l) => l.visible);
        const loaded = await Promise.all(
          visibleLayers.map(async (layer) => {
            try {
              const r = await fetch(`/api/custom-layers/${encodeURIComponent(layer.id)}/geojson`, {
                headers,
                signal: controller.signal,
              });
              if (!r.ok) return null;
              const fc = (await r.json()) as GeoJSON.FeatureCollection;
              return { layer, geojson: fc };
            } catch {
              return null;
            }
          }),
        );
        customLayersDataRef.current = loaded.filter(
          (item): item is { layer: CustomLayerRecord; geojson: GeoJSON.FeatureCollection } =>
            item !== null,
        );
        if (mapRef.current) syncOverlays(mapRef.current);
      })
      .catch(() => {
        // Ignore abort / network errors
      });
    return () => controller.abort();
  }, [authToken, customLayersVersion, syncOverlays]);

  // Initialize MapLibre GL map once with OSM raster (switches to PMTiles once status loads)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    ensurePmtilesProtocol();

    if (typeof window !== 'undefined') {
      const origin =
        window.location.origin && window.location.origin !== 'null'
          ? window.location.origin
          : '';
      setWorkerUrl(`${origin}/tiles/maplibre-gl-worker.mjs`);
    }

    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: el,
        style: buildOsmBasemapStyle('light'),
        center: [110.4, -7.0],
        zoom: 5.5,
        localIdeographFontFamily: 'DM Sans, system-ui, sans-serif',
        attributionControl: false,
      });
    } catch (err) {
      setMapError(
        `WebGL tidak tersedia di browser ini untuk merender peta (${(err as Error).message}).`,
      );
      return;
    }

    map.addControl(new NavigationControl({ showCompass: false }), 'top-left');
    map.addControl(
      new AttributionControl({
        compact: true,
        customAttribution: '© OpenStreetMap contributors · NusantaraRoute',
      }),
      'bottom-right',
    );

    const handleSync = () => {
      syncOverlays(map);
      applyLayerVisibility(map, layersVisibleRef.current);
    };

    map.on('load', handleSync);
    map.on('styledata', handleSync);
    map.on('idle', handleSync);

    map.on('error', (evt) => {
      const errEvt = evt as { error?: { message?: string }; sourceId?: string };
      const msg = errEvt?.error?.message;
      if (errEvt?.sourceId === PMTILES_SOURCE) {
        setPmtilesFallbackNotice('Arsip PMTiles gagal dimuat — beralih otomatis ke OSM Raster.');
        setActivePmtiles(null);
        return;
      }
      if (msg && /webgl|context|worker|style/i.test(msg)) {
        setMapError(`Gagal memuat engine peta: ${msg}`);
      }
    });

    map.on('mousemove', (e: MapMouseEvent) => {
      const poiLayers = ['nr-dataset-pois-circle'].filter((id) => Boolean(map.getLayer(id)));
      const hits = poiLayers.length > 0 ? map.queryRenderedFeatures(e.point, { layers: poiLayers }) : [];
      map.getCanvas().style.cursor = hits.length > 0 ? 'pointer' : 'crosshair';
    });

    map.on('click', (e: MapMouseEvent) => {
      const poiLayers = ['nr-dataset-pois-circle'].filter((id) => Boolean(map.getLayer(id)));
      const hits = poiLayers.length > 0 ? map.queryRenderedFeatures(e.point, { layers: poiLayers }) : [];
      if (hits.length > 0) {
        const props = (hits[0].properties ?? {}) as Record<string, unknown>;
        setInspectedFeature({
          layerName: 'Overlay POI Dataset',
          title: String(props.name || 'Point of Interest'),
          subtitle: `${String(props.category || 'POI')} · Sumber: ${String(props.source || 'osm')}`,
        });
      } else {
        const styleLayers = (map.getStyle()?.layers ?? [])
          .map((l) => l.id)
          .filter((id) => id.startsWith('nr-custom-layer-'));
        if (styleLayers.length > 0) {
          const customHits = map.queryRenderedFeatures(e.point, { layers: styleLayers });
          if (customHits.length > 0) {
            const props = (customHits[0].properties ?? {}) as Record<string, unknown>;
            const firstTitle =
              props._layer_name || props.name || props.NAME || props.nama || props.title || 'Fitur Layer';
            const summary = Object.entries(props)
              .filter(([k, v]) => !k.startsWith('_') && v !== null && v !== undefined && String(v).length > 0)
              .slice(0, 2)
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(' · ');
            setInspectedFeature({
              layerName: 'Custom Layer PostGIS',
              title: String(firstTitle),
              subtitle: summary || customHits[0].geometry.type,
            });
          }
        }
      }

      onMapClickRef.current(
        Number(e.lngLat.lng.toFixed(6)),
        Number(e.lngLat.lat.toFixed(6)),
      );
    });

    const hoverPopup = new Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 8,
    });
    hoverPopupRef.current = hoverPopup;

    map.on('mousemove', (e: MapMouseEvent) => {
      const overlayLayers = [
        'nr-route-polylines-solid',
        'nr-route-polylines-dashed',
        'nr-route-polygons-fill',
      ].filter((id) => Boolean(map.getLayer(id)));
      if (overlayLayers.length === 0) {
        hoverPopup.remove();
        return;
      }
      const hits = map.queryRenderedFeatures(e.point, { layers: overlayLayers });
      const popupText = hits[0]?.properties?.popupText as string | undefined;
      if (popupText) {
        hoverPopup
          .setLngLat(e.lngLat)
          .setHTML(`<div style="font-size:12px">${escapeHtml(popupText)}</div>`)
          .addTo(map);
      } else {
        hoverPopup.remove();
      }
    });

    mapRef.current = map;

    const rafId = requestAnimationFrame(() => {
      map.resize();
    });

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      hoverPopup.remove();
      for (const mk of markerInstancesRef.current) {
        mk.remove();
      }
      markerInstancesRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, [applyLayerVisibility, syncOverlays]);

  // Switch between PMTiles vector style and OSM raster fallback when file or theme changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const targetKey = activePmtiles ? `pmtiles:${activePmtiles.filename}:${theme}` : `osm:${theme}`;
    if (mountedStyleKeyRef.current === targetKey) return;
    mountedStyleKeyRef.current = targetKey;
    map.setStyle(
      activePmtiles ? buildPmtilesStyle(activePmtiles, theme) : buildOsmBasemapStyle(theme),
    );
  }, [activePmtiles, theme]);

  // Apply layer toggles cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    applyLayerVisibility(map, layersVisible);
  }, [layersVisible, applyLayerVisibility]);

  // Sync route/isochrone overlays whenever data updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    syncOverlays(map);
  }, [polygons, polylines, syncOverlays]);

  // Sync HTML markers + popups
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const mk of markerInstancesRef.current) {
      mk.remove();
    }
    markerInstancesRef.current = [];

    for (const m of markers) {
      if (!Number.isFinite(m.lon) || !Number.isFinite(m.lat)) continue;
      const el = document.createElement('div');
      el.className = m.shape === 'square' ? 'nr-marker-square' : 'nr-marker-pin';
      el.style.width = '26px';
      el.style.height = '26px';
      el.style.background = m.color;
      el.style.cursor = 'pointer';
      el.title = m.title;
      el.textContent = m.label;

      el.addEventListener('click', (evt) => {
        evt.stopPropagation();
      });

      const marker = new Marker({ element: el, anchor: 'center' }).setLngLat([m.lon, m.lat]);

      const html =
        m.popupHtml ||
        `<div style="font-size:12px"><strong>${escapeHtml(m.title)}</strong><br/><span style="color:#475569;font-family:monospace">${m.lon.toFixed(5)}, ${m.lat.toFixed(5)}</span></div>`;
      marker.setPopup(new Popup({ offset: 14 }).setHTML(html));
      marker.addTo(map);
      markerInstancesRef.current.push(marker);
    }
  }, [markers]);

  // Fit bounds when active dataset changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !dataset) return;
    if (lastFittedDatasetIdRef.current !== dataset.id) {
      lastFittedDatasetIdRef.current = dataset.id;
      const { minLon, minLat, maxLon, maxLat } = dataset.bbox;
      if (
        Number.isFinite(minLon) &&
        Number.isFinite(minLat) &&
        Number.isFinite(maxLon) &&
        Number.isFinite(maxLat) &&
        maxLon > minLon &&
        maxLat > minLat
      ) {
        map.resize();
        map.fitBounds(
          [
            [minLon, minLat],
            [maxLon, maxLat],
          ],
          { padding: 36, duration: 400 },
        );
      }
    }
  }, [dataset]);

  // Smooth flyTo when focusCenter updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusCenter) return;
    const [lon, lat] = focusCenter;
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      map.flyTo({
        center: [lon, lat],
        zoom: Math.max(map.getZoom(), 15),
        duration: 500,
      });
    }
  }, [focusCenter]);

  const handleFitDataset = () => {
    const map = mapRef.current;
    if (!map || !dataset) return;
    map.resize();
    map.fitBounds(
      [
        [dataset.bbox.minLon, dataset.bbox.minLat],
        [dataset.bbox.maxLon, dataset.bbox.maxLat],
      ],
      { padding: 36, duration: 400 },
    );
  };

  const clickHint: Record<ConsoleService, string> = {
    directions:
      'Klik peta untuk menambah titik rute · Basemap OpenStreetMap dengan overlay rute & POI dataset aktif',
    matrix: 'Klik peta untuk menambah lokasi matriks asal-tujuan',
    isochrones: 'Klik peta untuk menentukan titik pusat jangkauan',
    optimization: 'Klik peta untuk menambah titik pengiriman (Job)',
    geocode: 'Klik peta untuk reverse geocoding atau titik pusat POI',
  };

  return (
    <div className="relative flex-1 min-h-[420px] h-full bg-slate-100">
      <div ref={containerRef} className="absolute inset-0 w-full h-full" />

      {mapError && (
        <div className="absolute inset-x-4 top-14 z-20 px-4 py-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 shadow-sm">
          {mapError}
        </div>
      )}

      {pmtilesFallbackNotice && (
        <div className="absolute left-3 top-3 z-20 px-3 py-1.5 bg-amber-50 border border-amber-200 rounded-md text-[11px] text-amber-800 shadow-sm">
          {pmtilesFallbackNotice}
        </div>
      )}

      {/* Top-Right Basemap (PMTiles / OSM) & Overlay Controls */}
      <div className="absolute top-3 right-3 z-10 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          title={
            activePmtiles
              ? `Basemap vektor PMTiles: ${activePmtiles.filename}`
              : 'Basemap fallback OpenStreetMap raster'
          }
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
        >
          {theme === 'light' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>
            {activePmtiles
              ? theme === 'light'
                ? 'PMTiles Terang'
                : 'PMTiles Gelap'
              : theme === 'light'
                ? 'OSM Standar'
                : 'OSM Redup'}
          </span>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setShowLayerMenu((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm ${
              showLayerMenu
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Overlay Peta</span>
          </button>

          {showLayerMenu && (
            <div className="absolute right-0 mt-1.5 w-60 bg-white border border-slate-200 rounded-md shadow-md p-2.5 space-y-2 text-xs text-slate-700 max-h-80 overflow-y-auto">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5 pb-1 border-b border-slate-100">
                <MapIcon className="w-3.5 h-3.5 text-blue-600" />
                <span>Overlay Rute &amp; POI</span>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={layersVisible.routes}
                  onChange={(e) =>
                    setLayersVisible((prev) => ({ ...prev, routes: e.target.checked }))
                  }
                  className="rounded border-slate-300"
                />
                <span>Rute &amp; Isochrone</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={layersVisible.ferries}
                  onChange={(e) =>
                    setLayersVisible((prev) => ({ ...prev, ferries: e.target.checked }))
                  }
                  className="rounded border-slate-300"
                />
                <span>Segmen Feri</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={layersVisible.pois}
                  onChange={(e) =>
                    setLayersVisible((prev) => ({ ...prev, pois: e.target.checked }))
                  }
                  className="rounded border-slate-300"
                />
                <span>Titik POI Dataset</span>
              </label>

              {customLayers.length > 0 && (
                <>
                  <div className="font-semibold text-slate-900 pt-1.5 pb-1 border-t border-slate-100">
                    Custom Layer PostGIS
                  </div>
                  <div className="space-y-1.5">
                    {customLayers.map((cl) => (
                      <label key={cl.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cl.visible}
                          onChange={(e) => {
                            const nextVisible = e.target.checked;
                            setCustomLayers((prev) =>
                              prev.map((item) =>
                                item.id === cl.id ? { ...item, visible: nextVisible } : item,
                              ),
                            );
                            customLayersDataRef.current = customLayersDataRef.current.map((entry) =>
                              entry.layer.id === cl.id
                                ? { ...entry, layer: { ...entry.layer, visible: nextVisible } }
                                : entry,
                            );
                            if (mapRef.current) syncOverlays(mapRef.current);
                            if (authToken) {
                              void fetch(`/api/custom-layers/${encodeURIComponent(cl.id)}`, {
                                method: 'PATCH',
                                headers: {
                                  'Content-Type': 'application/json',
                                  Authorization: `Bearer ${authToken}`,
                                },
                                body: JSON.stringify({ visible: nextVisible }),
                              });
                            }
                          }}
                          className="rounded border-slate-300"
                        />
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0 border border-slate-300"
                          style={{ backgroundColor: cl.color }}
                        />
                        <span className="truncate flex-1">{cl.name}</span>
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={handleFitDataset}
          title="Pusatkan ke cakupan dataset PBF aktif"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
        >
          <Crosshair className="w-3.5 h-3.5" />
          <span>Pusatkan Peta</span>
        </button>
      </div>

      {/* Bottom-Left Hint + Feature Inspection Card */}
      <div className="absolute bottom-3 left-3 z-10 flex flex-col gap-1.5 max-w-[calc(100%-24px)]">
        {inspectedFeature && (
          <div className="pointer-events-auto bg-white border border-slate-200 rounded-md px-3 py-2 shadow-sm text-xs flex items-start justify-between gap-3 max-w-sm">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-blue-700">
                {inspectedFeature.layerName}
              </div>
              <div className="font-semibold text-slate-900 truncate">
                {inspectedFeature.title}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {inspectedFeature.subtitle}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setInspectedFeature(null)}
              aria-label="Tutup detail fitur"
              className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="pointer-events-none bg-white/95 border border-slate-200 px-3 py-1.5 rounded-md text-xs text-slate-700 shadow-sm">
          {hintText ?? clickHint[activeService]}
        </div>
      </div>
    </div>
  );
}
