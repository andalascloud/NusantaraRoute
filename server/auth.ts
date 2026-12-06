import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import { apiKeyStore } from './apiKeyStore.ts';
import { getPgPool, verifyPostgresAvailable } from './db/pool.ts';
import { ensurePostgisSchema } from './db/schema.ts';
import type { ApiKeyScope } from './types.ts';

const AUTH_FALLBACK_PATH = path.resolve(process.cwd(), 'data', 'admin-auth.json');
const AUTH_TMP_FALLBACK_PATH = path.join(os.tmpdir(), 'nusantara-route-data', 'admin-auth.json');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

interface TokenPayload {
  sub: 'admin';
  exp: number;
  jti: string;
}

export interface RequestAuthContext {
  kind: 'public' | 'admin' | 'api_key';
  apiKeyId?: string;
  apiKeyName?: string;
  apiKeyScope?: ApiKeyScope;
}

function readConfiguredEnvSecret(envKey: string): string | null {
  const raw = process.env[envKey]?.trim();
  if (!raw) return null;
  if (
    raw === envKey ||
    raw === `MY_${envKey}` ||
    raw === 'CHANGE_ME' ||
    raw === `<${envKey}>` ||
    raw.startsWith('MY_')
  ) {
    return null;
  }
  return raw;
}

const TOKEN_SECRET =
  readConfiguredEnvSecret('SESSION_SECRET') || crypto.randomBytes(32).toString('hex');
const revokedJtis = new Set<string>();
const attemptTracker = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(clientKey: string): void {
  const now = Date.now();
  const entry = attemptTracker.get(clientKey);
  if (!entry || entry.resetAt <= now) {
    attemptTracker.set(clientKey, { count: 1, resetAt: now + 5 * 60 * 1000 });
    return;
  }
  if (entry.count >= 12) {
    throw new Error('Terlalu banyak percobaan autentikasi. Coba lagi dalam 5 menit.');
  }
  entry.count += 1;
}

function clearRateLimit(clientKey: string): void {
  attemptTracker.delete(clientKey);
}

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function verifyConstantTimeEqual(a: string, b: string): boolean {
  const da = crypto.createHash('sha256').update(a, 'utf8').digest();
  const db = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(da, db);
}

async function readStoredPasswordHash(): Promise<string | null> {
  if (await verifyPostgresAvailable()) {
    const pool = getPgPool();
    if (pool) {
      await ensurePostgisSchema(pool);
      const res = await pool.query<{ password_hash: string }>(
        'SELECT password_hash FROM admin_credentials WHERE id = 1 LIMIT 1',
      );
      if (res.rows[0]?.password_hash) {
        return res.rows[0].password_hash;
      }
    }
  }

  for (const authPath of [AUTH_FALLBACK_PATH, AUTH_TMP_FALLBACK_PATH]) {
    if (fs.existsSync(authPath)) {
      try {
        const parsed = JSON.parse(await fs.promises.readFile(authPath, 'utf8')) as {
          passwordHash?: string;
        };
        if (parsed.passwordHash?.startsWith('scrypt$')) {
          return parsed.passwordHash;
        }
      } catch {
        // try next fallback path
      }
    }
  }
  return null;
}

async function saveStoredPasswordHash(hash: string): Promise<void> {
  if (await verifyPostgresAvailable()) {
    const pool = getPgPool();
    if (pool) {
      await ensurePostgisSchema(pool);
      await pool.query(
        `
        INSERT INTO admin_credentials (id, username, password_hash, updated_at)
        VALUES (1, 'admin', $1, NOW())
        ON CONFLICT (id) DO NOTHING
        `,
        [hash],
      );
      return;
    }
  }

  const payload = JSON.stringify({ passwordHash: hash, updatedAt: new Date().toISOString() }, null, 2);
  try {
    await fs.promises.mkdir(path.dirname(AUTH_FALLBACK_PATH), { recursive: true });
    await fs.promises.writeFile(AUTH_FALLBACK_PATH, payload, { mode: 0o600 });
  } catch {
    await fs.promises.mkdir(path.dirname(AUTH_TMP_FALLBACK_PATH), { recursive: true });
    await fs.promises.writeFile(AUTH_TMP_FALLBACK_PATH, payload, { mode: 0o600 });
  }
}

export function issueAdminToken(): { token: string; expiresAt: string } {
  const payload: TokenPayload = {
    sub: 'admin',
    exp: Date.now() + TOKEN_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(payload.exp).toISOString(),
  };
}

export function verifyAdminToken(token?: string | null): TokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;

  const expectedSig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
    if (parsed.sub !== 'admin' || !Number.isFinite(parsed.exp) || parsed.exp <= Date.now()) {
      return null;
    }
    if (!parsed.jti || revokedJtis.has(parsed.jti)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

export function extractApiKey(req: express.Request): string | null {
  const headerVal = req.headers['x-api-key'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  if (Array.isArray(headerVal) && typeof headerVal[0] === 'string' && headerVal[0].trim()) {
    return headerVal[0].trim();
  }
  const bearer = extractBearerToken(req);
  if (bearer && bearer.startsWith('nrk_')) {
    return bearer;
  }
  return null;
}

export function resolveRequestAuthContext(req: express.Request): RequestAuthContext {
  const bearer = extractBearerToken(req);
  if (bearer && !bearer.startsWith('nrk_') && verifyAdminToken(bearer)) {
    return { kind: 'admin' };
  }

  const rawApiKey = extractApiKey(req);
  if (rawApiKey) {
    const keyRec = apiKeyStore.verifyRawKey(rawApiKey);
    if (keyRec) {
      return {
        kind: 'api_key',
        apiKeyId: keyRec.id,
        apiKeyName: keyRec.name,
        apiKeyScope: keyRec.scope,
      };
    }
  }

  return { kind: 'public' };
}

export function revokeAdminToken(token: string | null): void {
  const parsed = verifyAdminToken(token);
  if (parsed?.jti) {
    revokedJtis.add(parsed.jti);
  }
}

export async function getAdminAuthStatus(token?: string | null): Promise<{
  configured: boolean;
  mode: 'env' | 'setup-claimed' | 'unconfigured';
  authenticated: boolean;
}> {
  const envPass = readConfiguredEnvSecret('ADMIN_PASSCODE');
  const authenticated = verifyAdminToken(token) !== null;
  if (envPass) {
    return { configured: true, mode: 'env', authenticated };
  }
  const stored = await readStoredPasswordHash();
  if (stored) {
    return { configured: true, mode: 'setup-claimed', authenticated };
  }
  return { configured: false, mode: 'unconfigured', authenticated };
}

export async function setupAdminPassword(
  password: string,
  clientKey: string,
): Promise<{ token: string; expiresAt: string }> {
  checkRateLimit(clientKey);
  if (readConfiguredEnvSecret('ADMIN_PASSCODE')) {
    throw new Error('Kata sandi admin sudah ditetapkan melalui konfigurasi environment (ADMIN_PASSCODE).');
  }
  const existing = await readStoredPasswordHash();
  if (existing) {
    throw new Error('Kata sandi admin sudah pernah diatur. Gunakan formulir login.');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new Error('Kata sandi admin wajib memiliki panjang minimal 8 karakter.');
  }

  const hash = hashPasswordScrypt(password);
  await saveStoredPasswordHash(hash);
  clearRateLimit(clientKey);
  return issueAdminToken();
}

export async function loginAdminPassword(
  password: string,
  clientKey: string,
): Promise<{ token: string; expiresAt: string }> {
  checkRateLimit(clientKey);
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Masukkan kata sandi admin.');
  }

  const envPass = readConfiguredEnvSecret('ADMIN_PASSCODE');
  if (envPass) {
    if (!verifyConstantTimeEqual(password, envPass)) {
      throw new Error('Kata sandi admin tidak sesuai.');
    }
    clearRateLimit(clientKey);
    return issueAdminToken();
  }

  const stored = await readStoredPasswordHash();
  if (!stored) {
    throw new Error('Akun admin belum dikonfigurasi. Lakukan pengaturan awal terlebih dahulu.');
  }
  if (!verifyPasswordScrypt(password, stored)) {
    throw new Error('Kata sandi admin tidak sesuai.');
  }
  clearRateLimit(clientKey);
  return issueAdminToken();
}

export function requireAdminAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): void {
  const token = extractBearerToken(req);
  if (!verifyAdminToken(token)) {
    res.status(401).json({
      error: 'Autentikasi admin diperlukan untuk mengelola dataset, API Key, dan kompilasi PBF.',
    });
    return;
  }
  res.locals.authContext = { kind: 'admin' } satisfies RequestAuthContext;
  next();
}

export function requireAdminOrApiKey(requiredScope: ApiKeyScope = 'spatial:write') {
  return (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    const ctx = resolveRequestAuthContext(req);
    if (ctx.kind === 'admin') {
      res.locals.authContext = ctx;
      next();
      return;
    }

    if (ctx.kind === 'api_key' && ctx.apiKeyId) {
      if (requiredScope === 'spatial:write' && ctx.apiKeyScope !== 'spatial:write') {
        res.status(403).json({
          error: 'API Key ini hanya memiliki izin baca (spatial:read) dan tidak dapat mengubah data.',
        });
        return;
      }
      res.locals.authContext = ctx;
      apiKeyStore.recordUsage(ctx.apiKeyId);
      next();
      return;
    }

    res.status(401).json({
      error:
        'Autentikasi diperlukan. Kirim header "X-API-Key: nrk_..." atau "Authorization: Bearer <token>".',
    });
  };
}
