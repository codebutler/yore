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

test("registry guest-tools row is a channel package", () => {
  // guest-tools is a CHANNEL package: the digest is resolved live from
  // packages/guest-tools/latest.json, NOT pinned here — the xorriso build is not
  // byte-reproducible across environments (three CI/dev runs gave three sha256s
  // at the same length), so a hardcoded sha can never match what CI publishes.
  // The publish workflow (guest-tools-disc.yml) uploads whatever it built and
  // writes latest.json with THAT build's sha. So this test asserts the row is
  // wired as a channel with the metadata channel.js needs — it does NOT assert a
  // pinned digest (that would be the exact bug this design removes). No xorriso
  // needed, so it always runs.
  const row = getPackage("guest-tools");
  expect(row.channel).toBe(true);
  expect(row.isoName).toBe("guest-tools.iso");
  expect(row.volumeName).toBe("PC Guest Tools");
});
