import { BarChart3, BookOpen, Check, Copy, Play } from 'lucide-react';
import { useState } from 'react';
import type { ConsoleService } from '../types/api';
import { ApiStatsPanel } from './ApiStatsPanel';

interface ApiDocsViewProps {
  onTryService: (service: ConsoleService) => void;
}

type DocsSubTab = 'docs' | 'stats';

interface EndpointDoc {
  id: string;
  title: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  altPath: string;
  requiresApiKey?: boolean;
  serviceTarget?: ConsoleService;
  summary: string;
  params: { name: string; type: string; required: string; desc: string }[];
  requestExample?: unknown;
  responseExample: unknown;
}

const ENDPOINT_DOCS: EndpointDoc[] = [
  {
    id: 'directions',
    title: '01. Petunjuk Arah (Directions)',
    method: 'POST',
    path: '/v2/directions/{profile}/geojson',
    altPath: '/ors/v2/directions/{profile}',
    serviceTarget: 'directions',
    summary:
      'Menghitung rute tercepat, terpendek, atau yang direkomendasikan antar dua atau lebih titik koordinat [lon, lat] lengkap dengan geometri GeoJSON/Polyline dan instruksi belokan.',
    params: [
      { name: 'profile (path)', type: 'string', required: 'Ya', desc: 'driving-car, driving-hgv, cycling-regular, foot-walking' },
      { name: 'coordinates', type: '[lon, lat][]', required: 'Ya', desc: 'Minimal 2 titik koordinat dalam urutan [bujur, lintang]' },
      { name: 'preference', type: 'string', required: 'Opsional', desc: 'fastest (default), shortest, atau recommended' },
      { name: 'language', type: 'string', required: 'Opsional', desc: 'id (Bahasa Indonesia) atau en (English)' },
      { name: 'options.avoid_features', type: 'string[]', required: 'Opsional', desc: 'highways, tollways, ferries' },
    ],
    requestExample: {
      coordinates: [
        [106.827153, -6.175392],
        [106.823052, -6.194957],
      ],
      preference: 'fastest',
      instructions: true,
      language: 'id',
    },
    responseExample: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {
            summary: { distance: 2684.5, duration: 214.2 },
            segments: [
              {
                distance: 2684.5,
                duration: 214.2,
                steps: [
                  { instruction: 'Mulai bergerak melalui Jalan Medan Merdeka Barat', distance: 534.0, duration: 48.0, type: 11 },
                ],
              },
            ],
          },
          geometry: { type: 'LineString', coordinates: [[106.8229, -6.1755], [106.8231, -6.1942]] },
        },
      ],
    },
  },
  {
    id: 'matrix',
    title: '02. Matriks Jarak & Waktu (Matrix)',
    method: 'POST',
    path: '/v2/matrix/{profile}',
    altPath: '/ors/v2/matrix/{profile}',
    serviceTarget: 'matrix',
    summary:
      'Menghitung matriks durasi perjalanan (detik) dan jarak jaringan jalan (meter/km) antar banyak titik asal dan tujuan sekaligus dalam satu permintaan.',
    params: [
      { name: 'locations', type: '[lon, lat][]', required: 'Ya', desc: 'Daftar seluruh titik (2 hingga 100 koordinat)' },
      { name: 'sources', type: 'number[] | "all"', required: 'Opsional', desc: 'Indeks titik asal pada array locations (default: all)' },
      { name: 'destinations', type: 'number[] | "all"', required: 'Opsional', desc: 'Indeks titik tujuan pada array locations (default: all)' },
      { name: 'metrics', type: 'string[]', required: 'Opsional', desc: '["duration", "distance"]' },
      { name: 'units', type: 'string', required: 'Opsional', desc: 'm (default), km, atau mi' },
    ],
    requestExample: {
      locations: [
        [106.827153, -6.175392],
        [106.830594, -6.176656],
        [106.823052, -6.194957],
      ],
      metrics: ['duration', 'distance'],
      units: 'm',
    },
    responseExample: {
      durations: [
        [0, 62.4, 214.2],
        [75.1, 0, 238.9],
        [240.3, 210.5, 0],
      ],
      distances: [
        [0, 685.2, 2684.5],
        [812.0, 0, 2910.4],
        [2850.1, 2640.0, 0],
      ],
    },
  },
  {
    id: 'isochrones',
    title: '03. Analisis Jangkauan (Isochrones)',
    method: 'POST',
    path: '/v2/isochrones/{profile}',
    altPath: '/ors/v2/isochrones/{profile}',
    serviceTarget: 'isochrones',
    summary:
      'Memetakan poligon area jangkauan dari satu atau beberapa titik berdasarkan batas waktu tempuh (detik) atau jarak tempuh (meter) di atas topologi jaringan jalan.',
    params: [
      { name: 'locations', type: '[lon, lat][]', required: 'Ya', desc: '1 hingga 5 titik pusat analisis' },
      { name: 'range', type: 'number[]', required: 'Ya', desc: 'Batas interval dalam detik (time) atau meter (distance), mis. [300, 600]' },
      { name: 'range_type', type: 'string', required: 'Opsional', desc: 'time (default) atau distance' },
      { name: 'location_type', type: 'string', required: 'Opsional', desc: 'start (keluar dari titik) atau destination (menuju titik)' },
      { name: 'attributes', type: 'string[]', required: 'Opsional', desc: 'Tambahkan "total_pop" untuk estimasi populasi terlayani' },
    ],
    requestExample: {
      locations: [[106.823472, -6.202389]],
      range: [300, 600, 900],
      range_type: 'time',
      attributes: ['total_pop'],
    },
    responseExample: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { group_index: 0, value: 900, area: 1945200.4, reachfactor: 0.412, total_pop: 29567 },
          geometry: { type: 'Polygon', coordinates: [[[106.81, -6.20], [106.83, -6.20], [106.81, -6.20]]] },
        },
      ],
    },
  },
  {
    id: 'optimization',
    title: '04. Optimasi Armada & Rute (VRP Optimization)',
    method: 'POST',
    path: '/optimization',
    altPath: '/ors/optimization',
    serviceTarget: 'optimization',
    summary:
      'Menyelesaikan masalah Vehicle Routing Problem (CVRPTW) dengan kendala kapasitas muatan, jendela waktu (time windows), durasi layanan, dan multi-kendaraan.',
    params: [
      { name: 'vehicles', type: 'Vehicle[]', required: 'Ya', desc: 'Armada dengan id, profile, start/end depot, capacity[], dan time_window' },
      { name: 'jobs', type: 'Job[]', required: 'Ya', desc: 'Daftar pengantaran dengan id, location, service (detik), delivery[], dan time_windows' },
      { name: 'options.g', type: 'boolean', required: 'Opsional', desc: 'true untuk menyertakan encoded polyline rute pada output' },
    ],
    requestExample: {
      vehicles: [
        { id: 1, profile: 'driving-car', start: [106.827153, -6.175392], end: [106.827153, -6.175392], capacity: [10], time_window: [0, 7200] },
      ],
      jobs: [
        { id: 101, description: 'Stasiun Gambir', location: [106.830594, -6.176656], service: 180, delivery: [2], time_windows: [[0, 3600]] },
        { id: 102, description: 'RSCM Salemba', location: [106.84688, -6.19724], service: 240, delivery: [3] },
      ],
      options: { g: true },
    },
    responseExample: {
      code: 0,
      summary: { cost: 912, routes: 1, unassigned: 0, duration: 912, distance: 10420, service: 420 },
      routes: [
        { vehicle: 1, cost: 912, steps: [{ type: 'start' }, { type: 'job', id: 101 }, { type: 'job', id: 102 }, { type: 'end' }] },
      ],
    },
  },
  {
    id: 'geocode',
    title: '05. Geokode Maju & Balik (Geocode)',
    method: 'GET',
    path: '/geocode/search?text=Monas',
    altPath: '/geocode/reverse?point.lon=106.827&point.lat=-6.175',
    serviceTarget: 'geocode',
    summary:
      'Mencari lokasi, nama jalan, dan gedung dari indeks OpenStreetMap PBF (forward geocoding) atau mengonversi koordinat menjadi alamat terdekat (reverse geocoding).',
    params: [
      { name: 'text (search)', type: 'string', required: 'Ya (search)', desc: 'Kata kunci nama jalan, stasiun, rumah sakit, atau wilayah' },
      { name: 'point.lon / point.lat', type: 'number', required: 'Ya (reverse)', desc: 'Koordinat target untuk reverse geocoding' },
      { name: 'size', type: 'number', required: 'Opsional', desc: 'Maksimal jumlah hasil (default: 10)' },
    ],
    responseExample: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [106.827153, -6.175392] },
          properties: { name: 'Monumen Nasional (Monas)', layer: 'venue', confidence: 0.92, locality: 'Jakarta Pusat' },
        },
      ],
    },
  },
  {
    id: 'pois',
    title: '06. Pencarian Point of Interest (POIs)',
    method: 'POST',
    path: '/pois',
    altPath: '/ors/pois',
    serviceTarget: 'geocode',
    summary:
      'Mengekstrak titik menarik (rumah sakit, stasiun, sekolah, SPBU, taman, restoran) berdasarkan filter kategori OpenStreetMap maupun data POI kustom dalam batas bounding box atau radius buffer.',
    params: [
      { name: 'request', type: 'string', required: 'Ya', desc: '"pois" (daftar fitur), "stats" (agregasi jumlah), atau "list" (katalog kategori)' },
      { name: 'geometry.geojson', type: 'GeoJSON', required: 'Opsional', desc: 'Point + buffer (meter) atau Polygon area pencarian' },
      { name: 'filters.category_ids', type: 'number[]', required: 'Opsional', desc: 'Filter ID kategori ORS (mis. 206 Rumah Sakit, 584 Stasiun)' },
    ],
    requestExample: {
      request: 'pois',
      geometry: {
        geojson: { type: 'Point', coordinates: [106.827153, -6.175392] },
        buffer: 2500,
      },
      filters: { category_ids: [584, 206] },
      limit: 20,
    },
    responseExample: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [106.830594, -6.176656] },
          properties: { osm_id: 100201, distance: 405, osm_tags: { name: 'Stasiun Gambir', railway: 'station' } },
        },
      ],
    },
  },
  {
    id: 'spatial-pois',
    title: '07. CRUD POI & Override OSM via API',
    method: 'POST',
    path: '/api/v1/pois',
    altPath: 'GET · PATCH /api/v1/pois/{id} · POST .../hide · POST .../restore · DELETE · /batch',
    requiresApiKey: true,
    summary:
      'Menambah POI kustom baru, menimpa (override) POI bawaan OSM, memperbarui sebagian atribut (PATCH), menyembunyikan (POST /api/v1/pois/{id}/hide), memulihkan (POST .../restore), atau menghapus permanen (DELETE). Data disimpan di tabel terpisah dan bertahan saat PBF diperbarui.',
    params: [
      { name: 'X-API-Key (header)', type: 'string', required: 'Ya', desc: 'API Key dari tab Kelola Data -> API Key & Statistik, atau Bearer token admin' },
      { name: 'recordKind', type: 'string', required: 'Opsional', desc: '"custom" (default) atau "override" (menimpa/menyembunyikan POI OSM)' },
      { name: 'targetOsmType / targetOsmId', type: 'string / number', required: 'Jika override', desc: 'Misal "node" dan 100201 untuk target POI OSM' },
      { name: 'name, lon, lat, categoryId', type: 'string / number', required: 'Ya (POST/PUT)', desc: 'Nama POI, koordinat bujur/lintang, dan ID kategori POI aktif' },
      { name: 'POST /api/v1/pois/{id}/hide', type: 'endpoint', required: 'Opsional', desc: 'Menyembunyikan POI kustom atau target OSM (mis. id = osm:node:100201)' },
    ],
    requestExample: {
      recordKind: 'custom',
      name: 'Gudang Logistik Tanah Abang',
      lon: 106.8142,
      lat: -6.1859,
      street: 'Jalan KH Mas Mansyur',
      district: 'Tanah Abang',
      city: 'Jakarta Pusat',
      categoryId: 570,
    },
    responseExample: {
      poi: {
        id: 'custom:poi:a1b2c3d4e5f6',
        recordKind: 'custom',
        name: 'Gudang Logistik Tanah Abang',
        lon: 106.8142,
        lat: -6.1859,
        categoryId: 570,
        isDeleted: false,
      },
    },
  },
  {
    id: 'spatial-categories',
    title: '08. CRUD Kategori POI via API',
    method: 'POST',
    path: '/api/v1/poi-categories',
    altPath: 'GET · PUT/PATCH /api/v1/poi-categories/{id} · POST .../hide · POST .../restore · DELETE',
    requiresApiKey: true,
    summary:
      'Mengelola katalog kategori POI kustom maupun mengubah/menyembunyikan label kategori bawaan OSM melalui API. Kategori baru langsung muncul di filter Konsol Peta dan /v2/pois.',
    params: [
      { name: 'X-API-Key (header)', type: 'string', required: 'Ya', desc: 'API Key dengan izin spatial:write (atau spatial:read untuk GET)' },
      { name: 'categoryId', type: 'number', required: 'Opsional', desc: 'ID numerik kategori (otomatis >= 1000 jika dikosongkan)' },
      { name: 'name', type: 'string', required: 'Ya (POST)', desc: 'Nama tampilan kategori (maks 80 karakter)' },
      { name: 'groupName / groupId', type: 'string / number', required: 'Opsional', desc: 'Nama grup kategori, misal "logistics" atau "custom"' },
    ],
    requestExample: {
      categoryId: 1050,
      name: 'Depo Logistik',
      groupName: 'logistics',
    },
    responseExample: {
      category: {
        categoryId: 1050,
        groupId: 1050,
        groupName: 'logistics',
        name: 'Depo Logistik',
        isBuiltIn: false,
        isOverridden: false,
        isDeleted: false,
      },
    },
  },
  {
    id: 'spatial-streets',
    title: '09. CRUD Nama Jalan & Override OSM via API',
    method: 'POST',
    path: '/api/v1/streets',
    altPath: 'GET · PATCH /api/v1/streets/{id} · POST .../hide · POST .../restore · DELETE · /batch',
    requiresApiKey: true,
    summary:
      'Menambah entri geocode jalan baru atau menimpa/menyembunyikan nama ruas jalan OSM yang tampil pada instruksi belok rute (Directions) dan pencarian alamat (Geocode).',
    params: [
      { name: 'X-API-Key (header)', type: 'string', required: 'Ya', desc: 'API Key atau Bearer token admin' },
      { name: 'recordKind', type: 'string', required: 'Opsional', desc: '"custom" (entri geocode baru) atau "override" (mengubah nama jalan OSM)' },
      { name: 'targetOsmWayId / targetOriginalName', type: 'number / string', required: 'Jika override', desc: 'ID way OSM atau nama asli jalan untuk pencocokan lintas pembaruan PBF' },
      { name: 'name, lon, lat, highway', type: 'string / number', required: 'Ya (POST)', desc: 'Nama jalan baru, koordinat pusat ruas, dan kelas jalan OSM' },
    ],
    requestExample: {
      recordKind: 'override',
      targetOriginalName: 'Jalan Kebon Sirih',
      name: 'Jalan Kebon Sirih Raya (Koridor Utama)',
      lon: 106.8295,
      lat: -6.1831,
      matchRadiusM: 1800,
      highway: 'secondary',
    },
    responseExample: {
      street: {
        id: 'override:street:91bc42f01a',
        recordKind: 'override',
        targetOriginalName: 'Jalan Kebon Sirih',
        name: 'Jalan Kebon Sirih Raya (Koridor Utama)',
        isDeleted: false,
      },
    },
  },
  {
    id: 'api-stats',
    title: '10. Statistik Request API (Terbuka & Admin)',
    method: 'GET',
    path: '/api/stats/summary?days=7',
    altPath: 'GET /api/stats/requests (Admin/API Key) · POST /api/stats/reset (Admin)',
    summary:
      'Mengambil statistik persisten jumlah request per endpoint, distribusi status HTTP (2xx/4xx/5xx), latensi rata-rata, dan deret waktu harian dalam format JSON.',
    params: [
      { name: 'days (query)', type: 'string', required: 'Opsional', desc: '7 (default), 30, 1, atau all' },
      { name: '/api/stats/summary', type: 'GET (Publik)', required: '-', desc: 'Ringkasan agregat terbuka tanpa data rahasia/token' },
      { name: '/api/stats/requests', type: 'GET (Auth)', required: 'Token/API Key', desc: 'Rincian tambahan distribusi autentikasi & penggunaan tiap API Key' },
    ],
    responseExample: {
      storageBackend: 'postgres',
      daysFilter: 7,
      totals: {
        totalRequests: 1420,
        success2xx: 1398,
        clientError4xx: 19,
        serverError5xx: 3,
        successRatePercent: 98.5,
        avgDurationMs: 14.6,
      },
    },
  },
  {
    id: 'vector-tiles',
    title: '11. Vector Tile Server Mandiri (MVT & MapLibre Style)',
    method: 'GET',
    path: '/tiles/{z}/{x}/{y}.pbf',
    altPath: 'GET /tiles/style.json?theme=light|dark',
    summary:
      'Merender peta vektor Mapbox Vector Tile (.pbf) langsung dari tabel PostGIS (ST_TileEnvelope + ST_AsMVT) atau fallback indeks CSR lokal tanpa layanan tile eksternal, lengkap dengan caching Redis dan header X-Cache.',
    params: [
      { name: 'z / x / y (path)', type: 'number', required: 'Ya', desc: 'Koordinat slippy map tile Web Mercator (zoom 0..19)' },
      { name: 'theme (style.json)', type: 'string', required: 'Opsional', desc: '"light" (default) atau "dark" untuk style MapLibre GL mandiri' },
      { name: 'Layer MVT', type: 'layers', required: '-', desc: 'roads (jalan/tol/feri), pois (POI OSM+kustom), streets (jalan kustom)' },
    ],
    responseExample: {
      version: 8,
      name: 'NusantaraRoute Self-Hosted Vector Map (light)',
      sources: {
        nusantara: {
          type: 'vector',
          tiles: ['http://localhost:3000/tiles/{z}/{x}/{y}.pbf'],
          minzoom: 0,
          maxzoom: 16,
        },
      },
    },
  },
  {
    id: 'spatial-search',
    title: '12. Pencarian Spasial Terpadu (POI & Nama Jalan)',
    method: 'GET',
    path: '/api/spatial/search?q=Sudirman&type=all',
    altPath: 'Authorization: Bearer <token>',
    summary:
      'Endpoint pencarian spasial untuk peta vektor MapLibre GL yang menggabungkan POI OSM, POI kustom, alamat, dan ruas jalan dalam satu respons cepat ber-cache Redis.',
    params: [
      { name: 'q (query)', type: 'string', required: 'Ya', desc: 'Kata kunci nama POI, jalan, stasiun, atau wilayah' },
      { name: 'type (query)', type: 'string', required: 'Opsional', desc: 'all (default), poi, street, atau osm' },
      { name: 'limit (query)', type: 'number', required: 'Opsional', desc: 'Maksimum hasil (1..40, default 20)' },
    ],
    responseExample: {
      query: 'Sudirman',
      type: 'all',
      total: 2,
      items: [
        {
          id: 'osm:way:12031',
          kind: 'street',
          name: 'Jalan Jenderal Sudirman',
          lon: 106.8229,
          lat: -6.2088,
          category: 'Jalan (primary)',
          source: 'osm',
        },
      ],
    },
  },
  {
    id: 'rbac-users',
    title: '13. Manajemen Pengguna Berbasis Peran (RBAC)',
    method: 'POST',
    path: '/api/admin/users',
    altPath: 'GET · PATCH /api/admin/users/{id} · DELETE /api/admin/users/{id}',
    summary:
      'Mengelola akun dashboard dengan peran Admin, Editor, dan Viewer. Semua endpoint dashboard wajib login menggunakan Bearer token dari /api/auth/login.',
    params: [
      { name: 'username', type: 'string', required: 'Ya', desc: '3–40 karakter huruf kecil, angka, titik, atau garis bawah' },
      { name: 'role', type: 'string', required: 'Ya', desc: '"admin", "editor", atau "viewer"' },
      { name: 'password', type: 'string', required: 'Ya', desc: 'Minimal 8 karakter (disimpan dengan scrypt hash + salt)' },
    ],
    requestExample: {
      username: 'editor_jakarta',
      displayName: 'Editor Pemetaan DKI',
      role: 'editor',
      password: 'PasswordKuat123!',
    },
    responseExample: {
      user: {
        id: 'usr_a1b2c3d4',
        username: 'editor_jakarta',
        displayName: 'Editor Pemetaan DKI',
        role: 'editor',
        isActive: true,
      },
    },
  },
];

export function ApiDocsView({ onTryService }: ApiDocsViewProps) {
  const [subTab, setSubTab] = useState<DocsSubTab>('docs');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const buildCurl = (doc: EndpointDoc): string => {
    const cleanPath = doc.path.replace('{profile}', 'driving-car');
    const apiKeyHeader = doc.requiresApiKey ? ' \\\n  -H "X-API-Key: nrk_your_api_key_here"' : '';
    if (doc.method === 'GET') {
      return `curl -X GET "${origin}${cleanPath}"${apiKeyHeader} \\\n  -H "Accept: application/json, application/geo+json"`;
    }
    return `curl -X ${doc.method} "${origin}${cleanPath}"${apiKeyHeader} \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(doc.requestExample ?? {}, null, 2)}'`;
  };

  const handleCopyCurl = async (doc: EndpointDoc) => {
    const cmd = buildCurl(doc);
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedId(doc.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
        <div className="border-b border-slate-200 pb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Dokumentasi Web API &amp; Statistik Request
            </h1>
            <p className="mt-1.5 text-sm text-slate-600 max-w-3xl">
              Mencakup endpoint OpenRouteService v2, REST API manajemen data spasial{' '}
              <code className="text-slate-900 font-medium">/api/v1/...</code>, serta pemantauan
              statistik lalu lintas API secara persisten. Base URL aktif:{' '}
              <code className="text-blue-700 font-medium">{origin}</code>
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-md self-start shrink-0">
            <button
              type="button"
              onClick={() => setSubTab('docs')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                subTab === 'docs'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Dokumentasi Endpoint</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('stats')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                subTab === 'stats'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Statistik Request API</span>
            </button>
          </div>
        </div>

        {subTab === 'stats' ? (
          <ApiStatsPanel mode="public" />
        ) : (
          <>
            {/* Quick index */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
              <span className="font-medium text-slate-500">Daftar Layanan:</span>
              {ENDPOINT_DOCS.map((doc) => (
                <a
                  key={doc.id}
                  href={`#doc-${doc.id}`}
                  className="text-slate-700 hover:text-blue-600 font-medium hover:underline whitespace-nowrap"
                >
                  {doc.title}
                </a>
              ))}
            </div>

            {/* Endpoint cards */}
            <div className="space-y-6">
              {ENDPOINT_DOCS.map((doc) => {
                const curlText = buildCurl(doc);

                return (
                  <article
                    key={doc.id}
                    id={`doc-${doc.id}`}
                    className="bg-white border border-slate-200 rounded-lg overflow-hidden"
                  >
                    <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <h2 className="text-lg font-semibold text-slate-900">{doc.title}</h2>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs font-mono text-slate-600">
                          <span className="font-semibold text-blue-700">{doc.method}</span>
                          <span className="text-slate-900">{doc.path}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="truncate">{doc.altPath}</span>
                          {doc.requiresApiKey && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="text-amber-700 font-sans font-medium">
                                Perlu X-API-Key / Token Admin
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      {doc.serviceTarget && (
                        <button
                          type="button"
                          onClick={() => onTryService(doc.serviceTarget!)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>Uji di Konsol Peta</span>
                        </button>
                      )}
                    </div>

                    <div className="p-6 space-y-6">
                      <p className="text-sm text-slate-700 leading-relaxed">{doc.summary}</p>

                      {/* Parameter table */}
                      <div className="overflow-x-auto border border-slate-200 rounded-md">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                              <th className="py-2.5 px-4">Parameter</th>
                              <th className="py-2.5 px-4">Tipe</th>
                              <th className="py-2.5 px-4">Wajib</th>
                              <th className="py-2.5 px-4">Keterangan</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {doc.params.map((p) => (
                              <tr key={p.name}>
                                <td className="py-2.5 px-4 font-mono text-slate-900 font-medium whitespace-nowrap">
                                  {p.name}
                                </td>
                                <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                                  {p.type}
                                </td>
                                <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                                  {p.required}
                                </td>
                                <td className="py-2.5 px-4 text-slate-600">{p.desc}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* cURL & Response */}
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                        <div className="border border-slate-200 rounded-md overflow-hidden">
                          <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                            <span className="text-xs font-medium text-slate-700">Contoh Permintaan (cURL)</span>
                            <button
                              type="button"
                              onClick={() => handleCopyCurl(doc)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                            >
                              {copiedId === doc.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>{copiedId === doc.id ? 'Tersalin' : 'Salin'}</span>
                            </button>
                          </div>
                          <pre className="p-4 bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
                            {curlText}
                          </pre>
                        </div>

                        <div className="border border-slate-200 rounded-md overflow-hidden">
                          <div className="px-4 py-2 bg-slate-50 border-b border-slate-200">
                            <span className="text-xs font-medium text-slate-700">Contoh Struktur Respons</span>
                          </div>
                          <pre className="p-4 bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
                            {JSON.stringify(doc.responseExample, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
