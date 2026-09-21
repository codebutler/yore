#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const outputDirectory = "/private/tmp/yore-native-helper-phase1";
const sources = resolve(repository, "sdk/platform/native/macos-helper");
assert.equal(process.platform, "darwin", "The helper phase-1 spike builds only on macOS");
assert.equal(process.arch, "arm64", "This feasibility record targets Apple silicon");
await mkdir(outputDirectory, { recursive: true });

function run(command) {
  const result = Bun.spawnSync(command, {
    cwd: repository,
    env: { ...process.env, TMPDIR: outputDirectory },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `${command.join(" ")} failed (${result.exitCode}):\n${result.stdout.toString()}${result.stderr.toString()}`,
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
const addon = resolve(outputDirectory, "macos-helper-transport.node");
const helper = resolve(outputDirectory, "YoreAppKitHost");
const commands = {
  protocolTest: [
    clang,
    ...common,
    resolve(sources, "protocol.cc"),
    resolve(sources, "protocol-test.cc"),
    "-o",
    protocolTest,
  ],
  addon: [
    clang,
    ...common,
    "-fvisibility=hidden",
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    `-I${nodeInclude}`,
    resolve(sources, "protocol.cc"),
    resolve(sources, "transport-addon.cc"),
    "-o",
    addon,
  ],
  helper: [
    clang,
    ...common,
    "-fobjc-arc",
    resolve(sources, "protocol.cc"),
    resolve(sources, "helper-main.mm"),
    "-framework",
    "AppKit",
    "-o",
    helper,
  ],
};
run(commands.protocolTest);
const protocolResult = JSON.parse(run([protocolTest]));
assert.equal(protocolResult.status, "pass");
run(commands.addon);
run(commands.helper);

function dependencies(binary) {
  return run(["/usr/bin/otool", "-L", binary])
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" (")[0])
    .filter(Boolean);
}

const addonDependencies = dependencies(addon);
const helperDependencies = dependencies(helper);
for (const dependency of [...addonDependencies, ...helperDependencies]) {
  assert.ok(
    dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/"),
    `Unapproved non-system dependency: ${dependency}`,
  );
}
assert.equal(
  addonDependencies.some((dependency) => /AppKit|Cocoa/.test(dependency)),
  false,
  "The transport addon must remain AppKit-free",
);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sourceFiles = [
  "protocol.h",
  "protocol.cc",
  "protocol-test.cc",
  "transport-addon.cc",
  "helper-main.mm",
];
const sourceHashes = {};
for (const name of sourceFiles) sourceHashes[name] = sha256(await readFile(resolve(sources, name)));
const evidence = {
  schema: 1,
  classification: "partial-m1-helper-phase1-build",
  outputs: {
    protocolTest: { path: protocolTest, sha256: sha256(await readFile(protocolTest)) },
    addon: { path: addon, sha256: sha256(await readFile(addon)) },
    helper: { path: helper, sha256: sha256(await readFile(helper)) },
  },
  protocolResult,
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
