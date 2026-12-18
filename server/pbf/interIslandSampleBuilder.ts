import fs from 'node:fs';
import path from 'node:path';
import { osmBlockToPbfBlobBytes } from '@osmix/pbf';
import type { OsmPbfBlock, OsmPbfHeaderBlock, OsmPbfWay } from '@osmix/pbf';

interface CorridorDef {
  name: string;
  highway?: string;
  route?: string;
  maxspeed?: string;
  toll?: string;
  coords: [number, number][];
}

interface PlaceDef {
  name: string;
  lon: number;
  lat: number;
  tags: Record<string, string>;
}

/**
 * Builds a rich multi-island OpenStreetMap binary (.osm.pbf) dataset spanning:
 * Sumatera (Bandar Lampung - Bakauheni) <-> Selat Sunda Ferry <-> Jawa (Merak - Jakarta - Bandung - Cirebon - Semarang - Yogyakarta - Solo - Surabaya - Malang - Ketapang)
 * <-> Selat Bali Ferry <-> Bali (Gilimanuk - Denpasar - Padangbai) <-> Selat Lombok Ferry <-> Lombok (Lembar - Mataram).
 * Includes detailed urban street grids in each major city so vector tiles render an authentic OSM road hierarchy at both regional and city zoom levels.
 */
export async function ensureBuiltInInterIslandPbf(targetPath: string): Promise<void> {
  if (fs.existsSync(targetPath)) {
    const buf = await fs.promises.readFile(targetPath);
    if (buf.includes('NusantaraRoute-InterIsland-PBF-v4')) return;
  }

  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  const P = {
    // Sumatera (Lampung)
    bandarLampungW: [105.236, -5.421] as [number, number],
    bandarLampungN: [105.268, -5.392] as [number, number],
    lampungResidential: [105.2582, -5.4241] as [number, number],
    bandarLampungCenter: [105.26667, -5.42944] as [number, number],
    bandarLampungS: [105.268, -5.438] as [number, number],
    bandarLampungE: [105.298, -5.426] as [number, number],
    sidomulyo: [105.535, -5.585] as [number, number],
    kaliandaBend: [105.585, -5.665] as [number, number],
    kalianda: [105.5925, -5.7365] as [number, number],
    kaliandaS: [105.678, -5.792] as [number, number],
    bakauheniGate: [105.745, -5.862] as [number, number],
    bakauheniPier: [105.750, -5.866] as [number, number],

    // Banten
    merakPier: [105.996, -5.931] as [number, number],
    merakGate: [105.998, -5.932] as [number, number],
    anyerBendN: [105.995, -5.978] as [number, number],
    anyerBendS: [105.958, -6.038] as [number, number],
    anyer: [105.935, -6.068] as [number, number],
    cilegon: [106.0532, -6.0175] as [number, number],
    cilegonS: [106.048, -6.045] as [number, number],
    serang: [106.1502, -6.1103] as [number, number],
    serangS: [106.152, -6.135] as [number, number],
    serangE: [106.182, -6.112] as [number, number],
    tangerang: [106.6319, -6.1783] as [number, number],
    tangerangS: [106.638, -6.225] as [number, number],
    bsd: [106.678, -6.288] as [number, number],

    // Jakarta (Full interconnected central grid)
    jakartaHarmoni: [106.8203, -6.1669] as [number, number],
    jakartaJuanda: [106.8304, -6.1669] as [number, number],
    jakartaSenen: [106.8445, -6.1745] as [number, number],
    jakartaTomang: [106.7921, -6.1795] as [number, number],
    jakartaCideng: [106.8115, -6.1755] as [number, number],
    jakartaMonasNW: [106.8229, -6.1714] as [number, number],
    jakartaMonas: [106.827153, -6.175392] as [number, number],
    jakartaGambir: [106.8304, -6.1755] as [number, number],
    jakartaThamrin: [106.8231, -6.1875] as [number, number],
    jakartaBundaranHI: [106.8231, -6.1950] as [number, number],
    jakartaResidential: [106.82955, -6.19639] as [number, number],
    jakartaTanahAbang: [106.8148, -6.1862] as [number, number],
    jakartaSudirman: [106.8224, -6.2098] as [number, number],
    jakartaSemanggi: [106.8135, -6.2212] as [number, number],
    jakartaKuningan: [106.8312, -6.2185] as [number, number],
    jakartaCawang: [106.8724, -6.2468] as [number, number],
    jakartaTanjungPriok: [106.881, -6.112] as [number, number],
    jakartaBogor: [106.806, -6.597] as [number, number],

    // Jawa Barat (Cikampek - Bandung - Cirebon)
    karawang: [107.302, -6.306] as [number, number],
    cikampek: [107.4562, -6.4165] as [number, number],
    purwakarta: [107.442, -6.556] as [number, number],
    bandungW: [107.542, -6.885] as [number, number],
    bandungN: [107.612, -6.888] as [number, number],
    bandungCenter: [107.6191, -6.9175] as [number, number],
    bandungS: [107.618, -6.948] as [number, number],
    bandungE: [107.675, -6.922] as [number, number],
    sumedang: [107.921, -6.858] as [number, number],
    subang: [107.762, -6.568] as [number, number],
    indramayu: [108.322, -6.332] as [number, number],
    jatibarang: [108.308, -6.475] as [number, number],
    cirebon: [108.5523, -6.7320] as [number, number],
    cirebonN: [108.545, -6.706] as [number, number],
    cirebonS: [108.556, -6.762] as [number, number],
    palimananTol: [108.565, -6.775] as [number, number],
    brebesTol: [108.842, -6.882] as [number, number],

    // Jawa Tengah & DIY (Tegal - Semarang - Solo - Yogyakarta)
    tegal: [109.1256, -6.8797] as [number, number],
    pekalongan: [109.675, -6.889] as [number, number],
    purwokerto: [109.234, -7.424] as [number, number],
    kebumen: [109.654, -7.668] as [number, number],
    magelang: [110.217, -7.479] as [number, number],
    semarangW: [110.375, -6.988] as [number, number],
    semarang: [110.4203, -6.9932] as [number, number],
    semarangN: [110.425, -6.956] as [number, number],
    semarangE: [110.468, -6.996] as [number, number],
    semarangS: [110.415, -7.042] as [number, number],
    kudus: [110.841, -6.805] as [number, number],
    pati: [111.038, -6.755] as [number, number],
    rembang: [111.345, -6.718] as [number, number],
    lasem: [111.552, -6.745] as [number, number],
    tuban: [112.064, -6.897] as [number, number],
    lamongan: [112.415, -7.118] as [number, number],
    salatiga: [110.502, -7.331] as [number, number],
    yogyaN: [110.369, -7.752] as [number, number],
    yogyaW: [110.332, -7.795] as [number, number],
    yogyaCenter: [110.3695, -7.7956] as [number, number],
    yogyaE: [110.412, -7.792] as [number, number],
    yogyaS: [110.368, -7.834] as [number, number],
    soloW: [110.785, -7.568] as [number, number],
    solo: [110.8282, -7.5755] as [number, number],
    soloN: [110.826, -7.535] as [number, number],
    soloE: [110.865, -7.572] as [number, number],

    // Jawa Timur (Madiun - Surabaya - Malang - Ketapang)
    ngawi: [111.446, -7.403] as [number, number],
    madiun: [111.5239, -7.6298] as [number, number],
    kediri: [112.011, -7.816] as [number, number],
    mojokerto: [112.433, -7.472] as [number, number],
    gresik: [112.632, -7.162] as [number, number],
    cerme: [112.592, -7.195] as [number, number],
    benowo: [112.615, -7.235] as [number, number],
    tandes: [112.695, -7.262] as [number, number],
    surabayaN: [112.735, -7.218] as [number, number],
    surabayaResidential: [112.7412, -7.2654] as [number, number],
    surabaya: [112.7521, -7.2575] as [number, number],
    surabayaE: [112.780, -7.262] as [number, number],
    surabayaS: [112.735, -7.322] as [number, number],
    sidoarjo: [112.718, -7.448] as [number, number],
    porong: [112.712, -7.552] as [number, number],
    bangil: [112.785, -7.602] as [number, number],
    malangN: [112.632, -7.915] as [number, number],
    malang: [112.6304, -7.9666] as [number, number],
    malangE: [112.668, -7.968] as [number, number],
    pasuruan: [112.9075, -7.6453] as [number, number],
    tongas: [113.098, -7.738] as [number, number],
    probolinggo: [113.2159, -7.7543] as [number, number],
    kraksaan: [113.295, -7.805] as [number, number],
    paiton: [113.450, -7.780] as [number, number],
    besuki: [113.750, -7.750] as [number, number],
    jember: [113.699, -8.172] as [number, number],
    banyuwangiCity: [114.369, -8.219] as [number, number],
    situbondo: [114.005, -7.715] as [number, number],
    ketapangGate: [114.3982, -8.1415] as [number, number],
    ketapangPier: [114.4032, -8.1418] as [number, number],

    // Bali (aligned strictly on 1:10m coastline)
    gilimanukPier: [114.459, -8.163] as [number, number],
    gilimanukGate: [114.466, -8.165] as [number, number],
    cekik: [114.478, -8.188] as [number, number],
    pemuteran: [114.668, -8.182] as [number, number],
    seririt: [114.918, -8.198] as [number, number],
    lovina: [114.985, -8.195] as [number, number],
    bulelengW: [115.035, -8.185] as [number, number],
    singaraja: [115.088, -8.132] as [number, number],
    negara: [114.6186, -8.3568] as [number, number],
    mendoyo: [114.740, -8.382] as [number, number],
    pekutatan: [114.845, -8.405] as [number, number],
    tabanan: [115.1252, -8.5413] as [number, number],
    ubud: [115.262, -8.506] as [number, number],
    denpasarW: [115.178, -8.665] as [number, number],
    denpasar: [115.2126, -8.6705] as [number, number],
    denpasarResidential: [115.2215, -8.6632] as [number, number],
    denpasarS: [115.214, -8.705] as [number, number],
    kuta: [115.184, -8.712] as [number, number],
    sanur: [115.252, -8.688] as [number, number],
    gianyarCoast: [115.325, -8.612] as [number, number],
    klungkungCoast: [115.415, -8.562] as [number, number],
    padangbaiGate: [115.502, -8.532] as [number, number],
    padangbaiPier: [115.506, -8.533] as [number, number],

    // Lombok (NTB)
    lembarPier: [116.088, -8.720] as [number, number],
    lembarGate: [116.095, -8.718] as [number, number],
    gerung: [116.122, -8.681] as [number, number],
    mataramW: [116.085, -8.583] as [number, number],
    mataram: [116.1165, -8.5833] as [number, number],
    mataramResidential: [116.1228, -8.5892] as [number, number],
    mataramN: [116.115, -8.555] as [number, number],
    mataramE: [116.152, -8.588] as [number, number],
    praya: [116.272, -8.705] as [number, number],
    meninting: [116.078, -8.545] as [number, number],
    senggigi: [116.058, -8.498] as [number, number],
  };

  const corridors: CorridorDef[] = [
    // === SUMATERA (BANDAR LAMPUNG GRID + TRANS SUMATERA) ===
    { name: 'Jalan Raden Intan Bandar Lampung', highway: 'residential', maxspeed: '30', coords: [P.lampungResidential, P.bandarLampungCenter] },
    { name: 'Jalan Teuku Umar Bandar Lampung', highway: 'primary', maxspeed: '45', coords: [P.bandarLampungN, P.lampungResidential, P.bandarLampungS] },
    { name: 'Jalan Kartini Bandar Lampung', highway: 'secondary', maxspeed: '40', coords: [P.bandarLampungW, P.lampungResidential, P.bandarLampungCenter, P.bandarLampungE] },
    { name: 'Jalan Jenderal Sudirman Bandar Lampung', highway: 'primary', maxspeed: '45', coords: [P.bandarLampungCenter, P.bandarLampungE, P.bandarLampungS] },
    { name: 'Jalan Zaenal Abidin Pagar Alam', highway: 'secondary', maxspeed: '40', coords: [P.bandarLampungW, P.bandarLampungN, P.bandarLampungE] },
    { name: 'Jalan Lintas Sumatera (Lampung–Bakauheni)', highway: 'trunk', maxspeed: '70', coords: [P.bandarLampungCenter, P.sidomulyo, P.kaliandaBend, P.kalianda, P.kaliandaS, P.bakauheniGate] },
    { name: 'Jalan Tol Bakauheni–Terbanggi Besar', highway: 'motorway', maxspeed: '90', toll: 'yes', coords: [P.bandarLampungN, P.bandarLampungE, P.sidomulyo, P.kaliandaBend, P.kalianda, P.kaliandaS, P.bakauheniGate] },
    { name: 'Jalan Akses Pelabuhan Bakauheni', highway: 'primary', maxspeed: '40', coords: [P.bakauheniGate, P.bakauheniPier] },

    // === FERI SELAT SUNDA ===
    { name: 'Penyeberangan Feri Selat Sunda (Bakauheni–Merak)', route: 'ferry', maxspeed: '26', coords: [P.bakauheniPier, [105.873, -5.902], P.merakPier] },

    // === BANTEN ===
    { name: 'Jalan Akses Pelabuhan Merak', highway: 'primary', maxspeed: '40', coords: [P.merakPier, P.merakGate] },
    { name: 'Jalan Lingkar Cilegon–Anyer', highway: 'secondary', maxspeed: '45', coords: [P.merakGate, P.anyerBendN, P.anyerBendS, P.anyer, P.cilegonS, P.cilegon] },
    { name: 'Jalan Sultan Ageng Tirtayasa Cilegon', highway: 'residential', maxspeed: '35', coords: [P.cilegon, P.cilegonS] },
    { name: 'Jalan Jenderal Ahmad Yani Serang', highway: 'secondary', maxspeed: '40', coords: [P.serang, P.serangS, P.serangE, P.serang] },
    { name: 'Jalan Tol Tangerang–Merak', highway: 'motorway', maxspeed: '90', toll: 'yes', coords: [P.merakGate, P.cilegon, P.serang, P.tangerang, P.jakartaTomang] },
    { name: 'Jalan Arteri Pantura Banten–Jakarta', highway: 'primary', maxspeed: '55', coords: [P.merakGate, P.cilegon, P.serang, P.serangE, P.tangerang, P.jakartaTomang] },
    { name: 'Jalan Raya Serpong – BSD', highway: 'secondary', maxspeed: '45', coords: [P.tangerang, P.tangerangS, P.bsd, P.jakartaSemanggi] },

    // === JAKARTA STREET GRID ===
    { name: 'Jalan Hayam Wuruk – Harmoni', highway: 'primary', maxspeed: '45', coords: [P.jakartaHarmoni, P.jakartaJuanda, P.jakartaSenen] },
    { name: 'Jalan K.H. Hasyim Ashari – Cideng', highway: 'secondary', maxspeed: '40', coords: [P.jakartaTomang, P.jakartaCideng, P.jakartaHarmoni] },
    { name: 'Jalan Medan Merdeka Barat', highway: 'primary', maxspeed: '45', coords: [P.jakartaHarmoni, P.jakartaMonasNW, P.jakartaThamrin] },
    { name: 'Jalan Medan Merdeka Utara – Timur', highway: 'secondary', maxspeed: '40', coords: [P.jakartaMonasNW, P.jakartaJuanda, P.jakartaGambir, P.jakartaSenen] },
    { name: 'Jalan Letjen S. Parman – Medan Merdeka', highway: 'primary', maxspeed: '50', coords: [P.jakartaTomang, P.jakartaMonas] },
    { name: 'Jalan Kebon Sirih – Gambir', highway: 'residential', maxspeed: '30', coords: [P.jakartaMonasNW, P.jakartaMonas, P.jakartaGambir] },
    { name: 'Jalan M.H. Thamrin – Bundaran HI', highway: 'primary', maxspeed: '50', coords: [P.jakartaMonas, P.jakartaThamrin, P.jakartaBundaranHI] },
    { name: 'Jalan Kebon Kacang – Tanah Abang', highway: 'secondary', maxspeed: '35', coords: [P.jakartaCideng, P.jakartaTanahAbang, P.jakartaBundaranHI] },
    { name: 'Jalan K.H. Mas Mansyur', highway: 'secondary', maxspeed: '40', coords: [P.jakartaTanahAbang, P.jakartaSudirman, P.jakartaSemanggi] },
    { name: 'Jalan Jenderal Sudirman', highway: 'trunk', maxspeed: '60', coords: [P.jakartaBundaranHI, P.jakartaSudirman, P.jakartaSemanggi] },
    { name: 'Jalan H.O.S. Cokroaminoto Menteng', highway: 'residential', maxspeed: '30', coords: [P.jakartaMonas, P.jakartaResidential, P.jakartaCawang] },
    { name: 'Jalan Diponegoro – Menteng', highway: 'secondary', maxspeed: '40', coords: [P.jakartaBundaranHI, P.jakartaResidential, P.jakartaSenen] },
    { name: 'Jalan H.R. Rasuna Said Kuningan', highway: 'primary', maxspeed: '50', coords: [P.jakartaResidential, P.jakartaKuningan, P.jakartaCawang] },
    { name: 'Jalan Jenderal Gatot Subroto', highway: 'trunk', maxspeed: '60', coords: [P.jakartaSemanggi, P.jakartaKuningan, P.jakartaCawang] },
    { name: 'Jalan Yos Sudarso – Tanjung Priok', highway: 'trunk', maxspeed: '65', coords: [P.jakartaSenen, P.jakartaTanjungPriok, P.jakartaCawang] },
    { name: 'Jalan Tol Dalam Kota Jakarta', highway: 'motorway', maxspeed: '85', toll: 'yes', coords: [P.jakartaTomang, P.jakartaSemanggi, P.jakartaCawang] },
    { name: 'Jalan Tol Jagorawi (Jakarta–Bogor)', highway: 'motorway', maxspeed: '90', toll: 'yes', coords: [P.jakartaCawang, P.jakartaBogor, P.bandungW] },
    { name: 'Jalan Raya Puncak – Bogor', highway: 'secondary', maxspeed: '45', coords: [P.bsd, P.jakartaBogor, P.purwakarta] },

    // === JAWA BARAT (BANDUNG & CIREBON) ===
    { name: 'Jalan Tol Cipularang (Cikampek–Bandung)', highway: 'motorway', maxspeed: '90', toll: 'yes', coords: [P.cikampek, P.purwakarta, P.bandungW, P.bandungS] },
    { name: 'Jalan Asia Afrika – Braga Bandung', highway: 'primary', maxspeed: '40', coords: [P.bandungW, P.bandungCenter, P.bandungE] },
    { name: 'Jalan Ir. H. Djuanda (Dago) Bandung', highway: 'secondary', maxspeed: '35', coords: [P.bandungN, P.bandungCenter, P.bandungS] },
    { name: 'Jalan Pasteur – Soekarno Hatta Bandung', highway: 'trunk', maxspeed: '55', coords: [P.bandungW, P.bandungN, P.bandungE, P.bandungS, P.bandungW] },
    { name: 'Jalan Raya Bandung–Sumedang–Cirebon', highway: 'primary', maxspeed: '50', coords: [P.bandungE, P.sumedang, P.cirebon] },
    { name: 'Jalan Raya Subang – Indramayu', highway: 'secondary', maxspeed: '50', coords: [P.cikampek, P.subang, P.jatibarang, P.indramayu, P.jatibarang, P.cirebonN] },
    { name: 'Jalan Siliwangi – Kartini Cirebon', highway: 'residential', maxspeed: '35', coords: [P.cirebonN, P.cirebon, P.cirebonS] },

    // === TRANS JAWA & JAWA TENGAH / DIY ===
    { name: 'Jalan Tol Trans-Jawa (Jakarta–Semarang–Surabaya)', highway: 'motorway', maxspeed: '95', toll: 'yes', coords: [P.jakartaCawang, P.karawang, P.cikampek, P.cirebon, P.palimananTol, P.brebesTol, P.tegal, P.pekalongan, P.semarangW, P.semarang, P.salatiga, P.soloN, P.solo, P.ngawi, P.madiun, P.mojokerto, P.surabaya] },
    { name: 'Jalan Raya Pantura Nasional', highway: 'trunk', maxspeed: '65', coords: [P.jakartaCawang, P.karawang, P.cikampek, P.cirebon, P.palimananTol, P.brebesTol, P.tegal, P.pekalongan, P.semarangW, P.semarang, P.kudus, P.pati, P.rembang, P.lasem, P.tuban, P.lamongan, P.gresik, P.cerme, P.benowo, P.tandes, P.surabaya] },
    { name: 'Jalan Nasional Tegal–Purwokerto–Kebumen', highway: 'primary', maxspeed: '55', coords: [P.tegal, P.purwokerto, P.kebumen, P.yogyaW] },
    { name: 'Jalan Pemuda – Pandanaran Semarang', highway: 'primary', maxspeed: '40', coords: [P.semarangW, P.semarang, P.semarangE] },
    { name: 'Jalan Pahlawan – Simpang Lima Semarang', highway: 'secondary', maxspeed: '35', coords: [P.semarangN, P.semarang, P.semarangS] },
    { name: 'Jalan Arteri Lingkar Semarang', highway: 'trunk', maxspeed: '60', coords: [P.semarangW, P.semarangN, P.semarangE, P.semarangS, P.semarangW] },
    { name: 'Jalan Raya Magelang – Semarang', highway: 'primary', maxspeed: '55', coords: [P.semarangS, P.salatiga, P.magelang, P.yogyaN] },
    { name: 'Jalan Malioboro – Tugu Yogyakarta', highway: 'residential', maxspeed: '30', coords: [P.yogyaN, P.yogyaCenter, P.yogyaS] },
    { name: 'Jalan Ring Road Yogyakarta', highway: 'primary', maxspeed: '55', coords: [P.yogyaW, P.yogyaN, P.yogyaE, P.yogyaS, P.yogyaW] },
    { name: 'Jalan Raya Jogja–Solo', highway: 'trunk', maxspeed: '60', coords: [P.yogyaE, P.soloW, P.solo] },
    { name: 'Jalan Slamet Riyadi Surakarta', highway: 'primary', maxspeed: '40', coords: [P.soloW, P.solo, P.soloE] },
    { name: 'Jalan Adi Sucipto – Ring Road Solo', highway: 'secondary', maxspeed: '45', coords: [P.soloW, P.soloN, P.soloE] },

    // === JAWA TIMUR (SURABAYA - MALANG - BANYUWANGI) ===
    { name: 'Jalan Nasional Madiun–Kediri–Malang', highway: 'primary', maxspeed: '55', coords: [P.madiun, P.kediri, P.malangN, P.malang] },
    { name: 'Jalan Nasional Mojokerto–Kediri', highway: 'secondary', maxspeed: '50', coords: [P.kediri, P.mojokerto] },
    { name: 'Jalan Ahmad Yani – Tunjungan Surabaya', highway: 'primary', maxspeed: '45', coords: [P.surabayaN, P.surabaya, P.surabayaS, P.sidoarjo] },
    { name: 'Jalan Tunjungan Surabaya', highway: 'residential', maxspeed: '30', coords: [P.surabayaResidential, P.surabaya] },
    { name: 'Jalan Mayjen Sungkono – HR Muhammad Surabaya', highway: 'secondary', maxspeed: '40', coords: [P.gresik, P.cerme, P.benowo, P.tandes, P.surabayaResidential, P.surabayaE] },
    { name: 'Jalan Lingkar Timur Surabaya', highway: 'secondary', maxspeed: '45', coords: [P.surabayaN, P.surabayaE, P.sidoarjo] },
    { name: 'Jalan Tol Surabaya–Malang', highway: 'motorway', maxspeed: '90', toll: 'yes', coords: [P.surabayaS, P.sidoarjo, P.porong, P.malangN, P.malang] },
    { name: 'Jalan Ijen – Soekarno Hatta Malang', highway: 'secondary', maxspeed: '35', coords: [P.malangN, P.malang, P.malangE] },
    { name: 'Jalan Raya Malang–Pasuruan–Probolinggo', highway: 'primary', maxspeed: '55', coords: [P.malangE, P.pasuruan, P.tongas, P.probolinggo] },
    { name: 'Jalan Nasional Surabaya–Ketapang', highway: 'trunk', maxspeed: '65', coords: [P.surabaya, P.sidoarjo, P.porong, P.bangil, P.pasuruan, P.tongas, P.probolinggo, P.kraksaan, P.paiton, P.besuki, P.situbondo, P.ketapangGate] },
    { name: 'Jalan Lintas Selatan Probolinggo–Jember–Banyuwangi', highway: 'primary', maxspeed: '55', coords: [P.probolinggo, P.jember, P.banyuwangiCity, P.ketapangGate] },
    { name: 'Jalan Akses Pelabuhan Ketapang', highway: 'primary', maxspeed: '40', coords: [P.ketapangGate, P.ketapangPier] },

    // === FERI SELAT BALI ===
    { name: 'Penyeberangan Feri Selat Bali (Ketapang–Gilimanuk)', route: 'ferry', maxspeed: '22', coords: [P.ketapangPier, [114.431, -8.152], P.gilimanukPier] },

    // === BALI ===
    { name: 'Jalan Akses Pelabuhan Gilimanuk', highway: 'primary', maxspeed: '40', coords: [P.gilimanukPier, P.gilimanukGate] },
    { name: 'Jalan Lintas Utara Bali (Gilimanuk–Singaraja)', highway: 'secondary', maxspeed: '50', coords: [P.gilimanukGate, P.pemuteran, P.seririt, P.lovina, P.bulelengW, P.singaraja, P.ubud] },
    { name: 'Jalan Nasional Gilimanuk–Denpasar', highway: 'trunk', maxspeed: '60', coords: [P.gilimanukGate, P.cekik, P.negara, P.mendoyo, P.pekutatan, P.tabanan, P.denpasarW, P.denpasar] },
    { name: 'Jalan Gajah Mada Denpasar', highway: 'residential', maxspeed: '30', coords: [P.denpasar, P.denpasarResidential] },
    { name: 'Jalan Sunset Road – Kuta Bali', highway: 'primary', maxspeed: '45', coords: [P.denpasarW, P.kuta, P.denpasarS, P.sanur] },
    { name: 'Jalan Raya Ubud – Denpasar', highway: 'secondary', maxspeed: '40', coords: [P.tabanan, P.ubud, P.denpasarResidential, P.sanur] },
    { name: 'Jalan By Pass Ida Bagus Mantra', highway: 'primary', maxspeed: '55', coords: [P.denpasar, P.sanur, P.gianyarCoast, P.klungkungCoast, P.padangbaiGate] },
    { name: 'Jalan Akses Pelabuhan Padangbai', highway: 'secondary', maxspeed: '35', coords: [P.padangbaiGate, P.padangbaiPier] },

    // === FERI SELAT LOMBOK ===
    { name: 'Penyeberangan Feri Selat Lombok (Padangbai–Lembar)', route: 'ferry', maxspeed: '24', coords: [P.padangbaiPier, [115.794, -8.628], P.lembarPier] },

    // === LOMBOK (NTB) ===
    { name: 'Jalan Akses Pelabuhan Lembar', highway: 'primary', maxspeed: '40', coords: [P.lembarPier, P.lembarGate] },
    { name: 'Jalan Raya Lembar–Mataram', highway: 'primary', maxspeed: '50', coords: [P.lembarGate, P.gerung, P.mataram] },
    { name: 'Jalan Pejanggik Mataram', highway: 'residential', maxspeed: '30', coords: [P.mataramW, P.mataram, P.mataramResidential, P.mataramE] },
    { name: 'Jalan Raya Senggigi – Mataram', highway: 'secondary', maxspeed: '45', coords: [P.mataramW, P.meninting, P.senggigi, P.mataramN, P.mataram] },
    { name: 'Jalan Bypass BIL (Gerung–Praya)', highway: 'trunk', maxspeed: '65', coords: [P.gerung, P.praya, P.mataramE] },
  ];

  const places: PlaceDef[] = [
    { name: 'Kota Bandar Lampung', lon: 105.26667, lat: -5.42944, tags: { place: 'city', 'addr:city': 'Bandar Lampung' } },
    { name: 'Pelabuhan Bakauheni', lon: 105.750, lat: -5.866, tags: { amenity: 'ferry_terminal', 'addr:city': 'Lampung Selatan' } },
    { name: 'Pelabuhan Merak', lon: 105.996, lat: -5.931, tags: { amenity: 'ferry_terminal', 'addr:city': 'Cilegon' } },
    { name: 'Monumen Nasional (Monas) Jakarta', lon: 106.827153, lat: -6.175392, tags: { tourism: 'monument', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Kota Bandung', lon: 107.6191, lat: -6.9175, tags: { place: 'city', 'addr:city': 'Bandung' } },
    { name: 'Kota Semarang', lon: 110.4203, lat: -6.9932, tags: { place: 'city', 'addr:city': 'Semarang' } },
    { name: 'Kota Yogyakarta', lon: 110.3695, lat: -7.7956, tags: { place: 'city', 'addr:city': 'Yogyakarta' } },
    { name: 'Kota Surabaya', lon: 112.7521, lat: -7.2575, tags: { place: 'city', 'addr:city': 'Surabaya' } },
    { name: 'Pelabuhan Ketapang Banyuwangi', lon: 114.4032, lat: -8.1418, tags: { amenity: 'ferry_terminal', 'addr:city': 'Banyuwangi' } },
    { name: 'Pelabuhan Gilimanuk', lon: 114.459, lat: -8.163, tags: { amenity: 'ferry_terminal', 'addr:city': 'Jembrana' } },
    { name: 'Kota Denpasar Bali', lon: 115.2126, lat: -8.6705, tags: { place: 'city', 'addr:city': 'Denpasar' } },
    { name: 'Pelabuhan Padangbai', lon: 115.506, lat: -8.533, tags: { amenity: 'ferry_terminal', 'addr:city': 'Karangasem' } },
    { name: 'Pelabuhan Lembar Lombok', lon: 116.088, lat: -8.720, tags: { amenity: 'ferry_terminal', 'addr:city': 'Lombok Barat' } },
    { name: 'Kota Mataram Lombok', lon: 116.1165, lat: -8.5833, tags: { place: 'city', 'addr:city': 'Mataram' } },
  ];

  const coordToNodeId = new Map<string, number>();
  const allNodes: { id: number; lon: number; lat: number; tags: Record<string, string> }[] = [];
  let nextNodeId = 200001;

  const getOrAddCoordNode = (lon: number, lat: number): number => {
    const key = `${lon.toFixed(6)},${lat.toFixed(6)}`;
    const existing = coordToNodeId.get(key);
    if (existing !== undefined) return existing;
    const id = nextNodeId++;
    coordToNodeId.set(key, id);
    allNodes.push({ id, lon, lat, tags: {} });
    return id;
  };

  const wayEntries: { id: number; refs: number[]; tags: Record<string, string> }[] = [];
  let nextWayId = 600001;

  for (const c of corridors) {
    const refs = c.coords.map(([lon, lat]) => getOrAddCoordNode(lon, lat));
    const tags: Record<string, string> = { name: c.name };
    if (c.highway) tags.highway = c.highway;
    if (c.route) tags.route = c.route;
    if (c.maxspeed) tags.maxspeed = c.maxspeed;
    if (c.toll) tags.toll = c.toll;
    wayEntries.push({ id: nextWayId++, refs, tags });
  }

  for (const pl of places) {
    const id = nextNodeId++;
    allNodes.push({ id, lon: pl.lon, lat: pl.lat, tags: { name: pl.name, ...pl.tags } });
  }

  const encoder = new TextEncoder();
  const strMap = new Map<string, number>();
  const stringTable: Uint8Array[] = [encoder.encode('')];
  const intern = (s: string): number => {
    const existing = strMap.get(s);
    if (existing !== undefined) return existing;
    const idx = stringTable.length;
    stringTable.push(encoder.encode(s));
    strMap.set(s, idx);
    return idx;
  };

  allNodes.sort((a, b) => a.id - b.id);
  const denseIds: number[] = [];
  const denseLats: number[] = [];
  const denseLons: number[] = [];
  const keysVals: number[] = [];

  let prevId = 0;
  let prevLat = 0;
  let prevLon = 0;

  for (const n of allNodes) {
    const latUnit = Math.round(n.lat * 1e7);
    const lonUnit = Math.round(n.lon * 1e7);
    denseIds.push(n.id - prevId);
    denseLats.push(latUnit - prevLat);
    denseLons.push(lonUnit - prevLon);
    prevId = n.id;
    prevLat = latUnit;
    prevLon = lonUnit;
    for (const [k, v] of Object.entries(n.tags)) {
      keysVals.push(intern(k), intern(v));
    }
    keysVals.push(0);
  }

  const encodedWays: OsmPbfWay[] = wayEntries.map((w) => {
    const keys: number[] = [];
    const vals: number[] = [];
    for (const [k, v] of Object.entries(w.tags)) {
      keys.push(intern(k));
      vals.push(intern(v));
    }
    const deltaRefs: number[] = [];
    let prevRef = 0;
    for (const ref of w.refs) {
      deltaRefs.push(ref - prevRef);
      prevRef = ref;
    }
    return { id: w.id, keys, vals, refs: deltaRefs };
  });

  const headerBlock: OsmPbfHeaderBlock = {
    bbox: { left: 105.2, right: 116.3, top: -5.3, bottom: -8.8 },
    required_features: ['OsmSchema-V0.6', 'DenseNodes'],
    optional_features: [],
    writingprogram: 'NusantaraRoute-InterIsland-PBF-v4',
    source: 'OpenStreetMap Nusantara Lintas Pulau (Sumatera–Jawa–Bali–Lombok)',
  };

  const primitiveBlock: OsmPbfBlock = {
    stringtable: stringTable,
    primitivegroup: [
      {
        nodes: [],
        dense: { id: denseIds, lat: denseLats, lon: denseLons, keys_vals: keysVals },
        ways: [],
        relations: [],
      },
      { nodes: [], ways: encodedWays, relations: [] },
    ],
  };

  const hBytes = await osmBlockToPbfBlobBytes(headerBlock);
  const dBytes = await osmBlockToPbfBlobBytes(primitiveBlock);
  const combined = new Uint8Array(hBytes.length + dBytes.length);
  combined.set(hBytes, 0);
  combined.set(dBytes, hBytes.length);
  await fs.promises.writeFile(targetPath, combined);
}
