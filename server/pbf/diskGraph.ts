import fs from 'node:fs';
import path from 'node:path';
import { customOverlayStore } from '../customOverlayStore.ts';
import type {
  BoundingBox,
  GraphEdge,
  GraphNode,
  OrsProfile,
  OsmDatasetMetadata,
  OsmStreetCandidate,
  OverlayEdge,
  OverlayGraphData,
  RoutingGraphStore,
  SpatialLocationRecord,
} from '../types.ts';
import {
  buildOverlayReverseIndexFileSync,
  haversineMeters,
  OVERLAY_REV_V2_MAGIC,
  unpackEdgeFlags,
} from './diskCompiler.ts';
import { buildLocationDiskIndexes, DiskLocationIndexReader } from './locIndex.ts';

const PAGE_SIZE = 65536;
export const OVERLAY_V2_MAGIC = 0x32564f00;

function binarySearchUint32(arr: Uint32Array, target: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const val = arr[mid];
    if (val === target) return mid;
    if (val < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

class LruPagedFile {
  private fd: number;
  private fileSize: number;
  private maxPages: number;
  private cache = new Map<number, Buffer>();
  private lastIdx0 = -1;
  private lastBuf0: Buffer | null = null;
  private lastIdx1 = -1;
  private lastBuf1: Buffer | null = null;

  constructor(filePath: string, maxPages = 1024) {
    this.fd = fs.openSync(filePath, 'r');
    this.fileSize = fs.fstatSync(this.fd).size;
    this.maxPages = maxPages;
  }

  private getPage(pageIndex: number): Buffer {
    if (pageIndex === this.lastIdx0 && this.lastBuf0) {
      return this.lastBuf0;
    }
    if (pageIndex === this.lastIdx1 && this.lastBuf1) {
      const buf = this.lastBuf1;
      this.lastIdx1 = this.lastIdx0;
      this.lastBuf1 = this.lastBuf0;
      this.lastIdx0 = pageIndex;
      this.lastBuf0 = buf;
      return buf;
    }

    const existing = this.cache.get(pageIndex);
    if (existing) {
      // Refresh LRU order periodically on non-hot hits
      this.cache.delete(pageIndex);
      this.cache.set(pageIndex, existing);
      this.lastIdx1 = this.lastIdx0;
      this.lastBuf1 = this.lastBuf0;
      this.lastIdx0 = pageIndex;
      this.lastBuf0 = existing;
      return existing;
    }

    const offset = pageIndex * PAGE_SIZE;
    const toRead = Math.min(PAGE_SIZE, Math.max(0, this.fileSize - offset));
    const buf = Buffer.allocUnsafe(toRead);
    if (toRead > 0) {
      fs.readSync(this.fd, buf, 0, toRead, offset);
    }

    if (this.cache.size >= this.maxPages) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
        if (oldestKey === this.lastIdx1) {
          this.lastIdx1 = -1;
          this.lastBuf1 = null;
        }
      }
    }
    this.cache.set(pageIndex, buf);
    this.lastIdx1 = this.lastIdx0;
    this.lastBuf1 = this.lastBuf0;
    this.lastIdx0 = pageIndex;
    this.lastBuf0 = buf;
    return buf;
  }

  readBytes(byteOffset: number, length: number): Buffer {
    if (length <= 0 || byteOffset >= this.fileSize) return Buffer.alloc(0);
    const actualLen = Math.min(length, this.fileSize - byteOffset);
    const firstPageIdx = Math.floor(byteOffset / PAGE_SIZE);
    const firstPageOff = byteOffset % PAGE_SIZE;
    const firstPage = this.getPage(firstPageIdx);
    if (firstPageOff + actualLen <= firstPage.length) {
      return firstPage.subarray(firstPageOff, firstPageOff + actualLen);
    }

    const out = Buffer.allocUnsafe(actualLen);
    let written = Math.min(actualLen, firstPage.length - firstPageOff);
    if (written > 0) {
      firstPage.copy(out, 0, firstPageOff, firstPageOff + written);
    }
    let cursor = byteOffset + written;

    while (written < actualLen) {
      const pageIdx = Math.floor(cursor / PAGE_SIZE);
      const pageOff = cursor % PAGE_SIZE;
      const page = this.getPage(pageIdx);
      const copyLen = Math.min(actualLen - written, page.length - pageOff);
      if (copyLen <= 0) break;
      page.copy(out, written, pageOff, pageOff + copyLen);
      written += copyLen;
      cursor += copyLen;
    }
    return out;
  }

  readInt32Pair(byteOffset: number): [number, number] {
    if (byteOffset + 8 > this.fileSize) return [0, 0];
    const pageIdx = Math.floor(byteOffset / PAGE_SIZE);
    const pageOff = byteOffset - pageIdx * PAGE_SIZE;
    const page = this.getPage(pageIdx);
    if (pageOff + 8 <= page.length) {
      return [page.readInt32LE(pageOff), page.readInt32LE(pageOff + 4)];
    }
    const buf = this.readBytes(byteOffset, 8);
    return buf.length >= 8 ? [buf.readInt32LE(0), buf.readInt32LE(4)] : [0, 0];
  }

  readUint32Pair(byteOffset: number): [number, number] {
    if (byteOffset + 8 > this.fileSize) return [0, 0];
    const pageIdx = Math.floor(byteOffset / PAGE_SIZE);
    const pageOff = byteOffset - pageIdx * PAGE_SIZE;
    const page = this.getPage(pageIdx);
    if (pageOff + 8 <= page.length) {
      return [page.readUInt32LE(pageOff), page.readUInt32LE(pageOff + 4)];
    }
    const buf = this.readBytes(byteOffset, 8);
    return buf.length >= 8 ? [buf.readUInt32LE(0), buf.readUInt32LE(4)] : [0, 0];
  }

  forEachRecord16(
    byteOffset: number,
    count: number,
    cb: (a: number, b: number, c: number, d: number) => void,
  ): void {
    if (count <= 0 || byteOffset + 16 > this.fileSize) return;
    let remaining = count;
    let cursor = byteOffset;
    while (remaining > 0 && cursor + 16 <= this.fileSize) {
      const pageIdx = Math.floor(cursor / PAGE_SIZE);
      const pageOff = cursor - pageIdx * PAGE_SIZE;
      const page = this.getPage(pageIdx);
      const maxInPage = Math.floor((page.length - pageOff) / 16);
      if (maxInPage > 0) {
        const batch = Math.min(remaining, maxInPage);
        let off = pageOff;
        for (let i = 0; i < batch; i++) {
          cb(
            page.readUInt32LE(off),
            page.readUInt32LE(off + 4),
            page.readUInt32LE(off + 8),
            page.readUInt32LE(off + 12),
          );
          off += 16;
        }
        remaining -= batch;
        cursor += batch * 16;
      } else {
        const buf = this.readBytes(cursor, 16);
        if (buf.length < 16) break;
        cb(buf.readUInt32LE(0), buf.readUInt32LE(4), buf.readUInt32LE(8), buf.readUInt32LE(12));
        remaining--;
        cursor += 16;
      }
    }
  }

  close(): void {
    this.cache.clear();
    this.lastIdx0 = -1;
    this.lastIdx1 = -1;
    this.lastBuf0 = null;
    this.lastBuf1 = null;
    try {
      fs.closeSync(this.fd);
    } catch {
      // ignore already closed
    }
  }
}

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreLocation(
  record: SpatialLocationRecord,
  tokens: string[],
  rawQuery: string,
): number {
  const nameNorm = normalizeText(record.name);
  const labelNorm = normalizeText(record.label);
  const qNorm = normalizeText(rawQuery);
  if (!qNorm) return 0;

  let score = 0;
  if (nameNorm === qNorm) score += 1.0;
  else if (nameNorm.startsWith(qNorm)) score += 0.85;
  else if (nameNorm.includes(qNorm)) score += 0.65;
  else if (labelNorm.includes(qNorm)) score += 0.45;

  let matched = 0;
  for (const tok of tokens) {
    if (nameNorm.includes(tok)) matched += 1;
    else if (labelNorm.includes(tok)) matched += 0.6;
  }
  if (tokens.length > 0) {
    score += (matched / tokens.length) * 0.5;
  }
  if (record.layer === 'venue' || record.layer === 'locality') score += 0.08;
  return Math.min(1, Number(score.toFixed(3)));
}

export class DiskRoutingGraph implements RoutingGraphStore {
  metadata: OsmDatasetMetadata;
  nodeCount: number;
  edgeCount: number;

  private indexDir: string;
  private nodesFile: LruPagedFile;
  private offsetsFile: LruPagedFile;
  private edgesFile: LruPagedFile;
  private spatialFd: number;
  private spatialCellDeg: number;
  private spatialCells: Record<string, [number, number]>;
  private spatialCache = new Map<string, Uint32Array>();
  private names: string[];
  private overlay: OverlayGraphData | null = null;
  private overlayFile: LruPagedFile | null = null;
  private overlayRevFile: LruPagedFile | null = null;
  private locationsCache: SpatialLocationRecord[] | null = null;
  private locIndex: DiskLocationIndexReader | null = null;
  private locIndexBuildPromise: Promise<DiskLocationIndexReader | null> | null = null;
  private samplePointsCache: [number, number][] | null = null;
  private locationsPath: string;

  constructor(indexDir: string, metadata: OsmDatasetMetadata) {
    this.indexDir = indexDir;
    this.metadata = metadata;
    this.nodeCount = metadata.stats.routableNodes;
    this.edgeCount = metadata.stats.routableEdges;

    this.nodesFile = new LruPagedFile(path.join(indexDir, 'nodes.bin'), 2048);
    this.offsetsFile = new LruPagedFile(path.join(indexDir, 'adj_offsets.bin'), 1024);
    this.edgesFile = new LruPagedFile(path.join(indexDir, 'edges.bin'), 3072);
    this.spatialFd = fs.openSync(path.join(indexDir, 'spatial_grid.bin'), 'r');

    const spatialMeta = JSON.parse(
      fs.readFileSync(path.join(indexDir, 'spatial_index.json'), 'utf8'),
    ) as { cellDeg: number; cells: Record<string, [number, number]> };
    this.spatialCellDeg = spatialMeta.cellDeg;
    this.spatialCells = spatialMeta.cells;

    this.names = JSON.parse(
      fs.readFileSync(path.join(indexDir, 'names.json'), 'utf8'),
    ) as string[];
    this.locationsPath = path.join(indexDir, 'locations.ndjson');
  }

  getNodeCoordsE7Sync(index: number): [number, number] {
    return this.nodesFile.readInt32Pair(index * 8);
  }

  getNodeSync(index: number): GraphNode {
    const [lonE7, latE7] = this.nodesFile.readInt32Pair(index * 8);
    return {
      index,
      lon: lonE7 / 1e7,
      lat: latE7 / 1e7,
    };
  }

  private _getNodeSync(index: number): GraphNode {
    return this.getNodeSync(index);
  }

  async getNode(index: number): Promise<GraphNode> {
    return this.getNodeSync(index);
  }

  forEachRawEdgeSync(
    index: number,
    cb: (to: number, distanceMeters: number, nameId: number, flags: number) => void,
  ): void {
    const [startE, endE] = this.offsetsFile.readUint32Pair(index * 4);
    const count = endE - startE;
    if (count <= 0) return;
    this.edgesFile.forEachRecord16(startE * 16, count, cb);
  }

  findRawEdgeSync(
    from: number,
    to: number,
  ): { distanceMeters: number; nameId: number; flags: number } | null {
    const [startE, endE] = this.offsetsFile.readUint32Pair(from * 4);
    const count = endE - startE;
    if (count <= 0) return null;
    let found: { distanceMeters: number; nameId: number; flags: number } | null = null;
    this.edgesFile.forEachRecord16(startE * 16, count, (eTo, dist, nameId, flags) => {
      if (found === null && eTo === to) {
        found = { distanceMeters: dist, nameId, flags };
      }
    });
    return found;
  }

  getEdgesSync(index: number): GraphEdge[] {
    const offBuf = this.offsetsFile.readBytes(index * 4, 8);
    if (offBuf.length < 8) return [];
    const startE = offBuf.readUInt32LE(0);
    const endE = offBuf.readUInt32LE(4);
    const count = endE - startE;
    if (count <= 0) return [];

    const edgeBuf = this.edgesFile.readBytes(startE * 16, count * 16);
    const out: GraphEdge[] = new Array(count);
    const hasStreetOv = customOverlayStore.hasActiveStreetOverrides();
    const originNode = hasStreetOv ? this.getNodeSync(index) : null;

    for (let i = 0; i < count; i++) {
      const base = i * 16;
      const to = edgeBuf.readUInt32LE(base);
      const dist = edgeBuf.readUInt32LE(base + 4);
      const nameId = edgeBuf.readUInt32LE(base + 8);
      const flags = edgeBuf.readUInt32LE(base + 12);
      const u = unpackEdgeFlags(flags);
      const rawName = this.names[nameId] ?? 'Jalan';
      const resolvedName =
        hasStreetOv && originNode
          ? customOverlayStore.resolveEdgeStreetName(rawName, undefined, originNode.lon, originNode.lat)
          : rawName;

      out[i] = {
        from: index,
        to,
        distanceMeters: dist,
        nameId,
        name: resolvedName,
        highway: u.highway,
        maxSpeedKmh: u.maxSpeedKmh,
        toll: u.toll,
        ferry: u.ferry,
        motorway: u.motorway,
        roundabout: u.roundabout,
        allowCar: u.allowCar,
        allowHgv: u.allowHgv,
        allowBike: u.allowBike,
        allowFoot: u.allowFoot,
      };
    }

    return out;
  }

  private _getEdgesSync(index: number): GraphEdge[] {
    return this.getEdgesSync(index);
  }

  async getEdges(index: number): Promise<GraphEdge[]> {
    return this.getEdgesSync(index);
  }

  private readSpatialCell(cellKey: string): Uint32Array | null {
    const cached = this.spatialCache.get(cellKey);
    if (cached) return cached;

    const meta = this.spatialCells[cellKey];
    if (!meta) return null;

    const [byteOffset, count] = meta;
    const buf = Buffer.allocUnsafe(count * 4);
    fs.readSync(this.spatialFd, buf, 0, count * 4, byteOffset);
    const arr = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      arr[i] = buf.readUInt32LE(i * 4);
    }

    if (this.spatialCache.size >= 512) {
      const oldest = this.spatialCache.keys().next().value;
      if (oldest !== undefined) this.spatialCache.delete(oldest);
    }
    this.spatialCache.set(cellKey, arr);
    return arr;
  }

  async snapToNearestNode(
    lon: number,
    lat: number,
    profile: OrsProfile,
    maxDistanceMeters = 25000,
  ): Promise<{ nodeIndex: number; distanceMeters: number } | null> {
    if (this.nodeCount === 0) return null;

    const gx = Math.floor(lon / this.spatialCellDeg);
    const gy = Math.floor(lat / this.spatialCellDeg);

    const profileMask =
      profile === 'driving-car'
        ? 1 << 13
        : profile === 'driving-hgv'
          ? 1 << 14
          : profile === 'cycling-regular'
            ? 1 << 15
            : 1 << 16;
    const ferryOrProfileMask = (1 << 18) | profileMask;

    const hasValidEdge = (idx: number): boolean => {
      let ok = false;
      this.forEachRawEdgeSync(idx, (_to, _dist, _nameId, flags) => {
        if (!ok && (flags & ferryOrProfileMask) !== 0) {
          ok = true;
        }
      });
      return ok;
    };

    const lonE7 = Math.round(lon * 1e7);
    const latE7 = Math.round(lat * 1e7);
    const lonScale = 111319.49 * Math.cos((lat * Math.PI) / 180) * 1e-7;
    const latScale = 111132.95 * 1e-7;

    let bestIdx = -1;
    let bestDistSq = Infinity;

    // 0.1 deg cell ≈ 11 km; ring 0..2 covers ~22-30 km
    for (let ring = 0; ring <= 2; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy = -ring; dy <= ring; dy++) {
          if (Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue;
          const cell = this.readSpatialCell(`${gx + dx}:${gy + dy}`);
          if (!cell) continue;
          for (let i = 0; i < cell.length; i++) {
            const idx = cell[i];
            const [nLonE7, nLatE7] = this.nodesFile.readInt32Pair(idx * 8);
            const mx = (nLonE7 - lonE7) * lonScale;
            const my = (nLatE7 - latE7) * latScale;
            const dSq = mx * mx + my * my;
            if (dSq < bestDistSq && hasValidEdge(idx)) {
              bestDistSq = dSq;
              bestIdx = idx;
            }
          }
        }
      }
      if (bestIdx !== -1 && bestDistSq <= 3000 * 3000) break;
    }

    if (bestIdx === -1) return null;
    const [bLonE7, bLatE7] = this.nodesFile.readInt32Pair(bestIdx * 8);
    const bestDist = haversineMeters(lon, lat, bLonE7 / 1e7, bLatE7 / 1e7);
    if (bestDist > maxDistanceMeters) return null;
    return { nodeIndex: bestIdx, distanceMeters: bestDist };
  }

  getOverlay(): OverlayGraphData | null {
    if (this.overlay) return this.overlay;
    const ovPath = path.join(this.indexDir, 'overlay.bin');
    if (!fs.existsSync(ovPath)) return null;

    const stat = fs.statSync(ovPath);
    if (stat.size < 8) return null;

    const ovFd = fs.openSync(ovPath, 'r');
    const headBuf = Buffer.allocUnsafe(16);
    const headRead = fs.readSync(ovFd, headBuf, 0, Math.min(16, stat.size), 0);

    // Compact CSR v2 format: [magic, version=2, ovNodeCount, ovEdgeCount]
    if (headRead === 16 && headBuf.readUInt32LE(0) === OVERLAY_V2_MAGIC && headBuf.readUInt32LE(4) === 2) {
      const ovNodeCount = headBuf.readUInt32LE(8);
      const ovEdgeCount = headBuf.readUInt32LE(12);
      const overlayToFull = new Uint32Array(ovNodeCount);

      let fileOff = 16;
      const totalBytes = ovNodeCount * 4;
      const chunkBuf = Buffer.allocUnsafe(Math.min(4 * 1024 * 1024, Math.max(4, totalBytes)));
      let filled = 0;
      while (filled < ovNodeCount) {
        const elems = Math.min(ovNodeCount - filled, Math.floor(chunkBuf.length / 4));
        fs.readSync(ovFd, chunkBuf, 0, elems * 4, fileOff);
        for (let i = 0; i < elems; i++) {
          overlayToFull[filled + i] = chunkBuf.readUInt32LE(i * 4);
        }
        filled += elems;
        fileOff += elems * 4;
      }
      fs.closeSync(ovFd);

      // Cache compact Int32 coordinates (8 bytes/overlay node) for zero-IO heuristic calls
      const ovCoordsE7 = new Int32Array(ovNodeCount * 2);
      for (let i = 0; i < ovNodeCount; i++) {
        const [lonE7, latE7] = this.nodesFile.readInt32Pair(overlayToFull[i] * 8);
        ovCoordsE7[i * 2] = lonE7;
        ovCoordsE7[i * 2 + 1] = latE7;
      }

      const offsetsStart = 16 + ovNodeCount * 4;
      const edgesStart = offsetsStart + (ovNodeCount + 1) * 4;
      const pagedOverlay = new LruPagedFile(ovPath, 1536);
      this.overlayFile = pagedOverlay;
      const names = this.names;

      // Prefer persistent disk CSR reverse overlay index (overlay_rev.bin)
      let pagedRevOverlay: LruPagedFile | null = null;
      const revOffsetsStart = 16;
      const revEdgesStart = 16 + (ovNodeCount + 1) * 4;
      const revPath = buildOverlayReverseIndexFileSync(this.indexDir);
      if (revPath && fs.existsSync(revPath)) {
        let revFd = -1;
        try {
          revFd = fs.openSync(revPath, 'r');
          const rHead = Buffer.allocUnsafe(16);
          if (
            fs.readSync(revFd, rHead, 0, 16, 0) === 16 &&
            rHead.readUInt32LE(0) === OVERLAY_REV_V2_MAGIC &&
            rHead.readUInt32LE(4) === 2 &&
            rHead.readUInt32LE(8) === ovNodeCount &&
            rHead.readUInt32LE(12) === ovEdgeCount
          ) {
            pagedRevOverlay = new LruPagedFile(revPath, 1536);
            this.overlayRevFile = pagedRevOverlay;
          }
        } catch {
          pagedRevOverlay = null;
        } finally {
          if (revFd !== -1) fs.closeSync(revFd);
        }
      }

      let revBuilt = false;
      let revOffsets: Uint32Array | null = null;
      let revFromOv: Uint32Array | null = null;

      const ensureReverseOverlayFallback = () => {
        if (revBuilt) return;
        revBuilt = true;
        if (ovNodeCount === 0 || ovEdgeCount === 0) return;

        const inCounts = new Uint32Array(ovNodeCount);
        for (let fromOv = 0; fromOv < ovNodeCount; fromOv++) {
          const [startE, endE] = pagedOverlay.readUint32Pair(offsetsStart + fromOv * 4);
          const count = endE - startE;
          if (count <= 0) continue;
          pagedOverlay.forEachRecord16(edgesStart + startE * 16, count, (toOv) => {
            if (toOv < ovNodeCount) inCounts[toOv]++;
          });
        }

        const rOffsets = new Uint32Array(ovNodeCount + 1);
        for (let i = 0; i < ovNodeCount; i++) {
          rOffsets[i + 1] = rOffsets[i] + inCounts[i];
        }
        const rFromOv = new Uint32Array(rOffsets[ovNodeCount]);
        const cursor = new Uint32Array(rOffsets);

        for (let fromOv = 0; fromOv < ovNodeCount; fromOv++) {
          const [startE, endE] = pagedOverlay.readUint32Pair(offsetsStart + fromOv * 4);
          const count = endE - startE;
          if (count <= 0) continue;
          pagedOverlay.forEachRecord16(edgesStart + startE * 16, count, (toOv) => {
            if (toOv < ovNodeCount) {
              rFromOv[cursor[toOv]++] = fromOv;
            }
          });
        }

        revOffsets = rOffsets;
        revFromOv = rFromOv;
      };

      const forEachOverlayEdgeSync = (
        ovIdx: number,
        cb: (toOverlay: number, distanceMeters: number, nameId: number, flags: number) => void,
      ): void => {
        if (ovIdx < 0 || ovIdx >= ovNodeCount || ovEdgeCount === 0) return;
        const [startE, endE] = pagedOverlay.readUint32Pair(offsetsStart + ovIdx * 4);
        const count = endE - startE;
        if (count <= 0) return;
        pagedOverlay.forEachRecord16(edgesStart + startE * 16, count, cb);
      };

      const forEachIncomingOverlayEdgeSync = (
        ovIdx: number,
        cb: (fromOverlay: number, distanceMeters: number, nameId: number, flags: number) => void,
      ): void => {
        if (ovIdx < 0 || ovIdx >= ovNodeCount || ovEdgeCount === 0) return;
        if (pagedRevOverlay) {
          const [startR, endR] = pagedRevOverlay.readUint32Pair(revOffsetsStart + ovIdx * 4);
          const count = endR - startR;
          if (count <= 0) return;
          pagedRevOverlay.forEachRecord16(revEdgesStart + startR * 16, count, cb);
          return;
        }
        ensureReverseOverlayFallback();
        if (!revOffsets || !revFromOv) return;
        const startR = revOffsets[ovIdx];
        const endR = revOffsets[ovIdx + 1];
        for (let i = startR; i < endR; i++) {
          const fromOv = revFromOv[i];
          forEachOverlayEdgeSync(fromOv, (toOv, dist, nameId, flags) => {
            if (toOv === ovIdx) {
              cb(fromOv, dist, nameId, flags);
            }
          });
        }
      };

      const buildOverlayEdgeObj = (
        fromOv: number,
        toOv: number,
        dist: number,
        nameId: number,
        flags: number,
      ): OverlayEdge => {
        const u = unpackEdgeFlags(flags);
        return {
          fromOverlay: fromOv,
          toOverlay: toOv,
          distanceMeters: dist,
          highway: u.highway,
          maxSpeedKmh: u.maxSpeedKmh,
          toll: u.toll,
          ferry: u.ferry,
          motorway: u.motorway,
          roundabout: u.roundabout,
          allowCar: u.allowCar,
          allowHgv: u.allowHgv,
          allowBike: u.allowBike,
          allowFoot: u.allowFoot,
          name: names[nameId] ?? 'Jalan',
          fullFrom: overlayToFull[fromOv],
          fullTo: overlayToFull[toOv],
        };
      };

      const readEdges = (ovIdx: number): OverlayEdge[] => {
        const out: OverlayEdge[] = [];
        forEachOverlayEdgeSync(ovIdx, (toOv, dist, nameId, flags) => {
          out.push(buildOverlayEdgeObj(ovIdx, toOv, dist, nameId, flags));
        });
        return out;
      };

      this.overlay = {
        overlayToFull,
        ovCoordsE7,
        findOverlayIndex: (fullNodeId: number) => binarySearchUint32(overlayToFull, fullNodeId),
        getOverlayEdges: readEdges,
        forEachOverlayEdgeSync,
        forEachIncomingOverlayEdgeSync,
        getIncomingOverlayEdges: (ovIdx: number): OverlayEdge[] => {
          const incoming: OverlayEdge[] = [];
          forEachIncomingOverlayEdgeSync(ovIdx, (fromOv, dist, nameId, flags) => {
            incoming.push(buildOverlayEdgeObj(fromOv, ovIdx, dist, nameId, flags));
          });
          return incoming;
        },
      };
      return this.overlay;
    }

    fs.closeSync(ovFd);

    // Legacy v1 format fallback (small/sample overlays already on disk)
    const buf = fs.readFileSync(ovPath);
    const ovNodeCount = buf.readUInt32LE(0);
    const ovEdgeCount = buf.readUInt32LE(4);
    const overlayToFull = new Uint32Array(ovNodeCount);
    const fullToOverlay = new Map<number, number>();

    let off = 8;
    for (let i = 0; i < ovNodeCount; i++) {
      const fullId = buf.readUInt32LE(off);
      overlayToFull[i] = fullId;
      fullToOverlay.set(fullId, i);
      off += 4;
    }

    const adj: OverlayEdge[][] = Array.from({ length: ovNodeCount }, () => []);
    const revAdj: OverlayEdge[][] = Array.from({ length: ovNodeCount }, () => []);
    for (let i = 0; i < ovEdgeCount; i++) {
      const fromOv = buf.readUInt32LE(off);
      const toOv = buf.readUInt32LE(off + 4);
      const dist = buf.readUInt32LE(off + 8);
      const nameId = buf.readUInt32LE(off + 12);
      const flags = buf.readUInt32LE(off + 16);
      off += 20;

      const u = unpackEdgeFlags(flags);
      const edgeObj: OverlayEdge = {
        fromOverlay: fromOv,
        toOverlay: toOv,
        distanceMeters: dist,
        highway: u.highway,
        maxSpeedKmh: u.maxSpeedKmh,
        toll: u.toll,
        ferry: u.ferry,
        motorway: u.motorway,
        roundabout: u.roundabout,
        allowCar: u.allowCar,
        allowHgv: u.allowHgv,
        allowBike: u.allowBike,
        allowFoot: u.allowFoot,
        name: this.names[nameId] ?? 'Jalan',
        fullFrom: overlayToFull[fromOv],
        fullTo: overlayToFull[toOv],
      };
      adj[fromOv].push(edgeObj);
      revAdj[toOv]?.push(edgeObj);
    }

    this.overlay = {
      overlayToFull,
      findOverlayIndex: (fullNodeId: number) => fullToOverlay.get(fullNodeId) ?? -1,
      getOverlayEdges: (ovIdx: number) => adj[ovIdx] ?? [],
      getIncomingOverlayEdges: (ovIdx: number) => revAdj[ovIdx] ?? [],
    };
    return this.overlay;
  }

  private hasLocationDiskFiles(): boolean {
    return (
      fs.existsSync(path.join(this.indexDir, 'loc_tokens.json')) &&
      fs.existsSync(path.join(this.indexDir, 'loc_records.bin')) &&
      fs.existsSync(path.join(this.indexDir, 'loc_grid.bin'))
    );
  }

  private async ensureLocationIndex(): Promise<DiskLocationIndexReader | null> {
    if (this.locIndex) return this.locIndex;
    if (!fs.existsSync(this.locationsPath)) return null;

    if (this.hasLocationDiskFiles()) {
      try {
        this.locIndex = new DiskLocationIndexReader(this.indexDir);
        return this.locIndex;
      } catch {
        this.locIndex = null;
      }
    }

    const stat = fs.statSync(this.locationsPath);
    if (stat.size < 40 * 1024 * 1024) {
      return null;
    }

    if (!this.locIndexBuildPromise) {
      this.locIndexBuildPromise = (async () => {
        try {
          await buildLocationDiskIndexes(this.indexDir);
          this.locIndex = new DiskLocationIndexReader(this.indexDir);
          return this.locIndex;
        } catch {
          return null;
        } finally {
          this.locIndexBuildPromise = null;
        }
      })();
    }
    return this.locIndexBuildPromise;
  }

  private forEachLocation(fn: (rec: SpatialLocationRecord) => void): void {
    if (!fs.existsSync(this.locationsPath)) return;

    if (this.locationsCache) {
      for (const r of this.locationsCache) fn(r);
      return;
    }

    const stat = fs.statSync(this.locationsPath);
    if (stat.size < 40 * 1024 * 1024) {
      const raw = fs.readFileSync(this.locationsPath, 'utf8');
      const lines = raw.split('\n');
      const parsed: SpatialLocationRecord[] = [];
      for (const line of lines) {
        if (!line) continue;
        try {
          const rec = JSON.parse(line) as SpatialLocationRecord;
          parsed.push(rec);
          fn(rec);
        } catch {
          // ignore malformed line
        }
      }
      this.locationsCache = parsed;
      return;
    }

    // Streaming fallback only if disk index has not finished building yet
    const fd = fs.openSync(this.locationsPath, 'r');
    const chunkBuf = Buffer.allocUnsafe(1024 * 1024);
    let leftover = '';
    while (true) {
      const bytesRead = fs.readSync(fd, chunkBuf, 0, chunkBuf.length, null);
      if (bytesRead === 0) break;
      const chunk = leftover + chunkBuf.toString('utf8', 0, bytesRead);
      const lines = chunk.split('\n');
      leftover = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        try {
          fn(JSON.parse(line) as SpatialLocationRecord);
        } catch {
          // ignore
        }
      }
    }
    if (leftover) {
      try {
        fn(JSON.parse(leftover) as SpatialLocationRecord);
      } catch {
        // ignore
      }
    }
    fs.closeSync(fd);
  }

  async searchLocations(
    query: string,
    options: {
      size?: number;
      focusLon?: number;
      focusLat?: number;
      layers?: string[];
    } = {},
  ) {
    const qNorm = normalizeText(query);
    const tokens = qNorm.split(' ').filter(Boolean);
    const size = Math.min(50, Math.max(1, options.size ?? 10));
    const layerSet = options.layers?.length ? new Set(options.layers) : null;

    const top: { record: SpatialLocationRecord; score: number }[] = [];
    const pushCandidate = (rec: SpatialLocationRecord) => {
      if (layerSet && !layerSet.has(rec.layer)) return;
      let s = scoreLocation(rec, tokens, query);
      if (s < 0.22) return;
      if (
        options.focusLon !== undefined &&
        options.focusLat !== undefined &&
        Number.isFinite(options.focusLon) &&
        Number.isFinite(options.focusLat)
      ) {
        const distKm =
          haversineMeters(options.focusLon, options.focusLat, rec.lon, rec.lat) / 1000;
        s = Math.min(1, s + Math.max(0, 0.12 - distKm * 0.005));
      }

      if (top.length < size * 4) {
        top.push({ record: rec, score: s });
      } else {
        top.sort((a, b) => b.score - a.score);
        if (s > top[top.length - 1].score) {
          top[top.length - 1] = { record: rec, score: s };
        }
      }
    };

    const idxReader = await this.ensureLocationIndex();
    if (idxReader && tokens.length > 0) {
      const layerFilter = options.layers?.length === 1 ? options.layers[0] : undefined;
      const candidates = idxReader.queryCandidatesByTokens(tokens, {
        layerFilter,
        maxCandidates: 1000,
      });
      for (const rec of candidates) {
        pushCandidate(rec);
      }
    } else {
      this.forEachLocation(pushCandidate);
    }

    top.sort((a, b) => b.score - a.score);
    return customOverlayStore.mergeSearchLocations(top.slice(0, size * 2), query, options);
  }

  async reverseLocations(
    lon: number,
    lat: number,
    options: {
      size?: number;
      radiusKm?: number;
      layers?: string[];
    } = {},
  ) {
    const size = Math.min(25, Math.max(1, options.size ?? 5));
    const radiusM = (options.radiusKm ?? 3) * 1000;
    const layerSet = options.layers?.length ? new Set(options.layers) : null;

    const idxReader = await this.ensureLocationIndex();
    if (idxReader) {
      const matches = idxReader.queryRadius(lon, lat, radiusM, layerSet, size * 3);
      return customOverlayStore.mergeReverseLocations(matches, lon, lat, options);
    }

    const matches: { record: SpatialLocationRecord; distM: number }[] = [];
    this.forEachLocation((rec) => {
      if (layerSet && !layerSet.has(rec.layer)) return;
      const distM = haversineMeters(lon, lat, rec.lon, rec.lat);
      if (distM <= radiusM) {
        matches.push({ record: rec, distM });
      }
    });
    matches.sort((a, b) => a.distM - b.distM);
    return customOverlayStore.mergeReverseLocations(matches.slice(0, size * 3), lon, lat, options);
  }

  async getPois(
    filter: {
      bbox?: [[number, number], [number, number]];
      categoryIds?: number[];
      categoryGroupIds?: number[];
      names?: string[];
    } = {},
  ): Promise<SpatialLocationRecord[]> {
    const idxReader = await this.ensureLocationIndex();
    if (idxReader) {
      const osmPois = filter.bbox
        ? idxReader.queryPoisByBbox(filter.bbox, 2500)
        : idxReader.sampleByLayer('venue', 1200);
      return customOverlayStore.mergePois(osmPois, filter);
    }

    const osmPois: SpatialLocationRecord[] = [];
    this.forEachLocation((rec) => {
      if (rec.layer !== 'venue') return;
      if (filter.bbox) {
        const [[minLon, minLat], [maxLon, maxLat]] = filter.bbox;
        if (rec.lon < minLon || rec.lon > maxLon || rec.lat < minLat || rec.lat > maxLat) {
          return;
        }
      }
      osmPois.push(rec);
    });
    return customOverlayStore.mergePois(osmPois, filter);
  }

  async lookupRawOsmPois(query: string, limit = 30): Promise<SpatialLocationRecord[]> {
    const q = query.trim().toLowerCase();
    const safeLimit = Math.min(60, Math.max(1, limit));
    const idxReader = await this.ensureLocationIndex();
    let out: SpatialLocationRecord[] = [];

    if (idxReader) {
      const tokens = normalizeText(query).split(' ').filter(Boolean);
      out =
        tokens.length > 0
          ? idxReader.queryCandidatesByTokens(tokens, { layerFilter: 'venue', maxCandidates: 400 })
          : idxReader.sampleByLayer('venue', safeLimit);
      if (q) {
        out = out.filter(
          (rec) =>
            rec.layer === 'venue' &&
            (rec.name.toLowerCase().includes(q) || rec.label.toLowerCase().includes(q)),
        );
      }
    } else {
      this.forEachLocation((rec) => {
        if (rec.layer !== 'venue') return;
        if (q && !rec.name.toLowerCase().includes(q) && !rec.label.toLowerCase().includes(q)) return;
        out.push(rec);
      });
    }

    out.sort((a, b) => {
      if (q) {
        const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      return a.name.localeCompare(b.name);
    });
    return out.slice(0, safeLimit);
  }

  async lookupRawOsmStreets(query: string, limit = 30): Promise<OsmStreetCandidate[]> {
    const q = query.trim().toLowerCase();
    const safeLimit = Math.min(60, Math.max(1, limit));
    const seen = new Map<string, OsmStreetCandidate>();
    const idxReader = await this.ensureLocationIndex();

    const addStreetRec = (rec: SpatialLocationRecord) => {
      if (rec.layer !== 'street') return;
      if (q && !rec.name.toLowerCase().includes(q)) return;
      const key = `${rec.osmType === 'way' ? rec.osmId : 0}:${rec.name.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.set(key, {
          osmWayId: rec.osmType === 'way' && rec.osmId > 0 ? rec.osmId : null,
          name: rec.name,
          highway: rec.tags?.highway || 'road',
          lon: rec.lon,
          lat: rec.lat,
        });
      }
    };

    if (idxReader) {
      const tokens = normalizeText(query).split(' ').filter(Boolean);
      const recs =
        tokens.length > 0
          ? idxReader.queryCandidatesByTokens(tokens, { layerFilter: 'street', maxCandidates: 300 })
          : idxReader.sampleByLayer('street', safeLimit);
      for (const rec of recs) {
        addStreetRec(rec);
        if (seen.size >= safeLimit) break;
      }
    } else {
      this.forEachLocation(addStreetRec);
    }

    if (seen.size < safeLimit) {
      const targetNameIds = new Set<number>();
      for (let i = 0; i < this.names.length; i++) {
        const nm = this.names[i];
        if (!nm || nm === 'Akses Dermaga Feri') continue;
        if (!q || nm.toLowerCase().includes(q)) {
          targetNameIds.add(i);
        }
      }

      if (targetNameIds.size > 0) {
        const stride = Math.max(1, Math.floor(this.nodeCount / 15000));
        for (let u = 0; u < this.nodeCount && seen.size < safeLimit; u += stride) {
          const edges = this._getEdgesSync(u);
          for (const e of edges) {
            if (!targetNameIds.has(e.nameId)) continue;
            const rawName = this.names[e.nameId] ?? e.name;
            const key = `0:${rawName.toLowerCase()}`;
            if (seen.has(key)) continue;
            const n1 = this._getNodeSync(u);
            seen.set(key, {
              osmWayId: null,
              name: rawName,
              highway: e.highway,
              lon: Number(n1.lon.toFixed(6)),
              lat: Number(n1.lat.toFixed(6)),
            });
            if (seen.size >= safeLimit) break;
          }
        }
      }
    }

    return Array.from(seen.values()).slice(0, safeLimit);
  }

  async getNetworkGeoJson(
    bbox?: BoundingBox,
    limitEdges = 2500,
  ): Promise<{ type: 'FeatureCollection'; features: Record<string, unknown>[] }> {
    const features: Record<string, unknown>[] = [];
    const seenPairs = new Set<string>();

    const targetBbox = bbox ?? this.metadata.bbox;
    const minGx = Math.floor(targetBbox.minLon / this.spatialCellDeg);
    const maxGx = Math.floor(targetBbox.maxLon / this.spatialCellDeg);
    const minGy = Math.floor(targetBbox.minLat / this.spatialCellDeg);
    const maxGy = Math.floor(targetBbox.maxLat / this.spatialCellDeg);

    // Clamp viewport cell iteration efficiently without skipping populated sparse cells
    const spanCells = (maxGx - minGx + 1) * (maxGy - minGy + 1);
    const cellKeysToVisit: string[] = [];

    if (spanCells > 250) {
      for (const key of Object.keys(this.spatialCells)) {
        const sep = key.indexOf(':');
        if (sep === -1) continue;
        const gx = Number(key.slice(0, sep));
        const gy = Number(key.slice(sep + 1));
        if (gx >= minGx && gx <= maxGx && gy >= minGy && gy <= maxGy) {
          cellKeysToVisit.push(key);
        }
      }
    } else {
      for (let gx = minGx; gx <= maxGx; gx += 1) {
        for (let gy = minGy; gy <= maxGy; gy += 1) {
          const key = `${gx}:${gy}`;
          if (this.spatialCells[key]) {
            cellKeysToVisit.push(key);
          }
        }
      }
    }

    const filterResidential = spanCells > 64 && limitEdges <= 3000;

    for (const key of cellKeysToVisit) {
      const cell = this.readSpatialCell(key);
      if (!cell) continue;
      for (let i = 0; i < cell.length; i++) {
        const u = cell[i];
        const n1 = this._getNodeSync(u);
        if (
          n1.lon < targetBbox.minLon ||
          n1.lon > targetBbox.maxLon ||
          n1.lat < targetBbox.minLat ||
          n1.lat > targetBbox.maxLat
        ) {
          continue;
        }

        const edges = this._getEdgesSync(u);
        for (const e of edges) {
          if (filterResidential && e.highway === 'residential' && !e.ferry) continue;
          const pairKey = e.from < e.to ? `${e.from}-${e.to}` : `${e.to}-${e.from}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);

          const n2 = this._getNodeSync(e.to);
          features.push({
            type: 'Feature',
            properties: {
              name: e.name,
              highway: e.highway,
              maxspeed: e.maxSpeedKmh,
              toll: e.toll,
              ferry: e.ferry,
            },
            geometry: {
              type: 'LineString',
              coordinates: [
                [n1.lon, n1.lat],
                [n2.lon, n2.lat],
              ],
            },
          });
          if (features.length >= limitEdges) {
            return { type: 'FeatureCollection', features };
          }
        }
      }
    }

    return {
      type: 'FeatureCollection',
      features,
    };
  }

  async getSamplePoints(): Promise<[number, number][]> {
    if (this.samplePointsCache) return this.samplePointsCache;
    if (this.nodeCount === 0) return [this.metadata.center];

    const candidates: number[] = [];
    const ov = this.getOverlay();
    if (ov && ov.overlayToFull.length > 0) {
      candidates.push(
        ov.overlayToFull[Math.floor(ov.overlayToFull.length / 2)],
        ov.overlayToFull[Math.floor(ov.overlayToFull.length / 4)],
        ov.overlayToFull[0],
      );
    }
    const base = Math.floor(this.nodeCount / 3);
    for (let i = 0; i < Math.min(200, this.nodeCount); i++) {
      candidates.push((base + i * 7) % this.nodeCount);
    }

    for (const startIdx of candidates) {
      const startEdges = this._getEdgesSync(startIdx).filter((e) => e.allowCar);
      if (startEdges.length === 0) continue;

      const visited = new Set<number>([startIdx]);
      const queue: number[] = [startIdx];
      const order: number[] = [startIdx];

      while (queue.length > 0 && order.length < 48) {
        const u = queue.shift()!;
        for (const e of this._getEdgesSync(u)) {
          if (!e.allowCar || visited.has(e.to)) continue;
          visited.add(e.to);
          queue.push(e.to);
          order.push(e.to);
          if (order.length >= 48) break;
        }
      }

      if (order.length >= 4) {
        const p0 = this._getNodeSync(order[0]);
        const pMid = this._getNodeSync(order[Math.floor(order.length / 2)]);
        const pEnd = this._getNodeSync(order[order.length - 1]);
        this.samplePointsCache = [
          [Number(p0.lon.toFixed(6)), Number(p0.lat.toFixed(6))],
          [Number(pMid.lon.toFixed(6)), Number(pMid.lat.toFixed(6))],
          [Number(pEnd.lon.toFixed(6)), Number(pEnd.lat.toFixed(6))],
        ];
        return this.samplePointsCache;
      }
    }

    const fallbackNode = this._getNodeSync(0);
    this.samplePointsCache = [[fallbackNode.lon, fallbackNode.lat]];
    return this.samplePointsCache;
  }

  close(): void {
    this.nodesFile.close();
    this.offsetsFile.close();
    this.edgesFile.close();
    this.overlayFile?.close();
    this.overlayFile = null;
    this.overlayRevFile?.close();
    this.overlayRevFile = null;
    this.locIndex?.close();
    this.locIndex = null;
    this.spatialCache.clear();
    this.overlay = null;
    this.locationsCache = null;
    try {
      fs.closeSync(this.spatialFd);
    } catch {
      // ignore
    }
  }
}
