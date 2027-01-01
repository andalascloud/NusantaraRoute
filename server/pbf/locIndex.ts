import fs from 'node:fs';
import path from 'node:path';
import type { SpatialLocationRecord } from '../types.ts';
import { BufferedFileWriter, ChunkedBinaryReader, haversineMeters, yieldEventLoop } from './diskCompiler.ts';

export const LOC_LAYER_TO_CODE: Record<string, number> = {
  locality: 0,
  venue: 1,
  street: 2,
  address: 3,
};

export const LOC_CODE_TO_LAYER = ['locality', 'venue', 'street', 'address'] as const;

export function normalizeLocationText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLocationTokens(rec: SpatialLocationRecord): string[] {
  const seen = new Set<string>();
  const addFrom = (text?: string) => {
    if (!text) return;
    const norm = normalizeLocationText(text);
    if (!norm) return;
    for (const tok of norm.split(' ')) {
      if (tok.length < 2 || tok.length > 48) continue;
      // Skip long pure numeric tokens (e.g. postal/house numbers > 5 digits) to keep index compact
      if (tok.length > 5 && /^\d+$/.test(tok)) continue;
      seen.add(tok);
      if (seen.size >= 12) return;
    }
  };

  addFrom(rec.name);
  addFrom(rec.city);
  addFrom(rec.district);
  if (seen.size < 10) {
    addFrom(rec.street);
  }
  return Array.from(seen);
}

function hashTokenBucket(tok: string, numBuckets: number): number {
  let h = 2166136261;
  for (let i = 0; i < tok.length; i++) {
    h ^= tok.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % numBuckets;
}

export interface TokenDictEntry {
  token: string;
  byteOffset: number;
  count: number;
}

export interface LocationDiskIndexMeta {
  version: number;
  totalRecords: number;
  entries: [string, number, number][];
}

/**
 * Builds out-of-core disk indexes for `locations.ndjson`:
 * 1) `loc_records.bin` (24B fixed records: ndjsonByteOffset f64, length u32, lon i32, lat i32, layerCode u8)
 * 2) `loc_grid.bin` + `loc_grid.json` (0.1 deg spatial cells of locIds for instant reverse geocode & POI bbox)
 * 3) `loc_tokens.bin` + `loc_tokens.json` (sorted token postings for instant national forward geocode)
 */
export async function buildLocationDiskIndexes(indexDir: string): Promise<void> {
  const ndjsonPath = path.join(indexDir, 'locations.ndjson');
  const recordsPath = path.join(indexDir, 'loc_records.bin');
  const gridBinPath = path.join(indexDir, 'loc_grid.bin');
  const gridJsonPath = path.join(indexDir, 'loc_grid.json');
  const tokensBinPath = path.join(indexDir, 'loc_tokens.bin');
  const tokensJsonPath = path.join(indexDir, 'loc_tokens.json');

  const NUM_BUCKETS = 16;
  const cleanupBuckets = async () => {
    for (let b = 0; b < NUM_BUCKETS; b++) {
      await fs.promises.unlink(path.join(indexDir, `loc_tok_${b}.tmp`)).catch(() => undefined);
    }
  };

  if (!fs.existsSync(ndjsonPath)) {
    await fs.promises.writeFile(recordsPath, Buffer.alloc(0));
    await fs.promises.writeFile(gridBinPath, Buffer.alloc(0));
    await fs.promises.writeFile(gridJsonPath, JSON.stringify({ cellDeg: 0.1, cells: {} }));
    await fs.promises.writeFile(tokensBinPath, Buffer.alloc(0));
    await fs.promises.writeFile(
      tokensJsonPath,
      JSON.stringify({ version: 1, totalRecords: 0, entries: [] }),
    );
    return;
  }

  const recordsWriter = new BufferedFileWriter(recordsPath, 256 * 1024);
  const bucketWriters: BufferedFileWriter[] = [];
  for (let b = 0; b < NUM_BUCKETS; b++) {
    bucketWriters.push(new BufferedFileWriter(path.join(indexDir, `loc_tok_${b}.tmp`), 64 * 1024));
  }

  const CELL_DEG = 0.1;
  const cellCounts = new Map<string, number>();
  const recordCells: string[] = [];
  const recBuf = Buffer.allocUnsafe(24);
  const recMetaScratch = Buffer.allocUnsafe(64);
  let totalRecords = 0;

  let readFd = -1;
  try {
    readFd = fs.openSync(ndjsonPath, 'r');
    const CHUNK_SIZE = 2 * 1024 * 1024;
    const chunk = Buffer.allocUnsafe(CHUNK_SIZE);
    let leftover = Buffer.alloc(0);
    let fileByteCursor = 0;

    const processLine = (lineBuf: Buffer, byteOffset: number, byteLength: number) => {
      if (byteLength <= 0) return;
      const lineStr = lineBuf.toString('utf8').trim();
      if (!lineStr) return;
      let rec: SpatialLocationRecord;
      try {
        rec = JSON.parse(lineStr) as SpatialLocationRecord;
      } catch {
        return;
      }
      if (!Number.isFinite(rec.lon) || !Number.isFinite(rec.lat)) return;

      const locId = totalRecords++;
      const layerCode = LOC_LAYER_TO_CODE[rec.layer] ?? 1;

      recBuf.writeDoubleLE(byteOffset, 0);
      recBuf.writeUInt32LE(byteLength, 8);
      recBuf.writeInt32LE(Math.round(rec.lon * 1e7), 12);
      recBuf.writeInt32LE(Math.round(rec.lat * 1e7), 16);
      recBuf.writeUInt8(layerCode, 20);
      recBuf.writeUInt8(0, 21);
      recBuf.writeUInt16LE(0, 22);
      recordsWriter.write(recBuf);

      const gx = Math.floor(rec.lon / CELL_DEG);
      const gy = Math.floor(rec.lat / CELL_DEG);
      const cellKey = `${gx}:${gy}`;
      recordCells.push(cellKey);
      cellCounts.set(cellKey, (cellCounts.get(cellKey) ?? 0) + 1);

      const toks = extractLocationTokens(rec);
      for (const tok of toks) {
        const tokBytes = Buffer.from(tok, 'utf8');
        const tokLen = Math.min(255, tokBytes.length);
        const b = hashTokenBucket(tok, NUM_BUCKETS);
        recMetaScratch.writeUInt8(tokLen, 0);
        recMetaScratch.writeUInt8(layerCode, 1);
        recMetaScratch.writeUInt32LE(locId, 2);
        bucketWriters[b].writeBytes(recMetaScratch, 6);
        bucketWriters[b].writeBytes(tokBytes, tokLen);
      }
    };

    while (true) {
      const n = fs.readSync(readFd, chunk, 0, CHUNK_SIZE, null);
      if (n === 0) break;
      const buf = leftover.length > 0 ? Buffer.concat([leftover, chunk.subarray(0, n)]) : chunk.subarray(0, n);
      let start = 0;

      while (true) {
        const nl = buf.indexOf(0x0a, start);
        if (nl === -1) break;
        const lineByteLen = nl - start;
        processLine(buf.subarray(start, nl), fileByteCursor, lineByteLen);
        fileByteCursor += lineByteLen + 1;
        start = nl + 1;
        if (totalRecords % 50000 === 0 && totalRecords > 0) {
          await yieldEventLoop();
        }
      }

      leftover = start < buf.length ? Buffer.from(buf.subarray(start)) : Buffer.alloc(0);
    }

    if (leftover.length > 0) {
      processLine(leftover, fileByteCursor, leftover.length);
    }

    fs.closeSync(readFd);
    readFd = -1;

    recordsWriter.close();
    for (const bw of bucketWriters) bw.close();
    bucketWriters.length = 0;

    // 2) Build spatial cell grid CSR (loc_grid.bin + loc_grid.json)
    const gridCellsMeta: Record<string, [number, number]> = {};
    const cellOffsetMap = new Map<string, number>();
    let curOff = 0;
    for (const [k, cnt] of cellCounts.entries()) {
      gridCellsMeta[k] = [curOff * 4, cnt];
      cellOffsetMap.set(k, curOff);
      curOff += cnt;
    }

    const gridArr = new Uint32Array(totalRecords);
    for (let locId = 0; locId < totalRecords; locId++) {
      const k = recordCells[locId];
      const slot = cellOffsetMap.get(k)!;
      gridArr[slot] = locId;
      cellOffsetMap.set(k, slot + 1);
    }
    recordCells.length = 0;
    cellCounts.clear();
    cellOffsetMap.clear();

    const gridFd = fs.openSync(gridBinPath, 'w');
    try {
      const view = new Uint8Array(gridArr.buffer, gridArr.byteOffset, gridArr.byteLength);
      const WRITE_CHUNK = 8 * 1024 * 1024;
      for (let off = 0; off < view.byteLength; off += WRITE_CHUNK) {
        fs.writeSync(gridFd, view, off, Math.min(WRITE_CHUNK, view.byteLength - off));
      }
    } finally {
      fs.closeSync(gridFd);
    }
    await fs.promises.writeFile(
      gridJsonPath,
      JSON.stringify({ cellDeg: CELL_DEG, cells: gridCellsMeta }),
    );

    // 3) Merge each token bucket -> loc_tokens.bin + collect sorted dictionary
    const tokBinWriter = new BufferedFileWriter(tokensBinPath, 256 * 1024);
    const dictEntries: [string, number, number][] = [];
    let tokByteOffset = 0;

    try {
      for (let b = 0; b < NUM_BUCKETS; b++) {
        const bPath = path.join(indexDir, `loc_tok_${b}.tmp`);
        const map = new Map<string, number[]>(); // packed (layerCode * 2^32? No, pack as Float64 or parallel, simpler: store (locId * 4 + layerCode) as Number since 4 * 50M < 2^31!)
        const reader = new ChunkedBinaryReader(bPath, 2 * 1024 * 1024);
        try {
          while (reader.ensure(6)) {
            const off = reader.offset;
            const tokLen = reader.buffer.readUInt8(off);
            const layerCode = reader.buffer.readUInt8(off + 1);
            const locId = reader.buffer.readUInt32LE(off + 2);
            reader.advance(6);
            if (!reader.ensure(tokLen)) break;
            const tok = reader.buffer.toString('utf8', reader.offset, reader.offset + tokLen);
            reader.advance(tokLen);

            let list = map.get(tok);
            if (!list) {
              list = [];
              map.set(tok, list);
            }
            // Pack layer priority into lowest 2 bits for single-number fast ascending sort (locality=0 first)
            list.push(layerCode * 0x100000000 + locId);
          }
        } finally {
          reader.close();
        }
        await fs.promises.unlink(bPath).catch(() => undefined);

        for (const [tok, packedList] of map.entries()) {
          if (packedList.length > 1) {
            packedList.sort((x, y) => x - y);
          }
          const postBuf = Buffer.allocUnsafe(packedList.length * 4);
          for (let i = 0; i < packedList.length; i++) {
            const locId = packedList[i] % 0x100000000;
            postBuf.writeUInt32LE(locId, i * 4);
          }
          tokBinWriter.write(postBuf);
          dictEntries.push([tok, tokByteOffset, packedList.length]);
          tokByteOffset += postBuf.length;
        }
        map.clear();
        await yieldEventLoop();
      }
    } finally {
      tokBinWriter.close();
    }

    dictEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

    const meta: LocationDiskIndexMeta = {
      version: 1,
      totalRecords,
      entries: dictEntries,
    };
    await fs.promises.writeFile(tokensJsonPath, JSON.stringify(meta));
  } finally {
    if (readFd !== -1) {
      try {
        fs.closeSync(readFd);
      } catch {
        // ignore
      }
    }
    try {
      recordsWriter.close();
    } catch {
      // ignore
    }
    for (const bw of bucketWriters) {
      try {
        bw.close();
      } catch {
        // ignore
      }
    }
    await cleanupBuckets();
  }
}

export class DiskLocationIndexReader {
  private ndjsonFd: number;
  private recordsFd: number;
  private gridFd: number;
  private tokensFd: number;
  private gridCellDeg: number;
  private gridCells: Record<string, [number, number]>;
  private tokenEntries: [string, number, number][];
  readonly totalRecords: number;
  private recScratch = Buffer.allocUnsafe(24);
  private gridCellCache = new Map<string, Uint32Array>();

  constructor(indexDir: string) {
    this.ndjsonFd = fs.openSync(path.join(indexDir, 'locations.ndjson'), 'r');
    this.recordsFd = fs.openSync(path.join(indexDir, 'loc_records.bin'), 'r');
    this.gridFd = fs.openSync(path.join(indexDir, 'loc_grid.bin'), 'r');
    this.tokensFd = fs.openSync(path.join(indexDir, 'loc_tokens.bin'), 'r');

    const gridMeta = JSON.parse(
      fs.readFileSync(path.join(indexDir, 'loc_grid.json'), 'utf8'),
    ) as { cellDeg: number; cells: Record<string, [number, number]> };
    this.gridCellDeg = gridMeta.cellDeg;
    this.gridCells = gridMeta.cells;

    const tokMeta = JSON.parse(
      fs.readFileSync(path.join(indexDir, 'loc_tokens.json'), 'utf8'),
    ) as LocationDiskIndexMeta;
    this.totalRecords = tokMeta.totalRecords;
    this.tokenEntries = tokMeta.entries;
  }

  private readRecordMeta(locId: number): {
    byteOffset: number;
    byteLength: number;
    lon: number;
    lat: number;
    layer: string;
  } | null {
    if (locId < 0 || locId >= this.totalRecords) return null;
    const n = fs.readSync(this.recordsFd, this.recScratch, 0, 24, locId * 24);
    if (n < 24) return null;
    const byteOffset = this.recScratch.readDoubleLE(0);
    const byteLength = this.recScratch.readUInt32LE(8);
    const lon = this.recScratch.readInt32LE(12) / 1e7;
    const lat = this.recScratch.readInt32LE(16) / 1e7;
    const layerCode = this.recScratch.readUInt8(20);
    return {
      byteOffset,
      byteLength,
      lon,
      lat,
      layer: LOC_CODE_TO_LAYER[layerCode] ?? 'venue',
    };
  }

  readRecord(locId: number): SpatialLocationRecord | null {
    const meta = this.readRecordMeta(locId);
    if (!meta || meta.byteLength <= 0) return null;
    const buf = Buffer.allocUnsafe(meta.byteLength);
    const n = fs.readSync(this.ndjsonFd, buf, 0, meta.byteLength, meta.byteOffset);
    if (n <= 0) return null;
    try {
      return JSON.parse(buf.subarray(0, n).toString('utf8')) as SpatialLocationRecord;
    } catch {
      return null;
    }
  }

  private readGridCell(cellKey: string): Uint32Array | null {
    const cached = this.gridCellCache.get(cellKey);
    if (cached) return cached;
    const meta = this.gridCells[cellKey];
    if (!meta || meta[1] <= 0) return null;
    const [byteOffset, count] = meta;
    const buf = Buffer.allocUnsafe(count * 4);
    fs.readSync(this.gridFd, buf, 0, count * 4, byteOffset);
    const arr = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      arr[i] = buf.readUInt32LE(i * 4);
    }
    if (this.gridCellCache.size >= 512) {
      const oldest = this.gridCellCache.keys().next().value;
      if (oldest !== undefined) this.gridCellCache.delete(oldest);
    }
    this.gridCellCache.set(cellKey, arr);
    return arr;
  }

  /**
   * Binary-search dictionary for tokens starting with `prefix`.
   */
  private findPrefixEntries(prefix: string, maxDictEntries = 32): [string, number, number][] {
    const arr = this.tokenEntries;
    let lo = 0;
    let hi = arr.length - 1;
    let first = arr.length;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid][0] >= prefix) {
        first = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    const out: [string, number, number][] = [];
    for (let i = first; i < arr.length && out.length < maxDictEntries; i++) {
      const entry = arr[i];
      if (!entry[0].startsWith(prefix)) break;
      out.push(entry);
    }
    return out;
  }

  /**
   * Searches candidate records via prefix posting intersection/ranking in O(candidates).
   */
  queryCandidatesByTokens(
    tokens: string[],
    options: {
      layerFilter?: string;
      maxCandidates?: number;
    } = {},
  ): SpatialLocationRecord[] {
    const maxCandidates = options.maxCandidates ?? 800;
    if (tokens.length === 0) return [];

    const groups = tokens.map((t) => this.findPrefixEntries(t, 28));
    if (groups.some((g) => g.length === 0)) return [];

    // Order query token groups by smallest estimated posting count first
    const scoredGroups = groups
      .map((entries) => ({
        entries,
        total: entries.reduce((sum, e) => sum + e[2], 0),
      }))
      .sort((a, b) => a.total - b.total);

    const primary = scoredGroups[0];
    const seenLocIds = new Set<number>();
    const results: SpatialLocationRecord[] = [];
    const targetLayerCode = options.layerFilter ? LOC_LAYER_TO_CODE[options.layerFilter] : undefined;

    for (const [, byteOffset, count] of primary.entries) {
      if (seenLocIds.size >= maxCandidates) break;
      const toReadCount = Math.min(count, maxCandidates - seenLocIds.size + 256);
      const buf = Buffer.allocUnsafe(toReadCount * 4);
      const n = fs.readSync(this.tokensFd, buf, 0, toReadCount * 4, byteOffset);
      const items = Math.floor(n / 4);
      for (let i = 0; i < items; i++) {
        const locId = buf.readUInt32LE(i * 4);
        if (seenLocIds.has(locId)) continue;
        seenLocIds.add(locId);

        if (targetLayerCode !== undefined) {
          const meta = this.readRecordMeta(locId);
          if (!meta || LOC_LAYER_TO_CODE[meta.layer] !== targetLayerCode) continue;
        }
        const rec = this.readRecord(locId);
        if (rec) {
          results.push(rec);
          if (results.length >= maxCandidates) break;
        }
      }
      if (results.length >= maxCandidates) break;
    }

    return results;
  }

  /**
   * Queries locations within a geographic radius without parsing out-of-range JSON lines.
   */
  queryRadius(
    lon: number,
    lat: number,
    radiusMeters: number,
    layerSet: Set<string> | null,
    maxMatches = 80,
  ): { record: SpatialLocationRecord; distM: number }[] {
    const degLat = radiusMeters / 111000;
    const degLon = radiusMeters / Math.max(20000, 111000 * Math.cos((lat * Math.PI) / 180));
    const minGx = Math.floor((lon - degLon) / this.gridCellDeg);
    const maxGx = Math.floor((lon + degLon) / this.gridCellDeg);
    const minGy = Math.floor((lat - degLat) / this.gridCellDeg);
    const maxGy = Math.floor((lat + degLat) / this.gridCellDeg);

    const candidates: { locId: number; distM: number }[] = [];
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gy = minGy; gy <= maxGy; gy++) {
        const cell = this.readGridCell(`${gx}:${gy}`);
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) {
          const locId = cell[i];
          const meta = this.readRecordMeta(locId);
          if (!meta) continue;
          if (layerSet && !layerSet.has(meta.layer)) continue;
          const distM = haversineMeters(lon, lat, meta.lon, meta.lat);
          if (distM <= radiusMeters) {
            candidates.push({ locId, distM });
          }
        }
      }
    }

    candidates.sort((a, b) => a.distM - b.distM);
    const out: { record: SpatialLocationRecord; distM: number }[] = [];
    for (const c of candidates.slice(0, maxMatches)) {
      const rec = this.readRecord(c.locId);
      if (rec) out.push({ record: rec, distM: c.distM });
    }
    return out;
  }

  /**
   * Queries POIs (`layer === 'venue'`) inside a bounding box without parsing out-of-bbox lines.
   */
  queryPoisByBbox(
    bbox: [[number, number], [number, number]],
    maxRecords = 2000,
  ): SpatialLocationRecord[] {
    const [[minLon, minLat], [maxLon, maxLat]] = bbox;
    const minGx = Math.floor(minLon / this.gridCellDeg);
    const maxGx = Math.floor(maxLon / this.gridCellDeg);
    const minGy = Math.floor(minLat / this.gridCellDeg);
    const maxGy = Math.floor(maxLat / this.gridCellDeg);

    const out: SpatialLocationRecord[] = [];
    const spanCells = (maxGx - minGx + 1) * (maxGy - minGy + 1);
    const keysToVisit: string[] = [];

    if (spanCells > 400) {
      for (const k of Object.keys(this.gridCells)) {
        const sep = k.indexOf(':');
        if (sep === -1) continue;
        const gx = Number(k.slice(0, sep));
        const gy = Number(k.slice(sep + 1));
        if (gx >= minGx && gx <= maxGx && gy >= minGy && gy <= maxGy) {
          keysToVisit.push(k);
        }
      }
    } else {
      for (let gx = minGx; gx <= maxGx; gx++) {
        for (let gy = minGy; gy <= maxGy; gy++) {
          const k = `${gx}:${gy}`;
          if (this.gridCells[k]) keysToVisit.push(k);
        }
      }
    }

    for (const key of keysToVisit) {
      const cell = this.readGridCell(key);
      if (!cell) continue;
      for (let i = 0; i < cell.length; i++) {
        const locId = cell[i];
        const meta = this.readRecordMeta(locId);
        if (!meta || meta.layer !== 'venue') continue;
        if (meta.lon < minLon || meta.lon > maxLon || meta.lat < minLat || meta.lat > maxLat) {
          continue;
        }
        const rec = this.readRecord(locId);
        if (rec) {
          out.push(rec);
          if (out.length >= maxRecords) return out;
        }
      }
    }
    return out;
  }

  sampleByLayer(layer: string, maxRecords = 60): SpatialLocationRecord[] {
    const targetCode = LOC_LAYER_TO_CODE[layer];
    const out: SpatialLocationRecord[] = [];
    if (this.totalRecords === 0) return out;
    const stride = Math.max(1, Math.floor(this.totalRecords / Math.max(1, maxRecords * 8)));
    for (let locId = 0; locId < this.totalRecords && out.length < maxRecords; locId += stride) {
      const meta = this.readRecordMeta(locId);
      if (!meta || (targetCode !== undefined && LOC_LAYER_TO_CODE[meta.layer] !== targetCode)) {
        continue;
      }
      const rec = this.readRecord(locId);
      if (rec) out.push(rec);
    }
    return out;
  }

  close(): void {
    this.gridCellCache.clear();
    for (const fd of [this.ndjsonFd, this.recordsFd, this.gridFd, this.tokensFd]) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}
