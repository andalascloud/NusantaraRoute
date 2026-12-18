import { Eye, EyeOff, Lock, ShieldCheck, UserCheck } from 'lucide-react';
import { useState } from 'react';
import type { AuthStatusResponse, UserPublicRecord } from '../types/api';

interface LoginScreenProps {
  authStatus: AuthStatusResponse | null;
  onAuthenticated: (token: string, user: UserPublicRecord) => Promise<void>;
}

export function LoginScreen({ authStatus, onAuthenticated }: LoginScreenProps) {
  const needsSetup = Boolean(authStatus?.needsInitialSetup);

  const [username, setUsername] = useState(needsSetup ? 'admin' : '');
  const [displayName, setDisplayName] = useState('Administrator Utama');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanUsername = username.trim().toLowerCase();
    if (!cleanUsername) {
      setErrorMsg('Username wajib diisi.');
      return;
    }

    if (needsSetup) {
      if (password.length < 8) {
        setErrorMsg('Kata sandi administrator wajib minimal 8 karakter.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Konfirmasi kata sandi tidak cocok.');
        return;
      }
    }

    setBusy(true);
    try {
      const endpoint = needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const payload = needsSetup
        ? {
            username: cleanUsername,
            displayName: displayName.trim() || 'Administrator',
            password,
          }
        : {
            username: cleanUsername,
            password,
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        token?: string;
        user?: UserPublicRecord;
        error?: string;
      };
      if (!res.ok || !json.token || !json.user) {
        throw new Error(json.error || 'Autentikasi gagal.');
      }

      setPassword('');
      setConfirmPassword('');
      await onAuthenticated(json.token, json.user);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-slate-50 flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="text-2xl font-bold tracking-tight text-slate-900">NusantaraRoute</div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Mesin Routing OpenStreetMap Mandiri, Vector Tile Server PostGIS &amp; Integrasi QGIS
          </p>
        </div>

        <section className="bg-white border border-slate-200 rounded-lg p-6 shadow-sm space-y-5">
          <div className="flex items-start gap-3">
            {needsSetup ? (
              <ShieldCheck className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
            ) : (
              <Lock className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
            )}
            <div>
              <h1 className="text-base font-semibold text-slate-900">
                {needsSetup
                  ? 'Buat Akun Administrator Pertama'
                  : 'Masuk ke Dashboard NusantaraRoute'}
              </h1>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                {needsSetup
                  ? 'Belum ada pengguna terdaftar. Tetapkan akun Administrator pertama untuk membuka dashboard, mengelola pengguna (Admin, Editor, Viewer), serta mengatur peta vektor & dataset.'
                  : authStatus?.mode === 'env-bootstrap'
                    ? 'Autentikasi awal memakai environment ADMIN_PASSCODE. Masuk dengan username "admin" dan nilai ADMIN_PASSCODE sebagai kata sandi.'
                    : 'Masukkan username dan kata sandi sesuai peran akun Anda (Admin, Editor, atau Viewer). Endpoint routing ORS v2 & vector tiles tetap aktif untuk QGIS.'}
              </p>
            </div>
          </div>

          {errorMsg && (
            <div className="px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Username</label>
              <input
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={authStatus?.mode === 'env-bootstrap' ? 'admin' : 'mis. admin'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {needsSetup && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Nama Tampilan
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Administrator Utama"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Kata Sandi</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={needsSetup ? 'new-password' : 'current-password'}
                  required
                  minLength={needsSetup ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={needsSetup ? 'Minimal 8 karakter' : 'Masukkan kata sandi'}
                  className="w-full px-3 py-2 pr-10 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                  className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {needsSetup && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Konfirmasi Kata Sandi
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Ulangi kata sandi administrator"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer"
            >
              <UserCheck className="w-4 h-4" />
              <span>
                {busy
                  ? 'Memproses...'
                  : needsSetup
                    ? 'Simpan Admin & Masuk Dashboard'
                    : 'Masuk Dashboard'}
              </span>
            </button>
          </form>
        </section>

        <div className="border border-slate-200 bg-white rounded-lg p-4 text-xs text-slate-600 space-y-1.5">
          <div className="font-semibold text-slate-800">Matriks Peran Dashboard</div>
          <div>
            <strong className="text-slate-900">Admin:</strong> Pengelolaan pengguna, dataset PBF,
            API Key, cache &amp; seluruh data spasial.
          </div>
          <div>
            <strong className="text-slate-900">Editor:</strong> Konsol peta, pencarian spasial, serta
            tambah/edit/sembunyikan POI, kategori &amp; nama jalan.
          </div>
          <div>
            <strong className="text-slate-900">Viewer:</strong> Konsol peta, pencarian spasial,
            ringkasan dataset &amp; statistik/dokumentasi (hanya baca).
          </div>
        </div>
      </div>
    </div>
  );
}
