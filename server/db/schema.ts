import type { Pool } from 'pg';

let schemaReady = false;

export interface LegacyRoutingTableInfo {
  tableName: string;
  exists: boolean;
  sizeBytes: number;
  estimatedRows: number;
}

export interface LegacyRoutingTablesStatus {
  postgresAvailable: boolean;
  tables: LegacyRoutingTableInfo[];
  totalSizeBytes: number;
  datasetsRowCount: number;
}

export async function ensurePostgisSchema(pool: Pool): Promise<{
  postgisVersion: string;
  pgroutingVersion: string;
}> {
  if (!schemaReady) {
    await pool.query('CREATE EXTENSION IF NOT EXISTS postgis;');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS datasets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        filename TEXT NOT NULL,
        file_size_bytes BIGINT NOT NULL,
        index_size_bytes BIGINT NOT NULL DEFAULT 0,
        source TEXT NOT NULL,
        is_built_in BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT FALSE,
        loaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        min_lon DOUBLE PRECISION NOT NULL,
        min_lat DOUBLE PRECISION NOT NULL,
        max_lon DOUBLE PRECISION NOT NULL,
        max_lat DOUBLE PRECISION NOT NULL,
        center_lon DOUBLE PRECISION NOT NULL,
        center_lat DOUBLE PRECISION NOT NULL,
        sample_points JSONB NOT NULL DEFAULT '[]'::jsonb,
        stats JSONB NOT NULL
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS custom_layers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        source_format TEXT NOT NULL,
        source_filename TEXT,
        geometry_type TEXT NOT NULL,
        feature_count INTEGER NOT NULL DEFAULT 0,
        color TEXT NOT NULL DEFAULT '#2563EB',
        opacity DOUBLE PRECISION NOT NULL DEFAULT 0.72,
        line_width DOUBLE PRECISION NOT NULL DEFAULT 2.5,
        point_radius DOUBLE PRECISION NOT NULL DEFAULT 6,
        visible BOOLEAN NOT NULL DEFAULT TRUE,
        bbox JSONB,
        property_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS custom_layer_features (
        id BIGSERIAL PRIMARY KEY,
        layer_id TEXT NOT NULL REFERENCES custom_layers(id) ON DELETE CASCADE,
        name TEXT,
        properties JSONB NOT NULL DEFAULT '{}'::jsonb,
        geom geometry(Geometry, 4326) NOT NULL
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS custom_poi_categories (
        category_id INTEGER PRIMARY KEY,
        group_id INTEGER NOT NULL,
        group_name TEXT NOT NULL,
        name TEXT NOT NULL,
        is_built_in_override BOOLEAN NOT NULL DEFAULT FALSE,
        is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS custom_pois (
        id TEXT PRIMARY KEY,
        record_kind TEXT NOT NULL CHECK (record_kind IN ('custom', 'override')),
        target_osm_type TEXT,
        target_osm_id BIGINT,
        name TEXT NOT NULL,
        label TEXT NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        street TEXT,
        housenumber TEXT,
        district TEXT,
        city TEXT,
        country TEXT NOT NULL DEFAULT 'Indonesia',
        category_id INTEGER NOT NULL,
        category_name TEXT NOT NULL,
        category_group TEXT NOT NULL,
        tags JSONB NOT NULL DEFAULT '{}'::jsonb,
        is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
        geom geometry(Point, 4326) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS custom_streets (
        id TEXT PRIMARY KEY,
        record_kind TEXT NOT NULL CHECK (record_kind IN ('custom', 'override')),
        target_osm_way_id BIGINT,
        target_original_name TEXT,
        match_lon DOUBLE PRECISION,
        match_lat DOUBLE PRECISION,
        match_radius_m DOUBLE PRECISION NOT NULL DEFAULT 1500,
        name TEXT NOT NULL,
        label TEXT NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        district TEXT,
        city TEXT,
        highway TEXT NOT NULL DEFAULT 'residential',
        is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
        geom geometry(Point, 4326) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS admin_credentials (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        username TEXT NOT NULL DEFAULT 'admin',
        password_hash TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS compile_jobs (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        status JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL CHECK (scope IN ('spatial:read', 'spatial:write')) DEFAULT 'spatial:write',
        request_count BIGINT NOT NULL DEFAULT 0,
        last_used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_request_stats_endpoints (
        endpoint_key TEXT NOT NULL,
        method TEXT NOT NULL,
        category TEXT NOT NULL,
        total_count BIGINT NOT NULL DEFAULT 0,
        status_2xx BIGINT NOT NULL DEFAULT 0,
        status_3xx BIGINT NOT NULL DEFAULT 0,
        status_4xx BIGINT NOT NULL DEFAULT 0,
        status_5xx BIGINT NOT NULL DEFAULT 0,
        public_count BIGINT NOT NULL DEFAULT 0,
        api_key_count BIGINT NOT NULL DEFAULT 0,
        admin_count BIGINT NOT NULL DEFAULT 0,
        total_duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
        max_duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
        last_status INTEGER NOT NULL DEFAULT 200,
        last_request_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (endpoint_key, method)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_request_stats_daily (
        stat_date TEXT NOT NULL,
        category TEXT NOT NULL,
        total_count BIGINT NOT NULL DEFAULT 0,
        status_2xx BIGINT NOT NULL DEFAULT 0,
        status_4xx BIGINT NOT NULL DEFAULT 0,
        status_5xx BIGINT NOT NULL DEFAULT 0,
        total_duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
        PRIMARY KEY (stat_date, category)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_request_stats_status_codes (
        status_code INTEGER PRIMARY KEY,
        total_count BIGINT NOT NULL DEFAULT 0,
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
        password_hash TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS system_logs (
        id TEXT PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
        service TEXT NOT NULL,
        message TEXT NOT NULL,
        request_id TEXT,
        method TEXT,
        path TEXT,
        status_code INTEGER,
        duration_ms DOUBLE PRECISION,
        actor TEXT,
        meta JSONB NOT NULL DEFAULT '{}'::jsonb
      );
    `);

    await pool.query('CREATE INDEX IF NOT EXISTS custom_layer_features_layer_idx ON custom_layer_features (layer_id);');
    await pool.query('CREATE INDEX IF NOT EXISTS custom_layer_features_geom_gix ON custom_layer_features USING GIST (geom);');
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS custom_pois_target_osm_uidx ON custom_pois (target_osm_type, target_osm_id) WHERE target_osm_type IS NOT NULL AND target_osm_id IS NOT NULL;');
    await pool.query('CREATE INDEX IF NOT EXISTS custom_pois_geom_gix ON custom_pois USING GIST (geom);');
    await pool.query('CREATE INDEX IF NOT EXISTS custom_streets_way_idx ON custom_streets (target_osm_way_id) WHERE target_osm_way_id IS NOT NULL;');
    await pool.query('CREATE INDEX IF NOT EXISTS custom_streets_orig_name_idx ON custom_streets (lower(target_original_name)) WHERE target_original_name IS NOT NULL;');
    await pool.query('CREATE INDEX IF NOT EXISTS custom_streets_geom_gix ON custom_streets USING GIST (geom);');
    await pool.query('CREATE INDEX IF NOT EXISTS api_keys_hash_idx ON api_keys (key_hash);');
    await pool.query('CREATE INDEX IF NOT EXISTS api_request_stats_daily_date_idx ON api_request_stats_daily (stat_date);');
    await pool.query('CREATE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));');
    await pool.query('CREATE INDEX IF NOT EXISTS system_logs_created_idx ON system_logs (created_at DESC);');
    await pool.query('CREATE INDEX IF NOT EXISTS system_logs_level_idx ON system_logs (level, created_at DESC);');
    await pool.query('CREATE INDEX IF NOT EXISTS system_logs_service_idx ON system_logs (service, created_at DESC);');

    schemaReady = true;
  }

  const verRes = await pool.query<{ postgis_ver: string }>(`
    SELECT PostGIS_Lib_Version() AS postgis_ver;
  `);
  let pgrVer = 'nonaktif (Disk CSR)';
  try {
    const pgrRes = await pool.query<{ pgr_ver: string }>('SELECT pgr_version() AS pgr_ver;');
    if (pgrRes.rows[0]?.pgr_ver) {
      pgrVer = `${pgrRes.rows[0].pgr_ver} (tidak dipakai routing)`;
    }
  } catch {
    // pgRouting extension not installed; routing runs directly on Disk CSR index
  }
  return {
    postgisVersion: verRes.rows[0]?.postgis_ver ?? 'unknown',
    pgroutingVersion: pgrVer,
  };
}

const LEGACY_ROUTING_TABLES = ['road_edges', 'road_nodes', 'locations'] as const;

export async function inspectLegacyRoutingTables(
  pool: Pool | null,
): Promise<LegacyRoutingTablesStatus> {
  if (!pool) {
    return {
      postgresAvailable: false,
      tables: LEGACY_ROUTING_TABLES.map((tableName) => ({
        tableName,
        exists: false,
        sizeBytes: 0,
        estimatedRows: 0,
      })),
      totalSizeBytes: 0,
      datasetsRowCount: 0,
    };
  }

  const tables: LegacyRoutingTableInfo[] = [];
  let totalSizeBytes = 0;

  for (const tableName of LEGACY_ROUTING_TABLES) {
    const regRes = await pool.query<{ oid: string | null }>(
      `SELECT to_regclass($1)::text AS oid;`,
      [`public.${tableName}`],
    );
    const exists = Boolean(regRes.rows[0]?.oid);
    if (!exists) {
      tables.push({ tableName, exists: false, sizeBytes: 0, estimatedRows: 0 });
      continue;
    }

    const statsRes = await pool.query<{ size_bytes: string; est_rows: string }>(
      `
      SELECT
        pg_total_relation_size(c.oid)::text AS size_bytes,
        GREATEST(0, COALESCE(c.reltuples, 0))::bigint::text AS est_rows
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1
      LIMIT 1;
      `,
      [tableName],
    );
    const sizeBytes = Number(statsRes.rows[0]?.size_bytes ?? 0);
    const estimatedRows = Number(statsRes.rows[0]?.est_rows ?? 0);
    totalSizeBytes += sizeBytes;
    tables.push({ tableName, exists: true, sizeBytes, estimatedRows });
  }

  let datasetsRowCount = 0;
  try {
    const dsRes = await pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM datasets;');
    datasetsRowCount = Number(dsRes.rows[0]?.cnt ?? 0);
  } catch {
    datasetsRowCount = 0;
  }

  return {
    postgresAvailable: true,
    tables,
    totalSizeBytes,
    datasetsRowCount,
  };
}

export async function dropLegacyRoutingTables(pool: Pool): Promise<{
  droppedTables: string[];
  reclaimedBytes: number;
  deletedDatasetRows: number;
  after: LegacyRoutingTablesStatus;
}> {
  const before = await inspectLegacyRoutingTables(pool);
  const droppedTables = before.tables.filter((t) => t.exists).map((t) => t.tableName);

  await pool.query('DROP TABLE IF EXISTS public.road_edges CASCADE;');
  await pool.query('DROP TABLE IF EXISTS public.road_nodes CASCADE;');
  await pool.query('DROP TABLE IF EXISTS public.locations CASCADE;');

  let deletedDatasetRows = 0;
  try {
    const delRes = await pool.query('DELETE FROM datasets;');
    deletedDatasetRows = delRes.rowCount ?? 0;
  } catch {
    deletedDatasetRows = 0;
  }

  try {
    await pool.query('VACUUM (ANALYZE);');
  } catch {
    // VACUUM cannot run inside explicit transaction or without privilege; ignore safely
  }

  const after = await inspectLegacyRoutingTables(pool);
  return {
    droppedTables,
    reclaimedBytes: Math.max(0, before.totalSizeBytes - after.totalSizeBytes),
    deletedDatasetRows,
    after,
  };
}
