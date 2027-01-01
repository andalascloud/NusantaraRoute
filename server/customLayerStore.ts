import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { getMaxLayerFeaturesLimit, type ParsedGeometryFeature } from './layerImporter.ts';
import type { CustomLayerImportFormat, CustomLayerRecord } from './types.ts';

const DISK_STORE_PATH = path.resolve(process.cwd(), 'data', 'custom-layers.json');

interface DiskCustomLayerPayload {
  layers: CustomLayerRecord[];
  featuresByLayer: Record<string, ParsedGeometryFeature[]>;
}

const DEFAULT_COLORS = [
  '#2563EB',
  '#0D9488',
  '#D97706',
  '#DC2626',
  '#7C3AED',
  '#059669',
];

function sanitizeHexColor(raw?: string): string {
  if (typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.trim())) {
    return raw.trim().toUpperCase();
  }
  return DEFAULT_COLORS[0];
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function extractFeatureName(props: Record<string, unknown>): string | null {
  for (const key of ['name', 'NAME', 'Name', 'nama', 'NAMA', 'title', 'label', 'id']) {
    const val = props[key];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim().slice(0, 120);
    if (typeof val === 'number') return String(val);
  }
  return null;
}

class CustomLayerStore {
  private pgPool: Pool | null = null;
  private diskState: DiskCustomLayerPayload = { layers: [], featuresByLayer: {} };
  private initialized = false;

  async init(pgPool: Pool | null): Promise<void> {
    this.pgPool = pgPool;
    if (!pgPool) {
      await this.loadDiskState();
    }
    this.initialized = true;
  }

  private async loadDiskState(): Promise<void> {
    if (!fs.existsSync(DISK_STORE_PATH)) {
      this.diskState = { layers: [], featuresByLayer: {} };
      return;
    }
    try {
      const raw = JSON.parse(
        await fs.promises.readFile(DISK_STORE_PATH, 'utf8'),
      ) as DiskCustomLayerPayload;
      this.diskState = {
        layers: Array.isArray(raw.layers) ? raw.layers : [],
        featuresByLayer: raw.featuresByLayer && typeof raw.featuresByLayer === 'object' ? raw.featuresByLayer : {},
      };
    } catch {
      this.diskState = { layers: [], featuresByLayer: {} };
    }
  }

  private async saveDiskState(): Promise<void> {
    await fs.promises.mkdir(path.dirname(DISK_STORE_PATH), { recursive: true });
    await fs.promises.writeFile(DISK_STORE_PATH, JSON.stringify(this.diskState));
  }

  private mapPgRow(row: {
    id: string;
    name: string;
    description: string | null;
    source_format: string;
    source_filename: string | null;
    geometry_type: string;
    feature_count: number;
    color: string;
    opacity: number;
    line_width: number;
    point_radius: number;
    visible: boolean;
    bbox: [number, number, number, number] | null;
    property_keys: string[];
    created_at: Date | string;
    updated_at: Date | string;
  }): CustomLayerRecord {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      sourceFormat: row.source_format as CustomLayerImportFormat,
      sourceFilename: row.source_filename ?? undefined,
      geometryType: row.geometry_type,
      featureCount: Number(row.feature_count),
      color: row.color,
      opacity: Number(row.opacity),
      lineWidth: Number(row.line_width),
      pointRadius: Number(row.point_radius),
      visible: Boolean(row.visible),
      bbox: Array.isArray(row.bbox) ? row.bbox : null,
      propertyKeys: Array.isArray(row.property_keys) ? row.property_keys : [],
      storageBackend: 'postgis',
      createdAt:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      updatedAt:
        row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    };
  }

  async listLayers(): Promise<CustomLayerRecord[]> {
    if (!this.initialized) await this.init(this.pgPool);
    if (this.pgPool) {
      const res = await this.pgPool.query(
        'SELECT * FROM custom_layers ORDER BY created_at DESC;',
      );
      return res.rows.map((r) => this.mapPgRow(r));
    }
    return [...this.diskState.layers]
      .map((l) => ({ ...l, storageBackend: 'disk' as const }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getCount(): Promise<number> {
    if (!this.initialized) await this.init(this.pgPool);
    if (this.pgPool) {
      try {
        const res = await this.pgPool.query<{ cnt: string }>(
          'SELECT COUNT(*)::text AS cnt FROM custom_layers;',
        );
        return Number(res.rows[0]?.cnt ?? 0);
      } catch {
        return 0;
      }
    }
    return this.diskState.layers.length;
  }

  async getLayer(id: string): Promise<CustomLayerRecord | null> {
    if (!this.initialized) await this.init(this.pgPool);
    if (this.pgPool) {
      const res = await this.pgPool.query('SELECT * FROM custom_layers WHERE id = $1 LIMIT 1;', [
        id,
      ]);
      return res.rows[0] ? this.mapPgRow(res.rows[0]) : null;
    }
    const found = this.diskState.layers.find((l) => l.id === id);
    return found ? { ...found, storageBackend: 'disk' } : null;
  }

  async createLayer(input: {
    name: string;
    description?: string;
    sourceFormat: CustomLayerImportFormat;
    sourceFilename?: string;
    geometryType: string;
    bbox: [number, number, number, number] | null;
    propertyKeys: string[];
    color?: string;
    opacity?: number;
    lineWidth?: number;
    pointRadius?: number;
    features: ParsedGeometryFeature[];
  }): Promise<CustomLayerRecord> {
    if (!this.initialized) await this.init(this.pgPool);
    const id = `layer-${crypto.randomBytes(5).toString('hex')}`;
    const cleanName = input.name.trim().slice(0, 100) || 'Custom Layer';
    const cleanDesc = input.description?.trim().slice(0, 300) || undefined;
    const color = sanitizeHexColor(input.color ?? DEFAULT_COLORS[Math.floor(Math.random() * DEFAULT_COLORS.length)]);
    const opacity = clamp(input.opacity, 0.1, 1, 0.72);
    const lineWidth = clamp(input.lineWidth, 0.5, 10, 2.5);
    const pointRadius = clamp(input.pointRadius, 2, 18, 6);
    const nowIso = new Date().toISOString();

    if (this.pgPool) {
      const client = await this.pgPool.connect();
      try {
        await client.query('BEGIN');
        const layerRes = await client.query(
          `
          INSERT INTO custom_layers (
            id, name, description, source_format, source_filename,
            geometry_type, feature_count, color, opacity, line_width, point_radius,
            visible, bbox, property_keys, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,$12::jsonb,$13::jsonb,NOW(),NOW())
          RETURNING *;
          `,
          [
            id,
            cleanName,
            cleanDesc ?? null,
            input.sourceFormat,
            input.sourceFilename ?? null,
            input.geometryType,
            input.features.length,
            color,
            opacity,
            lineWidth,
            pointRadius,
            input.bbox ? JSON.stringify(input.bbox) : null,
            JSON.stringify(input.propertyKeys),
          ],
        );

        const BATCH_SIZE = 500;
        for (let i = 0; i < input.features.length; i += BATCH_SIZE) {
          const chunk = input.features.slice(i, i + BATCH_SIZE);
          const values: unknown[] = [];
          const tuples: string[] = [];
          chunk.forEach((f, idx) => {
            const base = idx * 4;
            tuples.push(
              `($${base + 1}, $${base + 2}, $${base + 3}::jsonb, ST_SetSRID(ST_GeomFromGeoJSON($${base + 4}), 4326))`,
            );
            values.push(
              id,
              extractFeatureName(f.properties),
              JSON.stringify(f.properties),
              JSON.stringify(f.geometry),
            );
          });
          await client.query(
            `INSERT INTO custom_layer_features (layer_id, name, properties, geom) VALUES ${tuples.join(', ')};`,
            values,
          );
        }

        await client.query('COMMIT');
        return this.mapPgRow(layerRes.rows[0]);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    const record: CustomLayerRecord = {
      id,
      name: cleanName,
      description: cleanDesc,
      sourceFormat: input.sourceFormat,
      sourceFilename: input.sourceFilename,
      geometryType: input.geometryType,
      featureCount: input.features.length,
      color,
      opacity,
      lineWidth,
      pointRadius,
      visible: true,
      bbox: input.bbox,
      propertyKeys: input.propertyKeys,
      storageBackend: 'disk',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.diskState.layers.push(record);
    this.diskState.featuresByLayer[id] = input.features;
    await this.saveDiskState();
    return record;
  }

  async getLayerGeoJson(
    id: string,
    bbox?: [number, number, number, number],
    maxFeatures?: number,
  ): Promise<{
    type: 'FeatureCollection';
    layer: CustomLayerRecord;
    features: Record<string, unknown>[];
  } | null> {
    const layer = await this.getLayer(id);
    if (!layer) return null;

    const effectiveLimit =
      typeof maxFeatures === 'number' && Number.isFinite(maxFeatures) && maxFeatures > 0
        ? Math.max(1, Math.min(1_000_000, Math.floor(maxFeatures)))
        : getMaxLayerFeaturesLimit();

    if (this.pgPool) {
      let query = `
        SELECT id, name, properties, ST_AsGeoJSON(geom)::jsonb AS geometry
        FROM custom_layer_features
        WHERE layer_id = $1
      `;
      const params: unknown[] = [id];
      if (bbox) {
        query += ` AND geom && ST_MakeEnvelope($2, $3, $4, $5, 4326)`;
        params.push(bbox[0], bbox[1], bbox[2], bbox[3]);
      }
      params.push(effectiveLimit);
      query += ` ORDER BY id ASC LIMIT $${params.length};`;
      const res = await this.pgPool.query<{
        id: string;
        name: string | null;
        properties: Record<string, unknown>;
        geometry: Record<string, unknown>;
      }>(query, params);

      return {
        type: 'FeatureCollection',
        layer,
        features: res.rows.map((r) => ({
          type: 'Feature',
          id: r.id,
          properties: { ...r.properties, ...(r.name ? { _layer_name: r.name } : {}) },
          geometry: r.geometry,
        })),
      };
    }

    const rawFeatures = this.diskState.featuresByLayer[id] ?? [];
    return {
      type: 'FeatureCollection',
      layer,
      features: rawFeatures.map((f, idx) => ({
        type: 'Feature',
        id: idx + 1,
        properties: f.properties,
        geometry: f.geometry,
      })),
    };
  }

  async updateLayer(
    id: string,
    patch: {
      name?: string;
      description?: string;
      color?: string;
      opacity?: number;
      lineWidth?: number;
      pointRadius?: number;
      visible?: boolean;
    },
  ): Promise<CustomLayerRecord | null> {
    const existing = await this.getLayer(id);
    if (!existing) return null;

    const nextName =
      typeof patch.name === 'string' && patch.name.trim().length > 0
        ? patch.name.trim().slice(0, 100)
        : existing.name;
    const nextDesc =
      patch.description !== undefined
        ? patch.description.trim().slice(0, 300) || undefined
        : existing.description;
    const nextColor = patch.color ? sanitizeHexColor(patch.color) : existing.color;
    const nextOpacity =
      patch.opacity !== undefined ? clamp(patch.opacity, 0.1, 1, existing.opacity) : existing.opacity;
    const nextLineWidth =
      patch.lineWidth !== undefined
        ? clamp(patch.lineWidth, 0.5, 10, existing.lineWidth)
        : existing.lineWidth;
    const nextPointRadius =
      patch.pointRadius !== undefined
        ? clamp(patch.pointRadius, 2, 18, existing.pointRadius)
        : existing.pointRadius;
    const nextVisible = typeof patch.visible === 'boolean' ? patch.visible : existing.visible;

    if (this.pgPool) {
      const res = await this.pgPool.query(
        `
        UPDATE custom_layers
        SET name = $2,
            description = $3,
            color = $4,
            opacity = $5,
            line_width = $6,
            point_radius = $7,
            visible = $8,
            updated_at = NOW()
        WHERE id = $1
        RETURNING *;
        `,
        [
          id,
          nextName,
          nextDesc ?? null,
          nextColor,
          nextOpacity,
          nextLineWidth,
          nextPointRadius,
          nextVisible,
        ],
      );
      return res.rows[0] ? this.mapPgRow(res.rows[0]) : null;
    }

    const idx = this.diskState.layers.findIndex((l) => l.id === id);
    if (idx < 0) return null;
    const updated: CustomLayerRecord = {
      ...this.diskState.layers[idx],
      name: nextName,
      description: nextDesc,
      color: nextColor,
      opacity: nextOpacity,
      lineWidth: nextLineWidth,
      pointRadius: nextPointRadius,
      visible: nextVisible,
      updatedAt: new Date().toISOString(),
    };
    this.diskState.layers[idx] = updated;
    await this.saveDiskState();
    return updated;
  }

  async deleteLayer(id: string): Promise<boolean> {
    if (!this.initialized) await this.init(this.pgPool);
    if (this.pgPool) {
      const res = await this.pgPool.query('DELETE FROM custom_layers WHERE id = $1;', [id]);
      return (res.rowCount ?? 0) > 0;
    }
    const before = this.diskState.layers.length;
    this.diskState.layers = this.diskState.layers.filter((l) => l.id !== id);
    delete this.diskState.featuresByLayer[id];
    if (this.diskState.layers.length !== before) {
      await this.saveDiskState();
      return true;
    }
    return false;
  }
}

export const customLayerStore = new CustomLayerStore();
