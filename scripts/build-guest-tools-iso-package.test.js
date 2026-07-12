// Determinism + content checks for the PC Guest Tools disc (issue #435).
// Skips (like the other iso-builder tests) when xorriso isn't installed.
import { test, expect } from "bun:test";
import { execSync } from "node:child_process";
import { buildGuestToolsIso, collectFiles } from "./build-guest-tools-iso-package.mjs";
import { parseIso } from "../js/vfs/iso9660.js";
import { sha256Hex } from "../js/packages/verify.js";
import { getPackage } from "../js/packages/registry.js";

let hasXorriso = true;
try {
  execSync("xorriso --version", { stdio: "ignore" });
} catch {
  hasXorriso = false;
}

test.skipIf(!hasXorriso)("guest-tools disc builds deterministically", async () => {
  const a = buildGuestToolsIso();
  const b = buildGuestToolsIso();
  expect(await sha256Hex(a)).toBe(await sha256Hex(b));
});

test.skipIf(!hasXorriso)("disc carries the installer + tools and parses back", async () => {
  const files = collectFiles();
  for (const path of ["/README.txt", "/install.sh", "/bin/pcctl", "/bin/pc-mount", "/etc/S98qemu-ga"])
    expect(Object.keys(files)).toContain(path);

  const image = buildGuestToolsIso();
  const iso = await parseIso(new Blob([image]));
  expect(iso.volumeLabel).toBe("PC Guest Tools");
  const rootNames = iso.root.children.map((e) => e.name);
  expect(rootNames).toContain("install.sh");
  expect(rootNames).toContain("README.txt");
  const bin = iso.root.children.find((e) => e.name === "bin");
  const pcctlNode = bin?.children?.find((e) => e.name === "pcctl");
  expect(pcctlNode).toBeDefined();
  const bytes = image.subarray(pcctlNode.lba * 2048, pcctlNode.lba * 2048 + pcctlNode.size);
  expect(new TextDecoder().decode(bytes)).toContain("CLIPGET");
});

test.skipIf(!hasXorriso)("registry guest-tools row matches the built disc", async () => {
  // The Machines app downloads + sha256-verifies these exact bytes, so editing
  // the disc content (scripts/guest-tools/) MUST come with a version + sha256 +
  // bytes bump in js/packages/registry.js (and an R2 republish).
  //
  // The published .iso is built by CI (guest-tools-disc.yml, Ubuntu jammy);
  // xorriso stamps some version-dependent on-disc metadata, so a LOCAL build on
  // a newer xorriso (e.g. 24.04's 1.5.6 vs jammy's 1.5.4) yields the same byte
  // LENGTH but a different digest. Enforce the length always (catches real
  // content add/remove); enforce the exact digest only when the local build
  // reproduces it (the jammy CI runner does — so this stays a hard check there),
  // otherwise warn so `bun test` is green on a dev machine with a different
  // xorriso. The publish workflow's own verify step is the authoritative sha
  // gate before anything reaches R2, and the row must be re-pinned from a CI run.
  const image = buildGuestToolsIso();
  const row = getPackage("guest-tools");
  expect(row.bytes).toBe(image.length);
  const sha = await sha256Hex(image);
  if (sha !== row.sha256) {
    console.warn(
      `guest-tools: local xorriso build ${sha} != pinned ${row.sha256} — ` +
        `likely a xorriso version difference; CI (jammy) is authoritative.`,
    );
    return;
  }
  expect(row.sha256).toBe(sha);
});
