#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import { parseNativeDesktopManualArguments } from "./native-desktop-manual-launch.mjs";
import {
  nativeDesktopBuildFingerprint,
  prepareNativeDesktopDevelopment,
} from "./native-desktop-development.mjs";
import { buildSkiaFfi } from "./build-skia-ffi.mjs";
import { verifyNativeSource, verifyArtifacts } from "./build-skia-dependencies.mjs";

assert.ok(
  process.platform === "darwin" && process.arch === "arm64",
  "Native Metal desktop requires macOS arm64",
);
const launch = parseNativeDesktopManualArguments(process.argv.slice(2), homedir());
if (launch.appId)
  assert.ok(Object.hasOwn(APP_TABLE, launch.appId), `Unknown catalog app: ${launch.appId}`);
const repository = resolve(import.meta.dir, "../..");
const outputDirectory = resolve(launch.cache, "ffi");
let sdl = launch.sdl;
if (!sdl) {
  try {
    const previous = JSON.parse(await readFile(resolve(outputDirectory, "manifest.json"), "utf8"));
    sdl = resolve(previous.sdl.path, "../..");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error(
      "First launch requires --sdl <SDL3 install directory>. See docs/native-desktop-manual.md.",
    );
  }
}
try {
  verifyNativeSource(resolve(launch.cache, "skia"));
  verifyArtifacts(
    launch.cache,
    JSON.parse(await readFile(resolve(launch.cache, "verified-manifest.json"), "utf8")),
  );
} catch (error) {
  throw new Error(
    `Native Skia cache is missing or changed. Build/verify it using scripts/native/build-skia-dependencies.mjs --cache "${launch.cache}" --build. See docs/native-desktop-manual.md.`,
    { cause: error },
  );
}
const toolchain = [
  ["/usr/bin/xcrun", "clang++", "--version"],
  ["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"],
  ["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"],
].map((command) => {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return result.stdout.toString();
});
const inputs = { repository, cache: launch.cache, sdl, toolchain };
const fingerprint = await nativeDesktopBuildFingerprint(inputs);
const native = await prepareNativeDesktopDevelopment({
  fingerprint,
  outputDirectory,
  build: async () => {
    console.log("Native inputs changed; compiling the Skia FFI library…");
    const result = buildSkiaFfi({ cache: launch.cache, sdl, output: outputDirectory });
    assert.equal(
      await nativeDesktopBuildFingerprint(inputs),
      fingerprint,
      "Native inputs changed during compilation; run again",
    );
    return result;
  },
});
console.log(
  native.rebuilt ? "Native compilation complete." : "Using verified native Skia FFI library.",
);
console.log(`Yore native GPU desktop${launch.appId ? ` — opening ${launch.appId}` : ""}`);
console.log(`Persistent test profile: ${launch.profile}`);
console.log(`Loading TypeScript and assets directly from ${repository}`);
console.log("Close the outer macOS window to save and await shutdown.");
const records = [];
let dropped = 0;
const trace = launch.trace
  ? (record) => {
      if (records.length >= 20000) {
        records.shift();
        dropped++;
      }
      records.push(record);
    }
  : undefined;
const { startNativeDesktop } = await import("./desktop.ts");
const desktop = await startNativeDesktop({
  library: native.library.path,
  profile: launch.profile,
  repository,
  trace,
});
const failures = [];
try {
  if (launch.appId) await desktop.owner.runtime.openApp(launch.appId);
  await desktop.closed;
} catch (error) {
  failures.push(error);
}
try {
  await desktop.dispose();
} catch (error) {
  if (!failures.includes(error)) failures.push(error);
}
try {
  if (launch.trace) {
    await mkdir(resolve(launch.trace, ".."), { recursive: true });
    await writeFile(
      launch.trace,
      JSON.stringify({
        schema: 1,
        backend: "native-skia-metal",
        library: native.library,
        repository,
        dropped,
        records,
      }) + "\n",
    );
  }
} catch (error) {
  failures.push(error);
}
if (failures.length === 1) throw failures[0];
if (failures.length) throw new AggregateError(failures, "Native launch/shutdown failed");
console.log(`Clean shutdown complete. Persistent profile retained at ${launch.profile}`);
