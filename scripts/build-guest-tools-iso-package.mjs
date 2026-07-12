// scripts/build-guest-tools-iso-package.mjs
// Builds the "PC Guest Tools" disc (issue #435, option A) — the classic
// "Insert Guest Tools CD": a Linux-guest installer for the Machines app's
// gateway services (9P mount + pcctl over /Ctl, pc#427) and the qemu-ga
// ttyS1 autostart that enables clean Power Off (pc#436). The disc content is
// the real files under scripts/guest-tools/ (edit those, re-run this).
// Deterministic: re-running on a clean tree produces a byte-identical image.
//
//   bun scripts/build-guest-tools-iso-package.mjs [out.iso]
//
// Prints the size + sha256 for the js/packages/registry.js row. Publishing
// (registry row + R2 upload per .claude/rules/disc-packages.md) is a
// follow-up once the version is pinned:
//   bunx wrangler r2 object put pc-packages/guest-tools/<version>.iso \
//     --file guest-tools.iso --content-type application/x-iso9660-image --remote
import { buildIso } from "../js/vfs/iso-builder.js";
import { sha256Hex } from "../js/packages/verify.js";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

const srcRoot = fileURLToPath(new URL("./guest-tools/", import.meta.url));

/** Recursively collect scripts/guest-tools/ into the buildIso files map. */
export function collectFiles(root = srcRoot) {
  /** @type {Record<string, Uint8Array>} */
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else files["/" + relative(root, abs).replaceAll("\\", "/")] = readFileSync(abs);
    }
  };
  walk(root);
  return files;
}

export function buildGuestToolsIso() {
  return buildIso({
    volumeLabel: "PC Guest Tools",
    files: collectFiles(),
    joliet: true,
    rockRidge: true, // preserves the exec-ish names; guests run `sh install.sh`
  });
}

if (import.meta.main) {
  const image = buildGuestToolsIso();
  const out = process.argv[2] || "guest-tools.iso";
  writeFileSync(out, image);
  console.log("wrote", out, image.length, "bytes");
  console.log("sha256", await sha256Hex(image));
}
