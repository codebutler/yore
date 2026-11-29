// Fast raw tsc comparison against the cached pinned compiler declarations.
// Never installs/rebuilds a toolchain. Diagnostics here may be filtered by
// scriptc itself; a successful raw check does not establish native lowering.
import { jsonRecord, jsonStrings } from "./json-values.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ambientFiles } from "./types.mjs";
import { defaultCacheDir } from "./toolchain.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const project = join(root, "tsconfig.glyphs.nodom.json");
const files = jsonStrings(
  jsonRecord(JSON.parse(readFileSync(project, "utf8")), "Glyphs tsconfig").files,
  "Glyphs tsconfig files",
);
const cache = process.argv[2] ? resolve(process.argv[2]) : defaultCacheDir();
const temporary = mkdtempSync(join(tmpdir(), "glyphs-types-"));
try {
  const config = join(temporary, "tsconfig.json");
  writeFileSync(
    config,
    JSON.stringify({
      extends: project,
      files: [...files.map((file) => resolve(root, file)), ...ambientFiles(cache)],
    }),
  );
  /** @type {{stdout:string|null,stderr:string|null,status:number|null,error?:Error}} */
  const result = spawnSync("bun", ["--bun", "tsc", "--pretty", "false", "-p", config], {
    cwd: root,
    encoding: "utf8",
  });
  process.stdout.write(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
