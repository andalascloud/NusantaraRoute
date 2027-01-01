import fs from 'node:fs';
import path from 'node:path';
import { PMTiles, TileType, type RangeResponse, type Source } from 'pmtiles';
import type { PmtilesFileInfo, PmtilesStatus } from './types.ts';

export const BASE_PMTILES_DIR = path.resolve(process.cwd(), 'data', 'pmtiles');
const PMTILES_CONFIG_PATH = path.resolve(process.cwd(), 'data', 'pmtiles-config.json');
const OSM_RASTER_FALLBACK_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

interface PmtilesConfig {
  activeFile: string | null;
}

class NodeFileHandleSource implements Source {
  private filePath: string;
  private fh: fs.promises.FileHandle | null = null;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  getKey(): string {
    return this.filePath;
  }

  async open(): Promise<void> {
    if (!this.fh) {
      this.fh = await fs.promises.open(this.filePath, 'r');
    }
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    await this.open();
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await this.fh!.read(buf, 0, length, offset);
    const sliced = bytesRead === length ? buf : buf.subarray(0, bytesRead);
    return {
      data: sliced.buffer.slice(sliced.byteOffset, sliced.byteOffset + sliced.byteLength),
    };
  }

  async close(): Promise<void> {
    if (this.fh) {
      await this.fh.close().catch(() => undefined);
      this.fh = null;
    }
  }
}

function detectSchemaHint(
  tileType: TileType,
  vectorLayerIds: string[],
): PmtilesFileInfo['schemaHint'] {
  if (tileType !== TileType.Mvt) return 'raster';
  const ids = new Set(vectorLayerIds.map((id) => id.toLowerCase()));
  if (ids.has('earth') || (ids.has('roads') && ids.has('buildings') && ids.has('places'))) {
    return 'protomaps';
  }
  if (ids.has('transportation') || ids.has('waterway') || ids.has('place')) {
    return 'openmaptiles';
  }
  return 'generic';
}

function tileTypeName(tileType: TileType): string {
  switch (tileType) {
    case TileType.Mvt:
      return 'mvt';
    case TileType.Png:
      return 'png';
    case TileType.Jpeg:
      return 'jpeg';
    case TileType.Webp:
      return 'webp';
    case TileType.Avif:
      return 'avif';
    default:
      return 'unknown';
  }
}

class PmtilesService {
  private selectedFile: string | null = null;
  private initialized = false;

  async init(): Promise<void> {
    if (this.initialized) return;
    await fs.promises.mkdir(BASE_PMTILES_DIR, { recursive: true }).catch(() => undefined);

    const envFile = (process.env.PMTILES_FILE ?? '').trim();
    if (envFile) {
      this.selectedFile = path.basename(envFile);
    } else if (fs.existsSync(PMTILES_CONFIG_PATH)) {
      try {
        const parsed = JSON.parse(
          await fs.promises.readFile(PMTILES_CONFIG_PATH, 'utf8'),
        ) as PmtilesConfig;
        if (parsed.activeFile) {
          this.selectedFile = path.basename(parsed.activeFile);
        } else {
          this.selectedFile = null;
        }
      } catch {
        this.selectedFile = null;
      }
    }

    this.initialized = true;
  }

  private async persistConfig(): Promise<void> {
    try {
      await fs.promises.mkdir(path.dirname(PMTILES_CONFIG_PATH), { recursive: true });
      await fs.promises.writeFile(
        PMTILES_CONFIG_PATH,
        JSON.stringify({ activeFile: this.selectedFile }, null, 2),
      );
    } catch {
      // ignore read-only fs errors
    }
  }

  resolveSafeFilePath(rawFilename: string): { filename: string; fullPath: string } | null {
    const safeName = path.basename(rawFilename);
    if (!safeName || !safeName.toLowerCase().endsWith('.pmtiles')) return null;
    const fullPath = path.resolve(BASE_PMTILES_DIR, safeName);
    if (!fullPath.startsWith(BASE_PMTILES_DIR + path.sep)) return null;
    if (!fs.existsSync(fullPath)) return null;
    try {
      const lst = fs.lstatSync(fullPath);
      if (lst.isSymbolicLink() || !lst.isFile()) return null;
    } catch {
      return null;
    }
    return { filename: safeName, fullPath };
  }

  private async inspectFile(filename: string, fullPath: string, sizeBytes: number): Promise<PmtilesFileInfo> {
    const source = new NodeFileHandleSource(fullPath);
    try {
      const archive = new PMTiles(source);
      const header = await archive.getHeader();
      let vectorLayerIds: string[] = [];
      try {
        const meta = (await archive.getMetadata()) as {
          vector_layers?: Array<{ id?: string }>;
        } | null;
        if (Array.isArray(meta?.vector_layers)) {
          vectorLayerIds = meta.vector_layers
            .map((l) => l.id)
            .filter((id): id is string => typeof id === 'string' && id.length > 0);
        }
      } catch {
        // metadata optional
      }

      return {
        filename,
        sizeBytes,
        minZoom: header.minZoom,
        maxZoom: header.maxZoom,
        bounds: [header.minLon, header.minLat, header.maxLon, header.maxLat],
        center: [header.centerLon, header.centerLat, header.centerZoom],
        tileType: tileTypeName(header.tileType),
        vectorLayerIds,
        schemaHint: detectSchemaHint(header.tileType, vectorLayerIds),
        isActive: false,
        url: `/api/pmtiles/file/${encodeURIComponent(filename)}`,
      };
    } catch (err) {
      return {
        filename,
        sizeBytes,
        minZoom: 0,
        maxZoom: 14,
        bounds: [95, -11, 141, 6],
        center: [113.9, -0.8, 5],
        tileType: 'unknown',
        vectorLayerIds: [],
        schemaHint: 'generic',
        isActive: false,
        url: `/api/pmtiles/file/${encodeURIComponent(filename)}`,
        error: (err as Error).message || 'Header PMTiles tidak dapat dibaca.',
      };
    } finally {
      await source.close();
    }
  }

  async getStatus(): Promise<PmtilesStatus> {
    if (!this.initialized) await this.init();

    const files: PmtilesFileInfo[] = [];
    if (fs.existsSync(BASE_PMTILES_DIR)) {
      const entries = await fs.promises.readdir(BASE_PMTILES_DIR);
      for (const entry of entries) {
        if (!entry.toLowerCase().endsWith('.pmtiles')) continue;
        const resolved = this.resolveSafeFilePath(entry);
        if (!resolved) continue;
        const stat = await fs.promises.stat(resolved.fullPath);
        const info = await this.inspectFile(resolved.filename, resolved.fullPath, stat.size);
        files.push(info);
      }
    }

    files.sort((a, b) => a.filename.localeCompare(b.filename));

    const validFiles = files.filter((f) => !f.error);
    let activeFile: string | null = null;
    if (this.selectedFile === '__osm_raster__') {
      activeFile = null;
    } else if (this.selectedFile) {
      const matchedSelected =
        validFiles.find((f) => f.filename === this.selectedFile) ??
        validFiles.find((f) => f.filename.toLowerCase() === this.selectedFile!.toLowerCase());
      if (matchedSelected) {
        activeFile = matchedSelected.filename;
      }
    }

    if (!activeFile && this.selectedFile !== '__osm_raster__' && validFiles.length > 0) {
      const indonesiaFile = validFiles.find(
        (f) => f.filename.toLowerCase() === 'indonesia.pmtiles',
      );
      activeFile = (indonesiaFile ?? validFiles[0]).filename;
    }

    for (const f of files) {
      f.isActive = f.filename === activeFile;
    }

    return {
      configuredFile: this.selectedFile === '__osm_raster__' ? null : this.selectedFile,
      activeFile,
      activeMode: activeFile ? 'pmtiles' : 'osm-raster',
      directory: 'data/pmtiles',
      fallbackUrl: OSM_RASTER_FALLBACK_URL,
      files,
    };
  }

  async selectFile(filename: string | null): Promise<PmtilesStatus> {
    if (!this.initialized) await this.init();
    if (!filename || filename === '__osm_raster__') {
      this.selectedFile = '__osm_raster__';
      await this.persistConfig();
      return this.getStatus();
    }
    const resolved = this.resolveSafeFilePath(filename);
    if (!resolved) {
      throw new Error(`File PMTiles "${path.basename(filename)}" tidak ditemukan di data/pmtiles/.`);
    }
    this.selectedFile = resolved.filename;
    await this.persistConfig();
    return this.getStatus();
  }
}

export const pmtilesService = new PmtilesService();
