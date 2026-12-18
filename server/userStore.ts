import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import type { UserPublicRecord, UserRecord, UserRole } from './types.ts';

const PREFERRED_USERS_PATH = path.resolve(process.cwd(), 'data', 'users.json');
const FALLBACK_USERS_PATH = path.join(os.tmpdir(), 'nusantara-route-data', 'users.json');

const ROLE_ORDER: Record<UserRole, number> = {
  admin: 0,
  editor: 1,
  viewer: 2,
};

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function normalizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function validateUsername(username: string): void {
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username)) {
    throw new Error(
      'Username harus 3–32 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).',
    );
  }
}

function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new Error('Kata sandi wajib memiliki panjang minimal 8 karakter (maks 128).');
  }
  return password;
}

function validateRole(raw: unknown): UserRole {
  if (raw === 'admin' || raw === 'editor' || raw === 'viewer') {
    return raw;
  }
  throw new Error('Peran pengguna wajib salah satu dari: admin, editor, atau viewer.');
}

function toPublicUser(u: UserRecord): UserPublicRecord {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    isActive: u.isActive,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

class UserStore {
  private pool: Pool | null = null;
  private diskPath: string = PREFERRED_USERS_PATH;
  private users: UserRecord[] = [];
  private byId = new Map<string, UserRecord>();
  private byUsername = new Map<string, UserRecord>();
  private initialized = false;

  private rebuildIndexes(): void {
    this.byId.clear();
    this.byUsername.clear();
    for (const u of this.users) {
      this.byId.set(u.id, u);
      this.byUsername.set(u.username.toLowerCase(), u);
    }
  }

  private async resolveWritablePath(): Promise<string> {
    const canWrite = async (target: string): Promise<boolean> => {
      try {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        const probe = path.join(path.dirname(target), `.probe-users-${process.pid}-${Date.now()}`);
        await fs.promises.writeFile(probe, '');
        await fs.promises.unlink(probe);
        return true;
      } catch {
        return false;
      }
    };
    if (await canWrite(PREFERRED_USERS_PATH)) return PREFERRED_USERS_PATH;
    await fs.promises.mkdir(path.dirname(FALLBACK_USERS_PATH), { recursive: true });
    return FALLBACK_USERS_PATH;
  }

  private async persistDisk(): Promise<void> {
    await fs.promises.mkdir(path.dirname(this.diskPath), { recursive: true });
    await fs.promises.writeFile(this.diskPath, JSON.stringify(this.users, null, 2), { mode: 0o600 });
  }

  async init(pool: Pool | null): Promise<void> {
    this.pool = pool;
    this.users = [];

    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        username: string;
        display_name: string;
        role: UserRole;
        password_hash: string;
        is_active: boolean;
        last_login_at: Date | string | null;
        created_at: Date | string;
        updated_at: Date | string;
      }>('SELECT * FROM users ORDER BY created_at ASC');

      this.users = res.rows.map((r) => ({
        id: r.id,
        username: r.username.toLowerCase(),
        displayName: r.display_name,
        role: r.role,
        passwordHash: r.password_hash,
        isActive: r.is_active,
        lastLoginAt:
          r.last_login_at instanceof Date
            ? r.last_login_at.toISOString()
            : r.last_login_at
              ? String(r.last_login_at)
              : null,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      }));
    } else {
      this.diskPath = await this.resolveWritablePath();
      for (const candidate of [this.diskPath, PREFERRED_USERS_PATH, FALLBACK_USERS_PATH]) {
        if (!fs.existsSync(candidate)) continue;
        try {
          const parsed = JSON.parse(await fs.promises.readFile(candidate, 'utf8')) as UserRecord[];
          if (Array.isArray(parsed)) {
            this.users = parsed;
            break;
          }
        } catch {
          // try next path
        }
      }
    }

    this.rebuildIndexes();
    this.initialized = true;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  countUsers(): number {
    return this.users.length;
  }

  hasAnyUser(): boolean {
    return this.users.length > 0;
  }

  countActiveAdmins(): number {
    return this.users.filter((u) => u.role === 'admin' && u.isActive).length;
  }

  getById(id: string): UserPublicRecord | null {
    const rec = this.byId.get(id);
    return rec ? toPublicUser(rec) : null;
  }

  getByUsername(username: string): UserRecord | null {
    return this.byUsername.get(normalizeUsername(username)) ?? null;
  }

  listUsers(): UserPublicRecord[] {
    return [...this.users]
      .sort(
        (a, b) =>
          (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) ||
          a.username.localeCompare(b.username),
      )
      .map(toPublicUser);
  }

  async createUser(input: {
    username: string;
    displayName?: string;
    password: string;
    role: UserRole;
  }): Promise<UserPublicRecord> {
    const username = normalizeUsername(input.username);
    validateUsername(username);
    if (this.byUsername.has(username)) {
      throw new Error(`Username "${username}" sudah terdaftar.`);
    }

    const password = validatePassword(input.password);
    const role = validateRole(input.role);
    const displayName =
      typeof input.displayName === 'string' && input.displayName.trim()
        ? input.displayName.trim().slice(0, 80)
        : username;

    const now = new Date().toISOString();
    const record: UserRecord = {
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      username,
      displayName,
      role,
      passwordHash: hashPasswordScrypt(password),
      isActive: true,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.pool) {
      await this.pool.query(
        `
        INSERT INTO users (id, username, display_name, role, password_hash, is_active, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
        `,
        [record.id, record.username, record.displayName, record.role, record.passwordHash, true],
      );
    }

    this.users.push(record);
    if (!this.pool) {
      await this.persistDisk();
    }
    this.rebuildIndexes();
    return toPublicUser(record);
  }

  async authenticate(usernameRaw: string, password: string): Promise<UserPublicRecord | null> {
    const username = normalizeUsername(usernameRaw);
    const user = this.byUsername.get(username);
    if (!user) return null;
    if (!user.isActive) {
      throw new Error('Akun Anda sedang dinonaktifkan oleh administrator.');
    }
    if (!verifyPasswordScrypt(password, user.passwordHash)) {
      return null;
    }

    const now = new Date().toISOString();
    user.lastLoginAt = now;
    if (this.pool) {
      await this.pool.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
    } else {
      await this.persistDisk();
    }
    return toPublicUser(user);
  }

  async bootstrapEnvAdmin(usernameRaw: string, password: string): Promise<UserPublicRecord> {
    const username = normalizeUsername(usernameRaw) || 'admin';
    const existing = this.byUsername.get(username);
    if (existing) {
      const now = new Date().toISOString();
      existing.lastLoginAt = now;
      return toPublicUser(existing);
    }
    return this.createUser({
      username,
      displayName: 'Administrator Utama',
      password,
      role: 'admin',
    });
  }

  async updateUser(
    id: string,
    patch: {
      displayName?: string;
      role?: UserRole;
      isActive?: boolean;
      password?: string;
    },
    actorUserId?: string,
  ): Promise<UserPublicRecord> {
    const existing = this.byId.get(id);
    if (!existing) {
      throw new Error('Pengguna tidak ditemukan.');
    }

    const nextRole = patch.role !== undefined ? validateRole(patch.role) : existing.role;
    const nextActive = patch.isActive !== undefined ? Boolean(patch.isActive) : existing.isActive;
    const nextDisplayName =
      patch.displayName !== undefined
        ? patch.displayName.trim().slice(0, 80) || existing.username
        : existing.displayName;
    const nextPasswordHash =
      patch.password && patch.password.length > 0
        ? hashPasswordScrypt(validatePassword(patch.password))
        : existing.passwordHash;

    // Guard against disabling or demoting the last active admin
    const wasActiveAdmin = existing.role === 'admin' && existing.isActive;
    const willBeActiveAdmin = nextRole === 'admin' && nextActive;
    if (wasActiveAdmin && !willBeActiveAdmin && this.countActiveAdmins() <= 1) {
      throw new Error('Tidak dapat menurunkan peran atau menonaktifkan Admin aktif terakhir.');
    }
    if (actorUserId && actorUserId === id && !nextActive) {
      throw new Error('Anda tidak dapat menonaktifkan akun Anda sendiri.');
    }

    existing.displayName = nextDisplayName;
    existing.role = nextRole;
    existing.isActive = nextActive;
    existing.passwordHash = nextPasswordHash;
    existing.updatedAt = new Date().toISOString();

    if (this.pool) {
      await this.pool.query(
        `
        UPDATE users
        SET display_name = $2,
            role = $3,
            is_active = $4,
            password_hash = $5,
            updated_at = NOW()
        WHERE id = $1
        `,
        [id, existing.displayName, existing.role, existing.isActive, existing.passwordHash],
      );
    } else {
      await this.persistDisk();
    }
    this.rebuildIndexes();
    return toPublicUser(existing);
  }

  async deleteUser(id: string, actorUserId?: string): Promise<void> {
    const existing = this.byId.get(id);
    if (!existing) {
      throw new Error('Pengguna tidak ditemukan.');
    }
    if (actorUserId && actorUserId === id) {
      throw new Error('Anda tidak dapat menghapus akun yang sedang digunakan.');
    }
    if (existing.role === 'admin' && existing.isActive && this.countActiveAdmins() <= 1) {
      throw new Error('Tidak dapat menghapus Admin aktif terakhir.');
    }

    if (this.pool) {
      await this.pool.query('DELETE FROM users WHERE id = $1', [id]);
    }
    this.users = this.users.filter((u) => u.id !== id);
    if (!this.pool) {
      await this.persistDisk();
    }
    this.rebuildIndexes();
  }
}

export const userStore = new UserStore();
