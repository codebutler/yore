// scripts/build-qemu-arch-disc.mjs — build the QEMU aarch64/riscv64 disc
// package (#640): one engine build (vendor/qemu/build-engine.sh — the same
// ktock/qemu-wasm toolchain + patches as the vendored x86_64 engine) plus its
// busybox -M virt guest (vendor/qemu/guest-virt/), packed into a deterministic
// .iso whose file set is the catalog's QEMU_ARCH_DISCS entry (the single
// source of truth qemu-catalog.ts, this script, and the tests share).
//
//   bun scripts/build-qemu-arch-disc.mjs <aarch64|riscv64>
//
// Env overrides (used by the qemu-arch-disc workflow to split build steps,
// and locally to reuse prior builds):
//   QEMU_ENGINE_DIR  dir already holding the engine triple (+ firmware)
//   QEMU_GUEST_DIR   dir already holding the guest kernel + rootfs.bin
//   QEMU_DISC_OUT    output .iso path (default dist/qemu-<arch>.iso)
//
// Prints the byte length + sha256. Publishing (channel latest.json on R2) is
// the workflow's job — see .github/workflows/qemu-arch-disc.yml and
// .claude/rules/disc-packages.md.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QEMU_ARCH_DISCS } from "../js/apps/machines/backends/qemu-catalog.ts";
import { buildIso } from "../js/vfs/iso-builder.ts";
import { sha256Hex } from "../js/packages/verify.ts";

const arch = process.argv[2];
const pkgId = `qemu-${arch}`;
const disc = QEMU_ARCH_DISCS[pkgId];
if (!disc) {
  console.error("usage: bun scripts/build-qemu-arch-disc.mjs <aarch64|riscv64>");
  process.exit(2);
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const vendorQemu = join(repoRoot, "vendor", "qemu");

let engineDir = process.env.QEMU_ENGINE_DIR;
if (!engineDir) {
  engineDir = mkdtempSync(join(tmpdir(), `qemu-${arch}-engine-`));
  execFileSync("bash", [join(vendorQemu, "build-engine.sh"), engineDir, arch], {
    stdio: "inherit",
  });
}

let guestDir = process.env.QEMU_GUEST_DIR;
if (!guestDir) {
  guestDir = mkdtempSync(join(tmpdir(), `qemu-${arch}-guest-`));
  execFileSync(
    "docker",
    [
      "build",
      ...(process.env.DOCKER_BUILD_FLAGS ? process.env.DOCKER_BUILD_FLAGS.split(" ") : []),
      "--build-arg",
      `GUEST_ARCH=${arch}`,
      `--output=type=local,dest=${guestDir}`,
      join(vendorQemu, "guest-virt"),
    ],
    { stdio: "inherit" },
  );
}

// Assemble: every disc file must exist in exactly one of the two build dirs.
const files = {};
for (const name of [...disc.engine, ...disc.guest]) {
  const src = [join(engineDir, name), join(guestDir, name)].find((p) => existsSync(p));
  if (!src) {
    console.error(`missing disc file: ${name} (looked in ${engineDir}, ${guestDir})`);
    process.exit(1);
  }
  files[`/${name}`] = readFileSync(src);
}

const image = buildIso({
  volumeLabel: disc.volumeName,
  files,
  joliet: true,
  rockRidge: true,
});

const out = process.env.QEMU_DISC_OUT || join(repoRoot, "dist", `${pkgId}.iso`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, image);
const sha256 = await sha256Hex(image);
// Digest sidecar for the publish workflow (the omnia pattern): latest.json is
// written from these fields after the versioned .iso upload.
writeFileSync(`${out}.json`, JSON.stringify({ bytes: image.length, sha256 }, null, 2) + "\n");
console.log("wrote", out, image.length, "bytes");
console.log("sha256", sha256);
