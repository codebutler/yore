// scripts/build-qemu-x86_64-disc.mjs
// Packages the QEMU (wasm) engine + BIOS roms + busybox guest into the
// "QEMU x86_64" disc (#428-C) consumed by the Machines qemu backend
// (ensureDisc("qemu-x86_64") → read every file back as a Blob).
//
// The assets are BUILT by vendor/qemu/build.sh (Docker: emscripten QEMU +
// the guest kernel/rootfs) — this script only lays them onto an ISO:
//
//   vendor/qemu/build.sh                                   # → vendor/qemu/dist/
//   bun scripts/build-qemu-x86_64-disc.mjs --assets vendor/qemu/dist [out.iso]
//
// qemu-x86_64 is a CHANNEL package (like guest-tools): CI publishes whatever
// it built, content-addressed, and records the digest in latest.json — no
// repo-pinned sha (.github/workflows/qemu-engine-disc.yml).
import { buildIso } from "../js/vfs/iso-builder.js";
import { sha256Hex } from "../js/packages/verify.js";
import { QEMU_DISC_FILES } from "../js/apps/machines/backends/qemu-catalog.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function buildQemuDisc(assetsDir) {
  /** @type {Record<string, Uint8Array>} */
  const files = {};
  for (const name of QEMU_DISC_FILES) {
    files["/" + name] = readFileSync(join(assetsDir, name));
  }
  return buildIso({
    volumeLabel: "QEMU x86_64",
    files,
    joliet: true,
    rockRidge: true,
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--assets");
  if (i < 0 || !argv[i + 1]) {
    console.error(
      "usage: bun scripts/build-qemu-x86_64-disc.mjs --assets <dir-from-build.sh> [out.iso]",
    );
    process.exit(2);
  }
  const assetsDir = argv[i + 1];
  const out = argv.filter((_, j) => j !== i && j !== i + 1)[0] || "qemu-x86_64.iso";
  const image = buildQemuDisc(assetsDir);
  writeFileSync(out, image);
  console.log("wrote", out, image.length, "bytes");
  console.log("sha256", await sha256Hex(image));
}
