import type { Pool } from 'pg';

let schemaReady = false;

export async function ensurePostgisSchema(pool: Pool): Promise<{
  postgisVersion: string;
  pgroutingVersion: string;
}> {
  if (!schemaReady) {
    await pool.query('CREATE EXTENSION IF NOT EXISTS postgis;');
    await pool.query('CREATE EXTENSION IF NOT EXISTS pgrouting;');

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
      CREATE TABLE IF NOT EXISTS road_nodes (
        dataset_id TEXT NOT NULL,
        node_idx BIGINT NOT NULL,
        osm_id BIGINT NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        geom geometry(Point, 4326) NOT NULL,
        PRIMARY KEY (dataset_id, node_idx)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS road_edges (
        dataset_id TEXT NOT NULL,
        id BIGINT NOT NULL,
        osm_way_id BIGINT,
        source BIGINT NOT NULL,
        target BIGINT NOT NULL,
        distance_m DOUBLE PRECISION NOT NULL,
        speed_kmh INTEGER NOT NULL,
        name TEXT NOT NULL,
        highway TEXT NOT NULL,
        allow_car BOOLEAN NOT NULL DEFAULT FALSE,
        allow_hgv BOOLEAN NOT NULL DEFAULT FALSE,
        allow_bike BOOLEAN NOT NULL DEFAULT FALSE,
        allow_foot BOOLEAN NOT NULL DEFAULT FALSE,
        is_toll BOOLEAN NOT NULL DEFAULT FALSE,
        is_ferry BOOLEAN NOT NULL DEFAULT FALSE,
        is_motorway BOOLEAN NOT NULL DEFAULT FALSE,
        is_roundabout BOOLEAN NOT NULL DEFAULT FALSE,
        geom geometry(LineString, 4326) NOT NULL,
        PRIMARY KEY (dataset_id, id)
      );
    `);

    await pool.query(`ALTER TABLE road_edges ADD COLUMN IF NOT EXISTS osm_way_id BIGINT;`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS locations (
        dataset_id TEXT NOT NULL,
        id TEXT NOT NULL,
        osm_id BIGINT NOT NULL,
        osm_type TEXT NOT NULL,
        name TEXT NOT NULL,
        label TEXT NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        layer TEXT NOT NULL,
        street TEXT,
        housenumber TEXT,
        district TEXT,
        city TEXT,
        country TEXT,
        category_group TEXT NOT NULL,
        category_id INTEGER NOT NULL,
        category_name TEXT NOT NULL,
        tags JSONB NOT NULL DEFAULT '{}'::jsonb,
        geom geometry(Point, 4326) NOT NULL,
        PRIMARY KEY (dataset_id, id)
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

    await pool.query('CREATE INDEX IF NOT EXISTS road_nodes_osm_idx ON road_nodes (dataset_id, osm_id);');
    await pool.query('CREATE INDEX IF NOT EXISTS road_nodes_geom_gix ON road_nodes USING GIST (geom);');
    await pool.query('CREATE INDEX IF NOT EXISTS road_edges_source_idx ON road_edges (dataset_id, source);');
    await pool.query('CREATE INDEX IF NOT EXISTS road_edges_target_idx ON road_edges (dataset_id, target);');
    await pool.query('CREATE INDEX IF NOT EXISTS road_edges_osm_way_idx ON road_edges (dataset_id, osm_way_id) WHERE osm_way_id IS NOT NULL;');
    await pool.query('CREATE INDEX IF NOT EXISTS road_edges_ferry_idx ON road_edges (dataset_id) WHERE is_ferry = TRUE;');
    await pool.query('CREATE INDEX IF NOT EXISTS road_edges_geom_gix ON road_edges USING GIST (geom);');
    await pool.query(`
      CREATE INDEX IF NOT EXISTS road_edges_arterial_geom_gix
      ON road_edges USING GIST (geom)
      WHERE is_ferry = TRUE OR highway IN (
        'motorway', 'motorway_link',
        'trunk', 'trunk_link',
        'primary', 'primary_link',
        'secondary', 'secondary_link',
        'tertiary', 'tertiary_link'
      );
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS locations_geom_gix ON locations USING GIST (geom);');
    await pool.query('CREATE INDEX IF NOT EXISTS locations_layer_name_idx ON locations (dataset_id, layer, lower(name));');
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

  const verRes = await pool.query<{ postgis_ver: string; pgr_ver: string }>(`
    SELECT
      PostGIS_Lib_Version() AS postgis_ver,
      pgr_version() AS pgr_ver;
  `);
  return {
    postgisVersion: verRes.rows[0]?.postgis_ver ?? 'unknown',
    pgroutingVersion: verRes.rows[0]?.pgr_ver ?? 'unknown',
  };
}
