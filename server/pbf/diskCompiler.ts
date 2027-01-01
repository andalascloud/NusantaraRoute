import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { readOsmPbf } from '@osmix/pbf';
import type {
  BoundingBox,
  CompilePhase,
  OsmDatasetMetadata,
  SpatialLocationRecord,
} from '../types.ts';
import { buildLocationDiskIndexes } from './locIndex.ts';

const EARTH_RADIUS_M = 6371000;
export const OVERLAY_V2_MAGIC = 0x32564f00;
export const OVERLAY_REV_V2_MAGIC = 0x32525600;

export function haversineMeters(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) *
      Math.cos(lat2 * toRad) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export const HIGHWAY_CLASSES = [
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'track',
  'cycleway',
  'path',
  'footway',
  'pedestrian',
  'steps',
  'ferry',
] as const;

const HIGHWAY_TO_CODE = new Map<string, number>(
  HIGHWAY_CLASSES.map((h, i) => [h, i]),
);

// Bitmask for arterial/secondary + ferry classes (indices 0..7 and 20 in HIGHWAY_CLASSES)
const OVERLAY_HIGHWAY_MASK =
  (1 << 0) |
  (1 << 1) |
  (1 << 2) |
  (1 << 3) |
  (1 << 4) |
  (1 << 5) |
  (1 << 6) |
  (1 << 7) |
  (1 << 20);

function isOverlayEdgeFlag(flags: number): boolean {
  if ((flags & (1 << 18)) !== 0) return true;
  const hwCode = flags & 0x1f;
  return hwCode < 31 && (OVERLAY_HIGHWAY_MASK & (1 << hwCode)) !== 0;
}

const DEFAULT_HIGHWAY_SPEEDS: Record<string, number> = {
  motorway: 85,
  motorway_link: 55,
  trunk: 70,
  trunk_link: 45,
  primary: 50,
  primary_link: 35,
  secondary: 42,
  secondary_link: 30,
  tertiary: 35,
  tertiary_link: 25,
  unclassified: 30,
  residential: 25,
  living_street: 15,
  service: 18,
  track: 15,
  cycleway: 18,
  path: 12,
  footway: 5,
  pedestrian: 5,
  steps: 3,
  ferry: 24,
};

export const POI_CATEGORY_MAP: Record<
  string,
  { group: string; groupId: number; id: number; label: string }
> = {
  hospital: { group: 'healthcare', groupId: 200, id: 206, label: 'Rumah Sakit' },
  clinic: { group: 'healthcare', groupId: 200, id: 202, label: 'Klinik' },
  pharmacy: { group: 'healthcare', groupId: 200, id: 208, label: 'Apotek' },
  school: { group: 'education', groupId: 150, id: 156, label: 'Sekolah' },
  university: { group: 'education', groupId: 150, id: 158, label: 'Universitas' },
  library: { group: 'education', groupId: 150, id: 154, label: 'Perpustakaan' },
  station: { group: 'transport', groupId: 580, id: 584, label: 'Stasiun' },
  bus_station: { group: 'transport', groupId: 580, id: 581, label: 'Terminal Bus' },
  ferry_terminal: { group: 'transport', groupId: 580, id: 583, label: 'Pelabuhan Feri' },
  fuel: { group: 'transport', groupId: 580, id: 596, label: 'SPBU' },
  parking: { group: 'transport', groupId: 580, id: 601, label: 'Area Parkir' },
  restaurant: { group: 'sustenance', groupId: 560, id: 570, label: 'Restoran' },
  cafe: { group: 'sustenance', groupId: 560, id: 562, label: 'Kafe' },
  bank: { group: 'financial', groupId: 190, id: 192, label: 'Bank' },
  atm: { group: 'financial', groupId: 190, id: 191, label: 'ATM' },
  place_of_worship: { group: 'public', groupId: 400, id: 410, label: 'Tempat Ibadah' },
  townhall: { group: 'public', groupId: 400, id: 405, label: 'Kantor Pemerintahan' },
  police: { group: 'public', groupId: 400, id: 406, label: 'Kantor Polisi' },
  park: { group: 'leisure', groupId: 260, id: 280, label: 'Taman Kota' },
  stadium: { group: 'leisure', groupId: 260, id: 285, label: 'Stadion' },
  museum: { group: 'tourism', groupId: 620, id: 627, label: 'Museum' },
  monument: { group: 'tourism', groupId: 620, id: 626, label: 'Monumen' },
  hotel: { group: 'accommodation', groupId: 100, id: 108, label: 'Hotel' },
  mall: { group: 'shops', groupId: 420, id: 446, label: 'Pusat Perbelanjaan' },
  supermarket: { group: 'shops', groupId: 420, id: 518, label: 'Supermarket' },
  marketplace: { group: 'shops', groupId: 420, id: 460, label: 'Pasar' },
};

const BITSET_PAGE_BITS = 1024;
const BITSET_PAGE_BYTES = 128;
const BITSET_SLAB_PAGES = 32768; // 4 MB per slab -> zero per-page V8 Uint8Array wrapper overhead

/**
 * Slab-backed paged bitset for sparse 64-bit OSM Node IDs (1024 bits = 128 bytes per page).
 * Handles 150M+ Indonesia OSM nodes across 13-billion ID ranges within ~150-240 MB RAM.
 */
export class PagedNodeBitset {
  private pages = new Map<number, number>();
  private slabs: Uint8Array[] = [];
  private nextSlot = 0;

  add(nodeId: number): void {
    if (nodeId < 0) return;
    const pageIdx = Math.floor(nodeId / BITSET_PAGE_BITS);
    const localBit = nodeId - pageIdx * BITSET_PAGE_BITS;
    let slot = this.pages.get(pageIdx);
    if (slot === undefined) {
      slot = this.nextSlot++;
      const slabIdx = Math.floor(slot / BITSET_SLAB_PAGES);
      if (slabIdx >= this.slabs.length) {
        this.slabs.push(new Uint8Array(BITSET_SLAB_PAGES * BITSET_PAGE_BYTES));
      }
      this.pages.set(pageIdx, slot);
    }
    const slabIdx = Math.floor(slot / BITSET_SLAB_PAGES);
    const byteOff = (slot % BITSET_SLAB_PAGES) * BITSET_PAGE_BYTES + (localBit >> 3);
    this.slabs[slabIdx][byteOff] |= 1 << (localBit & 7);
  }

  has(nodeId: number): boolean {
    if (nodeId < 0) return false;
    const pageIdx = Math.floor(nodeId / BITSET_PAGE_BITS);
    const slot = this.pages.get(pageIdx);
    if (slot === undefined) return false;
    const localBit = nodeId - pageIdx * BITSET_PAGE_BITS;
    const slabIdx = Math.floor(slot / BITSET_SLAB_PAGES);
    const byteOff = (slot % BITSET_SLAB_PAGES) * BITSET_PAGE_BYTES + (localBit >> 3);
    return (this.slabs[slabIdx][byteOff] & (1 << (localBit & 7))) !== 0;
  }

  clear(): void {
    this.pages.clear();
    this.slabs.length = 0;
    this.nextSlot = 0;
  }
}

export class BufferedFileWriter {
  private fd: number;
  private buf: Buffer;
  private cursor = 0;

  constructor(filePath: string, bufferSize = 256 * 1024) {
    this.fd = fs.openSync(filePath, 'w');
    this.buf = Buffer.allocUnsafe(bufferSize);
  }

  write(data: Buffer): void {
    if (data.length === 0) return;
    if (data.length > this.buf.length) {
      this.flush();
      fs.writeSync(this.fd, data, 0, data.length);
      return;
    }
    if (this.cursor + data.length > this.buf.length) {
      this.flush();
    }
    data.copy(this.buf, this.cursor);
    this.cursor += data.length;
  }

  writeBytes(data: Uint8Array, byteLen = data.byteLength): void {
    if (byteLen === 0) return;
    if (byteLen > this.buf.length) {
      this.flush();
      fs.writeSync(this.fd, data, 0, byteLen);
      return;
    }
    if (this.cursor + byteLen > this.buf.length) {
      this.flush();
    }
    this.buf.set(byteLen === data.byteLength ? data : data.subarray(0, byteLen), this.cursor);
    this.cursor += byteLen;
  }

  flush(): void {
    if (this.cursor > 0 && this.fd !== -1) {
      fs.writeSync(this.fd, this.buf, 0, this.cursor);
      this.cursor = 0;
    }
  }

  close(): void {
    if (this.fd === -1) return;
    try {
      this.flush();
    } finally {
      try {
        fs.closeSync(this.fd);
      } catch {
        // ignore already closed
      }
      this.fd = -1;
    }
  }
}

export class ChunkedBinaryReader {
  private fd: number;
  private buf: Buffer;
  private pos = 0;
  private validLen = 0;
  private totalBytesRead = 0;
  readonly fileSize: number;

  constructor(filePath: string, chunkSize = 4 * 1024 * 1024) {
    this.fd = fs.openSync(filePath, 'r');
    this.fileSize = fs.fstatSync(this.fd).size;
    this.buf = Buffer.allocUnsafe(chunkSize);
  }

  get bytesConsumed(): number {
    return this.totalBytesRead - (this.validLen - this.pos);
  }

  ensure(byteLength: number): boolean {
    if (this.pos + byteLength <= this.validLen) return true;

    const remaining = this.validLen - this.pos;
    if (byteLength > this.buf.length) {
      const nextBuf = Buffer.allocUnsafe(Math.max(byteLength, this.buf.length * 2));
      if (remaining > 0) {
        this.buf.copy(nextBuf, 0, this.pos, this.validLen);
      }
      this.buf = nextBuf;
    } else if (remaining > 0 && this.pos > 0) {
      this.buf.copy(this.buf, 0, this.pos, this.validLen);
    }
    this.pos = 0;
    this.validLen = remaining;

    while (this.validLen < byteLength) {
      const n = fs.readSync(
        this.fd,
        this.buf,
        this.validLen,
        this.buf.length - this.validLen,
        null,
      );
      if (n === 0) break;
      this.validLen += n;
      this.totalBytesRead += n;
    }

    return this.validLen >= byteLength;
  }

  get buffer(): Buffer {
    return this.buf;
  }

  get offset(): number {
    return this.pos;
  }

  advance(bytes: number): void {
    this.pos += bytes;
  }

  close(): void {
    if (this.fd === -1) return;
    try {
      fs.closeSync(this.fd);
    } catch {
      // ignore already closed
    }
    this.fd = -1;
  }
}

async function writeTypedArrayChunked(
  filePath: string,
  arr: ArrayBufferView,
  append = false,
): Promise<void> {
  const fd = fs.openSync(filePath, append ? 'a' : 'w');
  try {
    const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const CHUNK = 16 * 1024 * 1024;
    for (let off = 0; off < view.byteLength; off += CHUNK) {
      const len = Math.min(CHUNK, view.byteLength - off);
      fs.writeSync(fd, view, off, len);
      if (off + len < view.byteLength) {
        await yieldEventLoop();
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

function appendFileChunked(destFd: number, srcPath: string, chunkBytes = 4 * 1024 * 1024): void {
  const srcFd = fs.openSync(srcPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(chunkBytes);
    while (true) {
      const n = fs.readSync(srcFd, buf, 0, buf.length, null);
      if (n === 0) break;
      fs.writeSync(destFd, buf, 0, n);
    }
  } finally {
    fs.closeSync(srcFd);
  }
}

function writeTypedArraySyncChunked(fd: number, arr: ArrayBufferView): void {
  const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  const CHUNK = 16 * 1024 * 1024;
  for (let off = 0; off < view.byteLength; off += CHUNK) {
    const len = Math.min(CHUNK, view.byteLength - off);
    fs.writeSync(fd, view, off, len);
  }
}

/**
 * Builds persistent reverse CSR file overlay_rev.bin from CSR v2 overlay.bin using sequential
 * streaming I/O so bi-directional overlay routing never stalls scanning 4KB LRU pages.
 */
export function buildOverlayReverseIndexFileSync(indexDir: string): string | null {
  const ovPath = path.join(indexDir, 'overlay.bin');
  const revPath = path.join(indexDir, 'overlay_rev.bin');
  if (!fs.existsSync(ovPath)) return null;

  let ovFd = -1;
  try {
    const stat = fs.statSync(ovPath);
    if (stat.size < 16) return null;
    ovFd = fs.openSync(ovPath, 'r');
    const head = Buffer.allocUnsafe(16);
    if (fs.readSync(ovFd, head, 0, 16, 0) < 16) return null;
    if (head.readUInt32LE(0) !== OVERLAY_V2_MAGIC || head.readUInt32LE(4) !== 2) {
      return null;
    }

    const ovNodeCount = head.readUInt32LE(8);
    const ovEdgeCount = head.readUInt32LE(12);

    if (fs.existsSync(revPath)) {
      let existingFd = -1;
      try {
        existingFd = fs.openSync(revPath, 'r');
        const rHead = Buffer.allocUnsafe(16);
        if (
          fs.readSync(existingFd, rHead, 0, 16, 0) === 16 &&
          rHead.readUInt32LE(0) === OVERLAY_REV_V2_MAGIC &&
          rHead.readUInt32LE(4) === 2 &&
          rHead.readUInt32LE(8) === ovNodeCount &&
          rHead.readUInt32LE(12) === ovEdgeCount
        ) {
          return revPath;
        }
      } finally {
        if (existingFd !== -1) fs.closeSync(existingFd);
      }
    }

    const offsetsStart = 16 + ovNodeCount * 4;
    const edgesStart = offsetsStart + (ovNodeCount + 1) * 4;
    const ovAdjOffsets = new Uint32Array(ovNodeCount + 1);
    const offBytes = (ovNodeCount + 1) * 4;
    const offView = new Uint8Array(ovAdjOffsets.buffer);
    let offRead = 0;
    while (offRead < offBytes) {
      const n = fs.readSync(ovFd, offView, offRead, offBytes - offRead, offsetsStart + offRead);
      if (n <= 0) break;
      offRead += n;
    }

    const inCounts = new Uint32Array(ovNodeCount);
    const readBuf = Buffer.allocUnsafe(4 * 1024 * 1024);
    let edgeBytePos = edgesStart;
    let remainingEdges = ovEdgeCount;
    let carryBytes = 0;
    while (remainingEdges > 0) {
      const maxRead = Math.min(readBuf.length - carryBytes, remainingEdges * 16 - carryBytes);
      if (maxRead <= 0) break;
      const n = fs.readSync(ovFd, readBuf, carryBytes, maxRead, edgeBytePos);
      if (n <= 0) break;
      edgeBytePos += n;
      const total = carryBytes + n;
      const fullRecords = Math.floor(total / 16);
      for (let i = 0; i < fullRecords; i++) {
        const toOv = readBuf.readUInt32LE(i * 16);
        if (toOv < ovNodeCount) inCounts[toOv]++;
      }
      remainingEdges -= fullRecords;
      const consumed = fullRecords * 16;
      carryBytes = total - consumed;
      if (carryBytes > 0) {
        readBuf.copy(readBuf, 0, consumed, total);
      }
    }

    const revOffsets = new Uint32Array(ovNodeCount + 1);
    for (let i = 0; i < ovNodeCount; i++) {
      revOffsets[i + 1] = revOffsets[i] + inCounts[i];
    }

    const revTmpPath = path.join(indexDir, `overlay_rev.tmp.${process.pid}`);
    const revHeader = Buffer.allocUnsafe(16);
    revHeader.writeUInt32LE(OVERLAY_REV_V2_MAGIC, 0);
    revHeader.writeUInt32LE(2, 4);
    revHeader.writeUInt32LE(ovNodeCount, 8);
    revHeader.writeUInt32LE(ovEdgeCount, 12);

    if (ovEdgeCount === 0) {
      const outFd = fs.openSync(revTmpPath, 'w');
      try {
        fs.writeSync(outFd, revHeader);
        writeTypedArraySyncChunked(outFd, revOffsets);
      } finally {
        fs.closeSync(outFd);
      }
      fs.renameSync(revTmpPath, revPath);
      return revPath;
    }

    if (ovEdgeCount <= 4_000_000) {
      const revEdges = new Uint32Array(ovEdgeCount * 4);
      const cursor = new Uint32Array(revOffsets);

      let curU = 0;
      let curE = 0;
      let pos = edgesStart;
      let rem = ovEdgeCount;
      let carry = 0;
      while (rem > 0) {
        const maxR = Math.min(readBuf.length - carry, rem * 16 - carry);
        if (maxR <= 0) break;
        const n = fs.readSync(ovFd, readBuf, carry, maxR, pos);
        if (n <= 0) break;
        pos += n;
        const total = carry + n;
        const recs = Math.floor(total / 16);
        for (let i = 0; i < recs; i++) {
          while (curU < ovNodeCount && curE >= ovAdjOffsets[curU + 1]) curU++;
          const base = i * 16;
          const toOv = readBuf.readUInt32LE(base);
          const dist = readBuf.readUInt32LE(base + 4);
          const nameId = readBuf.readUInt32LE(base + 8);
          const flags = readBuf.readUInt32LE(base + 12);
          if (toOv < ovNodeCount) {
            const slot = cursor[toOv]++ * 4;
            revEdges[slot] = curU;
            revEdges[slot + 1] = dist;
            revEdges[slot + 2] = nameId;
            revEdges[slot + 3] = flags;
          }
          curE++;
        }
        rem -= recs;
        const consumed = recs * 16;
        carry = total - consumed;
        if (carry > 0) readBuf.copy(readBuf, 0, consumed, total);
      }

      const outFd = fs.openSync(revTmpPath, 'w');
      try {
        fs.writeSync(outFd, revHeader);
        writeTypedArraySyncChunked(outFd, revOffsets);
        writeTypedArraySyncChunked(outFd, revEdges);
      } finally {
        fs.closeSync(outFd);
      }
      fs.renameSync(revTmpPath, revPath);
      return revPath;
    }

    // Partitioned streaming reverse build for huge national overlays (>4M edges)
    const PARTS = 8;
    const partStride = Math.max(1, Math.ceil(ovNodeCount / PARTS));
    const partPaths = Array.from({ length: PARTS }, (_, p) =>
      path.join(indexDir, `ov_rev_p${p}.${process.pid}.tmp`),
    );
    const writers = partPaths.map((p) => new BufferedFileWriter(p, 256 * 1024));
    const tmpEdge = Buffer.allocUnsafe(20);
    try {
      let curU = 0;
      let curE = 0;
      let pos = edgesStart;
      let rem = ovEdgeCount;
      let carry = 0;
      while (rem > 0) {
        const maxR = Math.min(readBuf.length - carry, rem * 16 - carry);
        if (maxR <= 0) break;
        const n = fs.readSync(ovFd, readBuf, carry, maxR, pos);
        if (n <= 0) break;
        pos += n;
        const total = carry + n;
        const recs = Math.floor(total / 16);
        for (let i = 0; i < recs; i++) {
          while (curU < ovNodeCount && curE >= ovAdjOffsets[curU + 1]) curU++;
          const base = i * 16;
          const toOv = readBuf.readUInt32LE(base);
          if (toOv < ovNodeCount) {
            const partIdx = Math.min(PARTS - 1, Math.floor(toOv / partStride));
            tmpEdge.writeUInt32LE(toOv, 0);
            tmpEdge.writeUInt32LE(curU, 4);
            tmpEdge.writeUInt32LE(readBuf.readUInt32LE(base + 4), 8);
            tmpEdge.writeUInt32LE(readBuf.readUInt32LE(base + 8), 12);
            tmpEdge.writeUInt32LE(readBuf.readUInt32LE(base + 12), 16);
            writers[partIdx].write(tmpEdge);
          }
          curE++;
        }
        rem -= recs;
        const consumed = recs * 16;
        carry = total - consumed;
        if (carry > 0) readBuf.copy(readBuf, 0, consumed, total);
      }
      for (const w of writers) w.close();

      const outFd = fs.openSync(revTmpPath, 'w');
      try {
        fs.writeSync(outFd, revHeader);
        writeTypedArraySyncChunked(outFd, revOffsets);

        for (let p = 0; p < PARTS; p++) {
          const nodeStart = p * partStride;
          const nodeEnd = Math.min(ovNodeCount, nodeStart + partStride);
          if (nodeStart < nodeEnd) {
            const baseOff = revOffsets[nodeStart];
            const partEdgeCnt = revOffsets[nodeEnd] - baseOff;
            if (partEdgeCnt > 0) {
              const partArr = new Uint32Array(partEdgeCnt * 4);
              const cursor = new Uint32Array(nodeEnd - nodeStart);
              for (let n = nodeStart; n < nodeEnd; n++) {
                cursor[n - nodeStart] = revOffsets[n] - baseOff;
              }
              const pReader = new ChunkedBinaryReader(partPaths[p], 4 * 1024 * 1024);
              try {
                while (pReader.ensure(20)) {
                  const o = pReader.offset;
                  const toOv = pReader.buffer.readUInt32LE(o);
                  const fromOv = pReader.buffer.readUInt32LE(o + 4);
                  const dist = pReader.buffer.readUInt32LE(o + 8);
                  const nameId = pReader.buffer.readUInt32LE(o + 12);
                  const flags = pReader.buffer.readUInt32LE(o + 16);
                  pReader.advance(20);
                  const slot = cursor[toOv - nodeStart]++ * 4;
                  partArr[slot] = fromOv;
                  partArr[slot + 1] = dist;
                  partArr[slot + 2] = nameId;
                  partArr[slot + 3] = flags;
                }
              } finally {
                pReader.close();
              }
              writeTypedArraySyncChunked(outFd, partArr);
            }
          }
          try {
            fs.unlinkSync(partPaths[p]);
          } catch {
            // ignore
          }
        }
      } finally {
        fs.closeSync(outFd);
      }
      fs.renameSync(revTmpPath, revPath);
      return revPath;
    } finally {
      for (const w of writers) w.close();
      for (const p of partPaths) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    return null;
  } finally {
    if (ovFd !== -1) {
      try {
        fs.closeSync(ovFd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Iterative in-place quicksort on parallel TypedArrays (nodeOsmIds, nodeCoordsRaw)
 * using zero JS heap objects and bounded stack.
 */
function sortNodesInPlace(osmIds: BigInt64Array, coords: Int32Array): void {
  const n = osmIds.length;
  if (n <= 1) return;

  const swap = (i: number, j: number) => {
    if (i === j) return;
    const tmpId = osmIds[i];
    osmIds[i] = osmIds[j];
    osmIds[j] = tmpId;

    const i2 = i * 2;
    const j2 = j * 2;
    const tmpLon = coords[i2];
    const tmpLat = coords[i2 + 1];
    coords[i2] = coords[j2];
    coords[i2 + 1] = coords[j2 + 1];
    coords[j2] = tmpLon;
    coords[j2 + 1] = tmpLat;
  };

  const stackLo: number[] = [0];
  const stackHi: number[] = [n - 1];

  while (stackLo.length > 0) {
    const lo = stackLo.pop()!;
    const hi = stackHi.pop()!;
    if (hi <= lo) continue;

    if (hi - lo <= 24) {
      for (let i = lo + 1; i <= hi; i++) {
        const keyId = osmIds[i];
        const keyLon = coords[i * 2];
        const keyLat = coords[i * 2 + 1];
        let j = i - 1;
        while (j >= lo && osmIds[j] > keyId) {
          osmIds[j + 1] = osmIds[j];
          coords[(j + 1) * 2] = coords[j * 2];
          coords[(j + 1) * 2 + 1] = coords[j * 2 + 1];
          j--;
        }
        osmIds[j + 1] = keyId;
        coords[(j + 1) * 2] = keyLon;
        coords[(j + 1) * 2 + 1] = keyLat;
      }
      continue;
    }

    const mid = (lo + hi) >>> 1;
    if (osmIds[mid] < osmIds[lo]) swap(lo, mid);
    if (osmIds[hi] < osmIds[lo]) swap(lo, hi);
    if (osmIds[mid] < osmIds[hi]) swap(mid, hi);
    const pivot = osmIds[hi];

    let i = lo;
    let gt = hi;
    let k = lo;
    while (k <= gt) {
      const v = osmIds[k];
      if (v < pivot) {
        swap(i, k);
        i++;
        k++;
      } else if (v > pivot) {
        swap(k, gt);
        gt--;
      } else {
        k++;
      }
    }

    if (i - 1 - lo > hi - (gt + 1)) {
      if (lo < i - 1) {
        stackLo.push(lo);
        stackHi.push(i - 1);
      }
      if (gt + 1 < hi) {
        stackLo.push(gt + 1);
        stackHi.push(hi);
      }
    } else {
      if (gt + 1 < hi) {
        stackLo.push(gt + 1);
        stackHi.push(hi);
      }
      if (lo < i - 1) {
        stackLo.push(lo);
        stackHi.push(i - 1);
      }
    }
  }
}

export function packEdgeFlags(params: {
  highwayCode: number;
  maxSpeedKmh: number;
  allowCar: boolean;
  allowHgv: boolean;
  allowBike: boolean;
  allowFoot: boolean;
  toll: boolean;
  ferry: boolean;
  motorway: boolean;
  roundabout: boolean;
}): number {
  let f = 0;
  f |= params.highwayCode & 0x1f;
  f |= (Math.min(255, Math.max(1, Math.round(params.maxSpeedKmh))) & 0xff) << 5;
  if (params.allowCar) f |= 1 << 13;
  if (params.allowHgv) f |= 1 << 14;
  if (params.allowBike) f |= 1 << 15;
  if (params.allowFoot) f |= 1 << 16;
  if (params.toll) f |= 1 << 17;
  if (params.ferry) f |= 1 << 18;
  if (params.motorway) f |= 1 << 19;
  if (params.roundabout) f |= 1 << 20;
  return f >>> 0;
}

export function unpackEdgeFlags(flags: number) {
  const hwCode = flags & 0x1f;
  return {
    highway: HIGHWAY_CLASSES[hwCode] ?? 'unclassified',
    maxSpeedKmh: (flags >>> 5) & 0xff,
    allowCar: (flags & (1 << 13)) !== 0,
    allowHgv: (flags & (1 << 14)) !== 0,
    allowBike: (flags & (1 << 15)) !== 0,
    allowFoot: (flags & (1 << 16)) !== 0,
    toll: (flags & (1 << 17)) !== 0,
    ferry: (flags & (1 << 18)) !== 0,
    motorway: (flags & (1 << 19)) !== 0,
    roundabout: (flags & (1 << 20)) !== 0,
  };
}

export function parseMaxSpeed(raw?: string, highway?: string): number {
  if (raw) {
    const num = Number.parseFloat(raw);
    if (Number.isFinite(num) && num > 0 && num <= 140) {
      return raw.toLowerCase().includes('mph') ? Math.round(num * 1.60934) : num;
    }
  }
  return DEFAULT_HIGHWAY_SPEEDS[highway ?? ''] ?? 30;
}

export function classifyRoadPermissions(tags: Record<string, string>, forceFerry: boolean) {
  const highway = tags.highway ?? '';
  const route = tags.route ?? '';
  const isFerry = forceFerry || route === 'ferry';

  if (!highway && !isFerry) return null;

  // Mandatory inter-island ferry support across ALL profiles unless explicitly forbidden
  if (isFerry) {
    if (tags.access === 'no') return null;
    return {
      highway: 'ferry',
      highwayCode: HIGHWAY_TO_CODE.get('ferry') ?? 20,
      allowCar: true,
      allowHgv: true,
      allowBike: true,
      allowFoot: true,
      isFerry: true,
      isMotorway: false,
      isToll: tags.toll === 'yes',
      isRoundabout: false,
    };
  }

  const hwCode = HIGHWAY_TO_CODE.get(highway);
  if (hwCode === undefined) {
    if (highway === 'road' || highway === 'bus_guideway') {
      return classifyRoadPermissions({ ...tags, highway: 'unclassified' }, false);
    }
    return null;
  }

  const motorVehicleDenied =
    tags.motor_vehicle === 'no' ||
    tags.access === 'no' ||
    tags.access === 'private';

  const carHighways = new Set([
    'motorway',
    'motorway_link',
    'trunk',
    'trunk_link',
    'primary',
    'primary_link',
    'secondary',
    'secondary_link',
    'tertiary',
    'tertiary_link',
    'unclassified',
    'residential',
    'living_street',
    'service',
  ]);

  const hgvDeniedHighways = new Set([
    'living_street',
    'service',
    'track',
    'cycleway',
    'path',
    'footway',
    'pedestrian',
    'steps',
  ]);

  const bikeHighways = new Set([
    'trunk',
    'trunk_link',
    'primary',
    'primary_link',
    'secondary',
    'secondary_link',
    'tertiary',
    'tertiary_link',
    'unclassified',
    'residential',
    'living_street',
    'service',
    'track',
    'cycleway',
    'path',
  ]);

  const footHighways = new Set([
    'trunk',
    'trunk_link',
    'primary',
    'primary_link',
    'secondary',
    'secondary_link',
    'tertiary',
    'tertiary_link',
    'unclassified',
    'residential',
    'living_street',
    'service',
    'track',
    'path',
    'footway',
    'pedestrian',
    'steps',
  ]);

  const allowCar =
    !motorVehicleDenied && carHighways.has(highway) && tags.motorcar !== 'no';
  const allowHgv =
    !motorVehicleDenied &&
    carHighways.has(highway) &&
    !hgvDeniedHighways.has(highway) &&
    tags.hgv !== 'no';
  const allowBike =
    tags.bicycle !== 'no' &&
    (bikeHighways.has(highway) ||
      tags.bicycle === 'yes' ||
      tags.bicycle === 'designated');
  const allowFoot =
    tags.foot !== 'no' &&
    (footHighways.has(highway) ||
      tags.foot === 'yes' ||
      tags.foot === 'designated');

  if (!allowCar && !allowHgv && !allowBike && !allowFoot) {
    return null;
  }

  return {
    highway,
    highwayCode: hwCode,
    allowCar,
    allowHgv,
    allowBike,
    allowFoot,
    isFerry: false,
    isMotorway: highway === 'motorway' || highway === 'motorway_link',
    isToll: tags.toll === 'yes' || highway === 'motorway',
    isRoundabout: tags.junction === 'roundabout',
  };
}

export function classifyLocationRecord(
  osmId: number,
  osmType: 'node' | 'way',
  lon: number,
  lat: number,
  tags: Record<string, string>,
): SpatialLocationRecord | null {
  const name = tags.name || tags['addr:street'];
  if (!name) return null;

  const poiKey =
    tags.amenity ||
    tags.railway ||
    tags.tourism ||
    tags.leisure ||
    tags.shop ||
    (tags.highway === 'bus_stop' ? 'bus_station' : '');

  const mappedPoi = poiKey ? POI_CATEGORY_MAP[poiKey] : undefined;
  const isAddress = Boolean(tags['addr:street'] || tags['addr:housenumber']);
  const isPlace = Boolean(tags.place);
  const isMajorRoad = Boolean(
    tags.highway &&
      tags.name &&
      (tags.highway === 'motorway' ||
        tags.highway === 'trunk' ||
        tags.highway === 'primary' ||
        tags.highway === 'secondary' ||
        tags.highway === 'tertiary' ||
        tags.route === 'ferry'),
  );

  if (!mappedPoi && !isAddress && !isPlace && !isMajorRoad) {
    return null;
  }

  const street = tags['addr:street'] || (tags.highway ? tags.name : undefined);
  const housenumber = tags['addr:housenumber'];
  const district = tags['addr:suburb'] || tags['addr:district'] || tags.is_in;
  const city = tags['addr:city'] || (isPlace ? tags.name : undefined);
  const country = tags['addr:country'] || 'Indonesia';

  const labelParts = [name];
  if (housenumber && tags['addr:street'] && name !== tags['addr:street']) {
    labelParts.push(housenumber);
  }
  if (street && name !== street) {
    labelParts.push(street);
  }
  if (district) labelParts.push(district);
  if (city && city !== name) labelParts.push(city);

  const layer = mappedPoi
    ? 'venue'
    : isAddress
      ? 'address'
      : isPlace
        ? 'locality'
        : 'street';

  return {
    id: `${osmType}:${osmId}`,
    osmId,
    osmType,
    name,
    label: labelParts.join(', '),
    lon: Number(lon.toFixed(6)),
    lat: Number(lat.toFixed(6)),
    layer,
    street,
    housenumber,
    district,
    city,
    country,
    categoryGroup: mappedPoi?.group ?? (isAddress ? 'address' : isPlace ? 'locality' : 'street'),
    categoryId: mappedPoi?.id ?? (isAddress ? 10 : isPlace ? 5 : 1),
    categoryName: mappedPoi?.label ?? (isAddress ? 'Alamat' : isPlace ? 'Wilayah' : 'Jalan'),
    tags,
  };
}

function binarySearchBigInt(arr: BigInt64Array, target: bigint): number {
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

export function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function packSpatialKey(gx: number, gy: number): number {
  return (gx + 4096) * 65536 + (gy + 4096);
}

export function createByteCountingStream(
  filePath: string,
  onBytes: (totalRead: number) => void,
): ReadableStream<Uint8Array> {
  let bytesRead = 0;
  const nodeStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  return webStream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytesRead += chunk.byteLength;
        onBytes(bytesRead);
        controller.enqueue(chunk);
      },
    }),
  );
}

export interface CompileProgressUpdate {
  phase: CompilePhase;
  progressPercent: number;
  message: string;
  processedWays?: number;
  processedNodes?: number;
  ferryWays?: number;
}

/**
 * Out-of-Core Streaming PBF Compiler designed to index national-scale datasets
 * (e.g. 1.6 GB indonesia-latest.osm.pbf with 45M+ routable nodes and 90M+ edges)
 * within strict 4 GiB container RAM using partitioned disk CSR scatter & Overlay v2.
 */
export async function compileOsmPbfToDiskIndex(options: {
  pbfPath: string;
  indexDir: string;
  id: string;
  name: string;
  filename: string;
  isBuiltIn: boolean;
  onProgress?: (update: CompileProgressUpdate) => void;
}): Promise<OsmDatasetMetadata> {
  const { pbfPath, indexDir, id, name, filename, isBuiltIn, onProgress } = options;
  await fs.promises.mkdir(indexDir, { recursive: true });
  const stat = await fs.promises.stat(pbfPath);
  const pbfFileSize = Math.max(1, stat.size);

  const report = (u: CompileProgressUpdate) => {
    onProgress?.(u);
  };

  const waysTmpPath = path.join(indexDir, 'ways.tmp.bin');
  const nodesTmpPath = path.join(indexDir, 'nodes.tmp.bin');
  const resolvedWaysTmpPath = path.join(indexDir, 'resolved_ways.tmp.bin');
  const ovEdgesTmpPath = path.join(indexDir, 'ov_edges.tmp.bin');
  const namesJsonPath = path.join(indexDir, 'names.json');
  const locationsPath = path.join(indexDir, 'locations.ndjson');

  const cleanupTempFiles = async () => {
    await fs.promises.unlink(waysTmpPath).catch(() => undefined);
    await fs.promises.unlink(nodesTmpPath).catch(() => undefined);
    await fs.promises.unlink(resolvedWaysTmpPath).catch(() => undefined);
    await fs.promises.unlink(ovEdgesTmpPath).catch(() => undefined);
    for (let p = 0; p < 32; p++) {
      await fs.promises
        .unlink(path.join(indexDir, `edge_part_${p}.tmp`))
        .catch(() => undefined);
    }
  };

  const usedNodes = new PagedNodeBitset();
  const ferryRelationWayIds = new Set<number>();
  const decoder = new TextDecoder();

  let waysWriter: BufferedFileWriter | null = null;
  let nodesTmpWriter: BufferedFileWriter | null = null;
  let locationsWriter: BufferedFileWriter | null = null;
  let resolvedWriter: BufferedFileWriter | null = null;
  let ovWriter: BufferedFileWriter | null = null;
  const partWriters: BufferedFileWriter[] = [];
  const activeReaders: ChunkedBinaryReader[] = [];

  try {
    // Reserve bridge street name ID at index 0 before freeing nameToId after Pass 1
    const nameToId = new Map<string, number>();
    const namesList: string[] = [];
    const internName = (s: string): number => {
      const existing = nameToId.get(s);
      if (existing !== undefined) return existing;
      const idx = namesList.length;
      namesList.push(s);
      nameToId.set(s, idx);
      return idx;
    };
    const bridgeNameId = internName('Akses Dermaga Feri');

    let waysCount = 0;
    let keptWays = 0;
    let ferryWays = 0;
    let headerSource = 'OpenStreetMap PBF';
    let headerBBox: BoundingBox | null = null;

    report({
      phase: 'pass1_ways',
      progressPercent: 5,
      message: 'Pass 1: Menyaring segmen jalan dan jalur feri lintas pulau...',
      processedWays: 0,
      ferryWays: 0,
    });

    // PASS 1: Scan relations (for route=ferry) and ways -> ways.tmp.bin
    waysWriter = new BufferedFileWriter(waysTmpPath, 256 * 1024);
    let recScratch = Buffer.allocUnsafe(4096);
    let pass1Bytes = 0;

    {
      const webStream = createByteCountingStream(pbfPath, (b) => {
        pass1Bytes = b;
      });
      const { header, blocks } = await readOsmPbf(webStream);
      if (header.source || header.writingprogram) {
        headerSource = header.source || header.writingprogram || headerSource;
      }
      if (header.bbox) {
        headerBBox = {
          minLon: header.bbox.left,
          minLat: header.bbox.bottom,
          maxLon: header.bbox.right,
          maxLat: header.bbox.top,
        };
      }

      let blockIdx = 0;
      for await (const block of blocks) {
        blockIdx++;
        if (blockIdx % 120 === 0) {
          await yieldEventLoop();
          const pct = Math.min(39, 5 + Math.round((pass1Bytes / pbfFileSize) * 34));
          report({
            phase: 'pass1_ways',
            progressPercent: pct,
            message: `Pass 1: Blok #${blockIdx.toLocaleString('id-ID')} (${keptWays.toLocaleString('id-ID')} jalan/feri tersaring)...`,
            processedWays: waysCount,
            ferryWays,
          });
        }

        let hasWaysOrRels = false;
        for (const group of block.primitivegroup) {
          if (group.ways.length > 0 || group.relations.length > 0) {
            hasWaysOrRels = true;
            break;
          }
        }
        if (!hasWaysOrRels) continue;

        const stringTable = block.stringtable.map((buf) => decoder.decode(buf));

        for (const group of block.primitivegroup) {
          for (const rel of group.relations) {
            const tags: Record<string, string> = {};
            for (let i = 0; i < rel.keys.length; i++) {
              const k = stringTable[rel.keys[i]];
              const v = stringTable[rel.vals[i]];
              if (k && v !== undefined) tags[k] = v;
            }
            if (tags.route === 'ferry') {
              let accMem = 0;
              for (let i = 0; i < rel.memids.length; i++) {
                accMem += rel.memids[i];
                if (rel.types[i] === 1) {
                  ferryRelationWayIds.add(accMem);
                }
              }
            }
          }

          for (const way of group.ways) {
            waysCount++;
            if (way.refs.length < 2) continue;

            const tags: Record<string, string> = {};
            for (let i = 0; i < way.keys.length; i++) {
              const k = stringTable[way.keys[i]];
              const v = stringTable[way.vals[i]];
              if (k && v !== undefined) tags[k] = v;
            }

            const forceFerry = ferryRelationWayIds.has(way.id);
            const perms = classifyRoadPermissions(tags, forceFerry);
            if (!perms) continue;

            if (perms.isFerry) ferryWays++;

            const maxSpeedKmh = parseMaxSpeed(tags.maxspeed, perms.highway);
            const roadName =
              tags.name ||
              tags.ref ||
              (perms.isFerry ? 'Penyeberangan Feri Lintas Pulau' : `Jalan (${perms.highway})`);
            const nameId = internName(roadName);

            const onewayTag = tags.oneway;
            const isReverseOneway = onewayTag === '-1' || onewayTag === 'reverse';
            const isForwardOneway =
              !perms.isFerry &&
              (onewayTag === 'yes' ||
                onewayTag === 'true' ||
                onewayTag === '1' ||
                perms.isMotorway ||
                perms.isRoundabout);

            const allowReverseVehicle = !isForwardOneway && !isReverseOneway;
            const allowForwardVehicle = !isReverseOneway;

            const flagsForward = packEdgeFlags({
              highwayCode: perms.highwayCode,
              maxSpeedKmh,
              allowCar: perms.allowCar && allowForwardVehicle,
              allowHgv: perms.allowHgv && allowForwardVehicle,
              allowBike:
                perms.allowBike &&
                (allowForwardVehicle || tags['oneway:bicycle'] === 'no'),
              allowFoot: perms.allowFoot,
              toll: perms.isToll,
              ferry: perms.isFerry,
              motorway: perms.isMotorway,
              roundabout: perms.isRoundabout,
            });

            const canTraverseReverse =
              allowReverseVehicle ||
              isReverseOneway ||
              perms.allowFoot ||
              perms.allowBike ||
              perms.isFerry;

            const flagsReverse = canTraverseReverse
              ? packEdgeFlags({
                  highwayCode: perms.highwayCode,
                  maxSpeedKmh,
                  allowCar:
                    perms.allowCar && (allowReverseVehicle || isReverseOneway || perms.isFerry),
                  allowHgv:
                    perms.allowHgv && (allowReverseVehicle || isReverseOneway || perms.isFerry),
                  allowBike:
                    perms.allowBike &&
                    (allowReverseVehicle ||
                      isReverseOneway ||
                      perms.isFerry ||
                      tags['oneway:bicycle'] === 'no'),
                  allowFoot: perms.allowFoot,
                  toll: perms.isToll,
                  ferry: perms.isFerry,
                  motorway: perms.isMotorway,
                  roundabout: perms.isRoundabout,
                })
              : 0;

            const refCount = way.refs.length;
            const needed = 16 + refCount * 8;
            if (needed > recScratch.length) {
              recScratch = Buffer.allocUnsafe(needed);
            }
            recScratch.writeUInt32LE(flagsForward, 0);
            recScratch.writeUInt32LE(flagsReverse, 4);
            recScratch.writeUInt32LE(nameId, 8);
            recScratch.writeUInt32LE(refCount, 12);

            let accRef = 0;
            for (let i = 0; i < refCount; i++) {
              accRef += way.refs[i];
              usedNodes.add(accRef);
              recScratch.writeDoubleLE(accRef, 16 + i * 8);
            }

            waysWriter.writeBytes(recScratch, needed);
            keptWays++;
          }
        }
      }
    }

    waysWriter.close();
    waysWriter = null;
    ferryRelationWayIds.clear();

    // Flush names.json immediately and free nameToId before Pass 2
    await fs.promises.writeFile(namesJsonPath, JSON.stringify(namesList));
    nameToId.clear();
    namesList.length = 0;

    report({
      phase: 'pass2_nodes',
      progressPercent: 40,
      message: `Pass 2: Mengindeks koordinat node jalan (${keptWays.toLocaleString('id-ID')} segmen way) dan POI/alamat...`,
      processedWays: waysCount,
      ferryWays,
    });

    // PASS 2: Stream nodes matching usedNodes -> nodes.tmp.bin + extract POIs/locations
    nodesTmpWriter = new BufferedFileWriter(nodesTmpPath, 256 * 1024);
    locationsWriter = new BufferedFileWriter(locationsPath, 128 * 1024);

    let totalNodes = 0;
    let routableNodesCount = 0;
    let poiCount = 0;
    let addressCount = 0;

    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;

    const tempNodeRec = Buffer.allocUnsafe(16);
    let pass2Bytes = 0;

    {
      const webStream = createByteCountingStream(pbfPath, (b) => {
        pass2Bytes = b;
      });
      const { blocks } = await readOsmPbf(webStream);

      let blockIdx = 0;
      for await (const block of blocks) {
        blockIdx++;
        if (blockIdx % 120 === 0) {
          await yieldEventLoop();
          const pct = Math.min(74, 40 + Math.round((pass2Bytes / pbfFileSize) * 34));
          report({
            phase: 'pass2_nodes',
            progressPercent: pct,
            message: `Pass 2: Membaca ${totalNodes.toLocaleString('id-ID')} node (${routableNodesCount.toLocaleString('id-ID')} node graf jalan)...`,
            processedWays: waysCount,
            processedNodes: totalNodes,
            ferryWays,
          });
        }

        const granularity = block.granularity ?? 1e7;
        const latOffset = block.lat_offset ?? 0;
        const lonOffset = block.lon_offset ?? 0;

        let stringTable: string[] | null = null;
        const getStrings = () => {
          if (!stringTable) {
            stringTable = block.stringtable.map((buf) => decoder.decode(buf));
          }
          return stringTable;
        };

        for (const group of block.primitivegroup) {
          for (const node of group.nodes) {
            totalNodes++;
            const lat = latOffset + node.lat / granularity;
            const lon = lonOffset + node.lon / granularity;
            if (lon < minLon) minLon = lon;
            if (lat < minLat) minLat = lat;
            if (lon > maxLon) maxLon = lon;
            if (lat > maxLat) maxLat = lat;

            if (usedNodes.has(node.id)) {
              tempNodeRec.writeBigInt64LE(BigInt(node.id), 0);
              tempNodeRec.writeInt32LE(Math.round(lon * 1e7), 8);
              tempNodeRec.writeInt32LE(Math.round(lat * 1e7), 12);
              nodesTmpWriter.write(tempNodeRec);
              routableNodesCount++;
            }

            if (node.keys.length > 0) {
              const st = getStrings();
              const tags: Record<string, string> = {};
              for (let i = 0; i < node.keys.length; i++) {
                const k = st[node.keys[i]];
                const v = st[node.vals[i]];
                if (k && v !== undefined) tags[k] = v;
              }
              const loc = classifyLocationRecord(node.id, 'node', lon, lat, tags);
              if (loc) {
                locationsWriter.write(Buffer.from(JSON.stringify(loc) + '\n', 'utf8'));
                if (loc.layer === 'venue') poiCount++;
                if (loc.layer === 'address') addressCount++;
              }
            }
          }

          if (group.dense) {
            const d = group.dense;
            let accId = 0;
            let accLat = 0;
            let accLon = 0;
            let kvCursor = 0;
            const hasKv = d.keys_vals.length > 0;

            for (let i = 0; i < d.id.length; i++) {
              totalNodes++;
              accId += d.id[i];
              accLat += d.lat[i];
              accLon += d.lon[i];

              const lat = latOffset + accLat / granularity;
              const lon = lonOffset + accLon / granularity;
              if (lon < minLon) minLon = lon;
              if (lat < minLat) minLat = lat;
              if (lon > maxLon) maxLon = lon;
              if (lat > maxLat) maxLat = lat;

              if (usedNodes.has(accId)) {
                tempNodeRec.writeBigInt64LE(BigInt(accId), 0);
                tempNodeRec.writeInt32LE(Math.round(lon * 1e7), 8);
                tempNodeRec.writeInt32LE(Math.round(lat * 1e7), 12);
                nodesTmpWriter.write(tempNodeRec);
                routableNodesCount++;
              }

              if (hasKv) {
                const tags: Record<string, string> = {};
                let hasTags = false;
                let st: string[] | null = null;
                while (kvCursor < d.keys_vals.length) {
                  const keyIdx = d.keys_vals[kvCursor++];
                  if (keyIdx === 0) break;
                  const valIdx = d.keys_vals[kvCursor++];
                  if (!st) st = getStrings();
                  const k = st[keyIdx];
                  const v = st[valIdx];
                  if (k && v !== undefined) {
                    tags[k] = v;
                    hasTags = true;
                  }
                }
                if (hasTags) {
                  const loc = classifyLocationRecord(accId, 'node', lon, lat, tags);
                  if (loc) {
                    locationsWriter.write(Buffer.from(JSON.stringify(loc) + '\n', 'utf8'));
                    if (loc.layer === 'venue') poiCount++;
                    if (loc.layer === 'address') addressCount++;
                  }
                }
              }
            }
          }
        }
      }
    }

    nodesTmpWriter.close();
    nodesTmpWriter = null;
    locationsWriter.close();
    locationsWriter = null;
    usedNodes.clear();

    if (routableNodesCount === 0) {
      throw new Error('Tidak ditemukan segmen jalan atau feri yang dapat dirutekan pada file PBF.');
    }

    report({
      phase: 'pass3_csr',
      progressPercent: 75,
      message: `Pass 3a: Memuat & mengurutkan ${routableNodesCount.toLocaleString('id-ID')} node graf jalan...`,
      processedWays: waysCount,
      processedNodes: totalNodes,
      ferryWays,
    });
    await yieldEventLoop();

    // PASS 3 Step 1: Stream nodes.tmp.bin in 4 MB chunks into TypedArrays (zero JS objects)
    let nodeOsmIds: BigInt64Array | null = new BigInt64Array(routableNodesCount);
    let nodeCoordsRaw: Int32Array | null = new Int32Array(routableNodesCount * 2);

    {
      const reader = new ChunkedBinaryReader(nodesTmpPath, 4 * 1024 * 1024);
      activeReaders.push(reader);
      let alreadySorted = true;
      let prevId = -1n;

      for (let i = 0; i < routableNodesCount; i++) {
        if (!reader.ensure(16)) {
          throw new Error('File sementara node terpotong saat kompilasi Pass 3.');
        }
        const off = reader.offset;
        const oid = reader.buffer.readBigInt64LE(off);
        const lonI = reader.buffer.readInt32LE(off + 8);
        const latI = reader.buffer.readInt32LE(off + 12);
        reader.advance(16);

        if (oid < prevId) alreadySorted = false;
        prevId = oid;

        nodeOsmIds[i] = oid;
        nodeCoordsRaw[i * 2] = lonI;
        nodeCoordsRaw[i * 2 + 1] = latI;

        if (i % 500000 === 0 && i > 0) {
          await yieldEventLoop();
        }
      }

      reader.close();
      if (!alreadySorted) {
        sortNodesInPlace(nodeOsmIds, nodeCoordsRaw);
      }
    }
    await fs.promises.unlink(nodesTmpPath).catch(() => undefined);

    // Write nodes.bin (8 bytes per node: Int32 lon, Int32 lat)
    const nodesBinPath = path.join(indexDir, 'nodes.bin');
    await writeTypedArrayChunked(nodesBinPath, nodeCoordsRaw);

    report({
      phase: 'pass3_csr',
      progressPercent: 79,
      message: `Pass 3b: Meresolusi referensi node jalan ke indeks kompak...`,
      processedWays: waysCount,
      processedNodes: totalNodes,
      ferryWays,
    });

    // PASS 3 Step 2: Stream ways.tmp.bin -> resolved_ways.tmp.bin + degrees + ferry terminal detection
    let degrees: Uint32Array | null = new Uint32Array(routableNodesCount);
    let nonFerryRoadNodes: Uint8Array | null = new Uint8Array(routableNodesCount);
    const ferryEndpointNodes = new Set<number>();

    let rawDirectedCount = 0;
    let ferryEdgesCount = 0;

    {
      const waysReader = new ChunkedBinaryReader(waysTmpPath, 4 * 1024 * 1024);
      activeReaders.push(waysReader);
      resolvedWriter = new BufferedFileWriter(resolvedWaysTmpPath, 256 * 1024);
      let resolvedScratch = Buffer.allocUnsafe(4096);
      let processedWayRecs = 0;

      while (waysReader.ensure(16)) {
        const hdrOff = waysReader.offset;
        const flagsForward = waysReader.buffer.readUInt32LE(hdrOff);
        const flagsReverse = waysReader.buffer.readUInt32LE(hdrOff + 4);
        const nameId = waysReader.buffer.readUInt32LE(hdrOff + 8);
        const refCount = waysReader.buffer.readUInt32LE(hdrOff + 12);
        waysReader.advance(16);

        const refsBytes = refCount * 8;
        if (!waysReader.ensure(refsBytes)) break;

        const neededOut = 16 + refCount * 4;
        if (neededOut > resolvedScratch.length) {
          resolvedScratch = Buffer.allocUnsafe(neededOut);
        }

        const isFerry = (flagsForward & (1 << 18)) !== 0;
        const refsOff = waysReader.offset;
        let resolvedCount = 0;
        let prevNodeIdx = -1;

        for (let i = 0; i < refCount; i++) {
          const osmId = BigInt(Math.trunc(waysReader.buffer.readDoubleLE(refsOff + i * 8)));
          const nIdx = binarySearchBigInt(nodeOsmIds, osmId);
          if (nIdx !== -1) {
            if (!isFerry) nonFerryRoadNodes[nIdx] = 1;
            else if (i === 0 || i === refCount - 1) ferryEndpointNodes.add(nIdx);

            if (nIdx !== prevNodeIdx) {
              resolvedScratch.writeUInt32LE(nIdx, 16 + resolvedCount * 4);
              resolvedCount++;

              if (prevNodeIdx !== -1) {
                if (flagsForward !== 0) {
                  degrees[prevNodeIdx]++;
                  rawDirectedCount++;
                  if (isFerry) ferryEdgesCount++;
                }
                if (flagsReverse !== 0) {
                  degrees[nIdx]++;
                  rawDirectedCount++;
                  if (isFerry) ferryEdgesCount++;
                }
              }
              prevNodeIdx = nIdx;
            }
          }
        }
        waysReader.advance(refsBytes);

        if (resolvedCount >= 2) {
          resolvedScratch.writeUInt32LE(flagsForward, 0);
          resolvedScratch.writeUInt32LE(flagsReverse, 4);
          resolvedScratch.writeUInt32LE(nameId, 8);
          resolvedScratch.writeUInt32LE(resolvedCount, 12);
          resolvedWriter.writeBytes(resolvedScratch, 16 + resolvedCount * 4);
        }

        processedWayRecs++;
        if (processedWayRecs % 150000 === 0) {
          await yieldEventLoop();
        }
      }

      waysReader.close();
      resolvedWriter.close();
      resolvedWriter = null;
    }

    await fs.promises.unlink(waysTmpPath).catch(() => undefined);
    // Free nodeOsmIds immediately (~360 MB freed for national dataset)
    nodeOsmIds = null;

    report({
      phase: 'pass3_csr',
      progressPercent: 84,
      message: `Pass 3c: Menyusun grid spasial CSR & menyambung dermaga feri (${ferryEndpointNodes.size.toLocaleString('id-ID')} titik dermaga)...`,
      processedWays: waysCount,
      processedNodes: totalNodes,
      ferryWays,
    });
    await yieldEventLoop();

    // PASS 3 Step 3: Build Spatial Grid via Counting Sort CSR (zero per-cell JS arrays!)
    const CELL_DEG = 0.1;
    interface PendingEdge {
      from: number;
      to: number;
      dist: number;
      nameId: number;
      flags: number;
    }
    const bridgeEdges: PendingEdge[] = [];

    {
      const cellCountMap = new Map<number, number>();
      const cellCoordsMap = new Map<number, [number, number]>();

      for (let i = 0; i < routableNodesCount; i++) {
        const lon = nodeCoordsRaw[i * 2] / 1e7;
        const lat = nodeCoordsRaw[i * 2 + 1] / 1e7;
        const gx = Math.floor(lon / CELL_DEG);
        const gy = Math.floor(lat / CELL_DEG);
        const ck = packSpatialKey(gx, gy);
        const prev = cellCountMap.get(ck);
        if (prev === undefined) {
          cellCountMap.set(ck, 1);
          cellCoordsMap.set(ck, [gx, gy]);
        } else {
          cellCountMap.set(ck, prev + 1);
        }
      }

      const numCells = cellCountMap.size;
      const cellIdByKey = new Map<number, number>();
      const cellOffsets = new Uint32Array(numCells + 1);
      const spatialMeta: Record<string, [number, number]> = {};

      let cid = 0;
      for (const [ck, count] of cellCountMap.entries()) {
        cellIdByKey.set(ck, cid);
        cellOffsets[cid + 1] = cellOffsets[cid] + count;
        const [gx, gy] = cellCoordsMap.get(ck)!;
        spatialMeta[`${gx}:${gy}`] = [cellOffsets[cid] * 4, count];
        cid++;
      }
      cellCountMap.clear();
      cellCoordsMap.clear();

      const cellCursor = new Uint32Array(cellOffsets);
      const cellNodes = new Uint32Array(routableNodesCount);

      for (let i = 0; i < routableNodesCount; i++) {
        const lon = nodeCoordsRaw[i * 2] / 1e7;
        const lat = nodeCoordsRaw[i * 2 + 1] / 1e7;
        const gx = Math.floor(lon / CELL_DEG);
        const gy = Math.floor(lat / CELL_DEG);
        const cIdx = cellIdByKey.get(packSpatialKey(gx, gy))!;
        cellNodes[cellCursor[cIdx]++] = i;
      }

      // Write spatial_grid.bin + spatial_index.json
      const spatialGridPath = path.join(indexDir, 'spatial_grid.bin');
      const spatialIndexPath = path.join(indexDir, 'spatial_index.json');
      await writeTypedArrayChunked(spatialGridPath, cellNodes);
      await fs.promises.writeFile(
        spatialIndexPath,
        JSON.stringify({ cellDeg: CELL_DEG, cells: spatialMeta }),
      );

      // Auto-bridge ferry terminals within 350m using the CSR spatial grid in RAM
      if (ferryEndpointNodes.size > 0) {
        const bridgeFlags = packEdgeFlags({
          highwayCode: HIGHWAY_TO_CODE.get('service') ?? 13,
          maxSpeedKmh: 25,
          allowCar: true,
          allowHgv: true,
          allowBike: true,
          allowFoot: true,
          toll: false,
          ferry: false,
          motorway: false,
          roundabout: false,
        });

        for (const fNode of ferryEndpointNodes) {
          if (nonFerryRoadNodes[fNode] === 1) continue;
          const fLon = nodeCoordsRaw[fNode * 2] / 1e7;
          const fLat = nodeCoordsRaw[fNode * 2 + 1] / 1e7;
          const gx = Math.floor(fLon / CELL_DEG);
          const gy = Math.floor(fLat / CELL_DEG);

          let bestRoad = -1;
          let bestDist = 350;
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              const targetCid = cellIdByKey.get(packSpatialKey(gx + dx, gy + dy));
              if (targetCid === undefined) continue;
              const cStart = cellOffsets[targetCid];
              const cEnd = cellOffsets[targetCid + 1];
              for (let k = cStart; k < cEnd; k++) {
                const cand = cellNodes[k];
                if (nonFerryRoadNodes[cand] !== 1) continue;
                const cLon = nodeCoordsRaw[cand * 2] / 1e7;
                const cLat = nodeCoordsRaw[cand * 2 + 1] / 1e7;
                const d = haversineMeters(fLon, fLat, cLon, cLat);
                if (d < bestDist) {
                  bestDist = d;
                  bestRoad = cand;
                }
              }
            }
          }

          if (bestRoad !== -1) {
            const distM = Math.max(1, Math.round(bestDist));
            bridgeEdges.push(
              { from: fNode, to: bestRoad, dist: distM, nameId: bridgeNameId, flags: bridgeFlags },
              { from: bestRoad, to: fNode, dist: distM, nameId: bridgeNameId, flags: bridgeFlags },
            );
            degrees[fNode]++;
            degrees[bestRoad]++;
            rawDirectedCount += 2;
          }
        }
      }

      cellIdByKey.clear();
    }

    nonFerryRoadNodes = null;
    ferryEndpointNodes.clear();

    report({
      phase: 'pass3_csr',
      progressPercent: 88,
      message: `Pass 3d: Mempartisi ${rawDirectedCount.toLocaleString('id-ID')} edge berarah ke disk...`,
      processedWays: waysCount,
      processedNodes: totalNodes,
      ferryWays,
    });
    await yieldEventLoop();

    // PASS 3 Step 4: Partitioned Disk CSR Edge Generation (P partitions)
    const NUM_PARTITIONS = Math.min(32, Math.max(1, routableNodesCount));
    const bucketSize = Math.ceil(routableNodesCount / NUM_PARTITIONS);

    for (let p = 0; p < NUM_PARTITIONS; p++) {
      partWriters.push(
        new BufferedFileWriter(path.join(indexDir, `edge_part_${p}.tmp`), 64 * 1024),
      );
    }

    const edgeRecBuf = Buffer.allocUnsafe(20);
    const writePartitionEdge = (
      from: number,
      to: number,
      distM: number,
      nameId: number,
      flags: number,
    ) => {
      const pIdx = Math.floor(from / bucketSize);
      edgeRecBuf.writeUInt32LE(from, 0);
      edgeRecBuf.writeUInt32LE(to, 4);
      edgeRecBuf.writeUInt32LE(distM, 8);
      edgeRecBuf.writeUInt32LE(nameId, 12);
      edgeRecBuf.writeUInt32LE(flags, 16);
      partWriters[pIdx].write(edgeRecBuf);
    };

    {
      const resolvedReader = new ChunkedBinaryReader(resolvedWaysTmpPath, 4 * 1024 * 1024);
      activeReaders.push(resolvedReader);
      let edgeFillCount = 0;

      while (resolvedReader.ensure(16)) {
        const hdrOff = resolvedReader.offset;
        const flagsForward = resolvedReader.buffer.readUInt32LE(hdrOff);
        const flagsReverse = resolvedReader.buffer.readUInt32LE(hdrOff + 4);
        const nameId = resolvedReader.buffer.readUInt32LE(hdrOff + 8);
        const refCount = resolvedReader.buffer.readUInt32LE(hdrOff + 12);
        resolvedReader.advance(16);

        const refsBytes = refCount * 4;
        if (!resolvedReader.ensure(refsBytes)) break;

        const rOff = resolvedReader.offset;
        let prevNodeIdx = resolvedReader.buffer.readUInt32LE(rOff);

        for (let i = 1; i < refCount; i++) {
          const nIdx = resolvedReader.buffer.readUInt32LE(rOff + i * 4);
          const lon1 = nodeCoordsRaw[prevNodeIdx * 2] / 1e7;
          const lat1 = nodeCoordsRaw[prevNodeIdx * 2 + 1] / 1e7;
          const lon2 = nodeCoordsRaw[nIdx * 2] / 1e7;
          const lat2 = nodeCoordsRaw[nIdx * 2 + 1] / 1e7;
          const distM = Math.max(1, Math.round(haversineMeters(lon1, lat1, lon2, lat2)));

          if (flagsForward !== 0) {
            writePartitionEdge(prevNodeIdx, nIdx, distM, nameId, flagsForward);
          }
          if (flagsReverse !== 0) {
            writePartitionEdge(nIdx, prevNodeIdx, distM, nameId, flagsReverse);
          }
          edgeFillCount++;
          if (edgeFillCount % 250000 === 0) {
            await yieldEventLoop();
          }
          prevNodeIdx = nIdx;
        }
        resolvedReader.advance(refsBytes);
      }

      resolvedReader.close();
    }

    for (const b of bridgeEdges) {
      writePartitionEdge(b.from, b.to, b.dist, b.nameId, b.flags);
    }
    bridgeEdges.length = 0;

    for (const pw of partWriters) pw.close();
    partWriters.length = 0;

    await fs.promises.unlink(resolvedWaysTmpPath).catch(() => undefined);
    // Free nodeCoordsRaw (~360 MB freed for national dataset)
    nodeCoordsRaw = null;

    // PASS 3 Step 5: Compute adjOffsets, write adj_offsets.bin, scatter partitions into edges.bin
    const adjOffsets = new Uint32Array(routableNodesCount + 1);
    for (let i = 0; i < routableNodesCount; i++) {
      adjOffsets[i + 1] = adjOffsets[i] + degrees[i];
    }
    degrees = null;

    const adjOffsetsPath = path.join(indexDir, 'adj_offsets.bin');
    await writeTypedArrayChunked(adjOffsetsPath, adjOffsets);

    const edgesBinPath = path.join(indexDir, 'edges.bin');
    const edgesFd = fs.openSync(edgesBinPath, 'w');
    fs.closeSync(edgesFd);

    for (let p = 0; p < NUM_PARTITIONS; p++) {
      const partPath = path.join(indexDir, `edge_part_${p}.tmp`);
      const nodeStart = p * bucketSize;
      const nodeEnd = Math.min(routableNodesCount, (p + 1) * bucketSize);
      const edgeStart = adjOffsets[nodeStart];
      const edgeEnd = adjOffsets[nodeEnd];
      const partEdgeCount = edgeEnd - edgeStart;

      if (partEdgeCount > 0) {
        const partEdges = new Uint32Array(partEdgeCount * 4);
        const localLen = nodeEnd - nodeStart;
        const localCursor = new Uint32Array(localLen);
        for (let u = 0; u < localLen; u++) {
          localCursor[u] = adjOffsets[nodeStart + u] - edgeStart;
        }

        const pReader = new ChunkedBinaryReader(partPath, 4 * 1024 * 1024);
        activeReaders.push(pReader);
        while (pReader.ensure(20)) {
          const off = pReader.offset;
          const from = pReader.buffer.readUInt32LE(off);
          const to = pReader.buffer.readUInt32LE(off + 4);
          const dist = pReader.buffer.readUInt32LE(off + 8);
          const nameId = pReader.buffer.readUInt32LE(off + 12);
          const flags = pReader.buffer.readUInt32LE(off + 16);
          pReader.advance(20);

          const slot = localCursor[from - nodeStart]++ * 4;
          partEdges[slot] = to;
          partEdges[slot + 1] = dist;
          partEdges[slot + 2] = nameId;
          partEdges[slot + 3] = flags;
        }
        pReader.close();

        await writeTypedArrayChunked(edgesBinPath, partEdges, true);
      }

      await fs.promises.unlink(partPath).catch(() => undefined);
      const pct = 90 + Math.round(((p + 1) / NUM_PARTITIONS) * 5);
      report({
        phase: 'pass3_csr',
        progressPercent: pct,
        message: `Pass 3e: Menulis blok CSR edge ${p + 1}/${NUM_PARTITIONS}...`,
        processedWays: waysCount,
        processedNodes: totalNodes,
        ferryWays,
      });
      await yieldEventLoop();
    }

    // PASS 3 Step 6: Build Compact Streaming CSR Overlay v2 (zero JS edge objects)
    report({
      phase: 'pass3_csr',
      progressPercent: 96,
      message: 'Membangun lapisan overlay jalan arteri & rute feri nasional (CSR v2)...',
      processedWays: waysCount,
      processedNodes: totalNodes,
      ferryWays,
    });
    await yieldEventLoop();

    let ovNodeMask: Uint8Array | null = new Uint8Array(routableNodesCount);
    let ovNodeCount = 0;

    // 6a: Mark all nodes participating in arterial/secondary/ferry edges
    {
      const eReader = new ChunkedBinaryReader(edgesBinPath, 4 * 1024 * 1024);
      activeReaders.push(eReader);
      let u = 0;
      let eIdx = 0;

      while (u < routableNodesCount) {
        while (u < routableNodesCount && eIdx >= adjOffsets[u + 1]) {
          u++;
        }
        if (u >= routableNodesCount) break;
        if (!eReader.ensure(16)) break;

        const off = eReader.offset;
        const to = eReader.buffer.readUInt32LE(off);
        const flags = eReader.buffer.readUInt32LE(off + 12);
        eReader.advance(16);
        eIdx++;

        if (isOverlayEdgeFlag(flags)) {
          if (ovNodeMask[u] === 0) {
            ovNodeMask[u] = 1;
            ovNodeCount++;
          }
          if (ovNodeMask[to] === 0) {
            ovNodeMask[to] = 1;
            ovNodeCount++;
          }
        }

        if (eIdx % 1000000 === 0) {
          await yieldEventLoop();
        }
      }
      eReader.close();
    }

    // Build sorted overlayToFull (ascending u -> binary-searchable!)
    const overlayToFull = new Uint32Array(ovNodeCount);
    let fillOv = 0;
    for (let u = 0; u < routableNodesCount; u++) {
      if (ovNodeMask[u] === 1) {
        overlayToFull[fillOv++] = u;
      }
    }
    ovNodeMask = null;

    // 6b: Stream edges.bin again in ascending u order -> write ov_edges.tmp.bin + build ovAdjOffsets
    const ovAdjOffsets = new Uint32Array(ovNodeCount + 1);
    ovWriter = new BufferedFileWriter(ovEdgesTmpPath, 256 * 1024);
    const ovEdgeBuf = Buffer.allocUnsafe(16);
    let ovEdgeCount = 0;

    {
      const eReader = new ChunkedBinaryReader(edgesBinPath, 4 * 1024 * 1024);
      activeReaders.push(eReader);
      let u = 0;
      let eIdx = 0;
      let currentOvU = 0;

      while (u < routableNodesCount) {
        while (u < routableNodesCount && eIdx >= adjOffsets[u + 1]) {
          u++;
        }
        if (u >= routableNodesCount) break;
        if (!eReader.ensure(16)) break;

        const off = eReader.offset;
        const to = eReader.buffer.readUInt32LE(off);
        const dist = eReader.buffer.readUInt32LE(off + 4);
        const nameId = eReader.buffer.readUInt32LE(off + 8);
        const flags = eReader.buffer.readUInt32LE(off + 12);
        eReader.advance(16);
        eIdx++;

        if (isOverlayEdgeFlag(flags)) {
          while (currentOvU < ovNodeCount && overlayToFull[currentOvU] < u) {
            ovAdjOffsets[currentOvU + 1] = ovEdgeCount;
            currentOvU++;
          }
          const toOv = binarySearchUint32(overlayToFull, to);
          if (toOv !== -1) {
            ovEdgeBuf.writeUInt32LE(toOv, 0);
            ovEdgeBuf.writeUInt32LE(dist, 4);
            ovEdgeBuf.writeUInt32LE(nameId, 8);
            ovEdgeBuf.writeUInt32LE(flags, 12);
            ovWriter.write(ovEdgeBuf);
            ovEdgeCount++;
          }
        }

        if (eIdx % 1000000 === 0) {
          await yieldEventLoop();
        }
      }

      while (currentOvU < ovNodeCount) {
        ovAdjOffsets[currentOvU + 1] = ovEdgeCount;
        currentOvU++;
      }

      eReader.close();
      ovWriter.close();
      ovWriter = null;
    }

    // Write final overlay.bin (v2 CSR format)
    const overlayPath = path.join(indexDir, 'overlay.bin');
    const ovHeader = Buffer.allocUnsafe(16);
    ovHeader.writeUInt32LE(OVERLAY_V2_MAGIC, 0);
    ovHeader.writeUInt32LE(2, 4);
    ovHeader.writeUInt32LE(ovNodeCount, 8);
    ovHeader.writeUInt32LE(ovEdgeCount, 12);
    await fs.promises.writeFile(overlayPath, ovHeader);
    await writeTypedArrayChunked(overlayPath, overlayToFull, true);
    await writeTypedArrayChunked(overlayPath, ovAdjOffsets, true);

    const ovFinalFd = fs.openSync(overlayPath, 'a');
    try {
      appendFileChunked(ovFinalFd, ovEdgesTmpPath);
    } finally {
      fs.closeSync(ovFinalFd);
    }
    await fs.promises.unlink(ovEdgesTmpPath).catch(() => undefined);
    buildOverlayReverseIndexFileSync(indexDir);

    report({
      phase: 'pass3_csr',
      progressPercent: 98,
      message: 'Membangun indeks disk geocode & grid POI nasional...',
      processedWays: waysCount,
      processedNodes: totalNodes,
      ferryWays,
    });
    await buildLocationDiskIndexes(indexDir);

    // Compute total index size on disk
    const indexFiles = await fs.promises.readdir(indexDir);
    let indexSizeBytes = 0;
    for (const f of indexFiles) {
      const st = await fs.promises.stat(path.join(indexDir, f));
      indexSizeBytes += st.size;
    }

    if (!Number.isFinite(minLon) && headerBBox) {
      minLon = headerBBox.minLon;
      maxLon = headerBBox.maxLon;
      minLat = headerBBox.minLat;
      maxLat = headerBBox.maxLat;
    }
    if (!Number.isFinite(minLon)) {
      minLon = 95.0;
      maxLon = 141.0;
      minLat = -11.0;
      maxLat = 6.0;
    }

    const bbox: BoundingBox = {
      minLon: Number(minLon.toFixed(6)),
      minLat: Number(minLat.toFixed(6)),
      maxLon: Number(maxLon.toFixed(6)),
      maxLat: Number(maxLat.toFixed(6)),
    };

    const metadata: OsmDatasetMetadata = {
      id,
      name,
      filename,
      fileSizeBytes: stat.size,
      indexSizeBytes,
      source: headerSource,
      isBuiltIn,
      isActive: false,
      loadedAt: new Date().toISOString(),
      bbox,
      center: [
        Number(((bbox.minLon + bbox.maxLon) / 2).toFixed(6)),
        Number(((bbox.minLat + bbox.maxLat) / 2).toFixed(6)),
      ],
      stats: {
        totalNodes,
        routableNodes: routableNodesCount,
        routableEdges: rawDirectedCount,
        waysCount,
        ferryEdges: ferryEdgesCount,
        poiCount,
        addressCount,
      },
    };

    await fs.promises.writeFile(
      path.join(indexDir, 'meta.json'),
      JSON.stringify(metadata, null, 2),
    );

    report({
      phase: 'ready',
      progressPercent: 100,
      message: 'Kompilasi indeks disk selesai dan siap digunakan.',
      processedWays: waysCount,
      processedNodes: totalNodes,
      ferryWays,
    });

    return metadata;
  } finally {
    waysWriter?.close();
    nodesTmpWriter?.close();
    locationsWriter?.close();
    resolvedWriter?.close();
    ovWriter?.close();
    for (const pw of partWriters) pw.close();
    for (const rd of activeReaders) rd.close();
    usedNodes.clear();
    await cleanupTempFiles();
  }
}
