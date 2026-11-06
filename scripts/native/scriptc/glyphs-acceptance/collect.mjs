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
const arg = (name) => (options.includes(name) ? options[options.indexOf(name) + 1] : undefined);
for (const name of ["--binary", "--source-root", "--asset-root", "--build-manifest", "--out"])
  if (!arg(name)) throw new Error(`Required: ${name}`);
const out = resolve(arg("--out"));
for (const root of [repository, resolve(arg("--source-root")), resolve(arg("--asset-root"))])
  if (out === root || out.startsWith(root + "/"))
    throw new Error("Evidence must be outside the source and asset checkouts");
mkdirSync(out, { recursive: true });
const manifestPath = resolve(arg("--build-manifest"));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const assets = inventoryAssets(resolve(arg("--asset-root")));
const build = verifyBuildManifest(manifest, {
  sourceRoot: resolve(arg("--source-root")),
  assetRoot: resolve(arg("--asset-root")),
  binary: arg("--binary"),
  assets,
});
const binary = binaryRecord(arg("--binary"), manifest.dependencies);
const argv = separator < 0 ? [] : args.slice(separator + 1);
// Run away from the source cwd: implicit relative reads must not make a
// broken relocatable asset path look successful.
const cwd = arg("--cwd") ? resolve(arg("--cwd")) : out;
const startedAt = new Date().toISOString();
const result = spawnSync(binary.path, argv, {
  cwd,
  encoding: "utf8",
  timeout: 120000,
  maxBuffer: 16 * 1024 * 1024,
});
writeFileSync(join(out, "stdout.log"), result.stdout ?? "");
writeFileSync(join(out, "stderr.log"), result.stderr ?? "");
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
