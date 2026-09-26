// Regenerates documents/sample-disc.iso — the disc image seeded into
// /Home/Documents (see seedDocuments in shell/system-defaults.js) so users
// have something to double-click-mount out of the box. Deterministic:
// re-running on a clean tree produces an identical file.
//
//   bun scripts/build-sample-iso.mjs

import { buildIso } from "../sdk/system/files/internal/iso-builder.ts";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const readme = `SAMPLE DISC
===========

This is a mounted ISO 9660 disc image. The files you're browsing are
read straight out of Sample Disc.iso in your Documents folder — nothing
was extracted.

Right-click the disc in the computer root and choose Eject when you're
done. Mounting it again is just a double-click away.
`;

const about = `How this works
--------------

The disc carries both Rock Ridge and Joliet name extensions, which is
why you can see long mixed-case filenames instead of SHOUTING_8.3;1
names. The OS prefers Rock Ridge when present.
`;

const image = buildIso({
  volumeLabel: "Sample Disc",
  files: {
    "/README.txt": readme,
    "/extras/About long filenames.txt": about,
    "/extras/deep/You found the bottom.txt": "Nothing else down here. Eject me!\n",
  },
  joliet: true,
  rockRidge: true,
});

const out = fileURLToPath(new URL("../documents/sample-disc.iso", import.meta.url));
writeFileSync(out, image);
console.log("wrote", out, image.length, "bytes");
