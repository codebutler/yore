#!/usr/bin/env bun
import { z } from "zod";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const resultRecord = z.record(z.string(), z.unknown());
const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const sources = resolve(repository, "sdk/platform/native/macos-helper");
const outputDirectory = "/private/tmp/yore-native-input-slice1";
let sdlBuildDirectory;
for (let index = 2; index < process.argv.length; index++) {
  if (process.argv[index] === "--sdl-build" && index + 1 < process.argv.length)
    sdlBuildDirectory = resolve(process.argv[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(process.argv[index])}`);
}
assert.ok(sdlBuildDirectory, "--sdl-build is required");
assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
await mkdir(outputDirectory, { recursive: true });

/** @param {string[]} command */
function run(command) {
  const result = Bun.spawnSync(command, {
    cwd: repository,
    env: { ...process.env, TMPDIR: outputDirectory },
    stdout: "pipe",
    stderr: "pipe",
  });
  assert.equal(
    result.exitCode,
    0,
    `${command.join(" ")} failed:\n${result.stdout.toString()}${result.stderr.toString()}`,
  );
  return result.stdout.toString().trim();
}

const sdlBuild = z
  .looseObject({ classification: z.string(), version: z.string(), deploymentTarget: z.string() })
  .parse(JSON.parse(await readFile(resolve(sdlBuildDirectory, "build.json"), "utf8")));
assert.equal(sdlBuild.classification, "pinned-sdl3-source-build");
assert.equal(sdlBuild.version, "3.4.16");
assert.equal(sdlBuild.deploymentTarget, "macOS 14.0 arm64");

const clang = run(["/usr/bin/xcrun", "--find", "clang++"]);
const sdk = run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]);
const common = [
  "-std=c++20",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-isysroot",
  sdk,
  "-mmacosx-version-min=14.0",
  `-I${resolve(sdlBuildDirectory, "install/include")}`,
];
const sourceFiles = [
  "transport-core.cc",
  "native-input-codec.cc",
  "native-input-integration.cc",
  "native-input-state.cc",
  "native-input-sdl.cc",
  "native-input-test.cc",
];
const headers = [
  "transport-core.h",
  "native-input-codec.h",
  "native-input-integration.h",
  "native-input-state.h",
  "native-input-sdl.h",
];
const testBinary = resolve(outputDirectory, "native-input-slice1-test");
const sanitizedBinary = resolve(outputDirectory, "native-input-slice1-sanitized");
const compile = [
  clang,
  ...common,
  ...sourceFiles.map((name) => resolve(sources, name)),
  "-o",
  testBinary,
];
const compileSanitized = [
  clang,
  ...common,
  "-fsanitize=address,undefined",
  "-fno-omit-frame-pointer",
  ...sourceFiles.map((name) => resolve(sources, name)),
  "-o",
  sanitizedBinary,
];
run(compile);
run(compileSanitized);

const result = resultRecord.parse(JSON.parse(run([testBinary])));
const sanitizedResult = resultRecord.parse(JSON.parse(run([sanitizedBinary])));
assert.deepEqual(sanitizedResult, result);
assert.equal(result.status, "pass");
assert.equal(result.classification, "private-native-input-codec-state");
for (let iteration = 0; iteration < 50; iteration++)
  assert.deepEqual(resultRecord.parse(JSON.parse(run([testBinary]))), result);

/** @param {string} binary */
function dependencies(binary) {
  return run(["/usr/bin/otool", "-L", binary])
    .split("\n")
    .slice(1)
    .map(/** @param {string} line */ (line) => line.trim().split(" (")[0])
    .filter(Boolean);
}
const binaryDependencies = dependencies(testBinary);
for (const dependency of binaryDependencies) {
  assert.ok(
    dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/"),
    `Unexpected native input test dependency: ${String(dependency)}`,
  );
}
assert.ok(!binaryDependencies.some((dependency) => dependency.includes("SDL")));

/** @param {string | NodeJS.ArrayBufferView} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** @type {Record<string,string>} */
const sourceHashes = {};
for (const name of [...headers, ...sourceFiles])
  sourceHashes[name] = sha256(await readFile(resolve(sources, name)));
const evidence = {
  schema: 1,
  classification: "partial-m1-private-native-input-slice1-verified",
  scope: "pointer-wheel-key-focus-loss-geometry-codecs-and-pure-coordinator-state",
  baselineCommit: "1f1525c46",
  result,
  verification: {
    strictCompilerWarnings: true,
    addressAndUndefinedBehaviorSanitizers: "pass",
    repeatedRuns: 50,
    pinnedSdlConstantsFromHeaders: true,
    linkedSdlRuntime: false,
  },
  protocol: {
    codecVersion: 1,
    maximumBatchEntries: 64,
    maximumBatchBytes: 16 * 1024,
    recordBytes: 192,
    descriptors: 0,
    textPayloadBytes: 0,
    activation:
      "geometry-observed -> Bun target/metrics/subscriber publication -> activation command -> helper activation barrier",
    recovery:
      "input-loss -> all-released focus/geometry snapshot -> Bun cancellation acknowledgement -> helper completion barrier",
    focus:
      "live means epoch/geometry synchronized; focused-false suppresses helper admission and is rejected by Bun for activating input",
    pointerScope:
      "slice 1 admits one normalized mouse stream (pointer id 1); multi-pointer touch/pen awaits bounded per-contact state",
    commandOwnership:
      "activation/resync commands remain stable pending values until exact outbound-queue confirmation; newer identity cancels stale pending values",
  },
  outputs: {
    test: { path: testBinary, sha256: sha256(await readFile(testBinary)) },
    sanitized: {
      path: sanitizedBinary,
      sha256: sha256(await readFile(sanitizedBinary)),
    },
  },
  dependencies: binaryDependencies,
  commands: { compile, compileSanitized },
  sources: sourceHashes,
  sdlProvenance: {
    version: sdlBuild.version,
    revision: sdlBuild.revision,
    sourceSha256: sdlBuild.sourceSha256,
    buildEvidence: resolve(sdlBuildDirectory, "build.json"),
  },
  toolchain: {
    bun: process.versions.bun,
    clang: run([clang, "--version"]).split("\n")[0],
    sdk,
    sdkVersion: run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"]),
    macos: run(["/usr/bin/sw_vers", "-productVersion"]),
    arch: process.arch,
  },
  excluded: [
    "This executable remains a pure deterministic state/codec test; packaged SDL helper probes carry the separate runtime transport evidence.",
    "No text, editing-session, IME, clipboard, drag/drop, or accessibility schema.",
    "No renderer, UiEnvironment, window policy, vendor, public GUI, descriptor, or native-handle change.",
    "No physical input, live drag, normal registry desktop, or full desktop claim.",
  ],
};
await writeFile(
  resolve(outputDirectory, "evidence.json"),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(JSON.stringify(evidence, null, 2));
