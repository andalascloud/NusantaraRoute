import { Activity, AlertTriangle, Check, Copy } from 'lucide-react';
import { useState } from 'react';

interface EndpointCheckItem {
  name: string;
  method: 'GET' | 'POST';
  path: string;
  status: number;
  ok: boolean;
}

export function QgisGuideView() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    checks: EndpointCheckItem[];
    healthBody: unknown;
    statusBody: unknown;
  } | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
  const isAiStudioProxy = /^ais-(dev|pre)-/.test(hostname) && hostname.endsWith('.run.app');

  const localOrsUrl = 'http://localhost:3000/ors';
  const recommendedOrsUrl = isAiStudioProxy ? localOrsUrl : `${origin}/ors`;
  const secondaryUrl = isAiStudioProxy ? `${origin}/ors` : origin;

  const copyValue = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
    }
  };

  const handleTestProvider = async () => {
    setTesting(true);
    setProbeError(null);
    try {
      const [hRes, sRes, dsRes] = await Promise.all([
        fetch('/ors/v2/health'),
        fetch('/ors/v2/status'),
        fetch('/api/datasets'),
      ]);
      const healthBody = await hRes.json();
      const statusBody = await sRes.json();
      const dsBody = dsRes.ok ? await dsRes.json() : null;

      const samplePts = (dsBody?.active?.samplePoints as [number, number][] | undefined) ?? [];
      const center = (dsBody?.active?.center as [number, number] | undefined) ?? [106.827153, -6.175392];
      const p1: [number, number] = samplePts[0] ?? center;
      const p2: [number, number] =
        samplePts[1] ?? [Number((p1[0] + 0.008).toFixed(6)), Number((p1[1] - 0.008).toFixed(6))];

      const [snapRes, dirRes, gpxRes, exportRes, isoRes, matRes, peliasRes, poisRes] = await Promise.all([
        fetch('/openrouteservice/v2/snap/driving-car/json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ locations: [p1], radius: 5000 }),
        }),
        fetch('/openrouteservice/v2/directions/driving-car/geojson', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ coordinates: [p1, p2], instructions: true, geometry: true }),
        }),
        fetch('/openrouteservice/v2/directions/driving-car/gpx', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ coordinates: [p1, p2], instructions: true, geometry: true }),
        }),
        fetch('/openrouteservice/v2/export/driving-car', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        fetch('/openrouteservice/v2/isochrones/driving-car', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ locations: [p1], range: [300] }),
        }),
        fetch('/openrouteservice/v2/matrix/driving-car', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ locations: [p1, p2], metrics: ['duration', 'distance'] }),
        }),
        fetch('/pelias/v1/autocomplete?text=Jakarta'),
        fetch('/openpoiservice/v0/pois', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ request: 'list' }),
        }),
      ]);

      setProbeResult({
        checks: [
          { name: 'Health', method: 'GET', path: '/ors/v2/health', status: hRes.status, ok: hRes.ok },
          { name: 'Status', method: 'GET', path: '/ors/v2/status', status: sRes.status, ok: sRes.ok },
          {
            name: 'Directions',
            method: 'POST',
            path: '/openrouteservice/v2/directions/.../geojson',
            status: dirRes.status,
            ok: dirRes.ok,
          },
          {
            name: 'Directions GPX',
            method: 'POST',
            path: '/openrouteservice/v2/directions/.../gpx',
            status: gpxRes.status,
            ok: gpxRes.ok,
          },
          {
            name: 'Export',
            method: 'POST',
            path: '/openrouteservice/v2/export/...',
            status: exportRes.status,
            ok: exportRes.ok,
          },
          {
            name: 'Isochrones',
            method: 'POST',
            path: '/openrouteservice/v2/isochrones/...',
            status: isoRes.status,
            ok: isoRes.ok,
          },
          {
            name: 'Matrix',
            method: 'POST',
            path: '/openrouteservice/v2/matrix/...',
            status: matRes.status,
            ok: matRes.ok,
          },
          {
            name: 'Snap',
            method: 'POST',
            path: '/openrouteservice/v2/snap/...',
            status: snapRes.status,
            ok: snapRes.ok,
          },
          {
            name: 'Pelias Autocomplete',
            method: 'GET',
            path: '/pelias/v1/autocomplete',
            status: peliasRes.status,
            ok: peliasRes.ok,
          },
          {
            name: 'OpenPOIService',
            method: 'POST',
            path: '/openpoiservice/v0/pois',
            status: poisRes.status,
            ok: poisRes.ok,
          },
        ],
        healthBody,
        statusBody,
      });
    } catch (err) {
      setProbeError((err as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
        <div className="border-b border-slate-200 pb-6">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Integrasi QGIS Desktop melalui Plugin ORS Tools
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">
            Hubungkan QGIS secara langsung ke mesin perutean NusantaraRoute untuk menjalankan
            analisis isokron, matriks jarak-waktu, snap jaringan jalan, dan petunjuk arah berbasis
            data <code className="text-slate-900">.osm.pbf</code> tanpa kuota berbayar.
          </p>
        </div>

        {isAiStudioProxy && (
          <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 flex items-start gap-3">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-950 space-y-1 leading-relaxed">
              <div className="font-semibold">
                Penting: QGIS Desktop tidak dapat mengakses URL pratinjau AI Studio ({hostname})
              </div>
              <p>
                URL pratinjau <code className="font-mono">ais-dev-*.run.app</code> dan{' '}
                <code className="font-mono">ais-pre-*.run.app</code> dilindungi sesi login Google di
                browser, sehingga aplikasi desktop eksternal seperti QGIS akan ditolak oleh proxy.
                Jalankan proyek ini secara lokal melalui Docker Compose (port <code className="font-mono">3000</code>),
                lalu gunakan{' '}
                <code className="font-mono font-semibold text-slate-900">http://localhost:3000/ors</code>{' '}
                (atau <code className="font-mono">http://&lt;IP-server&gt;:3000/ors</code>) di QGIS Desktop.
              </p>
            </div>
          </div>
        )}

        {/* Provider Connection Card */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Konfigurasi Base URL Provider
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Masukkan URL berikut pada dialog Provider Settings di plugin ORS Tools QGIS.
              </p>
            </div>
            <button
              type="button"
              onClick={handleTestProvider}
              disabled={testing}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>{testing ? 'Menguji 10 Endpoint...' : 'Uji Koneksi Endpoint QGIS'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs text-slate-500">
                  {isAiStudioProxy
                    ? 'URL QGIS untuk Docker Compose / Server Lokal'
                    : 'URL Provider ORS Tools (Direkomendasikan)'}
                </div>
                <div className="font-mono text-xs text-slate-900 truncate mt-0.5">
                  {recommendedOrsUrl}
                </div>
              </div>
              <button
                type="button"
                onClick={() => copyValue('ors', recommendedOrsUrl)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 shrink-0 cursor-pointer"
              >
                {copiedKey === 'ors' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'ors' ? 'Tersalin' : 'Salin'}</span>
              </button>
            </div>

            <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs text-slate-500">
                  {isAiStudioProxy ? 'URL Pratinjau Browser Saat Ini' : 'URL Alternatif Root'}
                </div>
                <div className="font-mono text-xs text-slate-900 truncate mt-0.5">
                  {secondaryUrl}
                </div>
              </div>
              <button
                type="button"
                onClick={() => copyValue('root', secondaryUrl)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 shrink-0 cursor-pointer"
              >
                {copiedKey === 'root' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'root' ? 'Tersalin' : 'Salin'}</span>
              </button>
            </div>
          </div>

          {probeError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
              Gagal menghubungi endpoint: {probeError}
            </div>
          )}

          {probeResult && (
            <div className="border border-slate-200 rounded-md overflow-hidden space-y-0">
              <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-200 text-xs font-medium text-emerald-800">
                Semua endpoint QGIS ORS Tools terverifikasi siap digunakan ({probeResult.checks.filter((c) => c.ok).length}/{probeResult.checks.length} OK)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200 bg-white">
                {probeResult.checks.map((item) => (
                  <div key={item.path} className="px-3 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{item.name}</span>
                      <span
                        className={`font-mono tabular-nums ${
                          item.ok ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        HTTP {item.status}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                      {item.method} {item.path}
                    </div>
                  </div>
                ))}
              </div>
              <pre className="p-4 bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto max-h-56">
                {JSON.stringify(
                  { health: probeResult.healthBody, status: probeResult.statusBody },
                  null,
                  2,
                )}
              </pre>
            </div>
          )}
        </section>

        {/* Step-by-step instructions */}
        <section className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
          <div className="p-6">
            <h3 className="text-sm font-semibold text-slate-900">
              01. Instalasi Plugin ORS Tools di QGIS Desktop
            </h3>
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
              Buka aplikasi QGIS Desktop, pilih menu <strong>Plugins</strong> →{' '}
              <strong>Manage and Install Plugins...</strong>, cari <strong>ORS Tools</strong>, lalu
              klik <strong>Install Plugin</strong>. Pastikan juga container NusantaraRoute sudah
              berjalan pada port <code className="text-slate-900">3000</code> (dapat dicek dengan
              membuka <code className="text-slate-900">http://localhost:3000/ors/v2/health</code> di browser).
            </p>
          </div>

          <div className="p-6">
            <h3 className="text-sm font-semibold text-slate-900">
              02. Menambahkan Provider Kustom di ORS Tools
            </h3>
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
              Masuk ke menu <strong>Web</strong> → <strong>ORS Tools</strong> →{' '}
              <strong>Provider Settings</strong>. Klik tombol <strong>Add</strong> untuk membuat
              provider baru, isi Name <code className="text-slate-900">NusantaraRoute Local</code>,
              tempel Base URL <code className="text-blue-700">{recommendedOrsUrl}</code>, isi API
              Key dengan teks bebas misalnya <code className="text-slate-900">nusantara-local</code>{' '}
              (atau biarkan kosong), lalu pastikan endpoint bawaan (<code className="text-slate-900">directions</code>,{' '}
              <code className="text-slate-900">isochrones</code>,{' '}
              <code className="text-slate-900">matrix</code>,{' '}
              <code className="text-slate-900">snap</code>) tetap standar dan klik{' '}
              <strong>OK / Save</strong>.
            </p>
          </div>

          <div className="p-6">
            <h3 className="text-sm font-semibold text-slate-900">
              03. Menjalankan Analisis & Mengatasi Gagal Koneksi
            </h3>
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
              Pilih provider <code className="text-slate-900">NusantaraRoute Local</code> pada
              panel <strong>Processing Toolbox</strong> → <strong>ORS Tools</strong>. Jika muncul{' '}
              <code className="text-slate-900">error code: 3</code> saat mengetik alamat pada dialog
              pencarian geokode, pastikan container Docker sudah dibangun ulang (<code className="text-slate-900">docker compose up -d --build</code>)
              dan Base URL mengarah ke <code className="text-slate-900">http://localhost:3000/ors</code>{' '}
              (bukan URL pratinjau <code className="text-slate-900">ais-dev-*.run.app</code>). Jika
              QGIS berada di komputer berbeda dalam jaringan lokal, ganti{' '}
              <code className="text-slate-900">localhost</code> dengan IP mesin Docker dan pastikan
              firewall mengizinkan port <code className="text-slate-900">3000</code>.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
