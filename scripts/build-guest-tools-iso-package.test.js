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

test.skipIf(!hasXorriso)("registry guest-tools row is pinned to the built disc", async () => {
  // The Machines app downloads + sha256-verifies these exact bytes, so editing
  // the disc content (scripts/guest-tools/) MUST come with a version + sha256 +
  // bytes bump in js/packages/registry.js (and an R2 republish). This locks it.
  const image = buildGuestToolsIso();
  const row = getPackage("guest-tools");
  expect(row.bytes).toBe(image.length);
  expect(row.sha256).toBe(await sha256Hex(image));
});
