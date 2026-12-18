import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { cacheStore } from './cacheStore.ts';
import { POI_CATEGORY_MAP, haversineMeters } from './pbf/diskCompiler.ts';
import type {
  CustomPoiCategory,
  CustomPoiRecord,
  CustomStreetRecord,
  SpatialLocationRecord,
} from './types.ts';

const PREFERRED_OVERLAY_DIR = path.resolve(process.cwd(), 'data', 'custom-overlay');
const FALLBACK_OVERLAY_DIR = path.join(os.tmpdir(), 'nusantara-route-data', 'custom-overlay');

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function assertFiniteCoord(lon: number, lat: number): void {
  if (
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    throw new Error('Koordinat geografis (lon/lat) tidak valid.');
  }
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function buildPoiLabel(input: {
  name: string;
  housenumber?: string;
  street?: string;
  district?: string;
  city?: string;
}): string {
  const parts = [input.name];
  if (input.housenumber && input.street && input.name !== input.street) {
    parts.push(`${input.street} ${input.housenumber}`);
  } else if (input.street && input.name !== input.street) {
    parts.push(input.street);
  }
  if (input.district) parts.push(input.district);
  if (input.city && input.city !== input.name) parts.push(input.city);
  return parts.join(', ');
}

function buildStreetLabel(input: {
  name: string;
  district?: string;
  city?: string;
}): string {
  const parts = [input.name];
  if (input.district) parts.push(input.district);
  if (input.city && input.city !== input.name) parts.push(input.city);
  return parts.join(', ');
}

function scoreCustomText(name: string, label: string, tokens: string[], rawQuery: string, isPoi: boolean): number {
  const nameNorm = normalizeText(name);
  const labelNorm = normalizeText(label);
  const qNorm = normalizeText(rawQuery);
  if (!qNorm) return 0;

  let score = 0;
  if (nameNorm === qNorm) score += 1.0;
  else if (nameNorm.startsWith(qNorm)) score += 0.88;
  else if (nameNorm.includes(qNorm)) score += 0.72;
  else if (labelNorm.includes(qNorm)) score += 0.52;

  let matched = 0;
  for (const tok of tokens) {
    if (nameNorm.includes(tok)) matched += 1;
    else if (labelNorm.includes(tok)) matched += 0.6;
  }
  if (tokens.length > 0 && score === 0 && matched === 0) return 0;
  if (tokens.length > 0) {
    score = Math.max(score, (matched / tokens.length) * 0.6);
  }
  if (isPoi) score += 0.08;
  return Math.min(1, Number(score.toFixed(3)));
}

async function resolveWritableOverlayDir(): Promise<string> {
  const tryProbe = async (dir: string): Promise<boolean> => {
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      const probe = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
      await fs.promises.writeFile(probe, '');
      await fs.promises.unlink(probe);
      return true;
    } catch {
      return false;
    }
  };

  if (await tryProbe(PREFERRED_OVERLAY_DIR)) {
    return PREFERRED_OVERLAY_DIR;
  }
  await fs.promises.mkdir(FALLBACK_OVERLAY_DIR, { recursive: true });
  return FALLBACK_OVERLAY_DIR;
}

class CustomOverlayStore {
  private pool: Pool | null = null;
  private diskDir: string = PREFERRED_OVERLAY_DIR;
  private initialized = false;

  private builtInCategories = new Map<number, CustomPoiCategory>();
  private categoryRows = new Map<number, CustomPoiCategory>();
  private mergedCategories = new Map<number, CustomPoiCategory>();

  private customPois: CustomPoiRecord[] = [];
  private poiById = new Map<string, CustomPoiRecord>();
  private poiOverrideByOsmKey = new Map<string, CustomPoiRecord>();

  private customStreets: CustomStreetRecord[] = [];
  private streetById = new Map<string, CustomStreetRecord>();
  private streetOverrideByWayId = new Map<number, CustomStreetRecord>();
  private streetOverridesByNormName = new Map<string, CustomStreetRecord[]>();

  constructor() {
    for (const def of Object.values(POI_CATEGORY_MAP)) {
      if (!this.builtInCategories.has(def.id)) {
        this.builtInCategories.set(def.id, {
          categoryId: def.id,
          groupId: def.groupId,
          groupName: def.group,
          name: def.label,
          isBuiltIn: true,
          isOverridden: false,
          isDeleted: false,
        });
      }
    }
    this.rebuildCategoryCache();
  }

  async init(pool: Pool | null): Promise<void> {
    this.pool = pool;
    if (!pool) {
      this.diskDir = await resolveWritableOverlayDir();
    }
    await this.reloadFromStorage();
    this.initialized = true;
  }

  private rebuildCategoryCache(): void {
    this.mergedCategories.clear();
    for (const [id, base] of this.builtInCategories.entries()) {
      const ov = this.categoryRows.get(id);
      if (ov) {
        this.mergedCategories.set(id, {
          ...ov,
          isBuiltIn: true,
          isOverridden: true,
        });
      } else {
        this.mergedCategories.set(id, { ...base });
      }
    }
    for (const [id, row] of this.categoryRows.entries()) {
      if (!this.builtInCategories.has(id)) {
        this.mergedCategories.set(id, {
          ...row,
          isBuiltIn: false,
          isOverridden: false,
        });
      }
    }
    if (this.initialized) {
      cacheStore.bumpOverlayVersion();
    }
  }

  private rebuildPoiIndexes(): void {
    this.poiById.clear();
    this.poiOverrideByOsmKey.clear();
    for (const rec of this.customPois) {
      this.poiById.set(rec.id, rec);
      if (
        rec.recordKind === 'override' &&
        rec.targetOsmType &&
        typeof rec.targetOsmId === 'number'
      ) {
        this.poiOverrideByOsmKey.set(`${rec.targetOsmType}:${rec.targetOsmId}`, rec);
      }
    }
    if (this.initialized) {
      cacheStore.bumpOverlayVersion();
    }
  }

  private rebuildStreetIndexes(): void {
    this.streetById.clear();
    this.streetOverrideByWayId.clear();
    this.streetOverridesByNormName.clear();
    for (const rec of this.customStreets) {
      this.streetById.set(rec.id, rec);
      if (rec.recordKind === 'override') {
        if (rec.targetOsmWayId && rec.targetOsmWayId > 0) {
          this.streetOverrideByWayId.set(rec.targetOsmWayId, rec);
        }
        if (rec.targetOriginalName) {
          const norm = rec.targetOriginalName.trim().toLowerCase();
          if (norm) {
            const arr = this.streetOverridesByNormName.get(norm) ?? [];
            arr.push(rec);
            this.streetOverridesByNormName.set(norm, arr);
          }
        }
      }
    }
    if (this.initialized) {
      cacheStore.bumpStreetVersion();
      cacheStore.bumpOverlayVersion();
    }
  }

  private async persistDiskFile(filename: string, data: unknown): Promise<void> {
    const filePath = path.join(this.diskDir, filename);
    await fs.promises.mkdir(this.diskDir, { recursive: true });
    await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
  }

  private async readDiskFile<T>(filename: string, fallback: T): Promise<T> {
    const filePath = path.join(this.diskDir, filename);
    if (!fs.existsSync(filePath)) return fallback;
    try {
      return JSON.parse(await fs.promises.readFile(filePath, 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  async reloadFromStorage(): Promise<void> {
    if (this.pool) {
      const [catRes, poiRes, strRes] = await Promise.all([
        this.pool.query<{
          category_id: number;
          group_id: number;
          group_name: string;
          name: string;
          is_built_in_override: boolean;
          is_deleted: boolean;
          updated_at: Date | string;
        }>('SELECT * FROM custom_poi_categories ORDER BY category_id ASC'),
        this.pool.query<{
          id: string;
          record_kind: string;
          target_osm_type: string | null;
          target_osm_id: string | null;
          name: string;
          label: string;
          lon: number;
          lat: number;
          street: string | null;
          housenumber: string | null;
          district: string | null;
          city: string | null;
          country: string;
          category_id: number;
          category_name: string;
          category_group: string;
          tags: Record<string, string>;
          is_deleted: boolean;
          created_at: Date | string;
          updated_at: Date | string;
        }>('SELECT * FROM custom_pois ORDER BY updated_at DESC'),
        this.pool.query<{
          id: string;
          record_kind: string;
          target_osm_way_id: string | null;
          target_original_name: string | null;
          match_lon: number | null;
          match_lat: number | null;
          match_radius_m: number | null;
          name: string;
          label: string;
          lon: number;
          lat: number;
          district: string | null;
          city: string | null;
          highway: string;
          is_deleted: boolean;
          created_at: Date | string;
          updated_at: Date | string;
        }>('SELECT * FROM custom_streets ORDER BY updated_at DESC'),
      ]);

      this.categoryRows.clear();
      for (const r of catRes.rows) {
        const isBuiltIn = this.builtInCategories.has(r.category_id);
        this.categoryRows.set(r.category_id, {
          categoryId: r.category_id,
          groupId: r.group_id,
          groupName: r.group_name,
          name: r.name,
          isBuiltIn,
          isOverridden: isBuiltIn,
          isDeleted: r.is_deleted,
          updatedAt:
            r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
        });
      }

      this.customPois = poiRes.rows.map((r) => ({
        id: r.id,
        recordKind: r.record_kind === 'override' ? 'override' : 'custom',
        targetOsmType:
          r.target_osm_type === 'way' ? 'way' : r.target_osm_type === 'node' ? 'node' : null,
        targetOsmId: r.target_osm_id ? Number(r.target_osm_id) : null,
        name: r.name,
        label: r.label,
        lon: r.lon,
        lat: r.lat,
        street: r.street ?? undefined,
        housenumber: r.housenumber ?? undefined,
        district: r.district ?? undefined,
        city: r.city ?? undefined,
        country: r.country || 'Indonesia',
        categoryId: r.category_id,
        categoryName: r.category_name,
        categoryGroup: r.category_group,
        tags: r.tags ?? {},
        isDeleted: r.is_deleted,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      }));

      this.customStreets = strRes.rows.map((r) => ({
        id: r.id,
        recordKind: r.record_kind === 'override' ? 'override' : 'custom',
        targetOsmWayId: r.target_osm_way_id ? Number(r.target_osm_way_id) : null,
        targetOriginalName: r.target_original_name,
        matchLon: r.match_lon,
        matchLat: r.match_lat,
        matchRadiusM: r.match_radius_m,
        name: r.name,
        label: r.label,
        lon: r.lon,
        lat: r.lat,
        district: r.district ?? undefined,
        city: r.city ?? undefined,
        highway: r.highway || 'residential',
        isDeleted: r.is_deleted,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      }));
    } else {
      const catList = await this.readDiskFile<CustomPoiCategory[]>('categories.json', []);
      this.categoryRows.clear();
      for (const c of catList) {
        this.categoryRows.set(c.categoryId, c);
      }
      this.customPois = await this.readDiskFile<CustomPoiRecord[]>('pois.json', []);
      this.customStreets = await this.readDiskFile<CustomStreetRecord[]>('streets.json', []);
    }

    this.rebuildCategoryCache();
    this.rebuildPoiIndexes();
    this.rebuildStreetIndexes();
  }

  // =========================================================================
  // CATEGORY CRUD
  // =========================================================================

  listCategories(includeDeleted = false): CustomPoiCategory[] {
    const list = Array.from(this.mergedCategories.values()).filter(
      (c) => includeDeleted || !c.isDeleted,
    );
    list.sort((a, b) => a.categoryId - b.categoryId);
    return list;
  }

  getCategory(categoryId: number): CustomPoiCategory | undefined {
    return this.mergedCategories.get(categoryId);
  }

  async createCategory(input: {
    categoryId?: number;
    groupId?: number;
    groupName: string;
    name: string;
  }): Promise<CustomPoiCategory> {
    const name = cleanText(input.name, 80);
    const groupName = cleanText(input.groupName, 60).toLowerCase().replace(/\s+/g, '_') || 'custom';
    if (!name) throw new Error('Nama kategori POI wajib diisi.');

    let categoryId =
      typeof input.categoryId === 'number' && Number.isInteger(input.categoryId)
        ? input.categoryId
        : null;

    if (categoryId === null) {
      let nextId = 1000;
      while (this.mergedCategories.has(nextId)) nextId++;
      categoryId = nextId;
    } else if (categoryId < 1 || categoryId > 999999) {
      throw new Error('ID kategori harus berupa bilangan bulat antara 1 hingga 999999.');
    } else if (this.mergedCategories.has(categoryId)) {
      throw new Error(`ID kategori ${categoryId} sudah digunakan.`);
    }

    let groupId =
      typeof input.groupId === 'number' && Number.isInteger(input.groupId) && input.groupId > 0
        ? input.groupId
        : Math.floor(categoryId / 10) * 10 || 1000;
    for (const existing of this.mergedCategories.values()) {
      if (existing.groupName === groupName) {
        groupId = existing.groupId;
        break;
      }
    }

    const now = new Date().toISOString();
    const record: CustomPoiCategory = {
      categoryId,
      groupId,
      groupName,
      name,
      isBuiltIn: false,
      isOverridden: false,
      isDeleted: false,
      updatedAt: now,
    };

    if (this.pool) {
      await this.pool.query(
        `
        INSERT INTO custom_poi_categories (
          category_id, group_id, group_name, name, is_built_in_override, is_deleted, updated_at
        )
        VALUES ($1, $2, $3, $4, FALSE, FALSE, NOW())
        `,
        [categoryId, groupId, groupName, name],
      );
    } else {
      this.categoryRows.set(categoryId, record);
      await this.persistDiskFile('categories.json', Array.from(this.categoryRows.values()));
    }

    this.categoryRows.set(categoryId, record);
    this.rebuildCategoryCache();
    return this.mergedCategories.get(categoryId)!;
  }

  async updateCategory(
    categoryId: number,
    patch: { name?: string; groupName?: string; groupId?: number; isDeleted?: boolean },
  ): Promise<CustomPoiCategory> {
    const existing = this.mergedCategories.get(categoryId);
    if (!existing) {
      throw new Error(`Kategori POI #${categoryId} tidak ditemukan.`);
    }
    const name =
      patch.name !== undefined ? cleanText(patch.name, 80) : existing.name;
    if (!name) throw new Error('Nama kategori POI wajib diisi.');

    const groupName =
      cleanText(patch.groupName, 60).toLowerCase().replace(/\s+/g, '_') || existing.groupName;
    const groupId =
      typeof patch.groupId === 'number' && Number.isInteger(patch.groupId) && patch.groupId > 0
        ? patch.groupId
        : existing.groupId;

    const isBuiltIn = this.builtInCategories.has(categoryId);
    const isDeleted = patch.isDeleted !== undefined ? Boolean(patch.isDeleted) : existing.isDeleted;
    if (this.pool) {
      await this.pool.query(
        `
        INSERT INTO custom_poi_categories (
          category_id, group_id, group_name, name, is_built_in_override, is_deleted, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (category_id) DO UPDATE SET
          group_id = EXCLUDED.group_id,
          group_name = EXCLUDED.group_name,
          name = EXCLUDED.name,
          is_built_in_override = EXCLUDED.is_built_in_override,
          is_deleted = EXCLUDED.is_deleted,
          updated_at = NOW()
        `,
        [categoryId, groupId, groupName, name, isBuiltIn, isDeleted],
      );
      await this.pool.query(
        `UPDATE custom_pois SET category_name = $2, category_group = $3, updated_at = NOW() WHERE category_id = $1`,
        [categoryId, name, groupName],
      );
    }

    const now = new Date().toISOString();
    const row: CustomPoiCategory = {
      categoryId,
      groupId,
      groupName,
      name,
      isBuiltIn,
      isOverridden: isBuiltIn,
      isDeleted,
      updatedAt: now,
    };

    this.categoryRows.set(categoryId, row);
    for (const p of this.customPois) {
      if (p.categoryId === categoryId) {
        p.categoryName = name;
        p.categoryGroup = groupName;
        p.updatedAt = now;
      }
    }
    if (!this.pool) {
      await this.persistDiskFile('categories.json', Array.from(this.categoryRows.values()));
      await this.persistDiskFile('pois.json', this.customPois);
    }

    this.rebuildCategoryCache();
    this.rebuildPoiIndexes();
    return this.mergedCategories.get(categoryId)!;
  }

  async hideCategory(categoryId: number): Promise<CustomPoiCategory> {
    const existing = this.mergedCategories.get(categoryId);
    if (!existing) {
      throw new Error(`Kategori POI #${categoryId} tidak ditemukan.`);
    }
    return this.updateCategory(categoryId, { isDeleted: true });
  }

  async deleteCategory(categoryId: number, options: { soft?: boolean } = {}): Promise<void> {
    const existing = this.mergedCategories.get(categoryId);
    if (!existing) {
      throw new Error(`Kategori POI #${categoryId} tidak ditemukan.`);
    }

    if (options.soft) {
      await this.hideCategory(categoryId);
      return;
    }

    const activeRefs = this.customPois.filter((p) => !p.isDeleted && p.categoryId === categoryId);
    if (activeRefs.length > 0) {
      throw new Error(
        `Kategori "${existing.name}" masih dipakai oleh ${activeRefs.length} POI kustom. Ubah kategori POI tersebut terlebih dahulu.`,
      );
    }

    const isBuiltIn = this.builtInCategories.has(categoryId);
    if (isBuiltIn) {
      const hiddenRow: CustomPoiCategory = {
        ...existing,
        isBuiltIn: true,
        isOverridden: true,
        isDeleted: true,
        updatedAt: new Date().toISOString(),
      };
      if (this.pool) {
        await this.pool.query(
          `
          INSERT INTO custom_poi_categories (
            category_id, group_id, group_name, name, is_built_in_override, is_deleted, updated_at
          )
          VALUES ($1, $2, $3, $4, TRUE, TRUE, NOW())
          ON CONFLICT (category_id) DO UPDATE SET
            is_deleted = TRUE,
            updated_at = NOW()
          `,
          [categoryId, existing.groupId, existing.groupName, existing.name],
        );
      } else {
        this.categoryRows.set(categoryId, hiddenRow);
        await this.persistDiskFile('categories.json', Array.from(this.categoryRows.values()));
      }
      this.categoryRows.set(categoryId, hiddenRow);
    } else {
      if (this.pool) {
        await this.pool.query('DELETE FROM custom_poi_categories WHERE category_id = $1', [
          categoryId,
        ]);
      } else {
        this.categoryRows.delete(categoryId);
        await this.persistDiskFile('categories.json', Array.from(this.categoryRows.values()));
      }
      this.categoryRows.delete(categoryId);
    }

    this.rebuildCategoryCache();
  }

  async restoreCategory(categoryId: number): Promise<CustomPoiCategory> {
    const existing = this.mergedCategories.get(categoryId);
    if (!existing) {
      throw new Error(`Kategori POI #${categoryId} tidak ditemukan.`);
    }
    if (!this.builtInCategories.has(categoryId)) {
      return this.updateCategory(categoryId, { isDeleted: false });
    }
    if (this.pool) {
      await this.pool.query('DELETE FROM custom_poi_categories WHERE category_id = $1', [
        categoryId,
      ]);
    } else {
      this.categoryRows.delete(categoryId);
      await this.persistDiskFile('categories.json', Array.from(this.categoryRows.values()));
    }
    this.categoryRows.delete(categoryId);
    this.rebuildCategoryCache();
    return this.mergedCategories.get(categoryId)!;
  }

  // =========================================================================
  // POI CRUD
  // =========================================================================

  getPoi(id: string): CustomPoiRecord | undefined {
    return this.poiById.get(id);
  }

  listPois(options: { kind?: 'all' | 'custom' | 'override' | 'hidden'; search?: string; categoryId?: number } = {}): CustomPoiRecord[] {
    const q = cleanText(options.search, 80).toLowerCase();
    return this.customPois.filter((p) => {
      if (options.kind === 'custom' && (p.recordKind !== 'custom' || p.isDeleted)) return false;
      if (options.kind === 'override' && (p.recordKind !== 'override' || p.isDeleted)) return false;
      if (options.kind === 'hidden' && !p.isDeleted) return false;
      if (options.categoryId && p.categoryId !== options.categoryId) return false;
      if (q) {
        const hay = `${p.name} ${p.label} ${p.categoryName} ${p.city ?? ''} ${p.district ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  async upsertPoi(input: {
    id?: string;
    recordKind?: 'custom' | 'override';
    targetOsmType?: 'node' | 'way' | null;
    targetOsmId?: number | null;
    name: string;
    lon: number;
    lat: number;
    street?: string;
    housenumber?: string;
    district?: string;
    city?: string;
    country?: string;
    categoryId: number;
    tags?: Record<string, string>;
    isDeleted?: boolean;
  }): Promise<CustomPoiRecord> {
    assertFiniteCoord(input.lon, input.lat);
    const name = cleanText(input.name, 140);
    if (!name && !input.isDeleted) {
      throw new Error('Nama POI wajib diisi.');
    }

    const cat = this.mergedCategories.get(Number(input.categoryId));
    if (!cat && !input.isDeleted) {
      throw new Error(`Kategori POI #${input.categoryId} tidak valid.`);
    }

    const isOverride =
      input.recordKind === 'override' ||
      (Boolean(input.targetOsmType) && typeof input.targetOsmId === 'number');

    const targetOsmType = isOverride ? (input.targetOsmType === 'way' ? 'way' : 'node') : null;
    const targetOsmId = isOverride ? Math.trunc(Number(input.targetOsmId)) : null;

    if (isOverride && (!targetOsmId || !Number.isFinite(targetOsmId))) {
      throw new Error('Target OSM ID wajib diisi untuk menimpa atau menyembunyikan POI OSM.');
    }

    const id =
      cleanText(input.id, 96) ||
      (isOverride
        ? `override:${targetOsmType}:${targetOsmId}`
        : `custom:poi:${crypto.randomBytes(6).toString('hex')}`);

    const street = cleanText(input.street, 120) || undefined;
    const housenumber = cleanText(input.housenumber, 32) || undefined;
    const district = cleanText(input.district, 80) || undefined;
    const city = cleanText(input.city, 80) || undefined;
    const country = cleanText(input.country, 60) || 'Indonesia';
    const safeName = name || 'POI Disembunyikan';
    const label = buildPoiLabel({ name: safeName, housenumber, street, district, city });

    const cleanTags: Record<string, string> = {};
    if (input.tags && typeof input.tags === 'object') {
      for (const [k, v] of Object.entries(input.tags)) {
        if (typeof v === 'string' && k.length <= 64 && v.length <= 200) {
          cleanTags[k] = v;
        }
      }
    }

    const now = new Date().toISOString();
    const existing = this.poiById.get(id);
    const record: CustomPoiRecord = {
      id,
      recordKind: isOverride ? 'override' : 'custom',
      targetOsmType,
      targetOsmId,
      name: safeName,
      label,
      lon: Number(input.lon.toFixed(6)),
      lat: Number(input.lat.toFixed(6)),
      street,
      housenumber,
      district,
      city,
      country,
      categoryId: cat?.categoryId ?? Number(input.categoryId),
      categoryName: cat?.name ?? 'POI',
      categoryGroup: cat?.groupName ?? 'custom',
      tags: cleanTags,
      isDeleted: Boolean(input.isDeleted),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (this.pool) {
      await this.pool.query(
        `
        INSERT INTO custom_pois (
          id, record_kind, target_osm_type, target_osm_id, name, label, lon, lat,
          street, housenumber, district, city, country,
          category_id, category_name, category_group, tags, is_deleted, geom, updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, $11, $12, $13,
          $14, $15, $16, $17::jsonb, $18,
          ST_SetSRID(ST_MakePoint($7, $8), 4326), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          label = EXCLUDED.label,
          lon = EXCLUDED.lon,
          lat = EXCLUDED.lat,
          street = EXCLUDED.street,
          housenumber = EXCLUDED.housenumber,
          district = EXCLUDED.district,
          city = EXCLUDED.city,
          country = EXCLUDED.country,
          category_id = EXCLUDED.category_id,
          category_name = EXCLUDED.category_name,
          category_group = EXCLUDED.category_group,
          tags = EXCLUDED.tags,
          is_deleted = EXCLUDED.is_deleted,
          geom = EXCLUDED.geom,
          updated_at = NOW()
        `,
        [
          record.id,
          record.recordKind,
          record.targetOsmType,
          record.targetOsmId !== null && record.targetOsmId !== undefined
            ? String(record.targetOsmId)
            : null,
          record.name,
          record.label,
          record.lon,
          record.lat,
          record.street ?? null,
          record.housenumber ?? null,
          record.district ?? null,
          record.city ?? null,
          record.country,
          record.categoryId,
          record.categoryName,
          record.categoryGroup,
          JSON.stringify(record.tags),
          record.isDeleted,
        ],
      );
    }

    const idx = this.customPois.findIndex((p) => p.id === record.id);
    if (idx >= 0) {
      this.customPois[idx] = record;
    } else {
      this.customPois.unshift(record);
    }

    if (!this.pool) {
      await this.persistDiskFile('pois.json', this.customPois);
    }
    this.rebuildPoiIndexes();
    return record;
  }

  async patchPoi(
    id: string,
    patch: {
      name?: string;
      lon?: number;
      lat?: number;
      street?: string | null;
      housenumber?: string | null;
      district?: string | null;
      city?: string | null;
      country?: string;
      categoryId?: number;
      tags?: Record<string, string>;
      isDeleted?: boolean;
    },
  ): Promise<CustomPoiRecord> {
    const existing = this.poiById.get(id);
    if (!existing) {
      throw new Error(`POI "${id}" tidak ditemukan.`);
    }
    return this.upsertPoi({
      id: existing.id,
      recordKind: existing.recordKind,
      targetOsmType: existing.targetOsmType ?? null,
      targetOsmId: existing.targetOsmId ?? null,
      name: patch.name !== undefined ? patch.name : existing.name,
      lon: patch.lon !== undefined ? Number(patch.lon) : existing.lon,
      lat: patch.lat !== undefined ? Number(patch.lat) : existing.lat,
      street: patch.street === null ? undefined : patch.street ?? existing.street,
      housenumber:
        patch.housenumber === null ? undefined : patch.housenumber ?? existing.housenumber,
      district: patch.district === null ? undefined : patch.district ?? existing.district,
      city: patch.city === null ? undefined : patch.city ?? existing.city,
      country: patch.country !== undefined ? patch.country : existing.country,
      categoryId: patch.categoryId !== undefined ? Number(patch.categoryId) : existing.categoryId,
      tags: patch.tags !== undefined ? patch.tags : existing.tags,
      isDeleted: patch.isDeleted !== undefined ? Boolean(patch.isDeleted) : existing.isDeleted,
    });
  }

  async hidePoi(id: string): Promise<CustomPoiRecord> {
    return this.patchPoi(id, { isDeleted: true });
  }

  async restorePoi(id: string): Promise<{ restored: boolean; mode: 'unhidden' | 'reverted_to_osm'; poi: CustomPoiRecord | null }> {
    const existing = this.poiById.get(id);
    if (!existing) {
      throw new Error(`POI "${id}" tidak ditemukan.`);
    }
    if (existing.recordKind === 'override' && existing.name === 'POI Disembunyikan') {
      await this.deletePoi(id);
      return { restored: true, mode: 'reverted_to_osm', poi: null };
    }
    const poi = await this.patchPoi(id, { isDeleted: false });
    return { restored: true, mode: 'unhidden', poi };
  }

  async deletePoi(id: string): Promise<void> {
    if (!this.poiById.has(id)) {
      throw new Error(`POI "${id}" tidak ditemukan.`);
    }
    if (this.pool) {
      await this.pool.query('DELETE FROM custom_pois WHERE id = $1', [id]);
    }
    this.customPois = this.customPois.filter((p) => p.id !== id);
    if (!this.pool) {
      await this.persistDiskFile('pois.json', this.customPois);
    }
    this.rebuildPoiIndexes();
  }

  // =========================================================================
  // STREET CRUD
  // =========================================================================

  getStreet(id: string): CustomStreetRecord | undefined {
    return this.streetById.get(id);
  }

  listStreets(options: { kind?: 'all' | 'custom' | 'override' | 'hidden'; search?: string } = {}): CustomStreetRecord[] {
    const q = cleanText(options.search, 80).toLowerCase();
    return this.customStreets.filter((s) => {
      if (options.kind === 'custom' && (s.recordKind !== 'custom' || s.isDeleted)) return false;
      if (options.kind === 'override' && (s.recordKind !== 'override' || s.isDeleted)) return false;
      if (options.kind === 'hidden' && !s.isDeleted) return false;
      if (q) {
        const hay = `${s.name} ${s.targetOriginalName ?? ''} ${s.label} ${s.city ?? ''} ${s.district ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  async upsertStreet(input: {
    id?: string;
    recordKind?: 'custom' | 'override';
    targetOsmWayId?: number | null;
    targetOriginalName?: string | null;
    matchLon?: number | null;
    matchLat?: number | null;
    matchRadiusM?: number | null;
    name: string;
    lon: number;
    lat: number;
    district?: string;
    city?: string;
    highway?: string;
    isDeleted?: boolean;
  }): Promise<CustomStreetRecord> {
    assertFiniteCoord(input.lon, input.lat);
    const isDeleted = Boolean(input.isDeleted);
    const name = cleanText(input.name, 140);
    if (!name && !isDeleted) {
      throw new Error('Nama jalan wajib diisi.');
    }

    const isOverride =
      input.recordKind === 'override' ||
      Boolean(input.targetOsmWayId) ||
      Boolean(input.targetOriginalName?.trim());

    const targetOsmWayId =
      isOverride && typeof input.targetOsmWayId === 'number' && input.targetOsmWayId > 0
        ? Math.trunc(input.targetOsmWayId)
        : null;
    const targetOriginalName = isOverride
      ? cleanText(input.targetOriginalName, 140) || null
      : null;

    if (isOverride && !targetOsmWayId && !targetOriginalName) {
      throw new Error('Target OSM Way ID atau nama jalan asli wajib diisi untuk override jalan.');
    }

    let id = cleanText(input.id, 96);
    if (!id) {
      if (isOverride && targetOsmWayId) {
        id = `override:way:${targetOsmWayId}`;
      } else if (isOverride && targetOriginalName) {
        const hash = crypto
          .createHash('sha1')
          .update(`${targetOriginalName.toLowerCase()}:${input.lon.toFixed(3)}:${input.lat.toFixed(3)}`)
          .digest('hex')
          .slice(0, 10);
        id = `override:street:${hash}`;
      } else {
        id = `custom:street:${crypto.randomBytes(6).toString('hex')}`;
      }
    }

    const district = cleanText(input.district, 80) || undefined;
    const city = cleanText(input.city, 80) || undefined;
    const highway = cleanText(input.highway, 40) || 'residential';
    const safeName = name || (isDeleted ? 'Jalan Tanpa Nama' : targetOriginalName || 'Jalan');
    const label = buildStreetLabel({ name: safeName, district, city });

    const matchLon =
      isOverride && typeof input.matchLon === 'number' && Number.isFinite(input.matchLon)
        ? Number(input.matchLon.toFixed(6))
        : isOverride
          ? Number(input.lon.toFixed(6))
          : null;
    const matchLat =
      isOverride && typeof input.matchLat === 'number' && Number.isFinite(input.matchLat)
        ? Number(input.matchLat.toFixed(6))
        : isOverride
          ? Number(input.lat.toFixed(6))
          : null;
    const matchRadiusM =
      isOverride && typeof input.matchRadiusM === 'number' && Number.isFinite(input.matchRadiusM)
        ? Math.min(50000, Math.max(50, input.matchRadiusM))
        : isOverride
          ? 2000
          : null;

    const now = new Date().toISOString();
    const existing = this.streetById.get(id);
    const record: CustomStreetRecord = {
      id,
      recordKind: isOverride ? 'override' : 'custom',
      targetOsmWayId,
      targetOriginalName,
      matchLon,
      matchLat,
      matchRadiusM,
      name: safeName,
      label,
      lon: Number(input.lon.toFixed(6)),
      lat: Number(input.lat.toFixed(6)),
      district,
      city,
      highway,
      isDeleted,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (this.pool) {
      await this.pool.query(
        `
        INSERT INTO custom_streets (
          id, record_kind, target_osm_way_id, target_original_name,
          match_lon, match_lat, match_radius_m,
          name, label, lon, lat, district, city, highway, is_deleted, geom, updated_at
        )
        VALUES (
          $1, $2, $3, $4,
          $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14, $15,
          ST_SetSRID(ST_MakePoint($10, $11), 4326), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          target_osm_way_id = EXCLUDED.target_osm_way_id,
          target_original_name = EXCLUDED.target_original_name,
          match_lon = EXCLUDED.match_lon,
          match_lat = EXCLUDED.match_lat,
          match_radius_m = EXCLUDED.match_radius_m,
          name = EXCLUDED.name,
          label = EXCLUDED.label,
          lon = EXCLUDED.lon,
          lat = EXCLUDED.lat,
          district = EXCLUDED.district,
          city = EXCLUDED.city,
          highway = EXCLUDED.highway,
          is_deleted = EXCLUDED.is_deleted,
          geom = EXCLUDED.geom,
          updated_at = NOW()
        `,
        [
          record.id,
          record.recordKind,
          record.targetOsmWayId ? String(record.targetOsmWayId) : null,
          record.targetOriginalName,
          record.matchLon,
          record.matchLat,
          record.matchRadiusM ?? 2000,
          record.name,
          record.label,
          record.lon,
          record.lat,
          record.district ?? null,
          record.city ?? null,
          record.highway,
          record.isDeleted,
        ],
      );
    }

    const idx = this.customStreets.findIndex((s) => s.id === record.id);
    if (idx >= 0) {
      this.customStreets[idx] = record;
    } else {
      this.customStreets.unshift(record);
    }

    if (!this.pool) {
      await this.persistDiskFile('streets.json', this.customStreets);
    }
    this.rebuildStreetIndexes();
    return record;
  }

  async patchStreet(
    id: string,
    patch: {
      name?: string;
      lon?: number;
      lat?: number;
      district?: string | null;
      city?: string | null;
      highway?: string;
      matchLon?: number | null;
      matchLat?: number | null;
      matchRadiusM?: number | null;
      isDeleted?: boolean;
    },
  ): Promise<CustomStreetRecord> {
    const existing = this.streetById.get(id);
    if (!existing) {
      throw new Error(`Data jalan "${id}" tidak ditemukan.`);
    }
    return this.upsertStreet({
      id: existing.id,
      recordKind: existing.recordKind,
      targetOsmWayId: existing.targetOsmWayId ?? null,
      targetOriginalName: existing.targetOriginalName ?? null,
      matchLon: patch.matchLon !== undefined ? patch.matchLon : existing.matchLon ?? null,
      matchLat: patch.matchLat !== undefined ? patch.matchLat : existing.matchLat ?? null,
      matchRadiusM:
        patch.matchRadiusM !== undefined ? patch.matchRadiusM : existing.matchRadiusM ?? null,
      name: patch.name !== undefined ? patch.name : existing.name,
      lon: patch.lon !== undefined ? Number(patch.lon) : existing.lon,
      lat: patch.lat !== undefined ? Number(patch.lat) : existing.lat,
      district: patch.district === null ? undefined : patch.district ?? existing.district,
      city: patch.city === null ? undefined : patch.city ?? existing.city,
      highway: patch.highway !== undefined ? patch.highway : existing.highway,
      isDeleted: patch.isDeleted !== undefined ? Boolean(patch.isDeleted) : existing.isDeleted,
    });
  }

  async hideStreet(id: string): Promise<CustomStreetRecord> {
    return this.patchStreet(id, { isDeleted: true });
  }

  async restoreStreet(id: string): Promise<{ restored: boolean; mode: 'unhidden' | 'reverted_to_osm'; street: CustomStreetRecord | null }> {
    const existing = this.streetById.get(id);
    if (!existing) {
      throw new Error(`Data jalan "${id}" tidak ditemukan.`);
    }
    if (existing.recordKind === 'override' && existing.name === 'Jalan Tanpa Nama') {
      await this.deleteStreet(id);
      return { restored: true, mode: 'reverted_to_osm', street: null };
    }
    const street = await this.patchStreet(id, { isDeleted: false });
    return { restored: true, mode: 'unhidden', street };
  }

  async deleteStreet(id: string): Promise<void> {
    if (!this.streetById.has(id)) {
      throw new Error(`Data jalan "${id}" tidak ditemukan.`);
    }
    if (this.pool) {
      await this.pool.query('DELETE FROM custom_streets WHERE id = $1', [id]);
    }
    this.customStreets = this.customStreets.filter((s) => s.id !== id);
    if (!this.pool) {
      await this.persistDiskFile('streets.json', this.customStreets);
    }
    this.rebuildStreetIndexes();
  }

  // =========================================================================
  // RUNTIME MERGE & OVERLAY RESOLUTION (Called by Graph & Geocode Engines)
  // =========================================================================

  hasActivePoiOverrides(): boolean {
    return this.poiOverrideByOsmKey.size > 0;
  }

  hasActiveStreetOverrides(): boolean {
    return this.streetOverrideByWayId.size > 0 || this.streetOverridesByNormName.size > 0;
  }

  resolveEdgeStreetName(
    rawName: string,
    osmWayId?: number | null,
    lon?: number,
    lat?: number,
  ): string {
    if (osmWayId && osmWayId > 0) {
      const byWay = this.streetOverrideByWayId.get(osmWayId);
      if (byWay) {
        return byWay.isDeleted ? 'Jalan Tanpa Nama' : byWay.name;
      }
    }

    if (this.streetOverridesByNormName.size > 0 && rawName) {
      const list = this.streetOverridesByNormName.get(rawName.trim().toLowerCase());
      if (list && list.length > 0) {
        for (const ov of list) {
          if (
            ov.matchLon !== null &&
            ov.matchLon !== undefined &&
            ov.matchLat !== null &&
            ov.matchLat !== undefined &&
            lon !== undefined &&
            lat !== undefined
          ) {
            const d = haversineMeters(lon, lat, ov.matchLon, ov.matchLat);
            if (d <= (ov.matchRadiusM ?? 2000)) {
              return ov.isDeleted ? 'Jalan Tanpa Nama' : ov.name;
            }
          } else {
            return ov.isDeleted ? 'Jalan Tanpa Nama' : ov.name;
          }
        }
      }
    }

    return rawName;
  }

  private customPoiToSpatial(p: CustomPoiRecord): SpatialLocationRecord {
    const cat = this.mergedCategories.get(p.categoryId);
    return {
      id: p.id,
      osmId: p.targetOsmId ?? 0,
      osmType: p.targetOsmType ?? 'node',
      name: p.name,
      label: p.label,
      lon: p.lon,
      lat: p.lat,
      layer: 'venue',
      street: p.street,
      housenumber: p.housenumber,
      district: p.district,
      city: p.city,
      country: p.country,
      categoryGroup: cat?.groupName ?? p.categoryGroup,
      categoryId: p.categoryId,
      categoryName: cat?.name ?? p.categoryName,
      tags: {
        ...p.tags,
        ...(p.recordKind === 'custom' ? { nusantararoute_source: 'custom' } : { nusantararoute_source: 'override' }),
      },
      customSource: p.recordKind,
      customId: p.id,
    };
  }

  private customStreetToSpatial(s: CustomStreetRecord): SpatialLocationRecord {
    return {
      id: s.id,
      osmId: s.targetOsmWayId ?? 0,
      osmType: 'way',
      name: s.name,
      label: s.label,
      lon: s.lon,
      lat: s.lat,
      layer: 'street',
      street: s.name,
      district: s.district,
      city: s.city,
      country: 'Indonesia',
      categoryGroup: 'street',
      categoryId: 1,
      categoryName: 'Jalan',
      tags: {
        highway: s.highway,
        nusantararoute_source: s.recordKind,
      },
      customSource: s.recordKind,
      customId: s.id,
    };
  }

  applyLocationOverlay(rec: SpatialLocationRecord): SpatialLocationRecord | null {
    if (rec.layer === 'venue') {
      const osmKey = `${rec.osmType}:${rec.osmId}`;
      const ov = this.poiOverrideByOsmKey.get(osmKey);
      if (ov) {
        if (ov.isDeleted) return null;
        return this.customPoiToSpatial(ov);
      }
      const cat = this.mergedCategories.get(rec.categoryId);
      if (cat) {
        if (cat.isDeleted) return null;
        if (cat.isOverridden) {
          return {
            ...rec,
            categoryName: cat.name,
            categoryGroup: cat.groupName,
            customSource: 'osm',
          };
        }
      }
      return { ...rec, customSource: 'osm' };
    }

    if (rec.layer === 'street') {
      let matchedOv: CustomStreetRecord | undefined;
      if (rec.osmType === 'way' && rec.osmId > 0) {
        matchedOv = this.streetOverrideByWayId.get(rec.osmId);
      }
      if (!matchedOv) {
        const candidates = this.streetOverridesByNormName.get(rec.name.trim().toLowerCase());
        if (candidates) {
          matchedOv = candidates.find((ov) => {
            if (ov.matchLon !== null && ov.matchLon !== undefined && ov.matchLat !== null && ov.matchLat !== undefined) {
              return haversineMeters(rec.lon, rec.lat, ov.matchLon, ov.matchLat) <= (ov.matchRadiusM ?? 2000);
            }
            return true;
          });
        }
      }
      if (matchedOv) {
        if (matchedOv.isDeleted) return null;
        return {
          ...rec,
          name: matchedOv.name,
          street: matchedOv.name,
          label: buildStreetLabel({
            name: matchedOv.name,
            district: rec.district,
            city: rec.city,
          }),
          customSource: 'override',
          customId: matchedOv.id,
        };
      }
    }

    return { ...rec, customSource: 'osm' };
  }

  mergePois(
    osmPois: SpatialLocationRecord[],
    filter: {
      bbox?: [[number, number], [number, number]];
      categoryIds?: number[];
      categoryGroupIds?: number[];
      names?: string[];
    } = {},
  ): SpatialLocationRecord[] {
    const catSet = filter.categoryIds?.length ? new Set(filter.categoryIds) : null;
    const grpSet = filter.categoryGroupIds?.length ? new Set(filter.categoryGroupIds) : null;
    const nameLower = filter.names?.map((n) => n.toLowerCase()) ?? null;

    const matchesFilter = (rec: SpatialLocationRecord): boolean => {
      const cat = this.mergedCategories.get(rec.categoryId);
      if (cat?.isDeleted) return false;
      if (filter.bbox) {
        const [[minLon, minLat], [maxLon, maxLat]] = filter.bbox;
        if (rec.lon < minLon || rec.lon > maxLon || rec.lat < minLat || rec.lat > maxLat) {
          return false;
        }
      }
      if (catSet && !catSet.has(rec.categoryId)) return false;
      const effGroupId = cat?.groupId ?? Math.floor(rec.categoryId / 10) * 10;
      if (grpSet && !grpSet.has(effGroupId) && !grpSet.has(Math.floor(rec.categoryId / 10) * 10)) {
        return false;
      }
      if (nameLower && !nameLower.some((nf) => rec.name.toLowerCase().includes(nf))) {
        return false;
      }
      return true;
    };

    const result: SpatialLocationRecord[] = [];
    const seenOverrideIds = new Set<string>();

    for (const raw of osmPois) {
      const merged = this.applyLocationOverlay(raw);
      if (!merged) continue;
      if (merged.customId) seenOverrideIds.add(merged.customId);
      if (matchesFilter(merged)) {
        result.push(merged);
      }
    }

    for (const p of this.customPois) {
      if (p.isDeleted) continue;
      if (p.recordKind === 'override' && seenOverrideIds.has(p.id)) continue;
      const spatial = this.customPoiToSpatial(p);
      if (matchesFilter(spatial)) {
        result.push(spatial);
      }
    }

    return result;
  }

  mergeSearchLocations(
    osmResults: { record: SpatialLocationRecord; score: number }[],
    query: string,
    options: {
      size?: number;
      focusLon?: number;
      focusLat?: number;
      layers?: string[];
    } = {},
  ): { record: SpatialLocationRecord; score: number }[] {
    const size = Math.min(50, Math.max(1, options.size ?? 10));
    const layerSet = options.layers?.length ? new Set(options.layers) : null;
    const qNorm = normalizeText(query);
    const tokens = qNorm.split(' ').filter(Boolean);
    const hasFocus =
      options.focusLon !== undefined &&
      options.focusLat !== undefined &&
      Number.isFinite(options.focusLon) &&
      Number.isFinite(options.focusLat);

    const out: { record: SpatialLocationRecord; score: number }[] = [];
    const seenIds = new Set<string>();

    for (const item of osmResults) {
      const merged = this.applyLocationOverlay(item.record);
      if (!merged) continue;
      if (merged.customId) seenIds.add(merged.customId);
      if (seenIds.has(merged.id)) continue;
      seenIds.add(merged.id);
      out.push({ record: merged, score: item.score });
    }

    if (!layerSet || layerSet.has('venue')) {
      for (const p of this.customPois) {
        if (p.isDeleted) continue;
        if (seenIds.has(p.id)) continue;
        const rec = this.customPoiToSpatial(p);
        let s = scoreCustomText(rec.name, rec.label, tokens, query, true);
        if (s < 0.22) continue;
        if (hasFocus) {
          const distKm =
            haversineMeters(options.focusLon!, options.focusLat!, rec.lon, rec.lat) / 1000;
          s = Math.min(1, s + Math.max(0, 0.12 - distKm * 0.005));
        }
        seenIds.add(p.id);
        out.push({ record: rec, score: Number(s.toFixed(3)) });
      }
    }

    if (!layerSet || layerSet.has('street')) {
      for (const st of this.customStreets) {
        if (st.isDeleted || seenIds.has(st.id)) continue;
        const rec = this.customStreetToSpatial(st);
        let s = scoreCustomText(rec.name, rec.label, tokens, query, false);
        if (s < 0.22) continue;
        if (hasFocus) {
          const distKm =
            haversineMeters(options.focusLon!, options.focusLat!, rec.lon, rec.lat) / 1000;
          s = Math.min(1, s + Math.max(0, 0.12 - distKm * 0.005));
        }
        seenIds.add(st.id);
        out.push({ record: rec, score: Number(s.toFixed(3)) });
      }
    }

    out.sort((a, b) => b.score - a.score);
    return out.slice(0, size);
  }

  mergeReverseLocations(
    osmResults: { record: SpatialLocationRecord; distM: number }[],
    lon: number,
    lat: number,
    options: {
      size?: number;
      radiusKm?: number;
      layers?: string[];
    } = {},
  ): { record: SpatialLocationRecord; distM: number }[] {
    const size = Math.min(25, Math.max(1, options.size ?? 5));
    const radiusM = (options.radiusKm ?? 3) * 1000;
    const layerSet = options.layers?.length ? new Set(options.layers) : null;

    const out: { record: SpatialLocationRecord; distM: number }[] = [];
    const seenIds = new Set<string>();

    for (const item of osmResults) {
      const merged = this.applyLocationOverlay(item.record);
      if (!merged) continue;
      if (merged.customId) seenIds.add(merged.customId);
      if (seenIds.has(merged.id)) continue;
      seenIds.add(merged.id);
      const distM = haversineMeters(lon, lat, merged.lon, merged.lat);
      if (distM <= radiusM) {
        out.push({ record: merged, distM });
      }
    }

    if (!layerSet || layerSet.has('venue')) {
      for (const p of this.customPois) {
        if (p.isDeleted || seenIds.has(p.id)) continue;
        const distM = haversineMeters(lon, lat, p.lon, p.lat);
        if (distM <= radiusM) {
          seenIds.add(p.id);
          out.push({ record: this.customPoiToSpatial(p), distM });
        }
      }
    }

    if (!layerSet || layerSet.has('street')) {
      for (const st of this.customStreets) {
        if (st.isDeleted || seenIds.has(st.id)) continue;
        const distM = haversineMeters(lon, lat, st.lon, st.lat);
        if (distM <= radiusM) {
          seenIds.add(st.id);
          out.push({ record: this.customStreetToSpatial(st), distM });
        }
      }
    }

    out.sort((a, b) => a.distM - b.distM);
    return out.slice(0, size);
  }
}

export const customOverlayStore = new CustomOverlayStore();
