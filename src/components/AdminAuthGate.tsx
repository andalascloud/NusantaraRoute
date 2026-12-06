import { Eye, EyeOff, Lock } from 'lucide-react';
import { useState } from 'react';
import type { AdminAuthStatus } from '../types/api';

interface AdminAuthGateProps {
  authStatus: AdminAuthStatus | null;
  description: string;
  onAuthenticated: (token: string, setupMode: boolean) => Promise<void>;
}

export function AdminAuthGate({
  authStatus,
  description,
  onAuthenticated,
}: AdminAuthGateProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const needsSetup = Boolean(authStatus && !authStatus.configured);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (needsSetup) {
      if (password.length < 8) {
        setErrorMsg('Kata sandi admin wajib minimal 8 karakter.');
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
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Autentikasi admin gagal.');
      }
      setPassword('');
      setConfirmPassword('');
      await onAuthenticated(json.token, needsSetup);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-6 max-w-xl">
      <div className="flex items-start gap-3">
        <Lock className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            {needsSetup
              ? 'Pengaturan Kata Sandi Admin Pertama Kali'
              : 'Masuk Admin untuk Pengelolaan'}
          </h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            {needsSetup
              ? 'Belum ada kata sandi admin yang ditetapkan. Buat kata sandi admin baru (minimal 8 karakter) untuk melindungi pengelolaan dataset dan data spasial kustom.'
              : authStatus?.mode === 'env'
                ? 'Autentikasi menggunakan variabel environment ADMIN_PASSCODE pada server/Docker. Masukkan nilai ADMIN_PASSCODE untuk membuka akses.'
                : description}
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="mt-4 px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5">
            Kata Sandi Admin
          </label>
          <div className="relative">
            <input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={needsSetup ? 8 : 1}
              placeholder={needsSetup ? 'Minimal 8 karakter' : 'Masukkan kata sandi admin'}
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
              Konfirmasi Kata Sandi Admin
            </label>
            <input
              type={showPassword ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              minLength={8}
              placeholder="Ulangi kata sandi admin"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          <Lock className="w-4 h-4" />
          <span>
            {busy
              ? 'Memverifikasi...'
              : needsSetup
                ? 'Simpan Sandi & Masuk Admin'
                : 'Masuk Admin'}
          </span>
        </button>
      </form>
    </section>
  );
}
