import L from 'leaflet';
import { Crosshair, Layers, Map as MapIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ConsoleService, OsmDatasetMetadata } from '../types/api';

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
}

type BasemapId = 'osm' | 'carto';

const BASEMAPS: Record<
  BasemapId,
  { label: string; url: string; attribution: string }
> = {
  osm: {
    label: 'Peta OSM',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
  },
  carto: {
    label: 'Peta Terang',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
  },
};

export function MapCanvas({
  dataset,
  activeService,
  markers,
  polylines,
  polygons,
  onMapClick,
  hintText,
  focusCenter,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const networkLayerRef = useRef<L.GeoJSON | null>(null);
  const polygonLayerRef = useRef<L.LayerGroup | null>(null);
  const polylineLayerRef = useRef<L.LayerGroup | null>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;

  const [basemap, setBasemap] = useState<BasemapId>('osm');
  const [showNetwork, setShowNetwork] = useState(false);
  const [loadingNetwork, setLoadingNetwork] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [-7.0, 110.4],
      zoom: 6,
      zoomControl: true,
    });

    polygonLayerRef.current = L.layerGroup().addTo(map);
    polylineLayerRef.current = L.layerGroup().addTo(map);
    markerLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      onMapClickRef.current(
        Number(e.latlng.lng.toFixed(6)),
        Number(e.latlng.lat.toFixed(6)),
      );
    });

    mapRef.current = map;

    const rafId = requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
    });

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
    };
  }, []);

  // Manage basemap TileLayer + automatic fallback if primary tile server fails
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      tileLayerRef.current.remove();
      tileLayerRef.current = null;
    }

    const cfg = BASEMAPS[basemap];
    let errorCount = 0;
    const layer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: 19,
    });

    layer.on('tileerror', () => {
      errorCount += 1;
      if (basemap === 'osm' && errorCount >= 3) {
        setBasemap('carto');
      }
    });

    layer.addTo(map);
    tileLayerRef.current = layer;

    return () => {
      layer.off('tileerror');
    };
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !dataset) return;
    const { minLon, minLat, maxLon, maxLat } = dataset.bbox;
    if (
      Number.isFinite(minLon) &&
      Number.isFinite(minLat) &&
      Number.isFinite(maxLon) &&
      Number.isFinite(maxLat) &&
      maxLon > minLon &&
      maxLat > minLat
    ) {
      map.invalidateSize({ animate: false });
      map.fitBounds(
        [
          [minLat, minLon],
          [maxLat, maxLon],
        ],
        { padding: [24, 24] },
      );
    }
  }, [dataset?.id]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusCenter) return;
    const [lon, lat] = focusCenter;
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      map.setView([lat, lon], Math.max(map.getZoom(), 15), { animate: true });
    }
  }, [focusCenter]);

  // Viewport-scoped PBF Road & Ferry Network Overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const clearLayer = () => {
      if (networkLayerRef.current) {
        networkLayerRef.current.remove();
        networkLayerRef.current = null;
      }
    };

    if (!showNetwork) {
      clearLayer();
      return;
    }

    let cancelled = false;
    const loadViewportNetwork = () => {
      const b = map.getBounds();
      const bboxParam = `${b.getWest().toFixed(5)},${b.getSouth().toFixed(5)},${b.getEast().toFixed(5)},${b.getNorth().toFixed(5)}`;
      setLoadingNetwork(true);
      fetch(`/api/datasets/active/network?bbox=${encodeURIComponent(bboxParam)}`)
        .then((res) => res.json())
        .then((geojson) => {
          if (cancelled || !mapRef.current) return;
          clearLayer();
          const layer = L.geoJSON(geojson, {
            style: (feature) => {
              const hw = feature?.properties?.highway;
              const isToll = Boolean(feature?.properties?.toll);
              const isFerry = Boolean(feature?.properties?.ferry) || hw === 'ferry';
              const color = isFerry
                ? '#0891b2'
                : isToll
                  ? '#d97706'
                  : hw === 'cycleway'
                    ? '#059669'
                    : hw === 'pedestrian' || hw === 'footway'
                      ? '#64748b'
                      : '#3b82f6';
              return {
                color,
                weight: isFerry || hw === 'motorway' || hw === 'trunk' ? 3 : 2,
                opacity: isFerry ? 0.85 : 0.65,
                dashArray: isFerry
                  ? '6 6'
                  : hw === 'pedestrian' || hw === 'footway'
                    ? '4 4'
                    : undefined,
              };
            },
            onEachFeature: (feature, layerItem) => {
              const p = feature.properties;
              if (p?.name) {
                layerItem.bindTooltip(
                  `${p.name} (${p.ferry ? 'Feri Lintas Pulau' : p.highway}, ${p.maxspeed} km/j)`,
                  { sticky: true },
                );
              }
            },
          }).addTo(mapRef.current);
          networkLayerRef.current = layer;
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) setLoadingNetwork(false);
        });
    };

    loadViewportNetwork();
    map.on('moveend', loadViewportNetwork);

    return () => {
      cancelled = true;
      map.off('moveend', loadViewportNetwork);
      clearLayer();
    };
  }, [showNetwork, dataset?.id]);

  useEffect(() => {
    const group = polygonLayerRef.current;
    if (!group) return;
    group.clearLayers();

    for (const poly of polygons) {
      const latLngRings = poly.coordinates.map((ring) =>
        ring.map(([lon, lat]) => [lat, lon] as [number, number]),
      );
      const layer = L.polygon(latLngRings, {
        color: poly.color,
        weight: 2,
        opacity: 0.9,
        fillColor: poly.color,
        fillOpacity: poly.fillOpacity ?? 0.22,
      });
      if (poly.popupText) {
        layer.bindTooltip(poly.popupText, { sticky: true });
      }
      layer.addTo(group);
    }
  }, [polygons]);

  useEffect(() => {
    const group = polylineLayerRef.current;
    if (!group) return;
    group.clearLayers();

    for (const line of polylines) {
      const latLngs = line.coordinates.map(([lon, lat]) => [lat, lon] as [number, number]);
      if (latLngs.length < 2) continue;
      L.polyline(latLngs, {
        color: '#ffffff',
        weight: (line.weight ?? 5) + 3,
        opacity: 0.85,
      }).addTo(group);

      const mainLine = L.polyline(latLngs, {
        color: line.color,
        weight: line.weight ?? 5,
        opacity: line.opacity ?? 0.92,
        dashArray: line.dashArray,
      });
      if (line.popupText) {
        mainLine.bindTooltip(line.popupText, { sticky: true });
      }
      mainLine.addTo(group);
    }
  }, [polylines]);

  useEffect(() => {
    const group = markerLayerRef.current;
    if (!group) return;
    group.clearLayers();

    for (const m of markers) {
      const cls = m.shape === 'square' ? 'nr-marker-square' : 'nr-marker-pin';
      const icon = L.divIcon({
        className: '',
        iconSize: [26, 26],
        iconAnchor: [13, 13],
        html: `<div class="${cls}" style="width:26px;height:26px;background:${m.color}">${m.label}</div>`,
      });
      const marker = L.marker([m.lat, m.lon], { icon, title: m.title });
      if (m.popupHtml) {
        marker.bindPopup(m.popupHtml);
      } else {
        marker.bindTooltip(`${m.title} (${m.lat.toFixed(5)}, ${m.lon.toFixed(5)})`);
      }
      marker.addTo(group);
    }
  }, [markers]);

  const handleFitDataset = () => {
    const map = mapRef.current;
    if (!map || !dataset) return;
    map.invalidateSize({ animate: false });
    map.fitBounds(
      [
        [dataset.bbox.minLat, dataset.bbox.minLon],
        [dataset.bbox.maxLat, dataset.bbox.maxLon],
      ],
      { padding: [24, 24] },
    );
  };

  const clickHint: Record<ConsoleService, string> = {
    directions: 'Klik peta untuk menambah titik rute (garis putus-putus biru laut = penyeberangan feri)',
    matrix: 'Klik peta untuk menambah lokasi matriks asal-tujuan',
    isochrones: 'Klik peta untuk menentukan titik pusat jangkauan',
    optimization: 'Klik peta untuk menambah titik pengiriman (Job)',
    geocode: 'Klik peta untuk reverse geocoding atau titik pusat POI',
  };

  return (
    <div className="relative flex-1 min-h-[380px] h-full bg-slate-100">
      <div ref={containerRef} className="absolute inset-0 w-full h-full" />

      <div className="absolute top-3 right-3 z-[400] flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setBasemap((b) => (b === 'osm' ? 'carto' : 'osm'))}
          title="Ganti layer peta dasar"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
        >
          <MapIcon className="w-3.5 h-3.5" />
          <span>{BASEMAPS[basemap].label}</span>
        </button>

        <button
          type="button"
          onClick={() => setShowNetwork((v) => !v)}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm ${
            showNetwork
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>{loadingNetwork ? 'Memuat Graf...' : 'Graf Jalan PBF'}</span>
        </button>

        <button
          type="button"
          onClick={handleFitDataset}
          title="Pusatkan ke cakupan PBF aktif"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
        >
          <Crosshair className="w-3.5 h-3.5" />
          <span>Pusatkan Peta</span>
        </button>
      </div>

      <div className="absolute bottom-3 left-3 z-[400] pointer-events-none bg-white/95 border border-slate-200 px-3 py-1.5 rounded-md text-xs text-slate-700 shadow-sm max-w-[calc(100%-24px)]">
        {hintText ?? clickHint[activeService]}
      </div>
    </div>
  );
}
