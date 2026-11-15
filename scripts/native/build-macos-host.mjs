#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const source = resolve(repository, "sdk/platform/native/macos-host/addon.mm");
let output = "/private/tmp/yore-native-host/macos-host.node";
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--out" && args[index + 1]) output = resolve(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.equal(process.platform, "darwin", "The AppKit probe builds only on macOS");
assert.equal(process.arch, "arm64", "This recorded feasibility slice targets Apple silicon");

/** @param {string} command @param {string[]} commandArgs */
function run(command, commandArgs) {
  const result = Bun.spawnSync([command, ...commandArgs], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(
      `${command} failed (${String(result.exitCode)}):\n${result.stdout.toString()}${result.stderr.toString()}`,
    );
  }
  return result.stdout.toString().trim();
}

const clang = run("/usr/bin/xcrun", ["--find", "clang++"]);
const sdk = run("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"]);
const candidates = ["/opt/homebrew/opt/node/include/node", "/usr/local/opt/node/include/node"];
let nodeInclude;
for (const candidate of candidates) {
  try {
    await access(resolve(candidate, "node_api.h"));
    nodeInclude = candidate;
    break;
  } catch {}
}
assert.ok(nodeInclude, "No installed Node-API headers found in supported Homebrew prefixes");
await mkdir(dirname(output), { recursive: true });
const command = [
  clang,
  "-std=c++20",
  "-fobjc-arc",
  "-fvisibility=hidden",
  "-Werror",
  "-Wno-deprecated-declarations",
  "-bundle",
  "-undefined",
  "dynamic_lookup",
  "-isysroot",
  sdk,
  "-mmacosx-version-min=14.0",
  `-I${nodeInclude}`,
  source,
  "-framework",
  "AppKit",
  "-framework",
  "CoreGraphics",
  "-framework",
  "CoreVideo",
  "-o",
  output,
];
run(command[0], command.slice(1));
const sourceBytes = await readFile(source);
const outputBytes = await readFile(output);
/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const evidence = {
  schema: 1,
  source: "sdk/platform/native/macos-host/addon.mm",
  sourceSha256: sha256(sourceBytes),
  output,
  outputSha256: sha256(outputBytes),
  command,
  toolchain: {
    bun: process.versions.bun,
    napi: process.versions.napi,
    clang: run(clang, ["--version"]).split("\n")[0],
    sdk,
    sdkVersion: run("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-version"]),
    macos: run("/usr/bin/sw_vers", ["-productVersion"]),
    arch: process.arch,
  },
};
await writeFile(`${output}.build.json`, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
