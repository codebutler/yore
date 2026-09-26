#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";

import { APPS } from "../../sdk/system/apps/internal/app-catalog.ts";
import {
  nativeDesktopManualFixture,
  parseNativeDesktopManualArguments,
} from "./native-desktop-manual-launch.mjs";
import { selectVerifiedNativeDesktopPackage } from "./native-desktop-package-record.mjs";

assert.equal(process.platform, "darwin", "The native desktop launcher currently supports macOS");
const launch = parseNativeDesktopManualArguments(process.argv.slice(2), homedir());
assert.ok(Object.hasOwn(APPS, launch.appId), `Unknown catalog app: ${launch.appId}`);

const selected = await selectVerifiedNativeDesktopPackage({
  packageEvidencePath: launch.packageRecord,
});
const repository = resolve(import.meta.dir, "../..");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const inputs = selected.packaged.inputs;
assert.equal(
  sha256(await readFile(resolve(repository, "scripts/native/helper-phase2-desktop-child.ts"))),
  inputs.desktopEntrySourceSha256,
  "The verified package predates the current desktop child; rebuild the native SDL package",
);
assert.equal(
  sha256(await readFile(resolve(repository, "sdk", "system", "apps", "internal", "app-catalog.ts"))),
  inputs.appCatalogSourceSha256,
  "The verified package predates the current app catalog; rebuild the native SDL package",
);
for (const [name, expected] of Object.entries(inputs.interactiveHelperSources ?? {}))
  assert.equal(
    sha256(await readFile(resolve(repository, "sdk/platform/native/macos-helper", name))),
    expected,
    `The verified package predates ${name}; rebuild the native SDL package`,
  );
assert.equal(
  Object.keys(inputs.interactiveHelperSources ?? {}).length,
  3,
  "The package record does not carry interactive helper provenance; rebuild it",
);

await mkdir(launch.profile, { recursive: true });
const evidenceDirectory = resolve("/private/tmp/yore-native-manual-launch");
await mkdir(evidenceDirectory, { recursive: true });
const launchId = `${Date.now()}-${process.pid}`;
const childEvidence = resolve(evidenceDirectory, `${launchId}-desktop-child.json`);
await writeFile(
  `${childEvidence}.fixture.json`,
  `${JSON.stringify(nativeDesktopManualFixture(launch.appId, launch.profile), null, 2)}\n`,
);

console.log(`Yore native app: ${launch.appId}`);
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
assert.equal(evidence.catalog.acceptanceFixture.appId, launch.appId);
assert.equal(evidence.catalog.acceptanceFixture.mode, "manual");
assert.equal(evidence.catalog.acceptanceFixture.vfsRoot, launch.profile);
console.log(`Clean shutdown complete. Persistent profile retained at ${launch.profile}`);
console.log(`Launch evidence: ${childEvidence}`);
