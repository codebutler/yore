// scripts/build-sample-iso-package.mjs
// Regenerates test-fixtures/sample-disc.iso — the "Sample Disc" package
// used to prove the disc-install pipeline (issue #288). Deterministic:
// re-running on a clean tree produces a byte-identical file. Prints the
// size + sha256 to paste into js/packages/registry.js, and is the artifact
// uploaded to R2 at packages/sample/<version>.iso.
//
//   bun scripts/build-sample-iso-package.mjs
import { buildIso } from "../js/vfs/iso-builder.js";
import { sha256Hex } from "../js/packages/verify.js";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const image = buildIso({
  volumeLabel: "Sample Disc",
  files: {
    "/README.txt":
      "SAMPLE DISC\n===========\n\nThis disc was installed on demand from the package archive\nand mounted read-only at /Discs/Sample Disc.\n",
    "/extras/About.txt": "Installed via ensureDisc('sample'). Eject me when done.\n",
  },
  joliet: true,
  rockRidge: true,
});

const out = fileURLToPath(new URL("../test-fixtures/sample-disc.iso", import.meta.url));
writeFileSync(out, image);
console.log("wrote", out, image.length, "bytes");
console.log("sha256", await sha256Hex(image));
