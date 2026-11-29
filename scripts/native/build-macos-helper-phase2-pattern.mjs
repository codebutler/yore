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
const outputDirectory = "/private/tmp/yore-native-helper-phase2-pattern";
const phase1Output = "/private/tmp/yore-native-helper-phase1";
await mkdir(outputDirectory, { recursive: true });
assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");

/** @param {string[]} command */
function spawn(command) {
  const result = Bun.spawnSync(command, {
    cwd: repository,
    env: { ...process.env, TMPDIR: outputDirectory },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `${command.join(" ")} failed (${String(result.exitCode)}):\n${result.stdout.toString()}${result.stderr.toString()}`,
    );
  }
  return result.stdout.toString().trim();
}

spawn(["/opt/homebrew/bin/bun", "scripts/native/build-macos-helper-phase1.mjs"]);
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
assert.equal(phase1Build.protocolResult.assertions, 199);
assert.equal(phase1Build.transportCoreResult.assertions, 254);

const clang = spawn(["/usr/bin/xcrun", "--find", "clang++"]);
const sdk = spawn(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]);
const common = [
  "-std=c++20",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-isysroot",
  sdk,
  "-mmacosx-version-min=14.0",
];
const test = resolve(outputDirectory, "phase2-pattern-test");
const sanitized = resolve(outputDirectory, "phase2-pattern-sanitized");
const testSources = [
  resolve(sources, "transport-core.cc"),
  resolve(sources, "phase2-codec.cc"),
  resolve(sources, "phase2-pattern.cc"),
  resolve(sources, "phase2-pattern-test.cc"),
];
const commands = {
  test: [clang, ...common, ...testSources, "-o", test],
  sanitized: [
    clang,
    ...common,
    "-fsanitize=address,undefined",
    "-fno-omit-frame-pointer",
    ...testSources,
    "-o",
    sanitized,
  ],
};
spawn(commands.test);
spawn(commands.sanitized);
const result = resultRecord.parse(JSON.parse(spawn([test])));
const sanitizedResult = resultRecord.parse(JSON.parse(spawn([sanitized])));
assert.equal(result.status, "pass");
assert.deepEqual(sanitizedResult, result);
for (let iteration = 0; iteration < 20; iteration++)
  assert.deepEqual(resultRecord.parse(JSON.parse(spawn([test]))), result);

/** @param {string | NodeJS.ArrayBufferView} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sourceFiles = [
  "transport-core.h",
  "transport-core.cc",
  "phase2-codec.h",
  "phase2-codec.cc",
  "phase2-state.h",
  "phase2-state.cc",
  "phase2-pattern.h",
  "phase2-pattern.cc",
  "phase2-pattern-test.cc",
  "phase2-pattern-addon.h",
  "phase2-pattern-addon.cc",
  "phase2-pattern-helper.h",
  "phase2-surface-session.h",
  "phase2-pattern-helper.cc",
  "phase2-presentation.h",
  "phase2-presentation.cc",
  "phase2-appkit-surface.h",
  "phase2-appkit-surface.mm",
  "helper-process.h",
  "helper-process.cc",
  "transport-addon.cc",
  "helper-main.mm",
];
/** @type {Record<string,string>} */
const sourceHashes = {};
for (const name of sourceFiles) sourceHashes[name] = sha256(await readFile(resolve(sources, name)));
const evidence = {
  schema: 1,
  classification: "partial-m1-helper-phase2-pattern-build",
  scope: "private-shared-mapping-pattern-transport-no-appkit-surface",
  preserved: {
    phase1ProtocolAssertions: phase1Build.protocolResult.assertions,
    transportCoreAssertions: phase1Build.transportCoreResult.assertions,
    phase1AddonAppKitFree: !phase1Build.dependencies.addon.some((value) =>
      /AppKit|Cocoa/.test(value),
    ),
  },
  result,
  verification: { sanitized: "address-and-undefined-behavior-pass", repeatedRuns: 20 },
  outputs: {
    helper: phase1Build.outputs.helper,
    addon: phase1Build.outputs.addon,
    test: { path: test, sha256: sha256(await readFile(test)) },
    sanitized: { path: sanitized, sha256: sha256(await readFile(sanitized)) },
  },
  commands,
  sources: sourceHashes,
  limits: {
    slotsPerGeneration: 3,
    maximumMappedGenerations: 2,
    maximumMappedBytes: 96 * 1024 * 1024,
  },
  exclusions: [
    "No AppKit window or view",
    "No CanvasKit or production renderer",
    "This pattern/map test does not execute the separately probed private raw-input path; no physical input, renderer delivery, IME, accessibility, media, or public GUI claim",
  ],
  toolchain: phase1Build.toolchain,
};
await writeFile(resolve(outputDirectory, "build.json"), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
