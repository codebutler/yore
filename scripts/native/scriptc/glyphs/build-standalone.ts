import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inventoryAssets } from "../glyphs-acceptance/assets.mjs";
import { buildStandalone, repository } from "../standalone/build.ts";

const output = process.argv[3];
if (!output) throw new Error("Expected a Skia FFI profile, build directory and Yoga FFI profile");
const source = join(resolve(output), "source");
mkdirSync(source, { recursive: true });
// Bundle the worker's real JavaScript modules together. Its vendored editor
// ships declaration sidecars, and ScriptC otherwise loses their enum bindings.
execFileSync(
  process.execPath,
  [
    "build",
    fileURLToPath(new URL("./bidi-worker.ts", import.meta.url)),
    "--target=node",
    "--format=esm",
    "--outfile=" + join(source, "bidi-worker.mjs"),
  ],
  { stdio: "inherit" },
);
const app = fileURLToPath(new URL("../standalone/glyphs.ts", import.meta.url));
const entry = join(source, "main.ts");
writeFileSync(
  entry,
  [
    'import { Worker } from "node:worker_threads";',
    "import { runGlyphs } from " + JSON.stringify(app) + ";",
    'await runGlyphs(() => new Worker(new URL("./bidi-worker.mjs", import.meta.url)));',
    "",
  ].join("\n"),
);
writeFileSync(
  join(source, "tsconfig.json"),
  JSON.stringify(
    {
      extends: join(repository, "scripts/native/scriptc/standalone/tsconfig.json"),
      files: ["main.ts"],
    },
    null,
    2,
  ),
);
buildStandalone({
  name: "glyphs",
  entry: pathToFileURL(entry),
  assets: inventoryAssets(repository).files.map((file) => file.path),
  sqlite: true,
});
