import { Redis } from 'ioredis';
import type { CacheStatsSnapshot } from './types.ts';

export type CacheNamespace = 'tile' | 'geocode' | 'route';

interface MemoryEntry {
  kind: 'buffer' | 'json';
  buffer?: Buffer;
  jsonStr?: string;
  expiresAt: number;
}

const MAX_MEMORY_ENTRIES = 1800;

function readEnvStr(key: string): string | null {
  const val = process.env[key]?.trim();
  if (!val || val === `MY_${key}` || val === 'CHANGE_ME') return null;
  return val;
}

class CacheStore {
  private redis: Redis | null = null;
  private redisConfigured = false;
  private redisConnected = false;
  private initialized = false;

  private memory = new Map<string, MemoryEntry>();
  private overlayVersion = 1;
  private streetVersion = 1;
  private datasetRevision = 1;

  private hits = 0;
  private misses = 0;
  private tileHits = 0;
  private tileMisses = 0;
  private geocodeHits = 0;
  private geocodeMisses = 0;
  private routeHits = 0;
  private routeMisses = 0;

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const redisUrl = readEnvStr('REDIS_URL');
    const redisHost = readEnvStr('REDIS_HOST');
    const redisPort = Number(process.env.REDIS_PORT ?? 6379) || 6379;
    const redisPassword = readEnvStr('REDIS_PASSWORD') ?? undefined;

    if (!redisUrl && !redisHost) {
      this.redisConfigured = false;
      this.redisConnected = false;
      return;
    }

    this.redisConfigured = true;
    try {
      const client = redisUrl
        ? new Redis(redisUrl, {
            lazyConnect: true,
            maxRetriesPerRequest: 1,
            enableOfflineQueue: false,
            connectTimeout: 2000,
            retryStrategy: (times) => (times <= 3 ? Math.min(times * 500, 2000) : null),
          })
        : new Redis({
            host: redisHost!,
            port: redisPort,
            password: redisPassword,
            lazyConnect: true,
            maxRetriesPerRequest: 1,
            enableOfflineQueue: false,
            connectTimeout: 2000,
            retryStrategy: (times) => (times <= 3 ? Math.min(times * 500, 2000) : null),
          });

      client.on('ready', () => {
        this.redisConnected = true;
      });
      client.on('close', () => {
        this.redisConnected = false;
      });
      client.on('end', () => {
        this.redisConnected = false;
      });
      client.on('error', () => {
        this.redisConnected = false;
      });

      this.redis = client;
      await client.connect();
      await client.ping();
      this.redisConnected = true;
      console.log('[CacheStore] Redis cache terhubung dan aktif.');
    } catch (err) {
      this.redisConnected = false;
      console.warn(
        `[CacheStore] Redis tidak terjangkau (${(err as Error).message}), memakai fallback LRU memori lokal.`,
      );
      try {
        this.redis?.disconnect();
      } catch {
        // ignore
      }
      this.redis = null;
    }
  }

  getOverlayVersion(): number {
    return this.overlayVersion;
  }

  getStreetVersion(): number {
    return this.streetVersion;
  }

  getDatasetRevision(): number {
    return this.datasetRevision;
  }

  bumpOverlayVersion(): void {
    this.overlayVersion += 1;
  }

  bumpStreetVersion(): void {
    this.streetVersion += 1;
  }

  bumpDatasetRevision(): void {
    this.datasetRevision += 1;
  }

  buildVersionedKey(ns: CacheNamespace, keyPart: string): string {
    return `nr:${ns}:d${this.datasetRevision}:o${this.overlayVersion}:s${this.streetVersion}:${keyPart}`;
  }

  private recordOutcome(ns: CacheNamespace, hit: boolean): void {
    if (hit) {
      this.hits += 1;
      if (ns === 'tile') this.tileHits += 1;
      else if (ns === 'geocode') this.geocodeHits += 1;
      else this.routeHits += 1;
    } else {
      this.misses += 1;
      if (ns === 'tile') this.tileMisses += 1;
      else if (ns === 'geocode') this.geocodeMisses += 1;
      else this.routeMisses += 1;
    }
  }

  private setMemoryEntry(fullKey: string, entry: MemoryEntry): void {
    if (this.memory.has(fullKey)) {
      this.memory.delete(fullKey);
    } else if (this.memory.size >= MAX_MEMORY_ENTRIES) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) this.memory.delete(oldest);
    }
    this.memory.set(fullKey, entry);
  }

  private getMemoryEntry(fullKey: string): MemoryEntry | null {
    const entry = this.memory.get(fullKey);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.memory.delete(fullKey);
      return null;
    }
    // Refresh LRU order
    this.memory.delete(fullKey);
    this.memory.set(fullKey, entry);
    return entry;
  }

  async getBuffer(ns: CacheNamespace, keyPart: string): Promise<Buffer | null> {
    const fullKey = this.buildVersionedKey(ns, keyPart);

    if (this.redis && this.redisConnected) {
      try {
        const buf = await this.redis.getBuffer(fullKey);
        if (buf !== null) {
          this.recordOutcome(ns, true);
          return buf;
        }
        this.recordOutcome(ns, false);
        return null;
      } catch {
        this.redisConnected = false;
      }
    }

    const mem = this.getMemoryEntry(fullKey);
    if (mem && mem.kind === 'buffer' && mem.buffer) {
      this.recordOutcome(ns, true);
      return mem.buffer;
    }

    this.recordOutcome(ns, false);
    return null;
  }

  async setBuffer(ns: CacheNamespace, keyPart: string, buf: Buffer, ttlSec = 600): Promise<void> {
    const fullKey = this.buildVersionedKey(ns, keyPart);
    const safeTtl = Math.max(10, Math.trunc(ttlSec));

    this.setMemoryEntry(fullKey, {
      kind: 'buffer',
      buffer: buf,
      expiresAt: Date.now() + safeTtl * 1000,
    });

    if (this.redis && this.redisConnected) {
      try {
        await this.redis.set(fullKey, buf, 'EX', safeTtl);
      } catch {
        this.redisConnected = false;
      }
    }
  }

  async getJson<T>(ns: CacheNamespace, keyPart: string): Promise<T | null> {
    const fullKey = this.buildVersionedKey(ns, keyPart);

    if (this.redis && this.redisConnected) {
      try {
        const raw = await this.redis.get(fullKey);
        if (raw !== null) {
          this.recordOutcome(ns, true);
          return JSON.parse(raw) as T;
        }
        this.recordOutcome(ns, false);
        return null;
      } catch {
        this.redisConnected = false;
      }
    }

    const mem = this.getMemoryEntry(fullKey);
    if (mem && mem.kind === 'json' && mem.jsonStr) {
      this.recordOutcome(ns, true);
      return JSON.parse(mem.jsonStr) as T;
    }

    this.recordOutcome(ns, false);
    return null;
  }

  async setJson(ns: CacheNamespace, keyPart: string, value: unknown, ttlSec = 300): Promise<void> {
    const fullKey = this.buildVersionedKey(ns, keyPart);
    const safeTtl = Math.max(10, Math.trunc(ttlSec));
    const jsonStr = JSON.stringify(value);

    this.setMemoryEntry(fullKey, {
      kind: 'json',
      jsonStr,
      expiresAt: Date.now() + safeTtl * 1000,
    });

    if (this.redis && this.redisConnected) {
      try {
        await this.redis.set(fullKey, jsonStr, 'EX', safeTtl);
      } catch {
        this.redisConnected = false;
      }
    }
  }

  async flushAll(): Promise<void> {
    this.memory.clear();
    this.datasetRevision += 1;
    this.overlayVersion += 1;
    this.streetVersion += 1;
  }

  getStats(): CacheStatsSnapshot {
    const total = this.hits + this.misses;
    return {
      backend: this.redisConnected ? 'redis' : 'memory',
      connected: this.redisConnected,
      redisConfigured: this.redisConfigured,
      overlayVersion: this.overlayVersion,
      streetVersion: this.streetVersion,
      datasetRevision: this.datasetRevision,
      hits: this.hits,
      misses: this.misses,
      hitRatePercent: total > 0 ? Number(((this.hits / total) * 100).toFixed(1)) : 0,
      tileHits: this.tileHits,
      tileMisses: this.tileMisses,
      geocodeHits: this.geocodeHits,
      geocodeMisses: this.geocodeMisses,
      routeHits: this.routeHits,
      routeMisses: this.routeMisses,
      memoryEntries: this.memory.size,
    };
  }
}

export const cacheStore = new CacheStore();
