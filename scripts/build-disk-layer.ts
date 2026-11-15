// build-disk-layer.ts — derive a Machines first-boot disk layer (CBHD) from an
// upstream base image and a prepared copy of it.
//
//   bun scripts/build-disk-layer.ts <base.dsk> <prepared.dsk> <out.cbhd> [blockSize]
//
// The layer holds the prepared image's bytes for every block (4096 B by
// default, Basilisk II's dirty unit) that differs from the base, in ascending
// order, so the output is a pure function of the two images. A profile names
// it as `diskLayer`; bootDiskImage (sdk/lib/emulator/disk-overlay.ts) applies
// it for machines with no saved overlay. vendor/basiliskii/SOURCE.md records
// how the System 7.5 layer's prepared image was made.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  applyDiskOverlay,
  packDiskOverlay,
  type DirtyBlock,
} from "../sdk/lib/emulator/disk-overlay.ts";

export function diskLayer(base: Uint8Array, prepared: Uint8Array, blockSize = 4096): Uint8Array {
  if (base.length !== prepared.length) throw new Error("base and prepared differ in size");
  const blocks: DirtyBlock[] = [];
  for (let off = 0, index = 0; off < base.length; off += blockSize, index++) {
    const a = base.subarray(off, off + blockSize);
    const b = prepared.subarray(off, off + blockSize);
    let same = a.length === blockSize;
    for (let i = 0; same && i < a.length; i++) same = a[i] === b[i];
    if (same) continue;
    const data = new Uint8Array(blockSize);
    data.set(b);
    blocks.push({ index, data });
  }
  return packDiskOverlay(blocks, blockSize);
}

if (import.meta.main) {
  const [basePath, preparedPath, outPath, size] = process.argv.slice(2);
  if (!basePath || !preparedPath || !outPath) {
    console.error(
      "usage: bun scripts/build-disk-layer.ts <base> <prepared> <out.cbhd> [blockSize]",
    );
    process.exit(2);
  }
  const base = new Uint8Array(readFileSync(basePath));
  const prepared = new Uint8Array(readFileSync(preparedPath));
  const layer = diskLayer(base, prepared, size ? Number(size) : 4096);
  writeFileSync(outPath, layer);
  const sha = (u: Uint8Array) => createHash("sha256").update(u).digest("hex");
  const rebuilt = sha(applyDiskOverlay(base, layer));
  console.log(`layer ${outPath}: ${String(layer.length)} B, sha256 ${sha(layer)}`);
  console.log(
    `base + layer sha256 ${rebuilt} (${rebuilt === sha(prepared) ? "= prepared" : "MISMATCH"})`,
  );
}
