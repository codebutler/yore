#!/usr/bin/env bun
import { z } from "zod";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const resultRecord = z.record(z.string(), z.unknown());
const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const outputDirectory = "/private/tmp/yore-native-helper-phase1";
const sources = resolve(repository, "sdk/platform/native/macos-helper");
assert.equal(process.platform, "darwin", "The helper phase-1 spike builds only on macOS");
assert.equal(process.arch, "arm64", "This feasibility record targets Apple silicon");
await mkdir(outputDirectory, { recursive: true });

/** @param {string[]} command */
function run(command) {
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

const clang = run(["/usr/bin/xcrun", "--find", "clang++"]);
const sdk = run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]);
let nodeInclude;
for (const candidate of [
  "/opt/homebrew/opt/node/include/node",
  "/usr/local/opt/node/include/node",
]) {
  try {
    await access(resolve(candidate, "node_api.h"));
    nodeInclude = candidate;
    break;
  } catch {}
}
assert.ok(nodeInclude, "No installed Node-API headers found in supported prefixes");

const common = [
  "-std=c++20",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-isysroot",
  sdk,
  "-mmacosx-version-min=14.0",
];
const protocolTest = resolve(outputDirectory, "protocol-test");
const transportCoreTest = resolve(outputDirectory, "transport-core-test");
const transportCoreSanitized = resolve(outputDirectory, "transport-core-sanitized");
const addon = resolve(outputDirectory, "macos-helper-transport.node");
const helper = resolve(outputDirectory, "YoreAppKitHost");
const commands = {
  protocolTest: [
    clang,
    ...common,
    resolve(sources, "transport-core.cc"),
    resolve(sources, "protocol.cc"),
    resolve(sources, "protocol-test.cc"),
    "-o",
    protocolTest,
  ],
  transportCoreTest: [
    clang,
    ...common,
    resolve(sources, "transport-core.cc"),
    resolve(sources, "transport-core-test.cc"),
    "-o",
    transportCoreTest,
  ],
  transportCoreSanitized: [
    clang,
    ...common,
    "-fsanitize=address,undefined",
    "-fno-omit-frame-pointer",
    resolve(sources, "transport-core.cc"),
    resolve(sources, "transport-core-test.cc"),
    "-o",
    transportCoreSanitized,
  ],
  addon: [
    clang,
    ...common,
    "-fvisibility=hidden",
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    `-I${nodeInclude}`,
    resolve(sources, "transport-core.cc"),
    resolve(sources, "protocol.cc"),
    resolve(sources, "phase2-codec.cc"),
    resolve(sources, "phase2-state.cc"),
    resolve(sources, "phase2-pattern.cc"),
    resolve(sources, "native-input-codec.cc"),
    resolve(sources, "native-input-state.cc"),
    resolve(sources, "native-input-integration.cc"),
    resolve(sources, "desktop-catalog-checkpoint.cc"),
    resolve(sources, "phase2-pattern-addon.cc"),
    resolve(sources, "transport-addon.cc"),
    "-o",
    addon,
  ],
  helper: [
    clang,
    ...common,
    "-fobjc-arc",
    resolve(sources, "transport-core.cc"),
    resolve(sources, "protocol.cc"),
    resolve(sources, "phase2-codec.cc"),
    resolve(sources, "phase2-state.cc"),
    resolve(sources, "phase2-pattern.cc"),
    resolve(sources, "native-input-codec.cc"),
    resolve(sources, "native-input-state.cc"),
    resolve(sources, "native-input-integration.cc"),
    resolve(sources, "desktop-catalog-input-fixture.cc"),
    resolve(sources, "desktop-catalog-checkpoint.cc"),
    resolve(sources, "helper-process.cc"),
    resolve(sources, "phase2-presentation.cc"),
    resolve(sources, "phase2-appkit-surface.mm"),
    resolve(sources, "phase2-pattern-helper.cc"),
    resolve(sources, "helper-main.mm"),
    "-framework",
    "AppKit",
    "-framework",
    "CoreVideo",
    "-o",
    helper,
  ],
};
run(commands.protocolTest);
const protocolResult = resultRecord.parse(JSON.parse(run([protocolTest])));
assert.equal(protocolResult.status, "pass");
run(commands.transportCoreTest);
run(commands.transportCoreSanitized);
const transportCoreResult = resultRecord.parse(JSON.parse(run([transportCoreTest])));
const transportCoreSanitizedResult = resultRecord.parse(JSON.parse(run([transportCoreSanitized])));
assert.equal(transportCoreResult.status, "pass");
/** @param {Record<string,unknown>} result */
const stableCoreResult = ({ realSmallSocketWouldBlock: _observation, ...stable }) => stable;
assert.deepEqual(
  stableCoreResult(transportCoreSanitizedResult),
  stableCoreResult(transportCoreResult),
);
const realBackpressureObservations = [
  transportCoreResult.realSmallSocketWouldBlock,
  transportCoreSanitizedResult.realSmallSocketWouldBlock,
];
for (let iteration = 0; iteration < 20; iteration++) {
  const repeated = resultRecord.parse(JSON.parse(run([transportCoreTest])));
  assert.deepEqual(stableCoreResult(repeated), stableCoreResult(transportCoreResult));
  realBackpressureObservations.push(repeated.realSmallSocketWouldBlock);
}
run(commands.addon);
run(commands.helper);

/** @param {string} binary */
function dependencies(binary) {
  return run(["/usr/bin/otool", "-L", binary])
    .split("\n")
    .slice(1)
    .map(/** @param {string} line */ (line) => line.trim().split(" (")[0])
    .filter(Boolean);
}

const addonDependencies = dependencies(addon);
const helperDependencies = dependencies(helper);
for (const dependency of [...addonDependencies, ...helperDependencies]) {
  assert.ok(
    dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/"),
    `Unapproved non-system dependency: ${String(dependency)}`,
  );
}
assert.equal(
  addonDependencies.some((dependency) => /AppKit|Cocoa/.test(dependency)),
  false,
  "The transport addon must remain AppKit-free",
);

/** @param {string | NodeJS.ArrayBufferView} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sourceFiles = [
  "transport-core.h",
  "transport-core.cc",
  "transport-core-test.cc",
  "protocol.h",
  "protocol.cc",
  "protocol-test.cc",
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
  "desktop-catalog-input-fixture.h",
  "desktop-catalog-input-fixture.cc",
  "desktop-catalog-checkpoint.h",
  "desktop-catalog-checkpoint.cc",
  "phase2-pattern-addon.h",
  "phase2-pattern-addon.cc",
  "helper-process.h",
  "helper-process.cc",
  "phase2-pattern-helper.h",
  "phase2-surface-session.h",
  "phase2-pattern-helper.cc",
  "phase2-presentation.h",
  "phase2-presentation.cc",
  "phase2-appkit-surface.h",
  "phase2-appkit-surface.mm",
  "transport-addon.cc",
  "helper-main.mm",
];
/** @type {Record<string,string>} */
const sourceHashes = {};
for (const name of sourceFiles) sourceHashes[name] = sha256(await readFile(resolve(sources, name)));
const evidence = {
  schema: 1,
  classification: "partial-m1-helper-phase1-build",
  outputs: {
    protocolTest: { path: protocolTest, sha256: sha256(await readFile(protocolTest)) },
    transportCoreTest: {
      path: transportCoreTest,
      sha256: sha256(await readFile(transportCoreTest)),
    },
    transportCoreSanitized: {
      path: transportCoreSanitized,
      sha256: sha256(await readFile(transportCoreSanitized)),
    },
    addon: { path: addon, sha256: sha256(await readFile(addon)) },
    helper: { path: helper, sha256: sha256(await readFile(helper)) },
  },
  protocolResult,
  transportCoreResult,
  transportCoreVerification: {
    sanitized: "address-and-undefined-behavior-pass",
    repeatedRuns: 20,
    realSmallSocketBackpressure: {
      runs: realBackpressureObservations.length,
      observedRuns: realBackpressureObservations.filter(Boolean).length,
    },
    injectedFaultEvidence: [
      "ancillary EAGAIN after partial prefix",
      "bounded EINTR",
      "MSG_CTRUNC with visible received rights",
    ],
  },
  dependencies: { addon: addonDependencies, helper: helperDependencies },
  commands,
  sources: sourceHashes,
  toolchain: {
    bun: process.versions.bun,
    napi: process.versions.napi,
    clang: run([clang, "--version"]).split("\n")[0],
    sdk,
    sdkVersion: run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"]),
    macos: run(["/usr/bin/sw_vers", "-productVersion"]),
    arch: process.arch,
  },
};
await writeFile(resolve(outputDirectory, "build.json"), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
