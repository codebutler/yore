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
  buildNativeDesktopForLaunch,
} from "./native-desktop-manual-launch.mjs";
import { selectVerifiedNativeDesktopPackage } from "./native-desktop-package-record.mjs";

assert.equal(process.platform, "darwin", "The native desktop launcher currently supports macOS");
const launch = parseNativeDesktopManualArguments(process.argv.slice(2), homedir());
assert.ok(Object.hasOwn(APPS, launch.appId), `Unknown catalog app: ${launch.appId}`);

const repository = resolve(import.meta.dir, "../..");
const outputDirectory = "/private/tmp/yore-native-helper-phase2-sdl";
const launchId = `${Date.now()}-${randomUUID()}`;
const bundle = resolve(outputDirectory, `YoreNativeManual-${launchId}.app`);
let sdlBuild = launch.sdlBuild;
if (!sdlBuild) {
  const previousBuild = JSON.parse(await readFile(resolve(outputDirectory, "build.json"), "utf8"));
  assert.equal(previousBuild.sdl.classification, "pinned-sdl3-source-build");
  // Reuse only the pinned SDL dependency; all project native and Bun code is rebuilt.
  sdlBuild = resolve(previousBuild.sdl.library.path, "../../..");
}
console.log("Building the native helper and app bundle from this checkout…");
await buildNativeDesktopForLaunch({
  sdlBuild,
  bundle,
  run: async (args) => {
    const child = Bun.spawn([process.execPath, ...args], {
      cwd: repository,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    assert.equal(await child.exited, 0, `Native build failed: ${args[0]}`);
  },
});
const selected = await selectVerifiedNativeDesktopPackage({
  packageEvidencePath: resolve(outputDirectory, "package-catalog.json"),
  bundleOverride: bundle,
});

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
console.log(`Verified package: ${selected.bundle}`);
console.log("Use the red macOS window close button for an awaited clean shutdown.");
console.log(
  "The in-desktop document close is separate; dirty-draft confirmation is unavailable natively and fails closed.",
);
console.log("Pointer and wheel input are live. Keyboard and IME input are not available yet.");

const helper = Bun.spawn(
  [
    selected.paths.helper,
    "--phase2-desktop",
    "--phase2-desktop-interactive",
    "--child-evidence",
    childEvidence,
    "--deadline-ms",
    "15000",
  ],
  { stdin: "inherit", stdout: "inherit", stderr: "inherit", env: process.env },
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
