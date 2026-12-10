// Verify the native Skia cache and (re)compile the FFI library when this
// checkout's native inputs changed. Shared by the native desktop launcher and
// the renderer parity capture, so neither runs a library built from another
// revision.

import assert from "node:assert/strict";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { resolveNativeDesktopSetup } from "./native-desktop-manual-launch.mjs";
import {
  nativeDesktopBuildFingerprint,
  prepareNativeDesktopDevelopment,
} from "./native-desktop-development.mjs";
import { buildSkiaFfi } from "./build-skia-ffi.mjs";
import { verifyNativeSource, verifyArtifacts } from "./build-skia-dependencies.mjs";

/** `launch` is parseNativeDesktopManualArguments' result (cache, sdl, angle). */
/** @import {NativeDesktopSetupOptions} from "./native-desktop-manual-launch.mjs" */
/** @param {NativeDesktopSetupOptions} launch
 * @param {string} repository */
export async function prepareNativeDesktopLibrary(launch, repository) {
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
    ["rustc", "--version"],
    ["cargo", "--version"],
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
  return native;
}
