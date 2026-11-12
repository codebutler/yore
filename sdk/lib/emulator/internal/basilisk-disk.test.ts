// @ts-nocheck
import { test, expect } from "bun:test";
import { DISK_BLOCK_SIZE, dirtyBitmapByteLength, markRestoredBlocks } from "./basilisk-protocol.ts";
import { packDiskOverlay, applyDiskOverlay, unpackDiskOverlay } from "../disk-overlay.ts";

test("dirty-block pack/apply round-trip on a synthetic disk", () => {
  const diskSize = DISK_BLOCK_SIZE * 8;
  const base = new Uint8Array(diskSize);
  base.fill(0x11);

  // Simulate two dirty blocks written by the guest.
  const dirty = new Uint8Array(base);
  dirty.fill(0xaa, DISK_BLOCK_SIZE * 2, DISK_BLOCK_SIZE * 3);
  dirty.fill(0xbb, DISK_BLOCK_SIZE * 5, DISK_BLOCK_SIZE * 6);

  const blocks = [
    { index: 2, data: dirty.subarray(DISK_BLOCK_SIZE * 2, DISK_BLOCK_SIZE * 3) },
    { index: 5, data: dirty.subarray(DISK_BLOCK_SIZE * 5, DISK_BLOCK_SIZE * 6) },
  ].map((b) => ({ index: b.index, data: new Uint8Array(b.data) }));

  const packed = packDiskOverlay(blocks, DISK_BLOCK_SIZE);
  const { blockSize, blocks: out } = unpackDiskOverlay(packed);
  expect(blockSize).toBe(DISK_BLOCK_SIZE);
  expect(out.length).toBe(2);

  const restored = applyDiskOverlay(base, packed);
  expect(restored.subarray(DISK_BLOCK_SIZE * 2, DISK_BLOCK_SIZE * 3)).toEqual(
    dirty.subarray(DISK_BLOCK_SIZE * 2, DISK_BLOCK_SIZE * 3),
  );
  expect(restored.subarray(DISK_BLOCK_SIZE * 5, DISK_BLOCK_SIZE * 6)).toEqual(
    dirty.subarray(DISK_BLOCK_SIZE * 5, DISK_BLOCK_SIZE * 6),
  );
  // Untouched block stays pristine.
  expect(restored[0]).toBe(0x11);
});

test("dirty bitmap length for System 7.5 HD size", () => {
  expect(dirtyBitmapByteLength(40 * 1024 * 1024)).toBe(1280);
});

// A session's save replaces the stored overlay. The engine boots base+overlay
// with an empty dirty bitmap, so unless the restored blocks are marked, a second
// session's save drops the first session's writes (System 7.5's File Sharing
// settings reverted this way).
function collect(disk: Uint8Array, bits: Uint8Array) {
  const blocks = [];
  for (let i = 0; i < disk.byteLength / DISK_BLOCK_SIZE; i++) {
    if ((bits[i >> 3] & (1 << (i & 7))) !== 0) {
      blocks.push({ index: i, data: disk.slice(i * DISK_BLOCK_SIZE, (i + 1) * DISK_BLOCK_SIZE) });
    }
  }
  return blocks;
}

test("a second session's save keeps the first session's blocks", () => {
  const base = new Uint8Array(DISK_BLOCK_SIZE * 8).fill(0x11);

  // Session 1 writes block 2.
  const s1 = new Uint8Array(base);
  const bits1 = new Uint8Array(dirtyBitmapByteLength(base.byteLength));
  s1.fill(0xaa, DISK_BLOCK_SIZE * 2, DISK_BLOCK_SIZE * 3);
  bits1[0] |= 1 << 2;
  const overlay1 = packDiskOverlay(collect(s1, bits1), DISK_BLOCK_SIZE);

  // Session 2 boots base+overlay1 and writes block 5.
  const s2 = applyDiskOverlay(base, overlay1);
  const bits2 = new Uint8Array(dirtyBitmapByteLength(base.byteLength));
  const restored = unpackDiskOverlay(overlay1);
  markRestoredBlocks(
    bits2,
    restored.blocks.map((b) => b.index),
    restored.blockSize,
  );
  s2.fill(0xbb, DISK_BLOCK_SIZE * 5, DISK_BLOCK_SIZE * 6);
  bits2[0] |= 1 << 5;
  const overlay2 = packDiskOverlay(collect(s2, bits2), DISK_BLOCK_SIZE);

  // Session 3 boots base+overlay2: both sessions' writes are there.
  const s3 = applyDiskOverlay(base, overlay2);
  expect(s3[DISK_BLOCK_SIZE * 2]).toBe(0xaa);
  expect(s3[DISK_BLOCK_SIZE * 5]).toBe(0xbb);
  expect(unpackDiskOverlay(overlay2).blocks.map((b) => b.index)).toEqual([2, 5]);
});

test("markRestoredBlocks covers every bitmap block an overlay block spans", () => {
  const bits = new Uint8Array(2);
  markRestoredBlocks(bits, [1], DISK_BLOCK_SIZE * 2); // bytes 8192..16383 → blocks 2,3
  markRestoredBlocks(bits, [9], 512); // bytes 4608..5119 → block 1
  markRestoredBlocks(bits, [1000], DISK_BLOCK_SIZE); // past the bitmap: ignored
  expect([...bits]).toEqual([0b00001110, 0]);
});
