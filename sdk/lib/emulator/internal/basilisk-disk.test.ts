// @ts-nocheck
import { test, expect } from "bun:test";
import { DISK_BLOCK_SIZE, dirtyBitmapByteLength } from "./basilisk-protocol.ts";
import {
  packDiskOverlay,
  applyDiskOverlay,
  unpackDiskOverlay,
} from "../../../../apps/machines/disk-overlay.ts";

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
