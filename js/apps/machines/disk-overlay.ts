// disk-overlay.ts — sparse dirty-block overlay for Machines persistent disks.
//
// VirtualBox-style differencing: shared pristine base image + per-VM dirty
// blocks. Format is backend-private (v86 uses 256-byte blocks; QEMU may use
// its part chunk size). Pure + bun-testable — no VFS/DOM at module load.
//
// Wire format (little-endian):
//   magic      "CBHD" (4 bytes)
//   version   u32 = 1
//   blockSize u32
//   count     u32
//   entries   { u32 blockIndex; u8[blockSize] data } × count

export const DISK_OVERLAY_MAGIC = "CBHD";
export const DISK_OVERLAY_VERSION = 1;
/** v86 async disk buffer dirty unit (libv86 ya/za/Ba). */
export const V86_BLOCK_SIZE = 256;

export interface DirtyBlock {
  index: number;
  data: Uint8Array;
}

export function packDiskOverlay(blocks: DirtyBlock[], blockSize: number): Uint8Array {
  if (!Number.isInteger(blockSize) || blockSize <= 0) {
    throw new RangeError(`packDiskOverlay: bad blockSize ${blockSize}`);
  }
  const sorted = blocks
    .slice()
    .sort((a, b) => a.index - b.index)
    .filter((b) => b.data.byteLength === blockSize);
  const header = 4 + 4 + 4 + 4;
  const out = new Uint8Array(header + sorted.length * (4 + blockSize));
  const view = new DataView(out.buffer);
  out[0] = 0x43; // C
  out[1] = 0x42; // B
  out[2] = 0x48; // H
  out[3] = 0x44; // D
  view.setUint32(4, DISK_OVERLAY_VERSION, true);
  view.setUint32(8, blockSize, true);
  view.setUint32(12, sorted.length, true);
  let off = header;
  for (const b of sorted) {
    view.setUint32(off, b.index >>> 0, true);
    out.set(b.data, off + 4);
    off += 4 + blockSize;
  }
  return out;
}

export function unpackDiskOverlay(bytes: Uint8Array): {
  blockSize: number;
  blocks: DirtyBlock[];
} {
  if (bytes.byteLength < 16) throw new Error("disk overlay: truncated header");
  if (bytes[0] !== 0x43 || bytes[1] !== 0x42 || bytes[2] !== 0x48 || bytes[3] !== 0x44) {
    throw new Error("disk overlay: bad magic");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== DISK_OVERLAY_VERSION) {
    throw new Error(`disk overlay: unsupported version ${version}`);
  }
  const blockSize = view.getUint32(8, true);
  const count = view.getUint32(12, true);
  if (!blockSize || blockSize > 16 * 1024 * 1024) {
    throw new Error(`disk overlay: absurd blockSize ${blockSize}`);
  }
  const need = 16 + count * (4 + blockSize);
  if (bytes.byteLength < need) throw new Error("disk overlay: truncated body");
  const blocks: DirtyBlock[] = [];
  let off = 16;
  for (let i = 0; i < count; i++) {
    const index = view.getUint32(off, true);
    const data = bytes.subarray(off + 4, off + 4 + blockSize);
    blocks.push({ index, data: new Uint8Array(data) });
    off += 4 + blockSize;
  }
  return { blockSize, blocks };
}

/** v86 buffer.get_state() shape: `[ [ [blockIndex, Uint8Array], ... ] ]`. */
export function packFromV86State(state: unknown): Uint8Array {
  const pairs = Array.isArray(state) && Array.isArray(state[0]) ? state[0] : [];
  const blocks: DirtyBlock[] = [];
  for (const p of pairs) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const index = Number(p[0]);
    const data = p[1];
    if (!Number.isFinite(index) || !(data instanceof Uint8Array)) continue;
    if (data.byteLength !== V86_BLOCK_SIZE) continue;
    blocks.push({ index, data });
  }
  return packDiskOverlay(blocks, V86_BLOCK_SIZE);
}

/** Produce the argument to buffer.set_state(). */
export function unpackToV86State(bytes: Uint8Array): unknown[] {
  const { blockSize, blocks } = unpackDiskOverlay(bytes);
  if (blockSize !== V86_BLOCK_SIZE) {
    throw new Error(`disk overlay: expected ${V86_BLOCK_SIZE}-byte blocks, got ${blockSize}`);
  }
  return [blocks.map((b) => [b.index, b.data])];
}

export function overlayByteLength(bytes: Uint8Array | Blob | undefined | null): number {
  if (!bytes) return 0;
  return bytes instanceof Blob ? bytes.size : bytes.byteLength;
}

/** Default chunk size when a QEMU lazy disk didn't declare one (matches
 *  common copy.sh part sizes). */
export const QEMU_DEFAULT_BLOCK_SIZE = 262144;

/** TinyEMU virtio-block COW unit (pcemu.c SECTOR_SIZE). */
export const TINYEMU_BLOCK_SIZE = 512;

/** Apply a CBHD overlay onto a pristine base image (same blockSize). */
export function applyDiskOverlay(base: Uint8Array, overlay: Uint8Array): Uint8Array {
  const { blockSize, blocks } = unpackDiskOverlay(overlay);
  const out = new Uint8Array(base);
  for (const b of blocks) {
    const off = b.index * blockSize;
    if (off + blockSize > out.byteLength) continue;
    out.set(b.data, off);
  }
  return out;
}

/** Pack TinyEMU sector dirties (512-byte COW cells) into CBHD. */
export function packFromTinyEmuDirties(
  indices: ArrayLike<number>,
  data: Uint8Array,
  count: number,
): Uint8Array {
  const blocks: DirtyBlock[] = [];
  for (let i = 0; i < count; i++) {
    const index = Number(indices[i]);
    const off = i * TINYEMU_BLOCK_SIZE;
    const slice = data.subarray(off, off + TINYEMU_BLOCK_SIZE);
    if (slice.byteLength !== TINYEMU_BLOCK_SIZE) continue;
    blocks.push({ index, data: new Uint8Array(slice) });
  }
  return packDiskOverlay(blocks, TINYEMU_BLOCK_SIZE);
}

/** Pack QEMU lazy-file dirty chunks (Map or entries of index → bytes). */
export function packFromQemuDirties(
  dirties: Iterable<[number, Uint8Array]> | Map<number, Uint8Array>,
  blockSize: number,
): Uint8Array {
  const blocks: DirtyBlock[] = [];
  for (const [index, data] of dirties) {
    if (!Number.isFinite(index) || !(data instanceof Uint8Array)) continue;
    if (data.byteLength !== blockSize) continue;
    blocks.push({ index, data });
  }
  return packDiskOverlay(blocks, blockSize);
}

/** Entries to seed a QEMU lazy file's write journal before the guest runs. */
export function unpackToQemuDirties(bytes: Uint8Array): {
  blockSize: number;
  blocks: DirtyBlock[];
} {
  return unpackDiskOverlay(bytes);
}
