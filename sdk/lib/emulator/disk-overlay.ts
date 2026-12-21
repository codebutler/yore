// disk-overlay.ts — sparse dirty-block overlay for emulator persistent disks
// (Machines' backends and the Linux guest's state disk).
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

function readHeader(bytes: Uint8Array, offset: number) {
  if (bytes.byteLength - offset < 16) throw new Error("disk overlay: truncated header");
  if (
    bytes[offset] !== 0x43 ||
    bytes[offset + 1] !== 0x42 ||
    bytes[offset + 2] !== 0x48 ||
    bytes[offset + 3] !== 0x44
  ) {
    throw new Error("disk overlay: bad magic");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 16);
  const version = view.getUint32(4, true);
  if (version !== DISK_OVERLAY_VERSION) {
    throw new Error(`disk overlay: unsupported version ${String(version)}`);
  }
  const blockSize = view.getUint32(8, true);
  const count = view.getUint32(12, true);
  if (!blockSize || blockSize > 16 * 1024 * 1024) {
    throw new Error(`disk overlay: absurd blockSize ${String(blockSize)}`);
  }
  const frameBytes = 16 + count * (4 + blockSize);
  if (!Number.isSafeInteger(frameBytes)) throw new Error("disk overlay: truncated body");
  return { blockSize, count, frameBytes };
}

function readFrameHeader(bytes: Uint8Array, offset: number) {
  const header = readHeader(bytes, offset);
  if (header.frameBytes > bytes.byteLength - offset) {
    throw new Error("disk overlay: truncated body");
  }
  return header;
}

export function packDiskOverlay(blocks: DirtyBlock[], blockSize: number): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(blockSize) || blockSize <= 0) {
    throw new RangeError(`packDiskOverlay: bad blockSize ${String(blockSize)}`);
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
  const { blockSize, count } = readFrameHeader(bytes, 0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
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

/** Validate a concatenated CBHD journal without allocating per-block copies. */
export function inspectDiskOverlayStream(
  bytes: Uint8Array,
  expectedBlockSize?: number,
): { frames: number; blocks: number } {
  let offset = 0;
  let frames = 0;
  let blocks = 0;
  while (offset < bytes.byteLength) {
    const frame = readFrameHeader(bytes, offset);
    if (expectedBlockSize != null && frame.blockSize !== expectedBlockSize) {
      throw new Error(
        `disk overlay: expected ${String(expectedBlockSize)}-byte blocks, got ${String(frame.blockSize)}`,
      );
    }
    frames++;
    blocks += frame.count;
    offset += frame.frameBytes;
  }
  return { frames, blocks };
}

/** Lazily yield independently valid, bounded CBHD frames from a CBHD stream.
 * Each yielded chunk repeats the 16-byte header and owns complete entries, so
 * callers can compress and persist chunks incrementally without duplicating
 * the entire overlay stream in memory up front. */
export function* iterDiskOverlayStreamChunks(
  bytes: Uint8Array,
  maxFrameBytes: number,
): Generator<Uint8Array<ArrayBuffer>> {
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes <= 16) {
    throw new RangeError(`disk overlay: bad maxFrameBytes ${String(maxFrameBytes)}`);
  }
  let offset = 0;
  while (offset < bytes.byteLength) {
    const frame = readFrameHeader(bytes, offset);
    const entryBytes = 4 + frame.blockSize;
    const entriesPerChunk = Math.floor((maxFrameBytes - 16) / entryBytes);
    if (entriesPerChunk < 1) {
      throw new RangeError(`disk overlay: maxFrameBytes ${String(maxFrameBytes)} is too small`);
    }
    for (let first = 0; first < frame.count; first += entriesPerChunk) {
      const count = Math.min(entriesPerChunk, frame.count - first);
      const chunk = new Uint8Array(16 + count * entryBytes);
      chunk.set(bytes.subarray(offset, offset + 16));
      new DataView(chunk.buffer).setUint32(12, count, true);
      const entriesStart = offset + 16 + first * entryBytes;
      chunk.set(bytes.subarray(entriesStart, entriesStart + count * entryBytes), 16);
      yield chunk;
    }
    offset += frame.frameBytes;
  }
}

/** Split a CBHD stream into independently valid, bounded CBHD frames.
 * Each output repeats the 16-byte header and owns complete entries, so callers
 * can persist/compress and replay chunks one at a time without concatenating a
 * multi-hundred-MiB transient Blob. */
export function splitDiskOverlayStream(bytes: Uint8Array, maxFrameBytes: number): Uint8Array[] {
  return [...iterDiskOverlayStreamChunks(bytes, maxFrameBytes)];
}

/** Inspect concatenated CBHD Blob frames by reading only their 16-byte headers. */
export async function inspectDiskOverlayBlobStream(
  blob: Blob,
  expectedBlockSize?: number,
): Promise<{ frames: number; blocks: number }> {
  let offset = 0;
  let frames = 0;
  let blocks = 0;
  while (offset < blob.size) {
    const headerBytes = new Uint8Array(await blob.slice(offset, offset + 16).arrayBuffer());
    const frame = readHeader(headerBytes, 0);
    if (offset + frame.frameBytes > blob.size) throw new Error("disk overlay: truncated body");
    if (expectedBlockSize != null && frame.blockSize !== expectedBlockSize) {
      throw new Error(
        `disk overlay: expected ${String(expectedBlockSize)}-byte blocks, got ${String(frame.blockSize)}`,
      );
    }
    frames++;
    blocks += frame.count;
    offset += frame.frameBytes;
  }
  return { frames, blocks };
}

/** Apply one or more concatenated CBHD overlays onto a pristine base image.
 * Later records win, so the stream can be appended with incremental dirties
 * without rewriting an ever-growing cumulative overlay. */
export function applyDiskOverlayStreamInPlace(target: Uint8Array, stream: Uint8Array): Uint8Array {
  let offset = 0;
  while (offset < stream.byteLength) {
    const { blockSize, count, frameBytes } = readFrameHeader(stream, offset);
    const view = new DataView(stream.buffer, stream.byteOffset + offset, frameBytes);
    let entryOffset = 16;
    for (let i = 0; i < count; i++) {
      const index = view.getUint32(entryOffset, true);
      const destination = index * blockSize;
      if (destination + blockSize <= target.byteLength) {
        target.set(
          stream.subarray(offset + entryOffset + 4, offset + entryOffset + 4 + blockSize),
          destination,
        );
      }
      entryOffset += 4 + blockSize;
    }
    offset += frameBytes;
  }
  return target;
}

/** Copy a pristine base, then replay a concatenated CBHD journal. */
export function applyDiskOverlayStream(base: Uint8Array, stream: Uint8Array): Uint8Array {
  return applyDiskOverlayStreamInPlace(new Uint8Array(base), stream);
}

/** Replay a CBHD Blob journal in bounded batches, preserving SAB backing and
 * avoiding a full `blob.arrayBuffer()` copy during multi-gigabyte cold boots. */
export async function applyDiskOverlayBlobStreamInPlace(
  target: Uint8Array,
  blob: Blob,
  expectedBlockSize?: number,
): Promise<Uint8Array> {
  const maxBatchBytes = 4 * 1024 * 1024;
  let offset = 0;
  while (offset < blob.size) {
    const headerBytes = new Uint8Array(await blob.slice(offset, offset + 16).arrayBuffer());
    const frame = readHeader(headerBytes, 0);
    if (offset + frame.frameBytes > blob.size) throw new Error("disk overlay: truncated body");
    if (expectedBlockSize != null && frame.blockSize !== expectedBlockSize) {
      throw new Error(
        `disk overlay: expected ${String(expectedBlockSize)}-byte blocks, got ${String(frame.blockSize)}`,
      );
    }
    const entryBytes = 4 + frame.blockSize;
    const entriesPerBatch = Math.max(1, Math.floor(maxBatchBytes / entryBytes));
    for (let first = 0; first < frame.count; first += entriesPerBatch) {
      const count = Math.min(entriesPerBatch, frame.count - first);
      const start = offset + 16 + first * entryBytes;
      const chunk = new Uint8Array(
        await blob.slice(start, start + count * entryBytes).arrayBuffer(),
      );
      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      for (let i = 0; i < count; i++) {
        const entryOffset = i * entryBytes;
        const index = view.getUint32(entryOffset, true);
        const destination = index * frame.blockSize;
        if (destination + frame.blockSize <= target.byteLength) {
          target.set(chunk.subarray(entryOffset + 4, entryOffset + entryBytes), destination);
        }
      }
    }
    offset += frame.frameBytes;
  }
  return target;
}

/** Replay one or more CBHD frames from an arbitrary byte stream. This is the
 * bounded-memory path for compressed immutable baselines: callers can pipe a
 * Blob through DecompressionStream and write directly into a SharedArrayBuffer
 * without first materialising the expanded overlay as another giant Blob. */
export async function applyDiskOverlayReadableStreamInPlace(
  target: Uint8Array,
  stream: ReadableStream<Uint8Array>,
  expectedBlockSize?: number,
  onProgress?: (written: number, total: number) => void,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  let current: Uint8Array = new Uint8Array(0);
  let currentOffset = 0;

  async function readExactly(size: number, allowEof = false): Promise<Uint8Array | null> {
    const output = new Uint8Array(size);
    let written = 0;
    while (written < size) {
      if (currentOffset >= current.byteLength) {
        const next = await reader.read();
        if (next.done) {
          if (allowEof && written === 0) return null;
          throw new Error("disk overlay: truncated body");
        }
        current = next.value;
        currentOffset = 0;
        continue;
      }
      const count = Math.min(size - written, current.byteLength - currentOffset);
      output.set(current.subarray(currentOffset, currentOffset + count), written);
      written += count;
      currentOffset += count;
    }
    return output;
  }

  try {
    for (;;) {
      const headerBytes = await readExactly(16, true);
      if (!headerBytes) break;
      const frame = readHeader(headerBytes, 0);
      if (expectedBlockSize != null && frame.blockSize !== expectedBlockSize) {
        throw new Error(
          `disk overlay: expected ${String(expectedBlockSize)}-byte blocks, got ${String(frame.blockSize)}`,
        );
      }
      const entryBytes = 4 + frame.blockSize;
      const entriesPerBatch = Math.max(1, Math.floor((4 * 1024 * 1024) / entryBytes));
      for (let first = 0; first < frame.count; first += entriesPerBatch) {
        const count = Math.min(entriesPerBatch, frame.count - first);
        const batch = await readExactly(count * entryBytes);
        if (!batch) throw new Error("disk overlay: truncated body");
        const view = new DataView(batch.buffer, batch.byteOffset, batch.byteLength);
        for (let i = 0; i < count; i++) {
          const entryOffset = i * entryBytes;
          const index = view.getUint32(entryOffset, true);
          const destination = index * frame.blockSize;
          if (destination + frame.blockSize <= target.byteLength) {
            target.set(batch.subarray(entryOffset + 4, entryOffset + entryBytes), destination);
          }
        }
        onProgress?.((first + count) * frame.blockSize, frame.count * frame.blockSize);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return target;
}

/** v86 buffer.get_state() shape: `[ [ [blockIndex, Uint8Array], ... ] ]`. */
export function packFromV86State(state: unknown): Uint8Array<ArrayBuffer> {
  const pairs = Array.isArray(state) && Array.isArray(state[0]) ? state[0] : [];
  const blocks: DirtyBlock[] = [];
  for (const p of pairs) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const index = Number(p[0]);
    const data: unknown = p[1];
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
    throw new Error(
      `disk overlay: expected ${String(V86_BLOCK_SIZE)}-byte blocks, got ${String(blockSize)}`,
    );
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

/**
 * The disk a machine boots: its pristine base, plus EITHER its own saved
 * overlay OR, when it has none, the profile's vendored first-boot layer.
 *
 * A layer is a CBHD of blocks a catalog ships on top of an unchanged upstream
 * base (System 7.5 with AppleTalk already on, say), so the base stays
 * byte-for-byte what upstream published. A machine with a saved overlay boots
 * base + overlay exactly as before the layer existed; it never sees the layer.
 * A machine with no overlay (new, or after Reset Hard Disk) boots base + layer,
 * and `carry` names the layer's blocks: the backend marks them dirty, so the
 * first save holds them and later boots no longer depend on the layer.
 *
 * An overlay that will not parse is ignored as it always was, and the machine
 * gets the layer like a new one. `carry` is otherwise the overlay's blocks
 * (the next save replaces the overlay, so it must keep them).
 */
export function bootDiskImage(
  base: Uint8Array,
  overlay: Uint8Array | null,
  layer: Uint8Array | null,
): {
  disk: Uint8Array;
  source: "overlay" | "layer" | "base";
  blockSize: number;
  carry: number[];
} {
  if (overlay && overlay.byteLength > 0) {
    try {
      const own = unpackDiskOverlay(overlay);
      return {
        disk: applyDiskOverlay(base, overlay),
        source: "overlay",
        blockSize: own.blockSize,
        carry: own.blocks.map((b) => b.index),
      };
    } catch (e) {
      console.warn("[disk-overlay] saved overlay ignored:", e);
    }
  }
  if (layer) {
    const l = unpackDiskOverlay(layer);
    return {
      disk: applyDiskOverlay(base, layer),
      source: "layer",
      blockSize: l.blockSize,
      carry: l.blocks.map((b) => b.index),
    };
  }
  return { disk: new Uint8Array(base), source: "base", blockSize: 0, carry: [] };
}

/** Pack TinyEMU sector dirties (512-byte COW cells) into CBHD. */
export function packFromTinyEmuDirties(
  indices: ArrayLike<number>,
  data: Uint8Array,
  count: number,
): Uint8Array<ArrayBuffer> {
  const blocks: DirtyBlock[] = [];
  for (let i = 0; i < count; i++) {
    if (i >= indices.length)
      throw new RangeError("TinyEMU dirty index count exceeds its index buffer");
    const index = indices[i];
    if (index === undefined) throw new TypeError(`TinyEMU dirty index ${String(i)} is missing`);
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
): Uint8Array<ArrayBuffer> {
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
