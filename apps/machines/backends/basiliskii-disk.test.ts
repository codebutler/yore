import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { BASILISKII_PROFILES } from "./basiliskii-catalog.ts";
import {
  applyDiskOverlay,
  bootDiskImage,
  packDiskOverlay,
  unpackDiskOverlay,
} from "../../../sdk/lib/emulator/disk-overlay.ts";
import {
  DISK_BLOCK_SIZE,
  dirtyBitmapByteLength,
  markRestoredBlocks,
} from "../../../sdk/lib/emulator/internal/basilisk-protocol.ts";
import { diskLayer } from "../../../scripts/build-disk-layer.ts";

// The packaged System 7.5 disk is Infinite Mac's image, unchanged. A new
// machine boots it plus `diskLayer`: the blocks one session with AppleTalk set
// Active changed (vendor/basiliskii/SOURCE.md). Together they are the prepared
// image recorded there.
const STOCK_SHA256 = "b0bf55891e10c0c31c7457bcb7127582572a12f9800a7d31b4c9037e93828c0e";
const PREPARED_SHA256 = "cf0ebd3434516e847c766fc48a3925547842115fbe558722165e3614625c2690";

const stockProfile = BASILISKII_PROFILES[0];
if (!stockProfile) throw new Error("Basilisk II stock profile is missing");
const config = stockProfile.config;
const read = (path: string) =>
  new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url)));
const readStock = () =>
  gunzipSync(read(`infra/package-inputs/${config.diskPackage}/${config.disk}`));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("the packaged disk is Infinite Mac's image, byte for byte", () => {
  const disk = readStock();
  expect(disk.length).toBe(41943040);
  expect(sha256(disk)).toBe(STOCK_SHA256);
});

test("stock + the AppleTalk layer is the prepared image", () => {
  const layer = read(config.diskLayer);
  expect(unpackDiskOverlay(layer).blockSize).toBe(DISK_BLOCK_SIZE);
  expect(sha256(applyDiskOverlay(readStock(), layer))).toBe(PREPARED_SHA256);
});

test("the layer is exactly what build-disk-layer derives from the two images", () => {
  const stock = readStock();
  const layer = read(config.diskLayer);
  expect(sha256(diskLayer(stock, applyDiskOverlay(stock, layer)))).toBe(sha256(layer));
});

test("a new machine's first save holds the layer's blocks", () => {
  const stock = readStock();
  const layer = read(config.diskLayer);
  const boot = bootDiskImage(stock, null, layer);
  expect(boot.source).toBe("layer");
  // The backend marks the carried blocks dirty; saveDisk packs every dirty block.
  const bits = new Uint8Array(dirtyBitmapByteLength(stock.length));
  markRestoredBlocks(bits, boot.carry, boot.blockSize);
  const dirty: number[] = [];
  for (let i = 0; i * DISK_BLOCK_SIZE < stock.length; i++)
    if (((bits[i >> 3] ?? 0) >> (i & 7)) & 1) dirty.push(i);
  expect(dirty).toEqual(unpackDiskOverlay(layer).blocks.map((b) => b.index));
  const saved = packDiskOverlay(
    dirty.map((index) => ({
      index,
      data: boot.disk.slice(index * DISK_BLOCK_SIZE, (index + 1) * DISK_BLOCK_SIZE),
    })),
    DISK_BLOCK_SIZE,
  );
  // Booted from its own overlay, the machine no longer needs the layer.
  expect(sha256(bootDiskImage(stock, saved, null).disk)).toBe(PREPARED_SHA256);
});
