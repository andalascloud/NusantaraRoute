import crypto from 'node:crypto';
import type express from 'express';
import { apiKeyStore } from './apiKeyStore.ts';
import type { ApiKeyScope, AuthStatusResponse, UserPublicRecord, UserRole } from './types.ts';
import { userStore } from './userStore.ts';

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

interface TokenPayload {
  sub: string;
  username: string;
  role: UserRole;
  exp: number;
  jti: string;
}

export interface RequestAuthContext {
  kind: 'public' | 'admin' | 'api_key';
  user?: UserPublicRecord;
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
  if (entry.count >= 15) {
    throw new Error('Terlalu banyak percobaan autentikasi. Coba lagi dalam 5 menit.');
  }
  entry.count += 1;
}

function clearRateLimit(clientKey: string): void {
  attemptTracker.delete(clientKey);
}

function verifyConstantTimeEqual(a: string, b: string): boolean {
  const da = crypto.createHash('sha256').update(a, 'utf8').digest();
  const db = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(da, db);
}

export function issueUserToken(user: UserPublicRecord): {
  token: string;
  expiresAt: string;
  user: UserPublicRecord;
} {
  const payload: TokenPayload = {
    sub: user.id,
    username: user.username,
    role: user.role,
    exp: Date.now() + TOKEN_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(payload.exp).toISOString(),
    user,
  };
}

export function verifyUserToken(token?: string | null): UserPublicRecord | null {
  if (!token || typeof token !== 'string' || token.startsWith('nrk_')) return null;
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
    if (!parsed.sub || !Number.isFinite(parsed.exp) || parsed.exp <= Date.now()) {
      return null;
    }
    if (!parsed.jti || revokedJtis.has(parsed.jti)) {
      return null;
    }

    const user = userStore.getById(parsed.sub);
    if (!user || !user.isActive) {
      return null;
    }
    return user;
  } catch {
    return null;
  }
}

function decodeTokenJti(token?: string | null): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as TokenPayload;
    return parsed.jti ?? null;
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
  const user = verifyUserToken(bearer);
  if (user) {
    return { kind: 'admin', user };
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

export function revokeUserToken(token: string | null): void {
  if (!verifyUserToken(token)) return;
  const jti = decodeTokenJti(token);
  if (jti) {
    revokedJtis.add(jti);
  }
}

export async function getAuthStatus(token?: string | null): Promise<AuthStatusResponse> {
  const user = verifyUserToken(token);
  const totalUsers = userStore.countUsers();
  const hasUsers = userStore.hasAnyUser();
  const envPass = readConfiguredEnvSecret('ADMIN_PASSCODE');

  if (hasUsers) {
    return {
      configured: true,
      needsInitialSetup: false,
      mode: 'users-db',
      authenticated: Boolean(user),
      user,
      totalUsers,
    };
  }

  if (envPass) {
    return {
      configured: true,
      needsInitialSetup: false,
      mode: 'env-bootstrap',
      authenticated: Boolean(user),
      user,
      totalUsers,
    };
  }

  return {
    configured: false,
    needsInitialSetup: true,
    mode: 'unconfigured',
    authenticated: false,
    user: null,
    totalUsers: 0,
  };
}

export async function setupInitialAdmin(
  input: { username: string; displayName?: string; password: string },
  clientKey: string,
): Promise<{ token: string; expiresAt: string; user: UserPublicRecord }> {
  checkRateLimit(clientKey);
  if (userStore.hasAnyUser()) {
    throw new Error('Akun administrator sudah ada. Silakan masuk dengan username dan kata sandi Anda.');
  }
  if (readConfiguredEnvSecret('ADMIN_PASSCODE')) {
    throw new Error(
      'Login admin awal dikonfigurasi via environment (ADMIN_PASSCODE). Masuk menggunakan username "admin".',
    );
  }

  const created = await userStore.createUser({
    username: input.username,
    displayName: input.displayName,
    password: input.password,
    role: 'admin',
  });
  clearRateLimit(clientKey);
  return issueUserToken(created);
}

export async function loginWithCredentials(
  input: { username: string; password: string },
  clientKey: string,
): Promise<{ token: string; expiresAt: string; user: UserPublicRecord }> {
  checkRateLimit(clientKey);
  const username = typeof input.username === 'string' ? input.username.trim().toLowerCase() : '';
  const password = typeof input.password === 'string' ? input.password : '';

  if (!username) {
    throw new Error('Masukkan username akun Anda.');
  }
  if (!password) {
    throw new Error('Masukkan kata sandi akun Anda.');
  }

  if (!userStore.hasAnyUser()) {
    const envPass = readConfiguredEnvSecret('ADMIN_PASSCODE');
    if (envPass && username === 'admin' && verifyConstantTimeEqual(password, envPass)) {
      const adminUser = await userStore.bootstrapEnvAdmin('admin', password);
      clearRateLimit(clientKey);
      return issueUserToken(adminUser);
    }
    if (envPass) {
      throw new Error('Kredensial admin awal tidak sesuai.');
    }
    throw new Error('Belum ada akun pengguna terdaftar. Buat akun Administrator pertama terlebih dahulu.');
  }

  const authenticated = await userStore.authenticate(username, password);
  if (!authenticated) {
    throw new Error('Username atau kata sandi tidak sesuai.');
  }

  clearRateLimit(clientKey);
  return issueUserToken(authenticated);
}

export function requireAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): void {
  const token = extractBearerToken(req);
  const user = verifyUserToken(token);
  if (!user) {
    res.status(401).json({
      error: 'Sesi login diperlukan. Silakan masuk terlebih dahulu.',
    });
    return;
  }
  res.locals.authContext = { kind: 'admin', user } satisfies RequestAuthContext;
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    const token = extractBearerToken(req);
    const user = verifyUserToken(token);
    if (!user) {
      res.status(401).json({
        error: 'Sesi login diperlukan untuk mengakses endpoint ini.',
      });
      return;
    }
    if (!allowedRoles.includes(user.role)) {
      res.status(403).json({
        error: `Akses ditolak. Peran "${user.role}" tidak memiliki izin untuk operasi ini.`,
      });
      return;
    }
    res.locals.authContext = { kind: 'admin', user } satisfies RequestAuthContext;
    next();
  };
}

export const requireAdminAuth = requireRole('admin');

export function requireAdminOrApiKey(requiredScope: ApiKeyScope = 'spatial:write') {
  return (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    const ctx = resolveRequestAuthContext(req);
    if (ctx.user) {
      if (requiredScope === 'spatial:write' && ctx.user.role === 'viewer') {
        res.status(403).json({
          error: 'Akun dengan peran Viewer hanya memiliki akses baca (read-only).',
        });
        return;
      }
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
