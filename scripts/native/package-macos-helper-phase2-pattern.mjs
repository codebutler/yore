#!/usr/bin/env bun
import assert from "node:assert/strict";
import { z } from "zod";
const artifactSchema = z.looseObject({ path: z.string(), sha256: z.string() });
const buildSchema = z.looseObject({
  classification: z.string(),
  outputs: z.looseObject({ helper: artifactSchema, addon: artifactSchema }),
});
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const outputDirectory = "/private/tmp/yore-native-helper-phase2-pattern";
const bundle = resolve(outputDirectory, "YoreNativeHelperPhase2Pattern.app");
const marker = "yore-native-helper-phase2-pattern-v1\n";
const markerPath = resolve(bundle, "Contents/Resources/.yore-helper-phase2-pattern-owner");
const build = buildSchema.parse(
  JSON.parse(await readFile(resolve(outputDirectory, "build.json"), "utf8")),
);
assert.equal(build.classification, "partial-m1-helper-phase2-pattern-build");

let existing;
try {
  existing = await lstat(bundle);
} catch (error) {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT")
    throw error;
}
if (existing) {
  assert.ok(existing.isDirectory() && !existing.isSymbolicLink());
  assert.equal(
    await readFile(markerPath, "utf8"),
    marker,
    "Refusing to overwrite an unowned pattern .app directory",
  );
}

const staging = await mkdtemp(resolve(outputDirectory, ".phase2-pattern-staging-"));
const contents = resolve(staging, "Contents");
const macos = resolve(contents, "MacOS");
const resources = resolve(contents, "Resources");
const runtime = resolve(resources, "runtime");
const native = resolve(resources, "native");
await mkdir(macos, { recursive: true });
await mkdir(runtime, { recursive: true });
await mkdir(native, { recursive: true });

/** @param {string} source
 * @param {string} destination */
async function cloneOrCopy(source, destination) {
  try {
    await copyFile(source, destination, constants.COPYFILE_FICLONE_FORCE);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      typeof error.code !== "string" ||
      !["ENOTSUP", "EINVAL", "EXDEV"].includes(error.code)
    )
      throw error;
    await copyFile(source, destination);
  }
}

const sourceBun = await realpath("/opt/homebrew/bin/bun");
const bundledBun = resolve(runtime, "bun");
const bundledHelper = resolve(macos, "YoreAppKitHost");
const bundledAddon = resolve(native, "macos-helper-transport.node");
await cloneOrCopy(sourceBun, bundledBun);
await copyFile(build.outputs.helper.path, bundledHelper);
await copyFile(build.outputs.addon.path, bundledAddon);
const patternBuild = await Bun.build({
  entrypoints: [resolve(repository, "scripts/native/helper-phase2-pattern-child.mjs")],
  outdir: runtime,
  naming: "helper-phase2-pattern-child.mjs",
  target: "bun",
  format: "esm",
  minify: false,
  sourcemap: "none",
});
assert.equal(
  patternBuild.success,
  true,
  patternBuild.logs.map((value) => value.message).join("\n"),
);
await writeFile(resolve(resources, ".yore-helper-phase2-pattern-owner"), marker);
await writeFile(
  resolve(contents, "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>YoreAppKitHost</string><key>CFBundleIdentifier</key><string>org.yore.native-helper-phase2-pattern</string><key>CFBundleName</key><string>Yore Native Helper Phase 2 Pattern</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>14.0</string><key>LSUIElement</key><true/></dict></plist>\n`,
);
await chmod(bundledBun, 0o755);
await chmod(bundledHelper, 0o755);
if (existing) await rm(bundle, { recursive: true });
await rename(staging, bundle);

/** @param {string[]} command */
function run(command) {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, `${command.join(" ")} failed: ${result.stderr.toString()}`);
  return `${result.stdout.toString()}${result.stderr.toString()}`.trim();
}

/** @param {string} binary */
function classify(binary) {
  const paths = run(["/usr/bin/otool", "-L", binary])
    .split("\n")
    .slice(1)
    .map(/** @param {string} line */ (line) => line.trim().split(" (")[0])
    .filter(Boolean);
  for (const path of paths) {
    assert.ok(
      path.startsWith("/System/Library/") || path.startsWith("/usr/lib/"),
      `Unapproved dependency in ${binary}: ${String(path)}`,
    );
  }
  return paths.map((path) => ({ path, classification: "system" }));
}

const packagedRuntime = resolve(bundle, "Contents/Resources/runtime");
const packagedBun = resolve(packagedRuntime, "bun");
const packagedHelper = resolve(bundle, "Contents/MacOS/YoreAppKitHost");
const packagedAddon = resolve(bundle, "Contents/Resources/native/macos-helper-transport.node");
const childSource = await readFile(
  resolve(packagedRuntime, "helper-phase2-pattern-child.mjs"),
  "utf8",
);
assert.equal(childSource.includes(repository), false);
assert.equal(childSource.includes("/opt/homebrew"), false);
/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const evidence = {
  schema: 1,
  classification: "unsigned-local-helper-phase2-pattern-bundle",
  launchMode: "direct-bundle-main-executable-with-phase2-pattern-flag",
  bundle,
  hashes: {
    sourceBun: sha256(await readFile(sourceBun)),
    bundledBun: sha256(await readFile(packagedBun)),
    sourceHelper: build.outputs.helper.sha256,
    bundledHelper: sha256(await readFile(packagedHelper)),
    sourceAddon: build.outputs.addon.sha256,
    bundledAddon: sha256(await readFile(packagedAddon)),
    childScript: sha256(
      await readFile(resolve(packagedRuntime, "helper-phase2-pattern-child.mjs")),
    ),
  },
  inputs: {
    childEntrySourceSha256: sha256(
      await readFile(resolve(repository, "scripts/native/helper-phase2-pattern-child.mjs")),
    ),
    transportSourceSha256: sha256(
      await readFile(resolve(repository, "scripts/native/helper-phase2-transport.mjs")),
    ),
  },
  dependencies: {
    bun: classify(packagedBun),
    helper: classify(packagedHelper),
    addon: classify(packagedAddon),
  },
  limitations: [
    "Unsigned local feasibility bundle; no signing, notarization, updater, or clean-machine claim.",
    "Direct executable launch only; LaunchServices and Finder remain untested.",
    "Pattern mappings only; no AppKit window/view, CanvasKit, input, IME, accessibility, or desktop runtime.",
  ],
};
assert.equal(evidence.hashes.sourceBun, evidence.hashes.bundledBun);
assert.equal(evidence.hashes.sourceHelper, evidence.hashes.bundledHelper);
assert.equal(evidence.hashes.sourceAddon, evidence.hashes.bundledAddon);
await writeFile(resolve(outputDirectory, "package.json"), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
