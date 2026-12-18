import { KeyRound, Plus, Shield, Trash2, UserCheck, UserX } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { UserPublicRecord, UserRole } from '../types/api';

interface UserManagementPanelProps {
  authToken: string;
  currentUserId: string;
  onAuthExpired: () => Promise<void>;
}

const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  admin: 'Akses penuh: pengguna, dataset PBF, API Key, cache & data spasial',
  editor: 'Konsol peta, pencarian spasial & CRUD POI/kategori/nama jalan',
  viewer: 'Hanya baca: konsol peta, pencarian spasial, dataset & statistik',
};

export function UserManagementPanel({
  authToken,
  currentUserId,
  onAuthExpired,
}: UserManagementPanelProps) {
  const [users, setUsers] = useState<UserPublicRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('editor');
  const [newPassword, setNewPassword] = useState('');

  // Reset password modal/inline state
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/admin/users', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as { users?: UserPublicRecord[]; error?: string };
      if (!res.ok) throw new Error(json.error || 'Gagal memuat daftar pengguna.');
      setUsers(json.users ?? []);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [authToken, onAuthExpired]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          username: newUsername.trim().toLowerCase(),
          displayName: newDisplayName.trim() || newUsername.trim(),
          role: newRole,
          password: newPassword,
        }),
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as { user?: UserPublicRecord; error?: string };
      if (!res.ok) throw new Error(json.error || 'Gagal membuat pengguna baru.');
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setNewRole('editor');
      setShowCreateForm(false);
      setSuccessMsg(`Akun "${json.user?.username}" (${ROLE_LABELS[newRole]}) berhasil ditambahkan.`);
      await loadUsers();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handlePatchUser = async (
    id: string,
    patch: { role?: UserRole; isActive?: boolean; password?: string },
    successText: string,
  ) => {
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(patch),
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || 'Gagal memperbarui pengguna.');
      setSuccessMsg(successText);
      setResetUserId(null);
      setResetPassword('');
      await loadUsers();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteUser = async (user: UserPublicRecord) => {
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || 'Gagal menghapus pengguna.');
      setSuccessMsg(`Akun "${user.username}" dihapus.`);
      await loadUsers();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto py-2 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Manajemen Pengguna Berbasis Peran (RBAC)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Kelola akun akses dashboard untuk Admin, Editor, dan Viewer. Minimal satu Admin aktif harus selalu dipertahankan.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowCreateForm((v) => !v);
            setErrorMsg(null);
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Tambah Pengguna</span>
        </button>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
          {successMsg}
        </div>
      )}

      {showCreateForm && (
        <form
          onSubmit={handleCreateUser}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">Buat Akun Pengguna Baru</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Username</label>
              <input
                type="text"
                required
                minLength={3}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="editor_peta"
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nama Tampilan
              </label>
              <input
                type="text"
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="Tim Pemetaan"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Peran (Role)</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
              >
                <option value="admin">Admin</option>
                <option value="editor">Editor</option>
                <option value="viewer">Viewer</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Kata Sandi (min. 8 karakter)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimal 8 karakter"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
              />
            </div>
          </div>

          <div className="text-[11px] text-slate-500">{ROLE_DESCRIPTIONS[newRole]}</div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md cursor-pointer"
            >
              {saving ? 'Menyimpan...' : 'Buat Akun'}
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-500 text-center">Memuat daftar pengguna...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                  <th className="py-3 px-4">Pengguna</th>
                  <th className="py-3 px-4">Peran</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Login Terakhir</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {users.map((u) => {
                  const isSelf = u.id === currentUserId;
                  return (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">
                          {u.displayName}
                          {isSelf && (
                            <span className="ml-2 text-[11px] font-medium text-blue-700">
                              (Anda)
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">@{u.username}</div>
                      </td>

                      <td className="py-3 px-4">
                        <select
                          aria-label={`Peran untuk ${u.username}`}
                          value={u.role}
                          disabled={saving || isSelf}
                          onChange={(e) =>
                            void handlePatchUser(
                              u.id,
                              { role: e.target.value as UserRole },
                              `Peran "${u.username}" diubah ke ${ROLE_LABELS[e.target.value as UserRole]}.`,
                            )
                          }
                          className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
                        >
                          <option value="admin">Admin</option>
                          <option value="editor">Editor</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      </td>

                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${
                            u.isActive ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {u.isActive ? (
                            <UserCheck className="w-3.5 h-3.5" />
                          ) : (
                            <UserX className="w-3.5 h-3.5" />
                          )}
                          <span>{u.isActive ? 'Aktif' : 'Nonaktif'}</span>
                        </span>
                      </td>

                      <td className="py-3 px-4 font-mono text-slate-500">
                        {u.lastLoginAt
                          ? new Date(u.lastLoginAt).toLocaleString('id-ID')
                          : 'Belum pernah'}
                      </td>

                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => {
                              setResetUserId(resetUserId === u.id ? null : u.id);
                              setResetPassword('');
                            }}
                            title="Reset kata sandi"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>Sandi</span>
                          </button>

                          {!isSelf && (
                            <>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() =>
                                  void handlePatchUser(
                                    u.id,
                                    { isActive: !u.isActive },
                                    u.isActive
                                      ? `Akun "${u.username}" dinonaktifkan.`
                                      : `Akun "${u.username}" diaktifkan kembali.`,
                                  )
                                }
                                title={u.isActive ? 'Nonaktifkan akun' : 'Aktifkan akun'}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                              >
                                <Shield className="w-3 h-3" />
                                <span>{u.isActive ? 'Nonaktifkan' : 'Aktifkan'}</span>
                              </button>

                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleDeleteUser(u)}
                                title="Hapus pengguna"
                                className="p-1.5 text-red-600 border border-slate-300 rounded hover:bg-red-50 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>

                        {resetUserId === u.id && (
                          <div className="mt-2 flex items-center justify-end gap-1.5">
                            <input
                              type="password"
                              minLength={8}
                              value={resetPassword}
                              onChange={(e) => setResetPassword(e.target.value)}
                              placeholder="Sandi baru (min. 8)"
                              className="w-40 px-2.5 py-1 text-xs border border-slate-300 rounded bg-white text-slate-900"
                            />
                            <button
                              type="button"
                              disabled={saving || resetPassword.length < 8}
                              onClick={() =>
                                void handlePatchUser(
                                  u.id,
                                  { password: resetPassword },
                                  `Kata sandi "${u.username}" berhasil diperbarui.`,
                                )
                              }
                              className="px-2.5 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 rounded cursor-pointer"
                            >
                              Simpan
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
