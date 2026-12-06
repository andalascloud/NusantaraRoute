import fs from 'node:fs';
import path from 'node:path';
import { osmBlockToPbfBlobBytes } from '@osmix/pbf';
import type { OsmPbfBlock, OsmPbfHeaderBlock, OsmPbfWay } from '@osmix/pbf';

interface RoadDefinition {
  name: string;
  highway: string;
  maxspeed?: string;
  oneway?: string;
  toll?: string;
  bicycle?: string;
  foot?: string;
  coords: [number, number][]; // [lon, lat]
}

interface PoiDefinition {
  name: string;
  lon: number;
  lat: number;
  tags: Record<string, string>;
}

/**
 * Generates a realistic, authentic OpenStreetMap binary (.osm.pbf) dataset
 * covering Jakarta Pusat (Monas, Thamrin, Sudirman, Gambir, Menteng, Senen, Tanah Abang, Cikini, Kuningan)
 * with interconnected intersections, arterial corridors, tollways, cycle lanes, pedestrian zones, and POIs.
 */
export async function ensureBuiltInJakartaPbf(targetPath: string): Promise<void> {
  if (fs.existsSync(targetPath)) {
    const stat = await fs.promises.stat(targetPath);
    if (stat.size > 1024) return;
  }

  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  // Coordinate grid nodes that snap together cleanly at real Jakarta Pusat intersections
  // Key intersections (lon, lat):
  const J = {
    harmoni: [106.8203, -6.1669] as [number, number],
    juanda: [106.8304, -6.1669] as [number, number],
    pasarBaru: [106.8342, -6.1663] as [number, number],
    gunungSahariN: [106.8408, -6.1665] as [number, number],
    istiqlal: [106.8314, -6.1702] as [number, number],
    lapBantengNW: [106.8336, -6.1701] as [number, number],
    lapBantengNE: [106.8376, -6.1701] as [number, number],
    lapBantengSE: [106.8376, -6.1731] as [number, number],
    senenNorth: [106.8436, -6.1726] as [number, number],
    pasarSenen: [106.8445, -6.1745] as [number, number],

    merdekaNW: [106.8229, -6.1714] as [number, number],
    merdekaNMid: [106.8271, -6.1714] as [number, number],
    merdekaNE: [106.8304, -6.1714] as [number, number],
    merdekaW_Mid: [106.8229, -6.1755] as [number, number],
    merdekaE_Mid: [106.8304, -6.1755] as [number, number],
    merdekaSW: [106.8229, -6.1802] as [number, number],
    merdekaSMid: [106.8271, -6.1802] as [number, number],
    merdekaSE: [106.8304, -6.1802] as [number, number],
    monasCenter: [106.8271, -6.1754] as [number, number],

    abdulMuisN: [106.8191, -6.1715] as [number, number],
    abdulMuisS: [106.8191, -6.1803] as [number, number],
    cidengN: [106.8115, -6.1716] as [number, number],
    cidengMid: [106.8115, -6.1804] as [number, number],
    jatibaru: [106.8112, -6.1857] as [number, number],
    tanahAbang: [106.8148, -6.1862] as [number, number],
    fachrudin: [106.8152, -6.1912] as [number, number],

    pejambon: [106.8342, -6.1756] as [number, number],
    rspad: [106.8376, -6.1765] as [number, number],
    kwitang: [106.8424, -6.1816] as [number, number],
    tuguTani: [106.8342, -6.1822] as [number, number],
    gondangdia: [106.8325, -6.1857] as [number, number],

    thamrinKebonSirih: [106.8231, -6.1831] as [number, number],
    sabangKebonSirih: [106.8268, -6.1831] as [number, number],
    kebonSirihTuguTani: [106.8342, -6.1831] as [number, number],

    thamrinWahidHasyim: [106.8231, -6.1875] as [number, number],
    sabangWahidHasyim: [106.8268, -6.1875] as [number, number],
    wahidHasyimGondangdia: [106.8325, -6.1875] as [number, number],
    cutMeutia: [106.8342, -6.1875] as [number, number],
    cikiniN: [106.8398, -6.1878] as [number, number],
    kramatKwitang: [106.8442, -6.1835] as [number, number],
    kramatRaya: [106.8462, -6.1888] as [number, number],
    salembaN: [106.8482, -6.1938] as [number, number],
    rscm: [106.8469, -6.1972] as [number, number],
    salembaS: [106.8501, -6.1995] as [number, number],
    matraman: [106.8548, -6.2045] as [number, number],
    manggarai: [106.8502, -6.2099] as [number, number],

    bundaranHI_N: [106.8231, -6.1942] as [number, number],
    bundaranHI_E: [106.8238, -6.1950] as [number, number],
    bundaranHI_S: [106.8231, -6.1958] as [number, number],
    bundaranHI_W: [106.8223, -6.1950] as [number, number],
    kebonKacang: [106.8172, -6.1950] as [number, number],
    masMansyurHI: [106.8145, -6.1952] as [number, number],

    tamanMenteng: [106.8295, -6.1964] as [number, number],
    teukuUmar: [106.8342, -6.1946] as [number, number],
    cikiniRaya: [106.8414, -6.1985] as [number, number],
    diponegoroW: [106.8342, -6.1995] as [number, number],
    diponegoroMid: [106.8414, -6.1995] as [number, number],
    proklamasi: [106.8475, -6.2015] as [number, number],

    tamanSuropati: [106.8326, -6.1993] as [number, number],
    imamBonjolRasuna: [106.8326, -6.2048] as [number, number],

    tosari: [106.8231, -6.2008] as [number, number],
    dukuhAtas: [106.8231, -6.2038] as [number, number],
    masMansyurKaret: [106.8152, -6.2042] as [number, number],
    sudirmanSetiabudi: [106.8224, -6.2098] as [number, number],
    sudirmanBendhil: [106.8178, -6.2155] as [number, number],
    semanggi: [106.8135, -6.2212] as [number, number],
    senayan: [106.8035, -6.2202] as [number, number],
    masMansyurS: [106.8155, -6.2122] as [number, number],

    rasunaSetiabudi: [106.8318, -6.2102] as [number, number],
    rasunaKuningan: [106.8312, -6.2185] as [number, number],
    gatotSubrotoE: [106.8305, -6.2255] as [number, number],
    gatotSubrotoSemanggi: [106.8135, -6.2225] as [number, number],
    gatotSubrotoSenayan: [106.8035, -6.2155] as [number, number],
    tebetManggarai: [106.8485, -6.2165] as [number, number],
  };

  const roads: RoadDefinition[] = [
    // Corridor Medan Merdeka (one-way loop & surrounding streets)
    { name: 'Jalan Medan Merdeka Utara', highway: 'primary', maxspeed: '50', oneway: 'yes', coords: [J.merdekaNE, J.merdekaNMid, J.merdekaNW] },
    { name: 'Jalan Medan Merdeka Barat', highway: 'primary', maxspeed: '50', oneway: 'yes', coords: [J.merdekaNW, J.merdekaW_Mid, J.merdekaSW] },
    { name: 'Jalan Medan Merdeka Selatan', highway: 'primary', maxspeed: '50', oneway: 'yes', coords: [J.merdekaSW, J.merdekaSMid, J.merdekaSE] },
    { name: 'Jalan Medan Merdeka Timur', highway: 'primary', maxspeed: '50', oneway: 'yes', coords: [J.merdekaSE, J.merdekaE_Mid, J.merdekaNE] },
    { name: 'Jalan Veteran', highway: 'secondary', maxspeed: '40', oneway: 'yes', coords: [J.harmoni, J.juanda, J.istiqlal] },
    { name: 'Jalan Ir. H. Juanda', highway: 'secondary', maxspeed: '40', coords: [J.harmoni, J.merdekaNW] },
    { name: 'Jalan Perwira', highway: 'secondary', maxspeed: '40', coords: [J.merdekaNE, J.istiqlal, J.lapBantengNW] },
    { name: 'Jalan Katedral', highway: 'secondary', maxspeed: '40', coords: [J.istiqlal, J.pasarBaru] },
    { name: 'Jalan Pos', highway: 'secondary', maxspeed: '40', coords: [J.pasarBaru, J.gunungSahariN] },
    { name: 'Jalan Lapangan Banteng Utara', highway: 'tertiary', maxspeed: '35', coords: [J.lapBantengNW, J.lapBantengNE] },
    { name: 'Jalan Lapangan Banteng Timur', highway: 'tertiary', maxspeed: '35', coords: [J.lapBantengNE, J.lapBantengSE] },
    { name: 'Jalan Pejambon', highway: 'secondary', maxspeed: '40', coords: [J.merdekaE_Mid, J.pejambon, J.rspad] },
    { name: 'Jalan Taman Pejambon', highway: 'tertiary', maxspeed: '35', coords: [J.lapBantengSE, J.rspad] },
    { name: 'Jalan Dr. Wahidin', highway: 'secondary', maxspeed: '40', coords: [J.lapBantengNE, J.senenNorth, J.pasarSenen] },
    { name: 'Jalan Gunung Sahari Raya', highway: 'primary', maxspeed: '50', coords: [J.gunungSahariN, J.senenNorth] },
    { name: 'Jalan Senen Raya', highway: 'primary', maxspeed: '45', coords: [J.rspad, J.pasarSenen, J.kwitang] },

    // Monas pedestrian & cycle network
    { name: 'Lintasan Pejalan Kaki Monas Barat', highway: 'pedestrian', foot: 'yes', coords: [J.merdekaW_Mid, J.monasCenter, J.merdekaE_Mid] },
    { name: 'Lintasan Pejalan Kaki Monas Utara-Selatan', highway: 'footway', foot: 'yes', coords: [J.merdekaNMid, J.monasCenter, J.merdekaSMid] },

    // Corridor Thamrin - Sudirman (Primary + Cycleway)
    { name: 'Jalan M.H. Thamrin', highway: 'trunk', maxspeed: '60', bicycle: 'yes', coords: [J.merdekaSW, J.thamrinKebonSirih, J.thamrinWahidHasyim, J.bundaranHI_N] },
    { name: 'Jalur Sepeda Thamrin', highway: 'cycleway', bicycle: 'designated', foot: 'yes', coords: [J.merdekaSW, J.thamrinKebonSirih, J.thamrinWahidHasyim, J.bundaranHI_N] },
    // Bundaran HI Roundabout
    { name: 'Bundaran Hotel Indonesia', highway: 'primary', maxspeed: '35', oneway: 'yes', coords: [J.bundaranHI_N, J.bundaranHI_W, J.bundaranHI_S, J.bundaranHI_E, J.bundaranHI_N] },
    { name: 'Jalan Jenderal Sudirman', highway: 'trunk', maxspeed: '65', bicycle: 'yes', coords: [J.bundaranHI_S, J.tosari, J.dukuhAtas, J.sudirmanSetiabudi, J.sudirmanBendhil, J.semanggi, J.senayan] },
    { name: 'Jalur Sepeda Sudirman', highway: 'cycleway', bicycle: 'designated', foot: 'yes', coords: [J.bundaranHI_S, J.tosari, J.dukuhAtas, J.sudirmanSetiabudi, J.sudirmanBendhil, J.semanggi] },
    { name: 'Jalur Pejalan Kaki Dukuh Atas', highway: 'pedestrian', foot: 'yes', bicycle: 'yes', coords: [J.dukuhAtas, [106.8205, -6.2039], J.masMansyurKaret] },

    // West corridors (Abdul Muis, Cideng, Tanah Abang, Mas Mansyur)
    { name: 'Jalan Abdul Muis', highway: 'primary', maxspeed: '45', coords: [J.harmoni, J.abdulMuisN, J.abdulMuisS, J.tanahAbang] },
    { name: 'Jalan Majapahit', highway: 'secondary', maxspeed: '40', coords: [J.harmoni, J.merdekaNW] },
    { name: 'Jalan Budi Kemuliaan', highway: 'secondary', maxspeed: '40', coords: [J.abdulMuisS, J.merdekaSW] },
    { name: 'Jalan Cideng Timur', highway: 'secondary', maxspeed: '40', coords: [J.cidengN, J.cidengMid, J.jatibaru] },
    { name: 'Jalan Tanah Abang II', highway: 'tertiary', maxspeed: '35', coords: [J.cidengN, J.abdulMuisN] },
    { name: 'Jalan Jatibaru Raya', highway: 'secondary', maxspeed: '40', coords: [J.jatibaru, J.tanahAbang, J.thamrinKebonSirih] },
    { name: 'Jalan K.H. Fachrudin', highway: 'secondary', maxspeed: '35', coords: [J.tanahAbang, J.fachrudin, J.masMansyurHI] },
    { name: 'Jalan K.H. Mas Mansyur', highway: 'primary', maxspeed: '45', coords: [J.jatibaru, J.masMansyurHI, J.masMansyurKaret, J.masMansyurS, J.semanggi] },

    // East-West connectors (Kebon Sirih, Wahid Hasyim, Imam Bonjol, Diponegoro)
    { name: 'Jalan Kebon Sirih', highway: 'secondary', maxspeed: '40', coords: [J.tanahAbang, J.thamrinKebonSirih, J.sabangKebonSirih, J.kebonSirihTuguTani, J.kwitang] },
    { name: 'Jalan H. Agus Salim (Sabang)', highway: 'tertiary', maxspeed: '30', coords: [J.merdekaSMid, J.sabangKebonSirih, J.sabangWahidHasyim, J.tamanMenteng] },
    { name: 'Jalan K.H. Wahid Hasyim', highway: 'secondary', maxspeed: '40', coords: [J.fachrudin, J.thamrinWahidHasyim, J.sabangWahidHasyim, J.wahidHasyimGondangdia, J.cutMeutia] },
    { name: 'Jalan M.I. Ridwan Rais', highway: 'primary', maxspeed: '45', coords: [J.merdekaSE, J.tuguTani, J.kebonSirihTuguTani] },
    { name: 'Jalan Menteng Raya', highway: 'secondary', maxspeed: '40', coords: [J.tuguTani, J.cutMeutia, J.teukuUmar] },
    { name: 'Jalan Cut Meutia', highway: 'tertiary', maxspeed: '35', coords: [J.gondangdia, J.cutMeutia, J.cikiniN] },
    { name: 'Jalan Kebon Kacang Raya', highway: 'residential', maxspeed: '25', coords: [J.masMansyurHI, J.kebonKacang, J.bundaranHI_W] },
    { name: 'Jalan Imam Bonjol', highway: 'primary', maxspeed: '45', coords: [J.bundaranHI_E, J.tamanMenteng, J.tamanSuropati, J.imamBonjolRasuna] },
    { name: 'Jalan H.O.S. Cokroaminoto', highway: 'secondary', maxspeed: '40', coords: [J.wahidHasyimGondangdia, J.tamanMenteng, J.tamanSuropati] },
    { name: 'Jalan Teuku Umar', highway: 'residential', maxspeed: '30', coords: [J.teukuUmar, J.tamanSuropati, J.diponegoroW] },
    { name: 'Jalan Pangeran Diponegoro', highway: 'primary', maxspeed: '45', coords: [J.diponegoroW, J.diponegoroMid, J.rscm, J.salembaN] },

    // East corridors (Kwitang, Kramat, Salemba, Cikini, Proklamasi)
    { name: 'Jalan Kwitang Raya', highway: 'secondary', maxspeed: '40', coords: [J.tuguTani, J.kwitang, J.kramatKwitang] },
    { name: 'Jalan Kramat Raya', highway: 'primary', maxspeed: '50', coords: [J.pasarSenen, J.kramatKwitang, J.kramatRaya, J.salembaN] },
    { name: 'Jalan Salemba Raya', highway: 'primary', maxspeed: '50', coords: [J.salembaN, J.rscm, J.salembaS, J.matraman] },
    { name: 'Jalan Cikini Raya', highway: 'secondary', maxspeed: '35', coords: [J.cikiniN, J.cikiniRaya, J.diponegoroMid] },
    { name: 'Jalan Raden Saleh Raya', highway: 'tertiary', maxspeed: '35', coords: [J.cikiniN, J.kramatRaya] },
    { name: 'Jalan Proklamasi', highway: 'secondary', maxspeed: '40', coords: [J.diponegoroMid, J.proklamasi, J.salembaS] },
    { name: 'Jalan Tambak', highway: 'secondary', maxspeed: '40', coords: [J.proklamasi, J.manggarai] },
    { name: 'Jalan Sultan Agung', highway: 'primary', maxspeed: '45', coords: [J.manggarai, J.imamBonjolRasuna, J.dukuhAtas] },

    // Kuningan & Gatot Subroto + Tol Dalam Kota (Motorway + Toll)
    { name: 'Jalan H.R. Rasuna Said', highway: 'trunk', maxspeed: '60', coords: [J.imamBonjolRasuna, J.rasunaSetiabudi, J.rasunaKuningan, J.gatotSubrotoE] },
    { name: 'Jalan Jenderal Gatot Subroto', highway: 'trunk', maxspeed: '60', coords: [J.gatotSubrotoSenayan, J.gatotSubrotoSemanggi, J.gatotSubrotoE] },
    { name: 'Jalan Tol Dalam Kota Jakarta', highway: 'motorway', maxspeed: '90', toll: 'yes', coords: [J.gatotSubrotoSenayan, J.gatotSubrotoSemanggi, J.gatotSubrotoE, J.tebetManggarai] },
    { name: 'Jalan Prof. Dr. Satrio', highway: 'secondary', maxspeed: '40', coords: [J.masMansyurS, J.sudirmanSetiabudi, J.rasunaSetiabudi] },
    { name: 'Jalan Dr. Saharjo', highway: 'primary', maxspeed: '45', coords: [J.manggarai, J.tebetManggarai] },
    { name: 'Jalan Gerbang Pemuda', highway: 'primary', maxspeed: '45', coords: [J.gatotSubrotoSenayan, J.senayan] },
    { name: 'Jalan Bendungan Hilir', highway: 'residential', maxspeed: '30', coords: [J.masMansyurS, J.sudirmanBendhil] },
    { name: 'Akses Semanggi', highway: 'primary_link', maxspeed: '40', coords: [J.semanggi, J.gatotSubrotoSemanggi] },
  ];

  // Add subtle intermediate curve nodes for smooth geometry along long corridors
  const densifiedRoads: RoadDefinition[] = roads.map((road) => {
    const denseCoords: [number, number][] = [];
    for (let i = 0; i < road.coords.length - 1; i++) {
      const [x1, y1] = road.coords[i];
      const [x2, y2] = road.coords[i + 1];
      denseCoords.push([x1, y1]);
      const distApprox = Math.hypot(x2 - x1, y2 - y1);
      if (distApprox > 0.005) {
        denseCoords.push([
          Number(((x1 + x2) / 2).toFixed(6)),
          Number(((y1 + y2) / 2).toFixed(6)),
        ]);
      }
    }
    denseCoords.push(road.coords[road.coords.length - 1]);
    return { ...road, coords: denseCoords };
  });

  const pois: PoiDefinition[] = [
    { name: 'Monumen Nasional (Monas)', lon: 106.827153, lat: -6.175392, tags: { tourism: 'monument', 'addr:street': 'Jalan Medan Merdeka', 'addr:suburb': 'Gambir', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stasiun Gambir', lon: 106.830594, lat: -6.176656, tags: { railway: 'station', 'addr:street': 'Jalan Medan Merdeka Timur', 'addr:suburb': 'Gambir', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stasiun Tanah Abang', lon: 106.810833, lat: -6.185694, tags: { railway: 'station', 'addr:street': 'Jalan Jatibaru Raya', 'addr:suburb': 'Tanah Abang', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stasiun Sudirman', lon: 106.823472, lat: -6.202389, tags: { railway: 'station', 'addr:street': 'Jalan Kendal', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stasiun Manggarai', lon: 106.850222, lat: -6.209944, tags: { railway: 'station', 'addr:street': 'Jalan Manggarai Utara', 'addr:suburb': 'Tebet', 'addr:city': 'Jakarta Selatan' } },
    { name: 'Stasiun Cikini', lon: 106.841450, lat: -6.198490, tags: { railway: 'station', 'addr:street': 'Jalan Pegangsaan Timur', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stasiun Gondangdia', lon: 106.832540, lat: -6.185740, tags: { railway: 'station', 'addr:street': 'Jalan Srikaya', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stasiun Juanda', lon: 106.830450, lat: -6.166950, tags: { railway: 'station', 'addr:street': 'Jalan Ir. H. Juanda', 'addr:suburb': 'Sawah Besar', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stasiun Pasar Senen', lon: 106.844480, lat: -6.174210, tags: { railway: 'station', 'addr:street': 'Jalan Stasiun Senen', 'addr:suburb': 'Senen', 'addr:city': 'Jakarta Pusat' } },
    { name: 'RSUPN Dr. Cipto Mangunkusumo (RSCM)', lon: 106.846880, lat: -6.197240, tags: { amenity: 'hospital', 'addr:street': 'Jalan Pangeran Diponegoro', 'addr:housenumber': '71', 'addr:suburb': 'Senen', 'addr:city': 'Jakarta Pusat' } },
    { name: 'RSPAD Gatot Soebroto', lon: 106.837650, lat: -6.176440, tags: { amenity: 'hospital', 'addr:street': 'Jalan Abdul Rahman Saleh', 'addr:housenumber': '24', 'addr:suburb': 'Senen', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Masjid Istiqlal', lon: 106.831390, lat: -6.170170, tags: { amenity: 'place_of_worship', religion: 'muslim', 'addr:street': 'Jalan Taman Wijaya Kusuma', 'addr:suburb': 'Sawah Besar', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Gereja Katedral Jakarta', lon: 106.833070, lat: -6.169220, tags: { amenity: 'place_of_worship', religion: 'christian', 'addr:street': 'Jalan Katedral', 'addr:housenumber': '7B', 'addr:suburb': 'Sawah Besar', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Balai Kota DKI Jakarta', lon: 106.828690, lat: -6.181250, tags: { amenity: 'townhall', 'addr:street': 'Jalan Medan Merdeka Selatan', 'addr:housenumber': '8-9', 'addr:suburb': 'Gambir', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Perpustakaan Nasional RI', lon: 106.826790, lat: -6.181230, tags: { amenity: 'library', 'addr:street': 'Jalan Medan Merdeka Selatan', 'addr:housenumber': '11', 'addr:suburb': 'Gambir', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Museum Nasional Indonesia', lon: 106.821630, lat: -6.176390, tags: { tourism: 'museum', 'addr:street': 'Jalan Medan Merdeka Barat', 'addr:housenumber': '12', 'addr:suburb': 'Gambir', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Grand Indonesia', lon: 106.821120, lat: -6.195200, tags: { shop: 'mall', 'addr:street': 'Jalan M.H. Thamrin', 'addr:housenumber': '1', 'addr:suburb': 'Tanah Abang', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Sarinah Thamrin', lon: 106.823680, lat: -6.187450, tags: { shop: 'mall', 'addr:street': 'Jalan M.H. Thamrin', 'addr:housenumber': '11', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Pasar Tanah Abang Blok A', lon: 106.814100, lat: -6.188600, tags: { amenity: 'marketplace', 'addr:street': 'Jalan K.H. Fachrudin', 'addr:suburb': 'Tanah Abang', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Pasar Baru', lon: 106.834220, lat: -6.165650, tags: { amenity: 'marketplace', 'addr:street': 'Jalan Pasar Baru', 'addr:suburb': 'Sawah Besar', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Taman Suropati', lon: 106.832650, lat: -6.199330, tags: { leisure: 'park', 'addr:street': 'Jalan Taman Suropati', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Taman Menteng', lon: 106.829550, lat: -6.196390, tags: { leisure: 'park', 'addr:street': 'Jalan H.O.S. Cokroaminoto', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Universitas Indonesia Kampus Salemba', lon: 106.849200, lat: -6.194500, tags: { amenity: 'university', 'addr:street': 'Jalan Salemba Raya', 'addr:housenumber': '4', 'addr:suburb': 'Senen', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Stadion Utama Gelora Bung Karno', lon: 106.802580, lat: -6.218570, tags: { leisure: 'stadium', 'addr:street': 'Jalan Pintu Satu Senayan', 'addr:suburb': 'Tanah Abang', 'addr:city': 'Jakarta Pusat' } },
    { name: 'SPBU Pertamina Cikini', lon: 106.840400, lat: -6.191800, tags: { amenity: 'fuel', 'addr:street': 'Jalan Cikini Raya', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'SPBU Pertamina Abdul Muis', lon: 106.819150, lat: -6.176800, tags: { amenity: 'fuel', 'addr:street': 'Jalan Abdul Muis', 'addr:suburb': 'Gambir', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Kopi Sabang Jakarta', lon: 106.826800, lat: -6.185200, tags: { amenity: 'cafe', 'addr:street': 'Jalan H. Agus Salim', 'addr:housenumber': '32', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Restoran Plataran Menteng', lon: 106.830800, lat: -6.193200, tags: { amenity: 'restaurant', 'addr:street': 'Jalan H.O.S. Cokroaminoto', 'addr:housenumber': '42', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Hotel Indonesia Kempinski', lon: 106.822400, lat: -6.195500, tags: { tourism: 'hotel', 'addr:street': 'Jalan M.H. Thamrin', 'addr:housenumber': '1', 'addr:suburb': 'Menteng', 'addr:city': 'Jakarta Pusat' } },
    { name: 'Bank Indonesia Thamrin', lon: 106.822100, lat: -6.181600, tags: { amenity: 'bank', 'addr:street': 'Jalan M.H. Thamrin', 'addr:housenumber': '2', 'addr:suburb': 'Gambir', 'addr:city': 'Jakarta Pusat' } },
  ];

  // Deduplicate node coordinates by rounded [lon, lat] key so road intersections connect cleanly
  const coordToNodeId = new Map<string, number>();
  const allNodes: { id: number; lon: number; lat: number; tags: Record<string, string> }[] = [];
  let nextNodeId = 100001;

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
  let nextWayId = 500001;

  for (const road of densifiedRoads) {
    const refs = road.coords.map(([lon, lat]) => getOrAddCoordNode(lon, lat));
    const tags: Record<string, string> = {
      name: road.name,
      highway: road.highway,
    };
    if (road.maxspeed) tags.maxspeed = road.maxspeed;
    if (road.oneway) tags.oneway = road.oneway;
    if (road.toll) tags.toll = road.toll;
    if (road.bicycle) tags.bicycle = road.bicycle;
    if (road.foot) tags.foot = road.foot;
    wayEntries.push({ id: nextWayId++, refs, tags });
  }

  for (const poi of pois) {
    const id = nextNodeId++;
    allNodes.push({
      id,
      lon: poi.lon,
      lat: poi.lat,
      tags: { name: poi.name, ...poi.tags },
    });
  }

  // Build StringTable for PrimitiveBlock
  const encoder = new TextEncoder();
  const strMap = new Map<string, number>();
  const stringTable: Uint8Array[] = [encoder.encode('')]; // index 0 must be empty string
  const intern = (s: string): number => {
    const existing = strMap.get(s);
    if (existing !== undefined) return existing;
    const idx = stringTable.length;
    stringTable.push(encoder.encode(s));
    strMap.set(s, idx);
    return idx;
  };

  // Encode DenseNodes (sorted by id)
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

  // Encode Ways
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
    return {
      id: w.id,
      keys,
      vals,
      refs: deltaRefs,
    };
  });

  const headerBlock: OsmPbfHeaderBlock = {
    bbox: {
      left: 106.80,
      right: 106.86,
      top: -6.16,
      bottom: -6.23,
    },
    required_features: ['OsmSchema-V0.6', 'DenseNodes'],
    optional_features: [],
    writingprogram: 'NusantaraRoute-PBF-Builder',
    source: 'OpenStreetMap Jakarta Pusat Sample',
  };

  const primitiveBlock: OsmPbfBlock = {
    stringtable: stringTable,
    primitivegroup: [
      {
        nodes: [],
        dense: {
          id: denseIds,
          lat: denseLats,
          lon: denseLons,
          keys_vals: keysVals,
        },
        ways: [],
        relations: [],
      },
      {
        nodes: [],
        ways: encodedWays,
        relations: [],
      },
    ],
  };

  const headerBytes = await osmBlockToPbfBlobBytes(headerBlock);
  const dataBytes = await osmBlockToPbfBlobBytes(primitiveBlock);

  const combined = new Uint8Array(headerBytes.length + dataBytes.length);
  combined.set(headerBytes, 0);
  combined.set(dataBytes, headerBytes.length);

  await fs.promises.writeFile(targetPath, combined);
}
