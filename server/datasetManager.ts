import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { apiKeyStore } from './apiKeyStore.ts';
import { cacheStore } from './cacheStore.ts';
import { customLayerStore } from './customLayerStore.ts';
import { customOverlayStore } from './customOverlayStore.ts';
import { getPgPool, isPostgresConfigured, verifyPostgresAvailable } from './db/pool.ts';
import { ensurePostgisSchema } from './db/schema.ts';
import { pmtilesService } from './pmtilesService.ts';
import { systemLogStore } from './logStore.ts';
import { requestStatsStore } from './requestStatsStore.ts';
import { userStore } from './userStore.ts';
import { compileOsmPbfToDiskIndex } from './pbf/diskCompiler.ts';
import { DiskRoutingGraph } from './pbf/diskGraph.ts';
import { ensureBuiltInInterIslandPbf } from './pbf/interIslandSampleBuilder.ts';
import { compileOsmPbfToPostgres } from './pbf/postgresCompiler.ts';
import { PostgresRoutingGraph } from './pbf/postgresGraph.ts';
import { ensureBuiltInJakartaPbf } from './pbf/sampleBuilder.ts';
import type {
  BoundingBox,
  CompileJobStatus,
  LocalPbfFileInfo,
  OsmDatasetMetadata,
  RoutingGraphStore,
} from './types.ts';

export const BASE_PBF_DIR = path.resolve(process.cwd(), 'data', 'pbf');
export const NESTED_PBF_DIR = path.resolve(process.cwd(), 'app', 'applet', 'data', 'pbf');
export const BASE_INDEX_DIR = path.resolve(process.cwd(), 'data', 'index');
const TEMP_WORK_DIR = path.resolve(process.cwd(), 'data', 'tmp');
const FALLBACK_DATA_ROOT = path.join(os.tmpdir(), 'nusantara-route-data');
const COMPILE_STATUS_PATH = path.resolve(process.cwd(), 'data', 'compile-status.json');

const BUILTIN_JAKARTA_ID = 'jakarta-pusat-sample';
const BUILTIN_JAKARTA_FILE = 'jakarta-pusat.osm.pbf';

const BUILTIN_INTERISLAND_ID = 'nusantara-lintas-pulau-sample';
const BUILTIN_INTERISLAND_FILE = 'nusantara-lintas-pulau.osm.pbf';

export type StorageBackendMode = 'postgres-pgrouting' | 'disk-csr';

async function ensureWritableDir(preferredDir: string, fallbackSubdir: string): Promise<string> {
  const tryProbe = async (dir: string): Promise<boolean> => {
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      const probeFile = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
      await fs.promises.writeFile(probeFile, '');
      await fs.promises.unlink(probeFile);
      return true;
    } catch {
      return false;
    }
  };

  if (await tryProbe(preferredDir)) {
    return preferredDir;
  }

  const fallback = path.join(FALLBACK_DATA_ROOT, fallbackSubdir);
  await fs.promises.mkdir(fallback, { recursive: true });
  console.warn(
    `[DatasetManager] Direktori "${preferredDir}" tidak dapat ditulisi (EACCES/EROFS), beralih ke "${fallback}".`,
  );
  return fallback;
}

class DatasetManager {
  private graphs = new Map<string, RoutingGraphStore>();
  private activeId: string = BUILTIN_JAKARTA_ID;
  private initialized = false;
  private lastPersistedAt = 0;

  private writablePbfDir: string = BASE_PBF_DIR;
  private writableIndexDir: string = BASE_INDEX_DIR;
  private writableTmpDir: string = TEMP_WORK_DIR;

  private pgPool: Pool | null = null;
  private storageMode: StorageBackendMode = 'disk-csr';
  private postgisInfo: { postgisVersion: string; pgroutingVersion: string } | null = null;

  private compileStatus: CompileJobStatus = {
    jobId: null,
    filename: null,
    phase: 'idle',
    progressPercent: 0,
    message: 'Siap mengompilasi file .osm.pbf lokal.',
    processedWays: 0,
    processedNodes: 0,
    ferryWays: 0,
    startedAt: null,
    finishedAt: null,
    error: null,
    datasetId: null,
  };

  private persistCompileStatus(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastPersistedAt < 1500) return;
    this.lastPersistedAt = now;
    try {
      fs.writeFileSync(COMPILE_STATUS_PATH, JSON.stringify(this.compileStatus, null, 2));
    } catch {
      // ignore local status persistence error
    }
    if (this.pgPool) {
      const snapshot = this.compileStatus;
      void this.pgPool
        .query(
          `
          INSERT INTO compile_jobs (id, status, updated_at)
          VALUES (1, $1::jsonb, NOW())
          ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()
          `,
          [JSON.stringify(snapshot)],
        )
        .catch(() => undefined);
    }
  }

  markCrashInterrupted(err?: unknown): void {
    if (
      this.compileStatus.phase === 'pass1_ways' ||
      this.compileStatus.phase === 'pass2_nodes' ||
      this.compileStatus.phase === 'pass3_csr'
    ) {
      const reason =
        err instanceof Error ? err.message : err ? String(err) : 'Proses server terhenti tiba-tiba';
      this.compileStatus = {
        ...this.compileStatus,
        phase: 'failed',
        error: `Kompilasi "${this.compileStatus.filename}" gagal pada tahap ${this.compileStatus.phase} (${this.compileStatus.progressPercent}%): ${reason}`,
        message: `Kompilasi terhenti: ${reason}`,
        finishedAt: new Date().toISOString(),
      };
      this.persistCompileStatus(true);
    }
  }

  getPgPool(): Pool | null {
    return this.pgPool;
  }

  getStorageStatus(): {
    storageMode: StorageBackendMode;
    postgresConfigured: boolean;
    postgisVersion: string | null;
    pgroutingVersion: string | null;
  } {
    return {
      storageMode: this.storageMode,
      postgresConfigured: isPostgresConfigured(),
      postgisVersion: this.postgisInfo?.postgisVersion ?? null,
      pgroutingVersion: this.postgisInfo?.pgroutingVersion ?? null,
    };
  }

  private async restoreCompileStatus(): Promise<void> {
    let saved: CompileJobStatus | null = null;

    if (this.pgPool) {
      try {
        const res = await this.pgPool.query<{ status: CompileJobStatus }>(
          'SELECT status FROM compile_jobs WHERE id = 1 LIMIT 1',
        );
        if (res.rows[0]?.status) saved = res.rows[0].status;
      } catch {
        // fallback to disk status
      }
    }

    if (!saved && fs.existsSync(COMPILE_STATUS_PATH)) {
      try {
        saved = JSON.parse(
          await fs.promises.readFile(COMPILE_STATUS_PATH, 'utf8'),
        ) as CompileJobStatus;
      } catch {
        saved = null;
      }
    }

    if (!saved) return;

    if (
      saved.phase === 'pass1_ways' ||
      saved.phase === 'pass2_nodes' ||
      saved.phase === 'pass3_csr'
    ) {
      const phaseLabel =
        saved.phase === 'pass1_ways'
          ? 'Pass 1 (Penyaringan Way & Feri)'
          : saved.phase === 'pass2_nodes'
            ? 'Pass 2 (Indeks Koordinat Node & POI)'
            : 'Pass 3 (Penyusunan Edge Topologi)';
      this.compileStatus = {
        ...saved,
        phase: 'failed',
        finishedAt: new Date().toISOString(),
        error: `Kompilasi "${saved.filename}" terhenti tak terduga pada ${phaseLabel} (${saved.progressPercent}%) akibat server ter-restart atau batas memori kontainer tercapai.`,
        message: `Kompilasi terhenti pada ${phaseLabel} (${saved.progressPercent}%).`,
      };
      this.persistCompileStatus(true);
    } else if (saved.phase === 'failed' || saved.phase === 'ready') {
      this.compileStatus = saved;
    }
  }

  getTempDir(): string {
    return this.writableTmpDir;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.writablePbfDir = await ensureWritableDir(BASE_PBF_DIR, 'pbf');
    this.writableIndexDir = await ensureWritableDir(BASE_INDEX_DIR, 'index');
    this.writableTmpDir = await ensureWritableDir(TEMP_WORK_DIR, 'tmp');

    const pgAvailable = await verifyPostgresAvailable();
    if (pgAvailable) {
      const pool = getPgPool();
      if (pool) {
        this.pgPool = pool;
        this.postgisInfo = await ensurePostgisSchema(pool);
        // PostGIS is now dedicated to Custom POI, Street Overrides, and Custom Layers.
        // Routing runs directly via Valhalla (with lightweight local Disk CSR fallback).
        this.storageMode = 'disk-csr';
      }
    }

    await customOverlayStore.init(this.pgPool);
    await customLayerStore.init(this.pgPool);
    await pmtilesService.init();
    await userStore.init(this.pgPool);
    await apiKeyStore.init(this.pgPool);
    await requestStatsStore.init(this.pgPool);
    await systemLogStore.init(this.pgPool);
    await cacheStore.init();
    await this.restoreCompileStatus();

    const baseJakarta = path.join(BASE_PBF_DIR, BUILTIN_JAKARTA_FILE);
    const baseInterIsland = path.join(BASE_PBF_DIR, BUILTIN_INTERISLAND_FILE);
    const jakartaPbfPath = fs.existsSync(baseJakarta)
      ? baseJakarta
      : path.join(this.writablePbfDir, BUILTIN_JAKARTA_FILE);
    const interIslandPbfPath = fs.existsSync(baseInterIsland)
      ? baseInterIsland
      : path.join(this.writablePbfDir, BUILTIN_INTERISLAND_FILE);

    await ensureBuiltInJakartaPbf(jakartaPbfPath);
    await ensureBuiltInInterIslandPbf(interIslandPbfPath);

    await this.initFromDiskCsr(jakartaPbfPath, interIslandPbfPath);

    this.initialized = true;
    const activeMeta = this.getActiveGraph().metadata;
    systemLogStore.info(
      'system',
      `Mesin NusantaraRoute aktif (Valhalla/Disk CSR · PostGIS Custom POI & Layer) · Dataset lokal: ${activeMeta.name}`,
      {
        meta: {
          storageMode: this.storageMode,
          postgisConnected: Boolean(this.pgPool),
          activeDatasetId: activeMeta.id,
          routableNodes: activeMeta.stats.routableNodes,
          routableEdges: activeMeta.stats.routableEdges,
        },
      },
    );
  }

  private async initFromPostgres(
    pool: Pool,
    jakartaPbfPath: string,
    interIslandPbfPath: string,
  ): Promise<void> {
    const res = await pool.query<{
      id: string;
      name: string;
      filename: string;
      file_size_bytes: string;
      index_size_bytes: string;
      source: string;
      is_built_in: boolean;
      is_active: boolean;
      loaded_at: Date | string;
      min_lon: number;
      min_lat: number;
      max_lon: number;
      max_lat: number;
      center_lon: number;
      center_lat: number;
      sample_points: [number, number][];
      stats: OsmDatasetMetadata['stats'];
    }>('SELECT * FROM datasets ORDER BY is_built_in DESC, loaded_at ASC');

    let preferredActiveId: string | null = null;
    for (const row of res.rows) {
      const meta: OsmDatasetMetadata = {
        id: row.id,
        name: row.name,
        filename: row.filename,
        fileSizeBytes: Number(row.file_size_bytes),
        indexSizeBytes: Number(row.index_size_bytes),
        source: row.source,
        isBuiltIn: row.is_built_in,
        isActive: row.is_active,
        loadedAt:
          row.loaded_at instanceof Date ? row.loaded_at.toISOString() : String(row.loaded_at),
        bbox: {
          minLon: row.min_lon,
          minLat: row.min_lat,
          maxLon: row.max_lon,
          maxLat: row.max_lat,
        },
        center: [row.center_lon, row.center_lat],
        samplePoints: Array.isArray(row.sample_points) ? row.sample_points : [[row.center_lon, row.center_lat]],
        stats: row.stats,
      };
      this.graphs.set(meta.id, new PostgresRoutingGraph(pool, meta));
      if (row.is_active) preferredActiveId = row.id;
    }

    if (!this.graphs.has(BUILTIN_JAKARTA_ID)) {
      const meta = await compileOsmPbfToPostgres({
        pool,
        pbfPath: jakartaPbfPath,
        tempDir: this.writableTmpDir,
        id: BUILTIN_JAKARTA_ID,
        name: 'Jakarta Pusat (Sampel Perkotaan PostGIS)',
        filename: BUILTIN_JAKARTA_FILE,
        isBuiltIn: true,
      });
      this.graphs.set(BUILTIN_JAKARTA_ID, new PostgresRoutingGraph(pool, meta));
    }

    const existingInter = this.graphs.get(BUILTIN_INTERISLAND_ID);
    const interPbfSize = fs.existsSync(interIslandPbfPath)
      ? (await fs.promises.stat(interIslandPbfPath)).size
      : 0;
    if (
      !existingInter ||
      (existingInter.metadata.stats?.waysCount ?? 0) < 45 ||
      (interPbfSize > 0 && existingInter.metadata.fileSizeBytes !== interPbfSize)
    ) {
      const meta = await compileOsmPbfToPostgres({
        pool,
        pbfPath: interIslandPbfPath,
        tempDir: this.writableTmpDir,
        id: BUILTIN_INTERISLAND_ID,
        name: 'Nusantara Lintas Pulau (Sumatera–Jawa–Bali–Lombok + Feri)',
        filename: BUILTIN_INTERISLAND_FILE,
        isBuiltIn: true,
      });
      this.graphs.set(BUILTIN_INTERISLAND_ID, new PostgresRoutingGraph(pool, meta));
    }

    const targetActive =
      preferredActiveId && this.graphs.has(preferredActiveId)
        ? preferredActiveId
        : this.graphs.has(BUILTIN_INTERISLAND_ID)
          ? BUILTIN_INTERISLAND_ID
          : BUILTIN_JAKARTA_ID;
    await this.activateDataset(targetActive);
  }

  private async initFromDiskCsr(
    jakartaPbfPath: string,
    interIslandPbfPath: string,
  ): Promise<void> {
    for (const rootIdxDir of [BASE_INDEX_DIR, this.writableIndexDir]) {
      if (!fs.existsSync(rootIdxDir)) continue;
      const indexEntries = await fs.promises.readdir(rootIdxDir, { withFileTypes: true });
      for (const entry of indexEntries) {
        if (!entry.isDirectory()) continue;
        const idxDir = path.resolve(rootIdxDir, entry.name);
        if (!idxDir.startsWith(rootIdxDir + path.sep)) continue;
        const metaPath = path.join(idxDir, 'meta.json');
        if (!fs.existsSync(metaPath)) continue;
        try {
          const meta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8')) as OsmDatasetMetadata;
          if (
            !this.graphs.has(meta.id) &&
            fs.existsSync(path.join(idxDir, 'nodes.bin')) &&
            fs.existsSync(path.join(idxDir, 'edges.bin'))
          ) {
            this.graphs.set(meta.id, new DiskRoutingGraph(idxDir, meta));
          }
        } catch {
          // Ignore corrupted partial index directory
        }
      }
    }

    if (!this.graphs.has(BUILTIN_JAKARTA_ID)) {
      const idxDir = path.join(this.writableIndexDir, BUILTIN_JAKARTA_ID);
      const meta = await compileOsmPbfToDiskIndex({
        pbfPath: jakartaPbfPath,
        indexDir: idxDir,
        id: BUILTIN_JAKARTA_ID,
        name: 'Jakarta Pusat (Sampel Perkotaan OSM PBF)',
        filename: BUILTIN_JAKARTA_FILE,
        isBuiltIn: true,
      });
      this.graphs.set(BUILTIN_JAKARTA_ID, new DiskRoutingGraph(idxDir, meta));
    }

    const existingDiskInter = this.graphs.get(BUILTIN_INTERISLAND_ID);
    const interDiskPbfSize = fs.existsSync(interIslandPbfPath)
      ? (await fs.promises.stat(interIslandPbfPath)).size
      : 0;
    if (
      !existingDiskInter ||
      (existingDiskInter.metadata.stats?.waysCount ?? 0) < 45 ||
      (interDiskPbfSize > 0 && existingDiskInter.metadata.fileSizeBytes !== interDiskPbfSize)
    ) {
      existingDiskInter?.close();
      const idxDir = path.join(this.writableIndexDir, BUILTIN_INTERISLAND_ID);
      const meta = await compileOsmPbfToDiskIndex({
        pbfPath: interIslandPbfPath,
        indexDir: idxDir,
        id: BUILTIN_INTERISLAND_ID,
        name: 'Nusantara Lintas Pulau (Sumatera–Jawa–Bali–Lombok + Feri)',
        filename: BUILTIN_INTERISLAND_FILE,
        isBuiltIn: true,
      });
      this.graphs.set(BUILTIN_INTERISLAND_ID, new DiskRoutingGraph(idxDir, meta));
    }

    await this.activateDataset(
      this.graphs.has(BUILTIN_INTERISLAND_ID) ? BUILTIN_INTERISLAND_ID : BUILTIN_JAKARTA_ID,
    );
  }

  getActiveGraph(): RoutingGraphStore {
    const g =
      this.graphs.get(this.activeId) ??
      this.graphs.get(BUILTIN_INTERISLAND_ID) ??
      this.graphs.get(BUILTIN_JAKARTA_ID);
    if (!g) {
      throw new Error('Belum ada graf jaringan jalan OSM PBF yang dimuat.');
    }
    return g;
  }

  async listDatasets(): Promise<OsmDatasetMetadata[]> {
    const list = await Promise.all(
      Array.from(this.graphs.values()).map(async (g) => ({
        ...g.metadata,
        samplePoints: await g.getSamplePoints(),
        isActive: g.metadata.id === this.activeId,
      })),
    );
    return list;
  }

  private getCandidatePbfDirs(): string[] {
    const dirs = [BASE_PBF_DIR];
    if (this.writablePbfDir !== BASE_PBF_DIR && fs.existsSync(this.writablePbfDir)) {
      dirs.push(this.writablePbfDir);
    }
    if (fs.existsSync(NESTED_PBF_DIR)) {
      dirs.push(NESTED_PBF_DIR);
    }
    return dirs;
  }

  private resolveLocalPbfPath(safeFilename: string): string | null {
    for (const dir of this.getCandidatePbfDirs()) {
      const candidate = path.resolve(dir, safeFilename);
      if (!candidate.startsWith(dir + path.sep)) continue;
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  async scanLocalPbfFiles(): Promise<LocalPbfFileInfo[]> {
    const indexedByFile = new Map<string, OsmDatasetMetadata>();
    for (const g of this.graphs.values()) {
      indexedByFile.set(g.metadata.filename, g.metadata);
    }

    const seenNames = new Set<string>();
    const list: LocalPbfFileInfo[] = [];

    for (const dir of this.getCandidatePbfDirs()) {
      if (!fs.existsSync(dir)) continue;
      const entries = await fs.promises.readdir(dir);
      for (const entry of entries) {
        if (!entry.toLowerCase().endsWith('.pbf') || seenNames.has(entry)) continue;
        const fullPath = path.resolve(dir, entry);
        if (!fullPath.startsWith(dir + path.sep)) continue;
        const lst = await fs.promises.lstat(fullPath);
        if (lst.isSymbolicLink() || !lst.isFile()) continue;

        seenNames.add(entry);
        const meta = indexedByFile.get(entry);
        list.push({
          filename: entry,
          fileSizeBytes: lst.size,
          indexedDatasetId: meta?.id ?? null,
          isBuiltIn: entry === BUILTIN_JAKARTA_FILE || entry === BUILTIN_INTERISLAND_FILE,
          isIndexed: Boolean(meta),
          isActive: meta?.id === this.activeId,
        });
      }
    }

    list.sort(
      (a, b) => Number(a.isBuiltIn) - Number(b.isBuiltIn) || a.filename.localeCompare(b.filename),
    );
    return list;
  }

  getCompileStatus(): CompileJobStatus {
    return { ...this.compileStatus };
  }

  async startCompileLocalFile(rawFilename: string, customName?: string): Promise<CompileJobStatus> {
    if (
      this.compileStatus.phase === 'pass1_ways' ||
      this.compileStatus.phase === 'pass2_nodes' ||
      this.compileStatus.phase === 'pass3_csr'
    ) {
      throw new Error('Proses kompilasi file PBF lain sedang berjalan. Harap tunggu hingga selesai.');
    }

    const safeFilename = path.basename(rawFilename);
    if (!safeFilename.toLowerCase().endsWith('.pbf')) {
      throw new Error('Hanya file berekstensi .osm.pbf atau .pbf yang dapat dikompilasi.');
    }

    const pbfPath = this.resolveLocalPbfPath(safeFilename);
    if (!pbfPath) {
      throw new Error(
        `File "${safeFilename}" tidak ditemukan di folder lokal data/pbf/ maupun app/applet/data/pbf/.`,
      );
    }

    const lst = await fs.promises.lstat(pbfPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new Error('File lokal tidak valid (symlink di luar direktori tidak diizinkan).');
    }

    const isBuiltIn =
      safeFilename === BUILTIN_JAKARTA_FILE || safeFilename === BUILTIN_INTERISLAND_FILE;
    const rawSlug = safeFilename
      .replace(/\.osm\.pbf$|\.pbf$/i, '')
      .replace(/[^a-z0-9_-]/gi, '-')
      .toLowerCase()
      .slice(0, 64);
    const datasetId =
      safeFilename === BUILTIN_JAKARTA_FILE
        ? BUILTIN_JAKARTA_ID
        : safeFilename === BUILTIN_INTERISLAND_FILE
          ? BUILTIN_INTERISLAND_ID
          : `local-${rawSlug || 'dataset'}`;

    const cleanName =
      customName?.trim() ||
      safeFilename.replace(/\.osm\.pbf$|\.pbf$/i, '').slice(0, 72) ||
      datasetId;

    const jobId = crypto.randomBytes(6).toString('hex');
    const backendLabel =
      this.storageMode === 'postgres-pgrouting' ? 'PostgreSQL + PostGIS/pgRouting' : 'indeks disk CSR';

    this.compileStatus = {
      jobId,
      filename: safeFilename,
      phase: 'pass1_ways',
      progressPercent: 1,
      message: `Memulai kompilasi streaming ke ${backendLabel} untuk ${safeFilename}...`,
      processedWays: 0,
      processedNodes: 0,
      ferryWays: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      datasetId,
    };
    this.persistCompileStatus(true);
    systemLogStore.info('datasets', `Memulai kompilasi PBF lokal: ${safeFilename}`, {
      meta: { jobId, datasetId, filename: safeFilename, storageMode: this.storageMode },
    });

    void (async () => {
      try {
        const existing = this.graphs.get(datasetId);
        if (existing) {
          existing.close();
          this.graphs.delete(datasetId);
        }

        const onProgress = (u: {
          phase: CompileJobStatus['phase'];
          progressPercent: number;
          message: string;
          processedWays?: number;
          processedNodes?: number;
          ferryWays?: number;
        }) => {
          const phaseChanged = u.phase !== this.compileStatus.phase;
          this.compileStatus = {
            ...this.compileStatus,
            phase: u.phase,
            progressPercent: u.progressPercent,
            message: u.message,
            processedWays: u.processedWays ?? this.compileStatus.processedWays,
            processedNodes: u.processedNodes ?? this.compileStatus.processedNodes,
            ferryWays: u.ferryWays ?? this.compileStatus.ferryWays,
          };
          this.persistCompileStatus(phaseChanged);
        };

        let meta: OsmDatasetMetadata;
        let newGraph: RoutingGraphStore;

        if (this.storageMode === 'postgres-pgrouting' && this.pgPool) {
          meta = await compileOsmPbfToPostgres({
            pool: this.pgPool,
            pbfPath,
            tempDir: this.writableTmpDir,
            id: datasetId,
            name: cleanName,
            filename: safeFilename,
            isBuiltIn,
            onProgress,
          });
          newGraph = new PostgresRoutingGraph(this.pgPool, meta);
        } else {
          const indexDir = path.resolve(this.writableIndexDir, datasetId);
          if (!indexDir.startsWith(this.writableIndexDir + path.sep)) {
            throw new Error('Direktori indeks tujuan tidak valid.');
          }
          meta = await compileOsmPbfToDiskIndex({
            pbfPath,
            indexDir,
            id: datasetId,
            name: cleanName,
            filename: safeFilename,
            isBuiltIn,
            onProgress,
          });
          newGraph = new DiskRoutingGraph(indexDir, meta);
        }

        this.graphs.set(datasetId, newGraph);
        await this.activateDataset(datasetId);

        this.compileStatus = {
          ...this.compileStatus,
          phase: 'ready',
          progressPercent: 100,
          message: `Kompilasi ke ${backendLabel} selesai dan aktif (${meta.stats.routableNodes.toLocaleString('id-ID')} node, ${meta.stats.routableEdges.toLocaleString('id-ID')} edge).`,
          finishedAt: new Date().toISOString(),
        };
        this.persistCompileStatus(true);
        systemLogStore.info('datasets', `Kompilasi PBF selesai: ${safeFilename}`, {
          meta: {
            datasetId,
            routableNodes: meta.stats.routableNodes,
            routableEdges: meta.stats.routableEdges,
            poiCount: meta.stats.poiCount,
          },
        });
      } catch (err) {
        console.error(`[DatasetManager] Gagal mengompilasi ${safeFilename}:`, err);
        const errMsg = (err as Error).message || 'Gagal mengompilasi file PBF.';
        systemLogStore.error('datasets', `Kompilasi PBF gagal (${safeFilename}): ${errMsg}`, {
          meta: { jobId, datasetId, filename: safeFilename },
        });
        this.compileStatus = {
          ...this.compileStatus,
          phase: 'failed',
          error: errMsg,
          message: `Kompilasi gagal: ${errMsg}`,
          finishedAt: new Date().toISOString(),
        };
        this.persistCompileStatus(true);
      }
    })();

    return this.getCompileStatus();
  }

  getSampleFilePath(kind: 'jakarta' | 'interisland' = 'jakarta'): string {
    const filename = kind === 'interisland' ? BUILTIN_INTERISLAND_FILE : BUILTIN_JAKARTA_FILE;
    return this.resolveLocalPbfPath(filename) ?? path.join(this.writablePbfDir, filename);
  }

  async activateDataset(id: string): Promise<OsmDatasetMetadata> {
    const target = this.graphs.get(id);
    if (!target) {
      throw new Error(`Dataset dengan ID "${id}" tidak ditemukan.`);
    }
    this.activeId = id;
    for (const [k, g] of this.graphs.entries()) {
      g.metadata.isActive = k === id;
    }
    if (this.pgPool) {
      await this.pgPool.query('UPDATE datasets SET is_active = (id = $1)', [id]);
    }
    cacheStore.bumpDatasetRevision();
    return {
      ...target.metadata,
      samplePoints: await target.getSamplePoints(),
      isActive: true,
    };
  }

  private isCompileActive(): boolean {
    return (
      this.compileStatus.phase === 'pass1_ways' ||
      this.compileStatus.phase === 'pass2_nodes' ||
      this.compileStatus.phase === 'pass3_csr'
    );
  }

  async uploadAndActivate(
    tempPath: string,
    originalName: string,
    displayName?: string,
  ): Promise<OsmDatasetMetadata> {
    if (this.isCompileActive()) {
      throw new Error('Proses kompilasi file PBF lain sedang berjalan. Harap tunggu hingga selesai.');
    }

    const baseClean = path
      .basename(originalName)
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '-');

    if (!baseClean.endsWith('.pbf')) {
      throw new Error('Format file wajib berekstensi .osm.pbf atau .pbf.');
    }

    const id = `custom-${crypto.randomBytes(4).toString('hex')}`;
    const safeFilename = `${id}-${baseClean}`;
    const destPath = path.resolve(this.writablePbfDir, safeFilename);
    if (!destPath.startsWith(this.writablePbfDir + path.sep)) {
      throw new Error('Path file tujuan tidak valid.');
    }

    await fs.promises.copyFile(tempPath, destPath);
    await fs.promises.unlink(tempPath).catch(() => undefined);

    const indexDir = path.resolve(this.writableIndexDir, id);
    if (!indexDir.startsWith(this.writableIndexDir + path.sep)) {
      throw new Error('Path indeks tujuan tidak valid.');
    }

    const jobId = crypto.randomBytes(6).toString('hex');
    const backendLabel =
      this.storageMode === 'postgres-pgrouting' ? 'PostgreSQL + PostGIS/pgRouting' : 'indeks disk CSR';

    this.compileStatus = {
      jobId,
      filename: originalName,
      phase: 'pass1_ways',
      progressPercent: 1,
      message: `Memulai kompilasi unggahan ke ${backendLabel} untuk ${originalName}...`,
      processedWays: 0,
      processedNodes: 0,
      ferryWays: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      datasetId: id,
    };
    this.persistCompileStatus(true);

    const onProgress = (u: {
      phase: CompileJobStatus['phase'];
      progressPercent: number;
      message: string;
      processedWays?: number;
      processedNodes?: number;
      ferryWays?: number;
    }) => {
      const phaseChanged = u.phase !== this.compileStatus.phase;
      this.compileStatus = {
        ...this.compileStatus,
        phase: u.phase,
        progressPercent: u.progressPercent,
        message: u.message,
        processedWays: u.processedWays ?? this.compileStatus.processedWays,
        processedNodes: u.processedNodes ?? this.compileStatus.processedNodes,
        ferryWays: u.ferryWays ?? this.compileStatus.ferryWays,
      };
      this.persistCompileStatus(phaseChanged);
    };

    try {
      const cleanTitle =
        displayName?.trim() ||
        originalName.replace(/\.osm\.pbf$|\.pbf$/i, '').slice(0, 64) ||
        id;

      let meta: OsmDatasetMetadata;
      let graph: RoutingGraphStore;

      if (this.storageMode === 'postgres-pgrouting' && this.pgPool) {
        meta = await compileOsmPbfToPostgres({
          pool: this.pgPool,
          pbfPath: destPath,
          tempDir: this.writableTmpDir,
          id,
          name: cleanTitle,
          filename: safeFilename,
          isBuiltIn: false,
          onProgress,
        });
        graph = new PostgresRoutingGraph(this.pgPool, meta);
      } else {
        meta = await compileOsmPbfToDiskIndex({
          pbfPath: destPath,
          indexDir,
          id,
          name: cleanTitle,
          filename: safeFilename,
          isBuiltIn: false,
          onProgress,
        });
        graph = new DiskRoutingGraph(indexDir, meta);
      }

      this.graphs.set(id, graph);
      const activated = await this.activateDataset(id);
      this.compileStatus = {
        ...this.compileStatus,
        phase: 'ready',
        progressPercent: 100,
        message: `Kompilasi unggahan ke ${backendLabel} selesai dan aktif (${meta.stats.routableNodes.toLocaleString('id-ID')} node, ${meta.stats.routableEdges.toLocaleString('id-ID')} edge).`,
        finishedAt: new Date().toISOString(),
      };
      this.persistCompileStatus(true);
      return activated;
    } catch (err) {
      const errMsg = (err as Error).message || 'Gagal mengurai file .osm.pbf.';
      this.compileStatus = {
        ...this.compileStatus,
        phase: 'failed',
        error: errMsg,
        message: `Kompilasi unggahan gagal: ${errMsg}`,
        finishedAt: new Date().toISOString(),
      };
      this.persistCompileStatus(true);
      await fs.promises.unlink(destPath).catch(() => undefined);
      await fs.promises.rm(indexDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  async deleteDataset(id: string): Promise<void> {
    if (id === BUILTIN_JAKARTA_ID || id === BUILTIN_INTERISLAND_ID) {
      throw new Error('Dataset sampel bawaan tidak dapat dihapus.');
    }
    const existing = this.graphs.get(id);
    if (!existing) {
      throw new Error(`Dataset "${id}" tidak ditemukan.`);
    }

    const filename = existing.metadata.filename;
    existing.close();
    this.graphs.delete(id);

    if (this.pgPool) {
      await this.pgPool.query('DELETE FROM datasets WHERE id = $1', [id]).catch(() => undefined);
    }

    for (const rootIdx of [BASE_INDEX_DIR, this.writableIndexDir]) {
      const indexDir = path.resolve(rootIdx, id);
      if (indexDir.startsWith(rootIdx + path.sep)) {
        await fs.promises.rm(indexDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }

    if (filename.startsWith('custom-')) {
      for (const rootPbf of [BASE_PBF_DIR, this.writablePbfDir]) {
        const pbfPath = path.resolve(rootPbf, filename);
        if (pbfPath.startsWith(rootPbf + path.sep)) {
          await fs.promises.unlink(pbfPath).catch(() => undefined);
        }
      }
    }

    cacheStore.bumpDatasetRevision();
    if (this.activeId === id) {
      await this.activateDataset(BUILTIN_INTERISLAND_ID);
    }
  }

  async getActiveNetworkGeoJson(bbox?: BoundingBox, limitEdges = 2500) {
    return this.getActiveGraph().getNetworkGeoJson(bbox, limitEdges);
  }
}

export const datasetManager = new DatasetManager();
