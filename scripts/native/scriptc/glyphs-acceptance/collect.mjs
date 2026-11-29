import { z } from "zod";
// Runs an already-built native executable directly. This collector neither
// compiles nor renders. A successful process/capture alone is not acceptance.
// Requires the host's successful build manifest and explicit source/asset roots.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { inventoryAssets, repository } from "./assets.mjs";
import { binaryRecord, fileRecord, verifyBuildManifest } from "./provenance.mjs";

const args = process.argv.slice(2);
const separator = args.indexOf("--");
const options = separator < 0 ? args : args.slice(0, separator);
/** @param {string} name */
const arg = (name) => (options.includes(name) ? options[options.indexOf(name) + 1] : undefined);
/** @param {string} name */
const requiredArg = (name) => {
  const value = arg(name);
  if (!value) throw new Error(`Required: ${name}`);
  return value;
};
const out = resolve(requiredArg("--out"));
for (const root of [
  repository,
  resolve(requiredArg("--source-root")),
  resolve(requiredArg("--asset-root")),
])
  if (out === root || out.startsWith(root + "/"))
    throw new Error("Evidence must be outside the source and asset checkouts");
mkdirSync(out, { recursive: true });
const manifestPath = resolve(requiredArg("--build-manifest"));
const manifest = z
  .looseObject({
    dependencies: z
      .array(
        z.object({ name: z.string(), path: z.string().optional(), sha256: z.string().optional() }),
      )
      .optional(),
  })
  .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
const assets = inventoryAssets(resolve(requiredArg("--asset-root")));
const build = verifyBuildManifest(manifest, {
  sourceRoot: resolve(requiredArg("--source-root")),
  assetRoot: resolve(requiredArg("--asset-root")),
  binary: requiredArg("--binary"),
  assets,
});
const binary = binaryRecord(requiredArg("--binary"), manifest.dependencies);
const argv = separator < 0 ? [] : args.slice(separator + 1);
// Run away from the source cwd: implicit relative reads must not make a
// broken relocatable asset path look successful.
const cwdOption = arg("--cwd");
const cwd = cwdOption ? resolve(cwdOption) : out;
const startedAt = new Date().toISOString();
const result = spawnSync(binary.path, argv, {
  cwd,
  encoding: "utf8",
  timeout: 120000,
  maxBuffer: 16 * 1024 * 1024,
});
writeFileSync(join(out, "stdout.log"), result.stdout);
writeFileSync(join(out, "stderr.log"), result.stderr);
writeFileSync(join(out, "assets.json"), JSON.stringify(assets, null, 2) + "\n");
const record = {
  schema: 1,
  runtime: "scriptc-native",
  result: result.status === 0 ? "capture-only" : "failed",
  acceptance: "pending: independently verify all scenario checkpoints and inspect captured PNGs",
  startedAt,
  finishedAt: new Date().toISOString(),
  buildManifest: fileRecord(manifestPath),
  build,
  binary,
  assetSha256: assets.sha256,
  dependenciesVerified: binary.dependencies.every(
    (dependency) => dependency.system || dependency.verified,
  ),
  command: { executable: binary.path, argv, cwd },
  exitCode: result.status,
  signal: result.signal,
  error: result.error ? String(result.error) : null,
  cleanup:
    result.status !== null
      ? "child exited and was reaped"
      : "child terminated; inspect signal/error",
};
writeFileSync(join(out, "run.json"), JSON.stringify(record, null, 2) + "\n");
console.log(JSON.stringify({ runtime: record.runtime, result: record.result, out }));
if (result.status !== 0) process.exitCode = 1;
