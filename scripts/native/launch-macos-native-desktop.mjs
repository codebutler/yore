#!/usr/bin/env bun
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";

import { APP_TABLE as APPS } from "../../shell/app-table.ts";
import {
  nativeDesktopManualFixture,
  parseNativeDesktopManualArguments,
} from "./native-desktop-manual-launch.mjs";
import {
  nativeDesktopBuildFingerprint,
  prepareNativeDesktopDevelopment,
} from "./native-desktop-development.mjs";

assert.equal(process.platform, "darwin", "The native desktop launcher currently supports macOS");
const launch = parseNativeDesktopManualArguments(process.argv.slice(2), homedir());
assert.ok(Object.hasOwn(APPS, launch.appId), `Unknown catalog app: ${launch.appId}`);

const repository = resolve(import.meta.dir, "../..");
const outputDirectory = "/private/tmp/yore-native-helper-phase2-sdl";
const launchId = `${Date.now()}-${randomUUID()}`;
let sdlBuild = launch.sdlBuild;
if (!sdlBuild) {
  const previousBuild = JSON.parse(await readFile(resolve(outputDirectory, "build.json"), "utf8"));
  assert.equal(previousBuild.sdl.classification, "pinned-sdl3-source-build");
  // Reuse the pinned SDL dependency. Native source changes invalidate the build cache.
  sdlBuild = resolve(previousBuild.sdl.library.path, "../../..");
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
const fingerprint = await nativeDesktopBuildFingerprint({ repository, sdlBuild, toolchain });
const native = await prepareNativeDesktopDevelopment({
  fingerprint,
  outputDirectory,
  build: async () => {
    console.log("Native build inputs changed; compiling helper and addon…");
    const child = Bun.spawn(
      [
        process.execPath,
        "scripts/native/build-macos-helper-phase2-sdl.mjs",
        "--sdl-build",
        sdlBuild,
      ],
      { cwd: repository, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
    );
    assert.equal(await child.exited, 0, "Native build failed");
    assert.equal(
      await nativeDesktopBuildFingerprint({ repository, sdlBuild, toolchain }),
      fingerprint,
      "Native sources changed during compilation; run again",
    );
  },
});
console.log(
  native.rebuilt ? "Native compilation complete." : "Using unchanged native helper and addon.",
);

await mkdir(launch.profile, { recursive: true });
const evidenceDirectory = resolve("/private/tmp/yore-native-manual-launch");
await mkdir(evidenceDirectory, { recursive: true });
const childEvidence = resolve(evidenceDirectory, `${launchId}-desktop-child.json`);
await writeFile(
  `${childEvidence}.fixture.json`,
  `${JSON.stringify(nativeDesktopManualFixture(launch.appId, launch.profile, launch.desktop), null, 2)}\n`,
);

console.log(`Yore native: ${launch.desktop ? "desktop" : launch.appId}`);
console.log(`Persistent test profile: ${launch.profile}`);
console.log(`Loading TypeScript and assets directly from ${repository}`);
console.log("Use the red macOS window close button for an awaited clean shutdown.");
console.log(
  "The in-desktop document close is separate; dirty-draft confirmation is unavailable natively and fails closed.",
);
console.log("Pointer and wheel input are live. Keyboard and IME input are not available yet.");

const helper = Bun.spawn(
  [
    native.helper.path,
    "--development-root",
    repository,
    "--development-bun",
    process.execPath,
    "--development-addon",
    native.addon.path,
    "--phase2-desktop",
    "--phase2-desktop-interactive",
    "--child-evidence",
    childEvidence,
    "--deadline-ms",
    "15000",
  ],
  {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, DYLD_LIBRARY_PATH: resolve(sdlBuild, "install/lib") },
  },
);
const exitCode = await helper.exited;
assert.equal(exitCode, 0, `Native desktop helper exited ${exitCode}`);
const evidence = JSON.parse(await readFile(childEvidence, "utf8"));
assert.equal(evidence.classification, "graceful-native-catalog-shutdown");
assert.equal(evidence.cleanupComplete, true, "Native desktop cleanup was incomplete");
if (!launch.desktop) assert.equal(evidence.catalog.acceptanceFixture.appId, launch.appId);
assert.equal(evidence.catalog.acceptanceFixture.mode, launch.desktop ? "desktop" : "manual");
assert.equal(evidence.catalog.acceptanceFixture.vfsRoot, launch.profile);
console.log(`Clean shutdown complete. Persistent profile retained at ${launch.profile}`);
console.log(`Launch evidence: ${childEvidence}`);
