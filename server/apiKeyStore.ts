import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import type { ApiKeyPublicRecord, ApiKeyRecord, ApiKeyScope } from './types.ts';

const PREFERRED_KEY_PATH = path.resolve(process.cwd(), 'data', 'api-keys.json');
const FALLBACK_KEY_PATH = path.join(os.tmpdir(), 'nusantara-route-data', 'api-keys.json');
const KEY_PREFIX_HEADER = 'nrk_';

function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

function toPublicRecord(rec: ApiKeyRecord): ApiKeyPublicRecord {
  return {
    id: rec.id,
    name: rec.name,
    keyPrefix: rec.keyPrefix,
    scope: rec.scope,
    requestCount: rec.requestCount,
    lastUsedAt: rec.lastUsedAt,
    revokedAt: rec.revokedAt,
    createdAt: rec.createdAt,
  };
}

class ApiKeyStore {
  private pool: Pool | null = null;
  private diskPath: string = PREFERRED_KEY_PATH;
  private keysById = new Map<string, ApiKeyRecord>();
  private keysByHash = new Map<string, ApiKeyRecord>();
  private dirtyKeyIds = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private initialized = false;

  private async resolveDiskPath(): Promise<string> {
    const canWrite = async (targetPath: string): Promise<boolean> => {
      try {
        await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
        const probe = path.join(path.dirname(targetPath), `.probe-key-${process.pid}-${Date.now()}`);
        await fs.promises.writeFile(probe, '');
        await fs.promises.unlink(probe);
        return true;
      } catch {
        return false;
      }
    };

    if (await canWrite(PREFERRED_KEY_PATH)) return PREFERRED_KEY_PATH;
    await fs.promises.mkdir(path.dirname(FALLBACK_KEY_PATH), { recursive: true });
    return FALLBACK_KEY_PATH;
  }

  async init(pool: Pool | null): Promise<void> {
    if (this.initialized) return;
    this.pool = pool;
    this.keysById.clear();
    this.keysByHash.clear();

    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        name: string;
        key_prefix: string;
        key_hash: string;
        scope: ApiKeyScope;
        request_count: string | number;
        last_used_at: Date | string | null;
        revoked_at: Date | string | null;
        created_at: Date | string;
      }>('SELECT * FROM api_keys ORDER BY created_at DESC');

      for (const r of res.rows) {
        const rec: ApiKeyRecord = {
          id: r.id,
          name: r.name,
          keyPrefix: r.key_prefix,
          keyHash: r.key_hash,
          scope: r.scope === 'spatial:read' ? 'spatial:read' : 'spatial:write',
          requestCount: Number(r.request_count) || 0,
          lastUsedAt:
            r.last_used_at instanceof Date
              ? r.last_used_at.toISOString()
              : r.last_used_at
                ? String(r.last_used_at)
                : null,
          revokedAt:
            r.revoked_at instanceof Date
              ? r.revoked_at.toISOString()
              : r.revoked_at
                ? String(r.revoked_at)
                : null,
          createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        };
        this.keysById.set(rec.id, rec);
        this.keysByHash.set(rec.keyHash, rec);
      }
    } else {
      this.diskPath = await this.resolveDiskPath();
      for (const candidate of [this.diskPath, PREFERRED_KEY_PATH, FALLBACK_KEY_PATH]) {
        if (!fs.existsSync(candidate)) continue;
        try {
          const parsed = JSON.parse(await fs.promises.readFile(candidate, 'utf8')) as ApiKeyRecord[];
          if (Array.isArray(parsed)) {
            for (const rec of parsed) {
              if (rec?.id && rec?.keyHash) {
                this.keysById.set(rec.id, rec);
                this.keysByHash.set(rec.keyHash, rec);
              }
            }
          }
          break;
        } catch {
          // try next path
        }
      }
    }

    this.initialized = true;
  }

  listKeys(): ApiKeyPublicRecord[] {
    return Array.from(this.keysById.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(toPublicRecord);
  }

  async createKey(
    rawName: string,
    scope: ApiKeyScope = 'spatial:write',
  ): Promise<{ keyRecord: ApiKeyPublicRecord; rawKey: string }> {
    const name = typeof rawName === 'string' ? rawName.trim().slice(0, 80) : '';
    if (name.length < 2) {
      throw new Error('Nama label API Key minimal 2 karakter.');
    }
    const cleanScope: ApiKeyScope = scope === 'spatial:read' ? 'spatial:read' : 'spatial:write';
    const rawKey = `${KEY_PREFIX_HEADER}${crypto.randomBytes(24).toString('hex')}`;
    const keyHash = hashApiKey(rawKey);
    const keyPrefix = `${rawKey.slice(0, 12)}...${rawKey.slice(-4)}`;
    const id = `key_${crypto.randomBytes(8).toString('hex')}`;
    const createdAt = new Date().toISOString();

    const record: ApiKeyRecord = {
      id,
      name,
      keyPrefix,
      keyHash,
      scope: cleanScope,
      requestCount: 0,
      lastUsedAt: null,
      revokedAt: null,
      createdAt,
    };

    if (this.pool) {
      await this.pool.query(
        `
        INSERT INTO api_keys (id, name, key_prefix, key_hash, scope, request_count, created_at)
        VALUES ($1, $2, $3, $4, $5, 0, NOW())
        `,
        [record.id, record.name, record.keyPrefix, record.keyHash, record.scope],
      );
    }

    this.keysById.set(record.id, record);
    this.keysByHash.set(record.keyHash, record);

    if (!this.pool) {
      await this.persistDisk();
    }

    return {
      keyRecord: toPublicRecord(record),
      rawKey,
    };
  }

  async revokeKey(id: string): Promise<ApiKeyPublicRecord> {
    const rec = this.keysById.get(id);
    if (!rec) {
      throw new Error(`API Key "${id}" tidak ditemukan.`);
    }
    if (!rec.revokedAt) {
      const now = new Date().toISOString();
      rec.revokedAt = now;
      if (this.pool) {
        await this.pool.query('UPDATE api_keys SET revoked_at = NOW() WHERE id = $1', [id]);
      } else {
        await this.persistDisk();
      }
    }
    return toPublicRecord(rec);
  }

  async deleteKey(id: string): Promise<void> {
    const rec = this.keysById.get(id);
    if (!rec) {
      throw new Error(`API Key "${id}" tidak ditemukan.`);
    }
    if (this.pool) {
      await this.pool.query('DELETE FROM api_keys WHERE id = $1', [id]);
    }
    this.keysById.delete(id);
    this.keysByHash.delete(rec.keyHash);
    this.dirtyKeyIds.delete(id);
    if (!this.pool) {
      await this.persistDisk();
    }
  }

  verifyRawKey(rawKey?: string | null): ApiKeyPublicRecord | null {
    if (!rawKey || typeof rawKey !== 'string') return null;
    const trimmed = rawKey.trim();
    if (!trimmed.startsWith(KEY_PREFIX_HEADER) || trimmed.length < 20 || trimmed.length > 160) {
      return null;
    }
    const hashed = hashApiKey(trimmed);
    const rec = this.keysByHash.get(hashed);
    if (!rec || rec.revokedAt) return null;
    return toPublicRecord(rec);
  }

  recordUsage(keyId: string): void {
    const rec = this.keysById.get(keyId);
    if (!rec || rec.revokedAt) return;
    rec.requestCount += 1;
    rec.lastUsedAt = new Date().toISOString();
    this.dirtyKeyIds.add(keyId);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushUsageCounters().catch(() => undefined);
    }, 2500);
    this.flushTimer.unref?.();
  }

  async flushUsageCounters(): Promise<void> {
    if (this.dirtyKeyIds.size === 0) return;
    const ids = Array.from(this.dirtyKeyIds);
    this.dirtyKeyIds.clear();

    if (this.pool) {
      for (const id of ids) {
        const rec = this.keysById.get(id);
        if (!rec) continue;
        await this.pool.query(
          'UPDATE api_keys SET request_count = $2, last_used_at = $3 WHERE id = $1',
          [rec.id, String(rec.requestCount), rec.lastUsedAt],
        );
      }
    } else {
      await this.persistDisk();
    }
  }

  private async persistDisk(): Promise<void> {
    const payload = JSON.stringify(Array.from(this.keysById.values()), null, 2);
    await fs.promises.mkdir(path.dirname(this.diskPath), { recursive: true });
    await fs.promises.writeFile(this.diskPath, payload, { mode: 0o600 });
  }
}

export const apiKeyStore = new ApiKeyStore();
