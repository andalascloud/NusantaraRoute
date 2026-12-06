import { Pool } from 'pg';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isPostgresConfigured(): boolean {
  return Boolean(
    process.env.SQL_HOST?.trim() &&
      process.env.SQL_USER?.trim() &&
      process.env.SQL_DB_NAME?.trim(),
  );
}

export function getPgPool(): Pool | null {
  if (!isPostgresConfigured()) {
    return null;
  }

  if (!globalThis._postgresPool) {
    const portNum = Number(process.env.SQL_PORT ?? 5432);
    globalThis._postgresPool = new Pool({
      host: process.env.SQL_HOST!.trim(),
      port: Number.isFinite(portNum) ? portNum : 5432,
      user: process.env.SQL_USER!.trim(),
      password: process.env.SQL_PASSWORD ?? '',
      database: process.env.SQL_DB_NAME!.trim(),
      max: 16,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });

    globalThis._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL pool client:', err);
    });
  }

  return globalThis._postgresPool;
}

export async function verifyPostgresAvailable(): Promise<boolean> {
  const pool = getPgPool();
  if (!pool) return false;
  try {
    await pool.query('SELECT 1');
    return true;
  } catch (err) {
    console.warn('PostgreSQL/PostGIS tidak terjangkau, beralih ke fallback indeks lokal:', (err as Error).message);
    return false;
  }
}
