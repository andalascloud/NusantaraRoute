import path from 'node:path';
import { gpx as gpxToGeoJson, kml as kmlToGeoJson } from '@tmcw/togeojson';
import { DOMParser } from '@xmldom/xmldom';
import type { CustomLayerImportFormat, CustomLayerPreviewResult } from './types.ts';

export interface ParsedGeometryFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: {
    type:
      | 'Point'
      | 'MultiPoint'
      | 'LineString'
      | 'MultiLineString'
      | 'Polygon'
      | 'MultiPolygon';
    coordinates: unknown;
  };
}

export interface ParsedLayerImportResult {
  preview: CustomLayerPreviewResult;
  features: ParsedGeometryFeature[];
}

export interface ParseLayerOptions {
  buffer: Buffer;
  originalName: string;
  latColumn?: string;
  lonColumn?: string;
  nameColumn?: string;
}

const ALLOWED_GEOMETRY_TYPES = new Set([
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
]);

export function detectImportFormat(originalName: string): CustomLayerImportFormat {
  const lower = path.basename(originalName).toLowerCase();
  if (lower.endsWith('.geojson') || lower.endsWith('.json')) return 'geojson';
  if (lower.endsWith('.zip')) return 'shapefile-zip';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.gpx')) return 'gpx';
  if (lower.endsWith('.kml')) return 'kml';
  throw new Error(
    'Format file tidak didukung. Gunakan GeoJSON (.geojson/.json), Shapefile ZIP (.zip), CSV (.csv), GPX (.gpx), atau KML (.kml).',
  );
}

function isValidCoordPair(c: unknown): c is [number, number] {
  if (!Array.isArray(c) || c.length < 2) return false;
  const lon = Number(c[0]);
  const lat = Number(c[1]);
  return (
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function stripZAndValidateCoords(
  geomType: string,
  coords: unknown,
  bboxAcc: { minLon: number; minLat: number; maxLon: number; maxLat: number },
): unknown | null {
  const touch = (lon: number, lat: number) => {
    if (lon < bboxAcc.minLon) bboxAcc.minLon = lon;
    if (lat < bboxAcc.minLat) bboxAcc.minLat = lat;
    if (lon > bboxAcc.maxLon) bboxAcc.maxLon = lon;
    if (lat > bboxAcc.maxLat) bboxAcc.maxLat = lat;
  };

  if (geomType === 'Point') {
    if (!isValidCoordPair(coords)) return null;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    touch(lon, lat);
    return [lon, lat];
  }

  if (geomType === 'MultiPoint' || geomType === 'LineString') {
    if (!Array.isArray(coords)) return null;
    const out: [number, number][] = [];
    for (const pt of coords) {
      if (!isValidCoordPair(pt)) return null;
      const lon = Number(pt[0]);
      const lat = Number(pt[1]);
      touch(lon, lat);
      out.push([lon, lat]);
    }
    const minLen = geomType === 'LineString' ? 2 : 1;
    return out.length >= minLen ? out : null;
  }

  if (geomType === 'MultiLineString' || geomType === 'Polygon') {
    if (!Array.isArray(coords)) return null;
    const out: [number, number][][] = [];
    for (const ring of coords) {
      if (!Array.isArray(ring)) return null;
      const cleanRing: [number, number][] = [];
      for (const pt of ring) {
        if (!isValidCoordPair(pt)) return null;
        const lon = Number(pt[0]);
        const lat = Number(pt[1]);
        touch(lon, lat);
        cleanRing.push([lon, lat]);
      }
      if (geomType === 'Polygon') {
        if (cleanRing.length < 3) return null;
        const first = cleanRing[0];
        const last = cleanRing[cleanRing.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) {
          cleanRing.push([first[0], first[1]]);
        }
        if (cleanRing.length < 4) return null;
      } else if (cleanRing.length < 2) {
        return null;
      }
      out.push(cleanRing);
    }
    return out.length >= 1 ? out : null;
  }

  if (geomType === 'MultiPolygon') {
    if (!Array.isArray(coords)) return null;
    const out: [number, number][][][] = [];
    for (const poly of coords) {
      const cleaned = stripZAndValidateCoords('Polygon', poly, { ...bboxAcc });
      if (!cleaned) return null;
      // update bboxAcc properly
      for (const ring of cleaned as [number, number][][]) {
        for (const [lon, lat] of ring) touch(lon, lat);
      }
      out.push(cleaned as [number, number][][]);
    }
    return out.length >= 1 ? out : null;
  }

  return null;
}

function summarizeGeometryType(features: ParsedGeometryFeature[]): string {
  const types = new Set(features.map((f) => f.geometry.type));
  if (types.size === 0) return 'Unknown';
  if (types.size === 1) return Array.from(types)[0];
  const hasPt = types.has('Point') || types.has('MultiPoint');
  const hasLine = types.has('LineString') || types.has('MultiLineString');
  const hasPoly = types.has('Polygon') || types.has('MultiPolygon');
  if (hasPt && !hasLine && !hasPoly) return 'Point';
  if (hasLine && !hasPt && !hasPoly) return 'LineString';
  if (hasPoly && !hasPt && !hasLine) return 'Polygon';
  return 'Mixed';
}

function parseCsvRows(text: string): { headers: string[]; rows: string[][] } {
  const normalized = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (normalized[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((v) => v.length > 0)) rows.push(row);
  }

  if (rows.length === 0) return { headers: [], rows: [] };
  const headers = rows[0].map((h, idx) => h || `col_${idx + 1}`);
  return { headers, rows: rows.slice(1) };
}

function autoDetectColumn(headers: string[], candidates: string[]): string | null {
  const lowerHeaders = headers.map((h) => ({ raw: h, lower: h.toLowerCase().trim() }));
  for (const cand of candidates) {
    const exact = lowerHeaders.find((h) => h.lower === cand);
    if (exact) return exact.raw;
  }
  for (const cand of candidates) {
    const partial = lowerHeaders.find((h) => h.lower.includes(cand));
    if (partial) return partial.raw;
  }
  return null;
}

function sanitizeProperties(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (v === null || v === undefined) {
      out[k] = null;
    } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    } else {
      out[k] = String(v).slice(0, 500);
    }
  }
  return out;
}

function extractRawFeatures(obj: unknown): Array<{ geometry?: unknown; properties?: unknown }> {
  if (!obj || typeof obj !== 'object') return [];
  const data = obj as {
    type?: string;
    features?: unknown[];
    geometry?: unknown;
    properties?: unknown;
    coordinates?: unknown;
  };
  if (Array.isArray(obj)) {
    const combined: Array<{ geometry?: unknown; properties?: unknown }> = [];
    for (const item of obj) {
      combined.push(...extractRawFeatures(item));
    }
    return combined;
  }
  if (data.type === 'FeatureCollection' && Array.isArray(data.features)) {
    return data.features as Array<{ geometry?: unknown; properties?: unknown }>;
  }
  if (data.type === 'Feature' && data.geometry) {
    return [{ geometry: data.geometry, properties: data.properties }];
  }
  if (data.type && ALLOWED_GEOMETRY_TYPES.has(data.type) && data.coordinates) {
    return [{ geometry: data, properties: {} }];
  }
  return [];
}

export async function parseCustomLayerFile(
  options: ParseLayerOptions,
): Promise<ParsedLayerImportResult> {
  const safeName = path.basename(options.originalName);
  const format = detectImportFormat(safeName);
  const suggestedName =
    safeName
      .replace(/\.(geojson|json|zip|csv|gpx|kml)$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim()
      .slice(0, 80) || 'Custom Layer';

  let rawFeatures: Array<{ geometry?: unknown; properties?: unknown }> = [];
  let csvColumns: string[] | undefined;
  let detectedLatColumn: string | null | undefined;
  let detectedLonColumn: string | null | undefined;
  let detectedNameColumn: string | null | undefined;
  const skipReasonsSet = new Set<string>();
  let preSkipped = 0;

  if (format === 'geojson') {
    const parsed = JSON.parse(options.buffer.toString('utf8'));
    rawFeatures = extractRawFeatures(parsed);
    if (rawFeatures.length === 0) {
      throw new Error('File GeoJSON tidak berisi Feature atau geometri yang valid.');
    }
  } else if (format === 'shapefile-zip') {
    const g = globalThis as unknown as { self?: typeof globalThis };
    if (typeof g.self === 'undefined') {
      g.self = globalThis;
    }
    const shpModule = await import('shpjs');
    const shpFn = (shpModule.default ?? shpModule) as unknown as (
      input: Buffer | ArrayBuffer | Uint8Array,
    ) => Promise<unknown>;
    const shpResult = await shpFn(options.buffer);
    rawFeatures = extractRawFeatures(shpResult);
    if (rawFeatures.length === 0) {
      throw new Error('Arsip Shapefile ZIP tidak berisi file .shp/.dbf dengan fitur yang valid.');
    }
  } else if (format === 'csv') {
    const { headers, rows } = parseCsvRows(options.buffer.toString('utf8'));
    if (headers.length === 0 || rows.length === 0) {
      throw new Error('File CSV kosong atau tidak memiliki header kolom.');
    }
    csvColumns = headers;
    detectedLatColumn =
      options.latColumn && headers.includes(options.latColumn)
        ? options.latColumn
        : autoDetectColumn(headers, ['lat', 'latitude', 'y', 'lintang']);
    detectedLonColumn =
      options.lonColumn && headers.includes(options.lonColumn)
        ? options.lonColumn
        : autoDetectColumn(headers, ['lon', 'lng', 'long', 'longitude', 'x', 'bujur']);
    detectedNameColumn =
      options.nameColumn && headers.includes(options.nameColumn)
        ? options.nameColumn
        : autoDetectColumn(headers, ['name', 'nama', 'title', 'label', 'lokasi', 'id']);

    if (!detectedLatColumn || !detectedLonColumn) {
      throw new Error(
        `Kolom koordinat latitude/longitude belum terdeteksi otomatis. Kolom tersedia: ${headers.slice(0, 12).join(', ')}.`,
      );
    }

    const latIdx = headers.indexOf(detectedLatColumn);
    const lonIdx = headers.indexOf(detectedLonColumn);
    const nameIdx = detectedNameColumn ? headers.indexOf(detectedNameColumn) : -1;

    for (const r of rows) {
      const latVal = Number((r[latIdx] ?? '').replace(',', '.'));
      const lonVal = Number((r[lonIdx] ?? '').replace(',', '.'));
      if (
        !Number.isFinite(latVal) ||
        !Number.isFinite(lonVal) ||
        latVal < -90 ||
        latVal > 90 ||
        lonVal < -180 ||
        lonVal > 180
      ) {
        preSkipped++;
        skipReasonsSet.add('Koordinat lat/lon tidak valid atau di luar rentang');
        continue;
      }
      const props: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        props[h] = r[idx] ?? '';
      });
      if (nameIdx >= 0 && r[nameIdx] && !props.name) {
        props.name = r[nameIdx];
      }
      rawFeatures.push({
        geometry: { type: 'Point', coordinates: [lonVal, latVal] },
        properties: props,
      });
    }
  } else if (format === 'gpx' || format === 'kml') {
    const xmlText = options.buffer.toString('utf8');
    const doc = new DOMParser({
      onError: () => {
        // tolerate minor XML warnings
      },
    }).parseFromString(xmlText, 'text/xml');
    const converted = format === 'gpx' ? gpxToGeoJson(doc) : kmlToGeoJson(doc);
    rawFeatures = extractRawFeatures(converted);
    if (rawFeatures.length === 0) {
      throw new Error(`File ${format.toUpperCase()} tidak memiliki fitur spasial yang dapat dibaca.`);
    }
  }

  const MAX_FEATURES = 25000;
  if (rawFeatures.length > MAX_FEATURES) {
    throw new Error(
      `Jumlah fitur (${rawFeatures.length.toLocaleString('id-ID')}) melebihi batas impor ${MAX_FEATURES.toLocaleString('id-ID')} fitur per layer.`,
    );
  }

  const bboxAcc = {
    minLon: Infinity,
    minLat: Infinity,
    maxLon: -Infinity,
    maxLat: -Infinity,
  };
  const validFeatures: ParsedGeometryFeature[] = [];
  const propertyKeys = new Set<string>();
  let skippedCount = preSkipped;

  for (const raw of rawFeatures) {
    const geom = raw.geometry as { type?: string; coordinates?: unknown } | undefined;
    if (!geom || !geom.type || !ALLOWED_GEOMETRY_TYPES.has(geom.type)) {
      skippedCount++;
      skipReasonsSet.add('Geometri kosong atau tipe tidak didukung');
      continue;
    }

    const cleanCoords = stripZAndValidateCoords(geom.type, geom.coordinates, bboxAcc);
    if (!cleanCoords) {
      skippedCount++;
      skipReasonsSet.add('Koordinat tidak valid (harus lon [-180,180], lat [-90,90])');
      continue;
    }

    const props = sanitizeProperties(raw.properties);
    for (const k of Object.keys(props)) {
      if (propertyKeys.size < 40) propertyKeys.add(k);
    }

    validFeatures.push({
      type: 'Feature',
      properties: props,
      geometry: {
        type: geom.type as ParsedGeometryFeature['geometry']['type'],
        coordinates: cleanCoords,
      },
    });
  }

  if (validFeatures.length === 0) {
    throw new Error('Tidak ada fitur spasial valid yang berhasil diimpor dari file ini.');
  }

  const bbox: [number, number, number, number] | null = Number.isFinite(bboxAcc.minLon)
    ? [
        Number(bboxAcc.minLon.toFixed(6)),
        Number(bboxAcc.minLat.toFixed(6)),
        Number(bboxAcc.maxLon.toFixed(6)),
        Number(bboxAcc.maxLat.toFixed(6)),
      ]
    : null;

  const previewFeatures = validFeatures.slice(0, 200);

  return {
    features: validFeatures,
    preview: {
      format,
      sourceFilename: safeName,
      suggestedName,
      geometryType: summarizeGeometryType(validFeatures),
      validCount: validFeatures.length,
      skippedCount,
      skipReasons: Array.from(skipReasonsSet),
      bbox,
      propertyKeys: Array.from(propertyKeys),
      csvColumns,
      detectedLatColumn,
      detectedLonColumn,
      detectedNameColumn,
      sampleFeatures: validFeatures.slice(0, 5) as unknown as Record<string, unknown>[],
      previewGeoJson: {
        type: 'FeatureCollection',
        features: previewFeatures as unknown as Record<string, unknown>[],
      },
    },
  };
}
