import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
const hashes = {};
for (const name of ["yoga.mjs", "current-grid.patch"]) {
  hashes[name] = createHash("sha256")
    .update(await readFile(new URL(name, import.meta.url)))
    .digest("hex");
}
await writeFile(
  new URL("manifest.json", import.meta.url),
  JSON.stringify(
    {
      upstream: "https://github.com/react/yoga",
      revision: "f42d532527974a4504e644f6836946ad108d4133",
      gridRevision: "e97b4fd5ccd7df2ba30dc6211fb3bd7bf06d4294",
      toolchain: { emscripten: "6.0.9", bun: Bun.version, typescript: "7.0.2" },
      sha256: hashes,
    },
    null,
    2,
  ) + "\n",
);
