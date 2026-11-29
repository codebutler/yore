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
const outputDirectory = "/private/tmp/yore-native-helper-phase2-sdl";
const phase1Output = "/private/tmp/yore-native-helper-phase1";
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

run(["/opt/homebrew/bin/bun", "scripts/native/build-macos-helper-phase1.mjs"]);
const phase1Build = z
  .looseObject({
    protocolResult: z.looseObject({ assertions: z.number() }),
    transportCoreResult: z.looseObject({ assertions: z.number() }),
    dependencies: z.looseObject({ addon: z.array(z.string()) }),
    outputs: z.looseObject({
      helper: z.looseObject({ path: z.string(), sha256: z.string() }),
      addon: z.looseObject({ path: z.string(), sha256: z.string() }),
    }),
    toolchain: z.record(z.string(), z.unknown()),
  })
  .parse(JSON.parse(await readFile(resolve(phase1Output, "build.json"), "utf8")));
const sdlBuild = z
  .looseObject({ classification: z.string(), version: z.string(), deploymentTarget: z.string() })
  .parse(JSON.parse(await readFile(resolve(sdlBuildDirectory, "build.json"), "utf8")));
assert.equal(sdlBuild.classification, "pinned-sdl3-source-build");
assert.equal(sdlBuild.version, "3.4.16");
assert.equal(sdlBuild.deploymentTarget, "macOS 14.0 arm64");

const clang = run(["/usr/bin/xcrun", "--find", "clang++"]);
const sdk = run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]);
const helper = resolve(outputDirectory, "YoreSDLHost");
const catalogInputFixtureTest = resolve(outputDirectory, "desktop-catalog-input-fixture-test");
const catalogCheckpointTest = resolve(outputDirectory, "desktop-catalog-checkpoint-test");
const common = [
  "-std=c++20",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-isysroot",
  sdk,
  "-mmacosx-version-min=14.0",
];
const command = [
  clang,
  ...common,
  `-I${resolve(sdlBuildDirectory, "install/include")}`,
  resolve(sources, "transport-core.cc"),
  resolve(sources, "protocol.cc"),
  resolve(sources, "phase2-codec.cc"),
  resolve(sources, "phase2-state.cc"),
  resolve(sources, "phase2-pattern.cc"),
  resolve(sources, "native-input-codec.cc"),
  resolve(sources, "native-input-state.cc"),
  resolve(sources, "native-input-integration.cc"),
  resolve(sources, "native-input-sdl.cc"),
  resolve(sources, "desktop-catalog-input-fixture.cc"),
  resolve(sources, "desktop-catalog-input-sdl.cc"),
  resolve(sources, "desktop-catalog-checkpoint.cc"),
  resolve(sources, "helper-process.cc"),
  resolve(sources, "phase2-presentation.cc"),
  resolve(sources, "phase2-pattern-helper.cc"),
  resolve(sources, "phase2-sdl-cocoa.mm"),
  resolve(sources, "phase2-sdl-surface.cc"),
  resolve(sources, "helper-sdl-main.cc"),
  `-L${resolve(sdlBuildDirectory, "install/lib")}`,
  "-lSDL3",
  "-framework",
  "AppKit",
  "-Wl,-rpath,@executable_path/../Frameworks",
  "-o",
  helper,
];
run(command);
const catalogInputFixtureCommand = [
  clang,
  ...common,
  resolve(sources, "desktop-catalog-input-fixture.cc"),
  resolve(sources, "desktop-catalog-input-fixture-test.cc"),
  "-o",
  catalogInputFixtureTest,
];
run(catalogInputFixtureCommand);
const catalogInputFixtureResult = resultRecord.parse(JSON.parse(run([catalogInputFixtureTest])));
assert.equal(catalogInputFixtureResult.classification, "desktop-catalog-input-fixture-pass");
const catalogCheckpointCommand = [
  clang,
  ...common,
  resolve(sources, "transport-core.cc"),
  resolve(sources, "desktop-catalog-checkpoint.cc"),
  resolve(sources, "desktop-catalog-checkpoint-test.cc"),
  "-o",
  catalogCheckpointTest,
];
run(catalogCheckpointCommand);
const catalogCheckpointResult = resultRecord.parse(JSON.parse(run([catalogCheckpointTest])));
assert.equal(catalogCheckpointResult.classification, "desktop-catalog-checkpoint-pass");

/** @param {string} binary */
function dependencies(binary) {
  return run(["/usr/bin/otool", "-L", binary])
    .split("\n")
    .slice(1)
    .map(/** @param {string} line */ (line) => line.trim().split(" (")[0])
    .filter(Boolean);
}
const helperDependencies = dependencies(helper);
assert.ok(helperDependencies.includes("@rpath/libSDL3.0.dylib"));
for (const dependency of helperDependencies) {
  assert.ok(
    dependency === "@rpath/libSDL3.0.dylib" ||
      dependency.startsWith("/System/Library/") ||
      dependency.startsWith("/usr/lib/"),
    `Unapproved SDL helper dependency: ${String(dependency)}`,
  );
}
const rpaths = run(["/usr/bin/otool", "-l", helper]);
assert.match(rpaths, /@executable_path\/\.\.\/Frameworks/);
const buildVersion = run(["/usr/bin/vtool", "-show-build", helper]);
assert.match(buildVersion, /minos 14\.0/);
const calcFrameQueueResult = resultRecord.parse(
  JSON.parse(run(["/opt/homebrew/bin/bun", "scripts/native/test-calc-frame-queue.mjs"])),
);
assert.equal(calcFrameQueueResult.classification, "calc-frame-queue-pass");
assert.equal(calcFrameQueueResult.assertions, 36);

/** @param {string | NodeJS.ArrayBufferView} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sourceFiles = [
  "transport-core.h",
  "transport-core.cc",
  "protocol.h",
  "protocol.cc",
  "phase2-codec.h",
  "phase2-codec.cc",
  "phase2-state.h",
  "phase2-state.cc",
  "phase2-pattern.h",
  "phase2-pattern.cc",
  "native-input-codec.h",
  "native-input-codec.cc",
  "native-input-state.h",
  "native-input-state.cc",
  "native-input-integration.h",
  "native-input-integration.cc",
  "native-input-sdl.h",
  "native-input-sdl.cc",
  "desktop-catalog-input-fixture.h",
  "desktop-catalog-input-fixture.cc",
  "desktop-catalog-input-fixture-test.cc",
  "desktop-catalog-input-sdl.h",
  "desktop-catalog-input-sdl.cc",
  "desktop-catalog-checkpoint.h",
  "desktop-catalog-checkpoint.cc",
  "desktop-catalog-checkpoint-test.cc",
  "phase2-pattern-addon.h",
  "phase2-pattern-addon.cc",
  "phase2-pattern-helper.h",
  "phase2-surface-session.h",
  "phase2-pattern-helper.cc",
  "phase2-sdl-cocoa.h",
  "phase2-sdl-cocoa.mm",
  "phase2-presentation.h",
  "phase2-presentation.cc",
  "phase2-sdl-surface.h",
  "phase2-sdl-surface.cc",
  "helper-process.h",
  "helper-process.cc",
  "helper-sdl-main.cc",
];
/** @type {Record<string,string>} */
const sourceHashes = {};
for (const name of sourceFiles) sourceHashes[name] = sha256(await readFile(resolve(sources, name)));
const evidence = {
  schema: 1,
  classification: "partial-m1-helper-phase2-sdl-build",
  scope: "private-sdl3-window-surface-bgra-session-host",
  outputs: {
    helper: { path: helper, sha256: sha256(await readFile(helper)) },
    addon: phase1Build.outputs.addon,
  },
  sdl: sdlBuild,
  dependencies: {
    helper: helperDependencies,
    addon: phase1Build.dependencies.addon,
  },
  command,
  buildVersion,
  sources: sourceHashes,
  calcFrameQueue: {
    result: calcFrameQueueResult,
    sources: {
      implementation: sha256(
        await readFile(resolve(repository, "scripts/native/calc-frame-queue.mjs")),
      ),
      test: sha256(await readFile(resolve(repository, "scripts/native/test-calc-frame-queue.mjs"))),
    },
  },
  catalogInputFixture: {
    result: catalogInputFixtureResult,
    command: catalogInputFixtureCommand,
  },
  catalogCheckpoint: {
    result: catalogCheckpointResult,
    command: catalogCheckpointCommand,
    integration: "source-wired-not-gui-verified",
  },
  preserved: {
    phase1ProtocolAssertions: phase1Build.protocolResult.assertions,
    transportCoreAssertions: phase1Build.transportCoreResult.assertions,
    addonAppKitFree: !phase1Build.dependencies.addon.some((value) =>
      /AppKit|Cocoa|SDL/.test(value),
    ),
  },
  exclusions: [
    "CanvasKit and the Calculator child are bundled by the separate package script, not linked into this helper.",
    "Private finite raw-input transport is compiled; no renderer delivery, physical-input, live-drag, IME, accessibility, media, or public GUI claim.",
    "No signing, notarization, release updater, or clean-machine claim.",
  ],
};
await writeFile(resolve(outputDirectory, "build.json"), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
