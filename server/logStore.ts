import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import type { LogLevel, LogService, LogsQueryResult, SystemLogEntry } from './types.ts';

const PREFERRED_LOGS_PATH = path.resolve(process.cwd(), 'data', 'system-logs.json');
const FALLBACK_LOGS_PATH = path.join(os.tmpdir(), 'nusantara-route-data', 'system-logs.json');
const MAX_RING_BUFFER = 2000;
const MAX_PG_ROWS = 10000;

const SENSITIVE_KEY_RE =
  /password|passcode|secret|token|authorization|api.?key|cookie|credential|session/i;

function scrubString(raw: string): string {
  let out = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/nrk_[A-Za-z0-9._-]+/g, 'nrk_[REDACTED]')
    .replace(/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi, '$1[REDACTED]$2');
  if (out.length > 600) {
    out = `${out.slice(0, 600)}…`;
  }
  return out;
}

function redactMetaValue(val: unknown, depth = 0): unknown {
  if (val === null || val === undefined) return val;
  if (depth > 4) return '[TRUNCATED]';
  if (typeof val === 'string') return scrubString(val);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (val instanceof Error) {
    return {
      name: val.name,
      message: scrubString(val.message),
    };
  }
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => redactMetaValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactMetaValue(v, depth + 1);
      }
    }
    return out;
  }
  return scrubString(String(val));
}

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const redacted = redactMetaValue(meta, 0) as Record<string, unknown>;
  return Object.keys(redacted).length > 0 ? redacted : undefined;
}

function escapeCsvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

class SystemLogStore {
  private pool: Pool | null = null;
  private diskPath: string = PREFERRED_LOGS_PATH;
  private entries: SystemLogEntry[] = [];
  private pendingPgRows: SystemLogEntry[] = [];
  private diskDirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private writesSincePrune = 0;
  private initialized = false;

  private async resolveDiskPath(): Promise<string> {
    const canWrite = async (targetPath: string): Promise<boolean> => {
      try {
        await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
        const probe = path.join(path.dirname(targetPath), `.probe-logs-${process.pid}-${Date.now()}`);
        await fs.promises.writeFile(probe, '');
        await fs.promises.unlink(probe);
        return true;
      } catch {
        return false;
      }
    };

    if (await canWrite(PREFERRED_LOGS_PATH)) return PREFERRED_LOGS_PATH;
    await fs.promises.mkdir(path.dirname(FALLBACK_LOGS_PATH), { recursive: true });
    return FALLBACK_LOGS_PATH;
  }

  async init(pool: Pool | null): Promise<void> {
    if (this.initialized) return;
    this.pool = pool;

    if (this.pool) {
      try {
        const res = await this.pool.query<{
          id: string;
          created_at: Date | string;
          level: LogLevel;
          service: LogService;
          message: string;
          request_id: string | null;
          method: string | null;
          path: string | null;
          status_code: number | null;
          duration_ms: number | null;
          actor: string | null;
          meta: Record<string, unknown> | null;
        }>(
          `
          SELECT id, created_at, level, service, message, request_id, method, path, status_code, duration_ms, actor, meta
          FROM system_logs
          ORDER BY created_at DESC
          LIMIT $1
          `,
          [MAX_RING_BUFFER],
        );

        const loaded: SystemLogEntry[] = res.rows.reverse().map((r) => ({
          id: r.id,
          timestamp:
            r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
          level: r.level,
          service: r.service,
          message: r.message,
          ...(r.request_id ? { requestId: r.request_id } : {}),
          ...(r.method ? { method: r.method } : {}),
          ...(r.path ? { path: r.path } : {}),
          ...(r.status_code !== null && r.status_code !== undefined
            ? { statusCode: Number(r.status_code) }
            : {}),
          ...(r.duration_ms !== null && r.duration_ms !== undefined
            ? { durationMs: Number(r.duration_ms) }
            : {}),
          ...(r.actor ? { actor: r.actor } : {}),
          ...(r.meta && Object.keys(r.meta).length > 0 ? { meta: r.meta } : {}),
        }));

        if (this.entries.length > 0) {
          // Prepend loaded historical entries before early boot logs
          this.entries = [...loaded, ...this.entries].slice(-MAX_RING_BUFFER);
          this.pendingPgRows.push(...this.entries.filter((e) => !loaded.some((l) => l.id === e.id)));
        } else {
          this.entries = loaded;
        }
      } catch (err) {
        console.warn('[SystemLogStore] Gagal memuat riwayat log PostgreSQL:', (err as Error).message);
      }
    } else {
      this.diskPath = await this.resolveDiskPath();
      for (const candidate of [this.diskPath, PREFERRED_LOGS_PATH, FALLBACK_LOGS_PATH]) {
        if (!fs.existsSync(candidate)) continue;
        try {
          const parsed = JSON.parse(
            await fs.promises.readFile(candidate, 'utf8'),
          ) as { logs?: SystemLogEntry[] };
          if (Array.isArray(parsed.logs)) {
            const early = this.entries;
            this.entries = [...parsed.logs, ...early].slice(-MAX_RING_BUFFER);
          }
          break;
        } catch {
          // try next path
        }
      }
    }

    this.initialized = true;
    this.scheduleFlush();
  }

  record(input: {
    level: LogLevel;
    service: LogService;
    message: string;
    requestId?: string;
    method?: string;
    path?: string;
    statusCode?: number;
    durationMs?: number;
    actor?: string;
    meta?: Record<string, unknown>;
  }): SystemLogEntry {
    const entry: SystemLogEntry = {
      id: `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      level: input.level,
      service: input.service,
      message: scrubString(input.message),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(input.method ? { method: input.method } : {}),
      ...(input.path ? { path: scrubString(input.path) } : {}),
      ...(input.statusCode !== undefined ? { statusCode: Number(input.statusCode) } : {}),
      ...(input.durationMs !== undefined
        ? { durationMs: Number(input.durationMs.toFixed(2)) }
        : {}),
      ...(input.actor ? { actor: scrubString(input.actor) } : {}),
      ...(input.meta ? { meta: sanitizeMeta(input.meta) } : {}),
    };

    this.entries.push(entry);
    if (this.entries.length > MAX_RING_BUFFER) {
      this.entries.splice(0, this.entries.length - MAX_RING_BUFFER);
    }

    if (this.pool) {
      this.pendingPgRows.push(entry);
      if (this.pendingPgRows.length >= 25) {
        void this.flush().catch(() => undefined);
      } else {
        this.scheduleFlush();
      }
    } else {
      this.diskDirty = true;
      this.scheduleFlush();
    }

    return entry;
  }

  info(
    service: LogService,
    message: string,
    extra?: Omit<Parameters<SystemLogStore['record']>[0], 'level' | 'service' | 'message'>,
  ) {
    return this.record({ level: 'info', service, message, ...extra });
  }

  warn(
    service: LogService,
    message: string,
    extra?: Omit<Parameters<SystemLogStore['record']>[0], 'level' | 'service' | 'message'>,
  ) {
    return this.record({ level: 'warn', service, message, ...extra });
  }

  error(
    service: LogService,
    message: string,
    extra?: Omit<Parameters<SystemLogStore['record']>[0], 'level' | 'service' | 'message'>,
  ) {
    return this.record({ level: 'error', service, message, ...extra });
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch(() => undefined);
    }, 1500);
    this.flushTimer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.pool) {
      if (this.pendingPgRows.length === 0) return;
      const batch = this.pendingPgRows.splice(0, this.pendingPgRows.length);
      try {
        for (const row of batch) {
          await this.pool.query(
            `
            INSERT INTO system_logs (
              id, created_at, level, service, message, request_id, method, path, status_code, duration_ms, actor, meta
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
            ON CONFLICT (id) DO NOTHING
            `,
            [
              row.id,
              row.timestamp,
              row.level,
              row.service,
              row.message,
              row.requestId ?? null,
              row.method ?? null,
              row.path ?? null,
              row.statusCode ?? null,
              row.durationMs ?? null,
              row.actor ?? null,
              JSON.stringify(row.meta ?? {}),
            ],
          );
        }

        this.writesSincePrune += batch.length;
        if (this.writesSincePrune >= 200) {
          this.writesSincePrune = 0;
          await this.pool.query(
            `
            DELETE FROM system_logs
            WHERE id NOT IN (
              SELECT id FROM system_logs ORDER BY created_at DESC LIMIT $1
            )
            `,
            [MAX_PG_ROWS],
          );
        }
      } catch {
        // Ignore transient write failures; ring buffer still retains logs
      }
      return;
    }

    if (!this.diskDirty) return;
    this.diskDirty = false;
    try {
      await fs.promises.mkdir(path.dirname(this.diskPath), { recursive: true });
      await fs.promises.writeFile(
        this.diskPath,
        JSON.stringify({ logs: this.entries }, null, 2),
      );
    } catch {
      // Ignore disk write failure on restricted environments
    }
  }

  getCountsByLevel(): { all: number; info: number; warn: number; error: number } {
    let info = 0;
    let warn = 0;
    let error = 0;
    for (const e of this.entries) {
      if (e.level === 'error') error += 1;
      else if (e.level === 'warn') warn += 1;
      else info += 1;
    }
    return { all: this.entries.length, info, warn, error };
  }

  private filterEntries(filter: {
    level?: LogLevel | 'all';
    service?: LogService | 'all';
    search?: string;
    since?: string;
  }): SystemLogEntry[] {
    const q = filter.search?.trim().toLowerCase() ?? '';
    const sinceMs = filter.since ? Date.parse(filter.since) : NaN;
    const out: SystemLogEntry[] = [];

    // Iterate newest first
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (filter.level && filter.level !== 'all' && e.level !== filter.level) continue;
      if (filter.service && filter.service !== 'all' && e.service !== filter.service) continue;
      if (Number.isFinite(sinceMs) && Date.parse(e.timestamp) < sinceMs) continue;
      if (q) {
        const hay = `${e.message} ${e.service} ${e.method ?? ''} ${e.path ?? ''} ${e.actor ?? ''} ${e.requestId ?? ''} ${e.statusCode ?? ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push(e);
    }
    return out;
  }

  query(filter: {
    level?: LogLevel | 'all';
    service?: LogService | 'all';
    search?: string;
    since?: string;
    limit?: number;
    offset?: number;
  } = {}): LogsQueryResult {
    const matched = this.filterEntries(filter);
    const limit = Math.min(500, Math.max(1, Number(filter.limit ?? 100) || 100));
    const offset = Math.max(0, Number(filter.offset ?? 0) || 0);

    return {
      logs: matched.slice(offset, offset + limit),
      total: matched.length,
      counts: this.getCountsByLevel(),
      storageBackend: this.pool ? 'postgres' : 'disk',
    };
  }

  exportLogs(
    format: 'json' | 'csv',
    filter: {
      level?: LogLevel | 'all';
      service?: LogService | 'all';
      search?: string;
      since?: string;
    } = {},
  ): string {
    const matched = this.filterEntries(filter);
    if (format === 'csv') {
      const header =
        'id,timestamp,level,service,status_code,duration_ms,method,path,actor,request_id,message,meta';
      const rows = matched.map((e) =>
        [
          escapeCsvCell(e.id),
          escapeCsvCell(e.timestamp),
          escapeCsvCell(e.level),
          escapeCsvCell(e.service),
          escapeCsvCell(e.statusCode ?? ''),
          escapeCsvCell(e.durationMs ?? ''),
          escapeCsvCell(e.method ?? ''),
          escapeCsvCell(e.path ?? ''),
          escapeCsvCell(e.actor ?? ''),
          escapeCsvCell(e.requestId ?? ''),
          escapeCsvCell(e.message),
          escapeCsvCell(e.meta ? JSON.stringify(e.meta) : ''),
        ].join(','),
      );
      return [header, ...rows].join('\n');
    }
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        total: matched.length,
        logs: matched,
      },
      null,
      2,
    );
  }

  async clearLogs(actor?: string): Promise<void> {
    this.entries = [];
    this.pendingPgRows = [];
    this.diskDirty = true;

    if (this.pool) {
      await this.pool.query('TRUNCATE system_logs');
    } else {
      await this.flush();
    }

    this.info('monitoring', `Riwayat log terpusat dibersihkan oleh ${actor || 'admin'}.`, {
      actor: actor || 'admin',
    });
  }
}

export const systemLogStore = new SystemLogStore();
