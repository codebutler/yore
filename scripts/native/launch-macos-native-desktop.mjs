#!/usr/bin/env bun
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import {
  parseNativeDesktopManualArguments,
  resolveNativeDesktopSetup,
} from "./native-desktop-manual-launch.mjs";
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
const { sdl, skiaManifest, angleCache, angleNote } = await resolveNativeDesktopSetup(
  launch,
  homedir(),
);
if (angleNote) console.log(angleNote);
try {
  verifyNativeSource(resolve(launch.cache, "skia"));
  verifyArtifacts(launch.cache, skiaManifest);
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
const inputs = { repository, cache: launch.cache, sdl, toolchain, angleCache };
const fingerprint = await nativeDesktopBuildFingerprint(inputs);
const native = await prepareNativeDesktopDevelopment({
  fingerprint,
  outputDirectory,
  build: async () => {
    console.log("Native inputs changed; compiling the Skia FFI library…");
    const result = buildSkiaFfi({
      cache: launch.cache,
      sdl,
      output: outputDirectory,
      ...(angleCache ? { angleCache } : {}),
    });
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
const { superviseNativeSessions, launchNativeSession } = await import("./session-supervisor.ts");
let first = true;
await superviseNativeSessions({
  profile: launch.profile,
  launch(loggedOut) {
    const appId = first ? launch.appId : undefined;
    first = false;
    return launchNativeSession({
      library: native.library.path,
      libraryArtifact: native.library,
      profile: launch.profile,
      repository,
      loggedOut,
      appId,
      trace: launch.trace,
    });
  },
});
console.log(`Clean shutdown complete. Persistent profile retained at ${launch.profile}`);
