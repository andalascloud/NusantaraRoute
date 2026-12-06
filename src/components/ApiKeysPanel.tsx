import { Ban, Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ApiKeyPublicRecord, ApiKeyScope } from '../types/api';

interface ApiKeysPanelProps {
  authToken: string;
  onAuthExpired: () => Promise<void>;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Belum pernah dipakai';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function ApiKeysPanel({ authToken, onAuthExpired }: ApiKeysPanelProps) {
  const [keys, setKeys] = useState<ApiKeyPublicRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState('');
  const [scope, setScope] = useState<ApiKeyScope>('spatial:write');
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<{
    name: string;
    rawKey: string;
    scope: ApiKeyScope;
  } | null>(null);
  const [copiedNewKey, setCopiedNewKey] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const authFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      const res = await fetch(url, {
        ...init,
        headers: {
          ...(init?.headers ?? {}),
          Authorization: `Bearer ${authToken}`,
        },
      });
      if (res.status === 401) {
        await onAuthExpired();
        throw new Error('Sesi admin kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      return json;
    },
    [authToken, onAuthExpired],
  );

  const loadKeys = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await authFetch('/api/admin/api-keys');
      setKeys(data.apiKeys ?? []);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setCreating(true);
    try {
      const data = await authFetch('/api/admin/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: label, scope }),
      });
      setNewlyCreatedKey({
        name: data.keyRecord.name,
        rawKey: data.rawKey,
        scope: data.keyRecord.scope,
      });
      setLabel('');
      setCopiedNewKey(false);
      await loadKeys();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setErrorMsg(null);
    try {
      await authFetch(`/api/admin/api-keys/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
      });
      await loadKeys();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleDelete = async (id: string) => {
    setErrorMsg(null);
    try {
      await authFetch(`/api/admin/api-keys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      await loadKeys();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleCopyRawKey = async () => {
    if (!newlyCreatedKey) return;
    try {
      await navigator.clipboard.writeText(newlyCreatedKey.rawKey);
      setCopiedNewKey(true);
      setTimeout(() => setCopiedNewKey(false), 1800);
    } catch {
      setCopiedNewKey(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Create API Key Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Buat API Key Baru untuk Integrasi Data Spasial
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Gunakan header <code className="font-mono text-slate-700">X-API-Key</code> atau{' '}
              <code className="font-mono text-slate-700">Authorization: Bearer</code> pada endpoint{' '}
              <code className="font-mono text-slate-700">/api/v1/pois</code>,{' '}
              <code className="font-mono text-slate-700">/api/v1/poi-categories</code>, dan{' '}
              <code className="font-mono text-slate-700">/api/v1/streets</code>.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreate} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-6">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Label Klien / Sistem
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Mis. Sinkronisasi ERP Gudang atau Skrip Impor GIS"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
            />
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Cakupan Hak Akses
            </label>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as ApiKeyScope)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
            >
              <option value="spatial:write">Baca &amp; Tulis Spasial (CRUD penuh)</option>
              <option value="spatial:read">Hanya Baca Spasial &amp; Statistik (GET)</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={creating}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{creating ? 'Membuat...' : 'Buat Kunci'}</span>
            </button>
          </div>
        </form>

        {errorMsg && (
          <div className="px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
            {errorMsg}
          </div>
        )}

        {/* One-time reveal banner */}
        {newlyCreatedKey && (
          <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-md space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-emerald-900">
                API Key &ldquo;{newlyCreatedKey.name}&rdquo; berhasil dibuat ({newlyCreatedKey.scope})
              </div>
              <button
                type="button"
                onClick={() => setNewlyCreatedKey(null)}
                className="text-xs text-emerald-800 hover:underline cursor-pointer"
              >
                Tutup
              </button>
            </div>
            <p className="text-xs text-emerald-800">
              Salin kunci ini sekarang. Demi keamanan, kunci mentah tidak disimpan dan tidak dapat ditampilkan lagi setelah Anda meninggalkan halaman ini.
            </p>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <code className="flex-1 px-3 py-2 bg-white border border-emerald-300 rounded font-mono text-xs text-slate-900 break-all">
                {newlyCreatedKey.rawKey}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyRawKey()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-900 bg-white border border-emerald-300 rounded hover:bg-emerald-100 whitespace-nowrap cursor-pointer"
              >
                {copiedNewKey ? (
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedNewKey ? 'Tersalin' : 'Salin API Key'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Existing API Keys Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-slate-500" />
            <h3 className="text-sm font-semibold text-slate-900">
              Daftar API Key Terdaftar ({keys.length})
            </h3>
          </div>
        </div>

        {loading ? (
          <div className="p-5 space-y-2">
            <div className="h-9 bg-slate-100 rounded animate-pulse" />
            <div className="h-9 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : keys.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-slate-500">
            Belum ada API Key. Buat API Key di atas untuk mengizinkan aplikasi eksternal memanggil API manajemen POI, kategori, dan nama jalan.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                  <th className="py-2.5 px-4">Label Klien</th>
                  <th className="py-2.5 px-4">Awalan Kunci</th>
                  <th className="py-2.5 px-4">Izin</th>
                  <th className="py-2.5 px-4 text-right">Total Request</th>
                  <th className="py-2.5 px-4">Terakhir Dipakai</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {keys.map((k) => {
                  const isRevoked = Boolean(k.revokedAt);
                  return (
                    <tr key={k.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-4 font-medium text-slate-900">{k.name}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {k.keyPrefix}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                        {k.scope}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                        {k.requestCount.toLocaleString('id-ID')}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                        {formatDateTime(k.lastUsedAt)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            isRevoked ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          {isRevoked ? 'Dicabut' : 'Aktif'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {!isRevoked && (
                            <button
                              type="button"
                              onClick={() => void handleRevoke(k.id)}
                              title="Cabut akses API Key ini"
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-amber-800 bg-white border border-slate-300 rounded hover:bg-amber-50 cursor-pointer"
                            >
                              <Ban className="w-3 h-3" />
                              <span>Cabut</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDelete(k.id)}
                            title="Hapus entri API Key"
                            className="p-1.5 text-red-600 bg-white border border-slate-300 rounded hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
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
