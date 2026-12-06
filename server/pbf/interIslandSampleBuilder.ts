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
 * Builds a realistic multi-island OpenStreetMap binary (.osm.pbf) sample spanning:
 * Sumatera (Bandar Lampung - Bakauheni) <-> Selat Sunda Ferry <-> Jawa (Merak - Jakarta - Semarang - Surabaya - Ketapang)
 * <-> Selat Bali Ferry <-> Bali (Gilimanuk - Denpasar - Padangbai) <-> Selat Lombok Ferry <-> Lombok (Lembar - Mataram).
 * Demonstrates inter-island routing across all profiles with residential feeder streets & ferry terminals.
 */
export async function ensureBuiltInInterIslandPbf(targetPath: string): Promise<void> {
  if (fs.existsSync(targetPath)) {
    const stat = await fs.promises.stat(targetPath);
    if (stat.size > 1024) return;
  }

  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  const P = {
    // Sumatera (Lampung)
    bandarLampungCenter: [105.26667, -5.42944] as [number, number],
    lampungResidential: [105.2582, -5.4241] as [number, number],
    kalianda: [105.5925, -5.7365] as [number, number],
    bakauheniGate: [105.7512, -5.8698] as [number, number],
    bakauheniPier: [105.7545, -5.8726] as [number, number],

    // Jawa Barat & Banten
    merakPier: [105.9928, -5.9322] as [number, number],
    merakGate: [105.9964, -5.9308] as [number, number],
    cilegon: [106.0532, -6.0175] as [number, number],
    serang: [106.1502, -6.1103] as [number, number],
    tangerang: [106.6319, -6.1783] as [number, number],

    // Jakarta
    jakartaTomang: [106.7921, -6.1795] as [number, number],
    jakartaMonas: [106.827153, -6.175392] as [number, number],
    jakartaResidential: [106.82955, -6.19639] as [number, number],
    jakartaCawang: [106.8724, -6.2468] as [number, number],

    // Jawa Tengah & Jawa Timur (Trans-Jawa)
    cikampek: [107.4562, -6.4165] as [number, number],
    cirebon: [108.5523, -6.7320] as [number, number],
    tegal: [109.1256, -6.8797] as [number, number],
    semarang: [110.4203, -6.9932] as [number, number],
    solo: [110.8282, -7.5755] as [number, number],
    madiun: [111.5239, -7.6298] as [number, number],
    surabaya: [112.7521, -7.2575] as [number, number],
    surabayaResidential: [112.7412, -7.2654] as [number, number],
    pasuruan: [112.9075, -7.6453] as [number, number],
    probolinggo: [113.2159, -7.7543] as [number, number],
    situbondo: [114.0095, -7.7061] as [number, number],
    ketapangGate: [114.3982, -8.1415] as [number, number],
    ketapangPier: [114.4032, -8.1418] as [number, number],

    // Bali
    gilimanukPier: [114.4348, -8.1628] as [number, number],
    gilimanukGate: [114.4392, -8.1636] as [number, number],
    negara: [114.6186, -8.3568] as [number, number],
    tabanan: [115.1252, -8.5413] as [number, number],
    denpasar: [115.2126, -8.6705] as [number, number],
    denpasarResidential: [115.2215, -8.6632] as [number, number],
    padangbaiGate: [115.5072, -8.5326] as [number, number],
    padangbaiPier: [115.5105, -8.5342] as [number, number],

    // Lombok (NTB)
    lembarPier: [116.0715, -8.7262] as [number, number],
    lembarGate: [116.0765, -8.7248] as [number, number],
    mataram: [116.1165, -8.5833] as [number, number],
    mataramResidential: [116.1228, -8.5892] as [number, number],
  };

  const corridors: CorridorDef[] = [
    // Residential local streets (Sumatera -> Jawa -> Bali -> Lombok)
    { name: 'Jalan Raden Intan Bandar Lampung', highway: 'residential', maxspeed: '30', coords: [P.lampungResidential, P.bandarLampungCenter] },
    { name: 'Jalan Lintas Sumatera (Lampung–Bakauheni)', highway: 'trunk', maxspeed: '70', coords: [P.bandarLampungCenter, P.kalianda, P.bakauheniGate] },
    { name: 'Jalan Akses Pelabuhan Bakauheni', highway: 'primary', maxspeed: '40', coords: [P.bakauheniGate, P.bakauheniPier] },

    // Feri Selat Sunda (Bakauheni <-> Merak)
    { name: 'Penyeberangan Feri Selat Sunda (Bakauheni–Merak)', route: 'ferry', maxspeed: '26', coords: [P.bakauheniPier, [105.873, -5.902], P.merakPier] },

    // Banten & Tol Jakarta–Merak
    { name: 'Jalan Akses Pelabuhan Merak', highway: 'primary', maxspeed: '40', coords: [P.merakPier, P.merakGate] },
    { name: 'Jalan Tol Tangerang–Merak', highway: 'motorway', maxspeed: '90', toll: 'yes', coords: [P.merakGate, P.cilegon, P.serang, P.tangerang, P.jakartaTomang] },
    { name: 'Jalan Arteri Pantai Utara Banten–Jakarta', highway: 'primary', maxspeed: '55', coords: [P.merakGate, P.cilegon, P.serang, P.tangerang, P.jakartaTomang] },
    { name: 'Jalan Letjen S. Parman – Medan Merdeka', highway: 'primary', maxspeed: '50', coords: [P.jakartaTomang, P.jakartaMonas] },
    { name: 'Jalan H.O.S. Cokroaminoto Menteng', highway: 'residential', maxspeed: '30', coords: [P.jakartaMonas, P.jakartaResidential, P.jakartaCawang] },
    { name: 'Jalan Tol Dalam Kota Jakarta', highway: 'motorway', maxspeed: '85', toll: 'yes', coords: [P.jakartaTomang, P.jakartaCawang] },

    // Trans Jawa (Jakarta -> Surabaya -> Ketapang)
    { name: 'Jalan Tol Trans-Jawa (Jakarta–Semarang–Surabaya)', highway: 'motorway', maxspeed: '95', toll: 'yes', coords: [P.jakartaCawang, P.cikampek, P.cirebon, P.tegal, P.semarang, P.solo, P.madiun, P.surabaya] },
    { name: 'Jalan Raya Pantura Nasional', highway: 'trunk', maxspeed: '65', coords: [P.jakartaCawang, P.cikampek, P.cirebon, P.tegal, P.semarang, P.surabaya] },
    { name: 'Jalan Tunjungan Surabaya', highway: 'residential', maxspeed: '30', coords: [P.surabayaResidential, P.surabaya] },
    { name: 'Jalan Nasional Surabaya–Ketapang', highway: 'trunk', maxspeed: '65', coords: [P.surabaya, P.pasuruan, P.probolinggo, P.situbondo, P.ketapangGate] },
    { name: 'Jalan Akses Pelabuhan Ketapang', highway: 'primary', maxspeed: '40', coords: [P.ketapangGate, P.ketapangPier] },

    // Feri Selat Bali (Ketapang <-> Gilimanuk)
    { name: 'Penyeberangan Feri Selat Bali (Ketapang–Gilimanuk)', route: 'ferry', maxspeed: '22', coords: [P.ketapangPier, [114.419, -8.152], P.gilimanukPier] },

    // Bali (Gilimanuk -> Denpasar -> Padangbai)
    { name: 'Jalan Akses Pelabuhan Gilimanuk', highway: 'primary', maxspeed: '40', coords: [P.gilimanukPier, P.gilimanukGate] },
    { name: 'Jalan Nasional Gilimanuk–Denpasar', highway: 'trunk', maxspeed: '60', coords: [P.gilimanukGate, P.negara, P.tabanan, P.denpasar] },
    { name: 'Jalan Gajah Mada Denpasar', highway: 'residential', maxspeed: '30', coords: [P.denpasar, P.denpasarResidential] },
    { name: 'Jalan By Pass Ida Bagus Mantra', highway: 'primary', maxspeed: '55', coords: [P.denpasar, P.padangbaiGate] },
    { name: 'Jalan Akses Pelabuhan Padangbai', highway: 'secondary', maxspeed: '35', coords: [P.padangbaiGate, P.padangbaiPier] },

    // Feri Selat Lombok (Padangbai <-> Lembar)
    { name: 'Penyeberangan Feri Selat Lombok (Padangbai–Lembar)', route: 'ferry', maxspeed: '24', coords: [P.padangbaiPier, [115.791, -8.630], P.lembarPier] },

    // Lombok (Lembar -> Mataram)
    { name: 'Jalan Akses Pelabuhan Lembar', highway: 'primary', maxspeed: '40', coords: [P.lembarPier, P.lembarGate] },
    { name: 'Jalan Raya Lembar–Mataram', highway: 'primary', maxspeed: '50', coords: [P.lembarGate, P.mataram] },
    { name: 'Jalan Pejanggik Mataram', highway: 'residential', maxspeed: '30', coords: [P.mataram, P.mataramResidential] },
  ];

  const places: PlaceDef[] = [
    { name: 'Kota Bandar Lampung', lon: 105.26667, lat: -5.42944, tags: { place: 'city', 'addr:city': 'Bandar Lampung' } },
    { name: 'Pelabuhan Bakauheni', lon: 105.7545, lat: -5.8726, tags: { amenity: 'ferry_terminal', 'addr:city': 'Lampung Selatan' } },
    { name: 'Pelabuhan Merak', lon: 105.9928, lat: -5.9322, tags: { amenity: 'ferry_terminal', 'addr:city': 'Cilegon' } },
    { name: 'Monumen Nasional (Monas) Jakarta', lon: 106.827153, lat: -6.175392, tags: { tourism: 'monument', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Kota Semarang', lon: 110.4203, lat: -6.9932, tags: { place: 'city', 'addr:city': 'Semarang' } },
    { name: 'Kota Surabaya', lon: 112.7521, lat: -7.2575, tags: { place: 'city', 'addr:city': 'Surabaya' } },
    { name: 'Pelabuhan Ketapang Banyuwangi', lon: 114.4032, lat: -8.1418, tags: { amenity: 'ferry_terminal', 'addr:city': 'Banyuwangi' } },
    { name: 'Pelabuhan Gilimanuk', lon: 114.4348, lat: -8.1628, tags: { amenity: 'ferry_terminal', 'addr:city': 'Jembrana' } },
    { name: 'Kota Denpasar Bali', lon: 115.2126, lat: -8.6705, tags: { place: 'city', 'addr:city': 'Denpasar' } },
    { name: 'Pelabuhan Padangbai', lon: 115.5105, lat: -8.5342, tags: { amenity: 'ferry_terminal', 'addr:city': 'Karangasem' } },
    { name: 'Pelabuhan Lembar Lombok', lon: 116.0715, lat: -8.7262, tags: { amenity: 'ferry_terminal', 'addr:city': 'Lombok Barat' } },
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
    bbox: { left: 105.2, right: 116.2, top: -5.4, bottom: -8.8 },
    required_features: ['OsmSchema-V0.6', 'DenseNodes'],
    optional_features: [],
    writingprogram: 'NusantaraRoute-InterIsland-PBF',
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
