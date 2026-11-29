#!/usr/bin/env bun
import { z } from "zod";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const resultRecord = z.record(z.string(), z.unknown());
const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const sourceDirectory = resolve(repository, "sdk/platform/native/macos-helper");
const outputDirectory = "/private/tmp/yore-native-helper-phase2-slice1";
const extractionBaselineCommit = "f47677337";
await mkdir(outputDirectory, { recursive: true });
assert.equal(process.platform, "darwin", "Phase-2 slice 1 targets macOS");
assert.equal(process.arch, "arm64", "Phase-2 slice 1 records Apple-silicon evidence");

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
  return result.stdout;
}

/** @param {string[]} command */
const text = (command) => spawn(command).toString().trim();
/** @param {string | NodeJS.ArrayBufferView} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const clang = text(["/usr/bin/xcrun", "--find", "clang++"]);
const sdk = text(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]);
const common = [
  "-std=c++20",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-isysroot",
  sdk,
  "-mmacosx-version-min=14.0",
];

const phase1Test = resolve(outputDirectory, "phase1-protocol-test");
const phase2Test = resolve(outputDirectory, "phase2-slice1-test");
const phase2Sanitized = resolve(outputDirectory, "phase2-slice1-sanitized");
const commands = {
  phase1Fixture: [
    clang,
    ...common,
    resolve(sourceDirectory, "transport-core.cc"),
    resolve(sourceDirectory, "protocol.cc"),
    resolve(sourceDirectory, "protocol-test.cc"),
    "-o",
    phase1Test,
  ],
  phase2Slice1: [
    clang,
    ...common,
    resolve(sourceDirectory, "transport-core.cc"),
    resolve(sourceDirectory, "protocol.cc"),
    resolve(sourceDirectory, "phase2-codec.cc"),
    resolve(sourceDirectory, "phase2-state.cc"),
    resolve(sourceDirectory, "phase2-test.cc"),
    "-o",
    phase2Test,
  ],
  phase2Sanitized: [
    clang,
    ...common,
    "-fsanitize=address,undefined",
    "-fno-omit-frame-pointer",
    resolve(sourceDirectory, "transport-core.cc"),
    resolve(sourceDirectory, "protocol.cc"),
    resolve(sourceDirectory, "phase2-codec.cc"),
    resolve(sourceDirectory, "phase2-state.cc"),
    resolve(sourceDirectory, "phase2-test.cc"),
    "-o",
    phase2Sanitized,
  ],
};

spawn(commands.phase1Fixture);
spawn(commands.phase2Slice1);
spawn(commands.phase2Sanitized);
const phase1Result = resultRecord.parse(JSON.parse(text([phase1Test])));
const phase2Result = resultRecord.parse(JSON.parse(text([phase2Test])));
const sanitizedResult = resultRecord.parse(JSON.parse(text([phase2Sanitized])));
assert.equal(phase1Result.status, "pass");
assert.equal(phase2Result.status, "pass");
assert.deepEqual(sanitizedResult, phase2Result);
for (let iteration = 0; iteration < 20; iteration++)
  assert.deepEqual(resultRecord.parse(JSON.parse(text([phase2Test]))), phase2Result);

const extractionFiles = ["transport-core.h", "transport-core.cc"];
const wrapperFiles = ["protocol.h", "protocol.cc"];
const unchangedV1Files = ["protocol-test.cc"];
const extendedIntegrationFiles = ["transport-addon.cc", "helper-main.mm"];
const phase2Files = [
  "phase2-codec.h",
  "phase2-codec.cc",
  "phase2-state.h",
  "phase2-state.cc",
  "phase2-test.cc",
];
/** @type {Record<string,string>} */
const extractionSourceHashes = {};
/** @type {Record<string,string>} */
const currentWrapperHashes = {};
/** @type {Record<string,string>} */
const baselineWrapperHashes = {};
/** @type {Record<string,string>} */
const currentUnchangedV1Hashes = {};
/** @type {Record<string,string>} */
const baselineUnchangedV1Hashes = {};
/** @type {Record<string,string>} */
const currentExtendedIntegrationHashes = {};
/** @type {Record<string,string>} */
const baselineExtendedIntegrationHashes = {};
/** @type {Record<string,string>} */
const phase2SourceHashes = {};
for (const name of extractionFiles)
  extractionSourceHashes[name] = sha256(await readFile(resolve(sourceDirectory, name)));
for (const name of wrapperFiles) {
  currentWrapperHashes[name] = sha256(await readFile(resolve(sourceDirectory, name)));
  baselineWrapperHashes[name] = sha256(
    spawn([
      "/usr/bin/git",
      "show",
      `${extractionBaselineCommit}:sdk/platform/native/macos-helper/${name}`,
    ]),
  );
}
for (const name of unchangedV1Files) {
  currentUnchangedV1Hashes[name] = sha256(await readFile(resolve(sourceDirectory, name)));
  baselineUnchangedV1Hashes[name] = sha256(
    spawn([
      "/usr/bin/git",
      "show",
      `${extractionBaselineCommit}:sdk/platform/native/macos-helper/${name}`,
    ]),
  );
}
for (const name of extendedIntegrationFiles) {
  currentExtendedIntegrationHashes[name] = sha256(await readFile(resolve(sourceDirectory, name)));
  baselineExtendedIntegrationHashes[name] = sha256(
    spawn([
      "/usr/bin/git",
      "show",
      `${extractionBaselineCommit}:sdk/platform/native/macos-helper/${name}`,
    ]),
  );
}
for (const name of phase2Files)
  phase2SourceHashes[name] = sha256(await readFile(resolve(sourceDirectory, name)));
assert.deepEqual(
  currentUnchangedV1Hashes,
  baselineUnchangedV1Hashes,
  "Phase-1 golden fixture changed during transport integration",
);
assert.equal(phase1Result.assertions, 199, "V1 golden fixture assertion count changed");

const evidence = {
  schema: 1,
  classification: "partial-m1-helper-phase2-slice1-verified",
  scope: "private-codecs-and-pure-ownership-state-only",
  transportCoreExtraction: {
    baselineCommit: extractionBaselineCommit,
    sourceHashes: extractionSourceHashes,
    wrapperHashes: {
      current: currentWrapperHashes,
      beforeExtraction: baselineWrapperHashes,
    },
    unchangedV1Hashes: {
      current: currentUnchangedV1Hashes,
      baseline: baselineUnchangedV1Hashes,
    },
    extendedIntegrationHashes: {
      current: currentExtendedIntegrationHashes,
      beforePatternMode: baselineExtendedIntegrationHashes,
    },
    compatibility: {
      phase1GoldenTestSourceUnchanged: true,
      addonAndHelperExtendedByFinitePatternMode: true,
      exactV1WireVectorsExercised: true,
      expectedAssertions: 199,
    },
    fixture: phase1Result,
  },
  phase2: {
    result: phase2Result,
    verification: {
      sanitized: "address-and-undefined-behavior-pass",
      repeatedRuns: 20,
    },
    limits: {
      slotHeaderBytes: 64,
      slotsPerGeneration: 3,
      maximumSlotMappingBytes: 16 * 1024 * 1024,
      maximumMappedGenerations: 2,
      maximumMappedBytes: 96 * 1024 * 1024,
    },
    scaleEvidence: {
      codecValues: [1, 2],
      classification: "simulated-metadata-only",
      observedAppKitBackingScale: false,
    },
    excluded: [
      "AppKit window or view",
      "pixels or CanvasKit",
      "input, IME, or accessibility schema",
      "native backing-scale observation",
    ],
  },
  outputs: {
    phase1Test: { path: phase1Test, sha256: sha256(await readFile(phase1Test)) },
    phase2Test: { path: phase2Test, sha256: sha256(await readFile(phase2Test)) },
    phase2Sanitized: {
      path: phase2Sanitized,
      sha256: sha256(await readFile(phase2Sanitized)),
    },
  },
  commands,
  sources: phase2SourceHashes,
  toolchain: {
    bun: process.versions.bun,
    clang: text([clang, "--version"]).split("\n")[0],
    sdk,
    sdkVersion: text(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"]),
    macos: text(["/usr/bin/sw_vers", "-productVersion"]),
    arch: process.arch,
  },
};
await writeFile(
  resolve(outputDirectory, "evidence.json"),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(JSON.stringify(evidence, null, 2));
