import { customOverlayStore } from '../customOverlayStore.ts';
import { haversineMeters } from '../pbf/diskCompiler.ts';
import type { PoisRequest, RoutingGraphStore, SpatialLocationRecord } from '../types.ts';

function toPeliasFeature(
  record: SpatialLocationRecord,
  confidence: number,
  distanceKm?: number,
) {
  const properties: Record<string, unknown> = {
    id: record.id,
    gid: `openstreetmap:${record.layer}:${record.id}`,
    layer: record.layer,
    source: record.customSource === 'custom' ? 'nusantararoute-custom' : 'openstreetmap',
    source_id: record.osmId > 0 ? `${record.osmType}/${record.osmId}` : record.id,
    name: record.name,
    label: record.label,
    confidence,
    match_type: confidence >= 0.85 ? 'exact' : 'fallback',
    country: record.country ?? 'Indonesia',
    region: 'Indonesia',
    locality: record.city ?? record.district ?? 'Indonesia',
    borough: record.district ?? record.city,
    street: record.street,
    housenumber: record.housenumber,
    category: record.categoryName,
    osm_tags: record.tags,
  };
  if (record.customSource) {
    properties.custom_source = record.customSource;
  }
  if (distanceKm !== undefined) {
    properties.distance = Number(distanceKm.toFixed(4));
  }
  return {
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates: [record.lon, record.lat],
    },
    properties,
  };
}

export async function searchGeocode(
  graph: RoutingGraphStore,
  query: string,
  options: {
    size?: number;
    focusLon?: number;
    focusLat?: number;
    layers?: string[];
  } = {},
) {
  const top = await graph.searchLocations(query, options);
  const features = top.map((item) => toPeliasFeature(item.record, item.score));
  const bbox = computeFeatureBbox(features, graph);

  return {
    geocoding: {
      version: '0.2',
      attribution: 'openrouteservice.org | OpenStreetMap contributors',
      query: {
        text: query,
        size: options.size ?? 10,
      },
      timestamp: Date.now(),
    },
    type: 'FeatureCollection',
    features,
    bbox,
  };
}

export async function reverseGeocode(
  graph: RoutingGraphStore,
  lon: number,
  lat: number,
  options: {
    size?: number;
    radiusKm?: number;
    layers?: string[];
  } = {},
) {
  const radiusKm = options.radiusKm ?? 3;
  const radiusM = radiusKm * 1000;
  const top = await graph.reverseLocations(lon, lat, options);

  const features = top.map((item) => {
    const conf = Math.max(0.3, Number((1 - item.distM / radiusM).toFixed(3)));
    return toPeliasFeature(item.record, conf, item.distM / 1000);
  });

  return {
    geocoding: {
      version: '0.2',
      attribution: 'openrouteservice.org | OpenStreetMap contributors',
      query: {
        'point.lat': lat,
        'point.lon': lon,
        size: options.size ?? 5,
      },
      timestamp: Date.now(),
    },
    type: 'FeatureCollection',
    features,
    bbox: computeFeatureBbox(features, graph),
  };
}

function pointInPolygon(lon: number, lat: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export async function queryPois(graph: RoutingGraphStore, req: PoisRequest) {
  let effectiveBbox = req.geometry?.bbox;
  if (!effectiveBbox && req.geometry?.geojson) {
    const gj = req.geometry.geojson;
    if (gj.type === 'Point' && Array.isArray(gj.coordinates) && gj.coordinates.length >= 2) {
      const [cLon, cLat] = gj.coordinates as [number, number];
      const bufferM = Math.min(25000, Math.max(50, req.geometry.buffer ?? 2000));
      const dLat = bufferM / 111000;
      const dLon = bufferM / Math.max(20000, 111000 * Math.cos((cLat * Math.PI) / 180));
      effectiveBbox = [
        [cLon - dLon, cLat - dLat],
        [cLon + dLon, cLat + dLat],
      ];
    } else if (gj.type === 'Polygon' && Array.isArray(gj.coordinates)) {
      const ring = (gj.coordinates as [number, number][][])[0];
      if (ring && ring.length >= 3) {
        let minLon = Infinity;
        let minLat = Infinity;
        let maxLon = -Infinity;
        let maxLat = -Infinity;
        for (const pt of ring) {
          if (pt[0] < minLon) minLon = pt[0];
          if (pt[1] < minLat) minLat = pt[1];
          if (pt[0] > maxLon) maxLon = pt[0];
          if (pt[1] > maxLat) maxLat = pt[1];
        }
        if (Number.isFinite(minLon)) {
          effectiveBbox = [
            [minLon, minLat],
            [maxLon, maxLat],
          ];
        }
      }
    }
  }

  const poiRecords = await graph.getPois({
    bbox: effectiveBbox,
    categoryIds: req.filters?.category_ids,
    categoryGroupIds: req.filters?.category_group_ids,
    names: req.filters?.name,
  });

  if (req.request === 'list') {
    const groups: Record<string, { id: number; name: string; children: Record<string, number> }> = {};
    for (const cat of customOverlayStore.listCategories(false)) {
      if (!groups[cat.groupName]) {
        groups[cat.groupName] = { id: cat.groupId, name: cat.groupName, children: {} };
      }
      groups[cat.groupName].children[cat.name] = cat.categoryId;
    }
    for (const r of poiRecords) {
      const cat = customOverlayStore.getCategory(r.categoryId);
      const gid = cat?.groupId ?? Math.floor(r.categoryId / 10) * 10;
      const gName = cat?.groupName ?? r.categoryGroup;
      const cName = cat?.name ?? r.categoryName;
      if (!groups[gName]) {
        groups[gName] = { id: gid, name: gName, children: {} };
      }
      groups[gName].children[cName] = r.categoryId;
    }
    return groups;
  }

  let filtered = poiRecords;
  if (req.geometry?.geojson) {
    const gj = req.geometry.geojson;
    if (gj.type === 'Point' && Array.isArray(gj.coordinates)) {
      const [cLon, cLat] = gj.coordinates as [number, number];
      const bufferM = Math.min(25000, Math.max(50, req.geometry.buffer ?? 2000));
      filtered = filtered.filter((r) => haversineMeters(cLon, cLat, r.lon, r.lat) <= bufferM);
    } else if (gj.type === 'Polygon' && Array.isArray(gj.coordinates)) {
      const ring = (gj.coordinates as [number, number][][])[0];
      if (ring && ring.length >= 3) {
        filtered = filtered.filter((r) => pointInPolygon(r.lon, r.lat, ring));
      }
    }
  }

  if (req.request === 'stats') {
    const places: Record<string, { group_id: number; total_count: number }> = {};
    for (const r of filtered) {
      if (!places[r.categoryGroup]) {
        places[r.categoryGroup] = {
          group_id: Math.floor(r.categoryId / 10) * 10,
          total_count: 0,
        };
      }
      places[r.categoryGroup].total_count++;
    }
    return {
      places,
      information: {
        attribution: 'openrouteservice.org | OpenStreetMap contributors',
        version: '2.0',
        timestamp: Date.now(),
      },
    };
  }

  const limit = Math.min(200, Math.max(1, req.limit ?? 50));
  const centerPoint =
    req.geometry?.geojson?.type === 'Point' && Array.isArray(req.geometry.geojson.coordinates)
      ? (req.geometry.geojson.coordinates as [number, number])
      : graph.metadata.center;

  const sorted = [...filtered].sort((a, b) => {
    if (req.sortby === 'category') {
      return a.categoryId - b.categoryId;
    }
    return (
      haversineMeters(centerPoint[0], centerPoint[1], a.lon, a.lat) -
      haversineMeters(centerPoint[0], centerPoint[1], b.lon, b.lat)
    );
  });

  const features = sorted.slice(0, limit).map((r) => ({
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates: [r.lon, r.lat],
    },
    properties: {
      osm_id: r.osmId,
      osm_type: r.osmType === 'node' ? 1 : 2,
      custom_id: r.customId ?? null,
      source: r.customSource ?? 'osm',
      ...(r.customSource ? { custom_source: r.customSource } : {}),
      distance: Math.round(haversineMeters(centerPoint[0], centerPoint[1], r.lon, r.lat)),
      category_ids: {
        [String(r.categoryId)]: {
          category_name: r.categoryName,
          category_group: r.categoryGroup,
        },
      },
      osm_tags: {
        name: r.name,
        ...r.tags,
      },
    },
  }));

  return {
    type: 'FeatureCollection',
    bbox: computeFeatureBbox(features, graph),
    features,
    information: {
      attribution: 'openrouteservice.org | OpenStreetMap contributors',
      version: '2.0',
      timestamp: Date.now(),
    },
  };
}

function computeFeatureBbox(
  features: { geometry: { coordinates: number[] } }[],
  graph: RoutingGraphStore,
): [number, number, number, number] {
  if (features.length === 0) {
    return [
      graph.metadata.bbox.minLon,
      graph.metadata.bbox.minLat,
      graph.metadata.bbox.maxLon,
      graph.metadata.bbox.maxLat,
    ];
  }
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const f of features) {
    const [lon, lat] = f.geometry.coordinates;
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}
