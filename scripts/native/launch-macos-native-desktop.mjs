#!/usr/bin/env bun
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import { parseNativeDesktopManualArguments } from "./native-desktop-manual-launch.mjs";
import { prepareNativeDesktopLibrary } from "./prepare-native-desktop-library.mjs";

assert.ok(
  process.platform === "darwin" && process.arch === "arm64",
  "Native Metal desktop requires macOS arm64",
);
const launch = parseNativeDesktopManualArguments(process.argv.slice(2), homedir());
if (launch.appId)
  assert.ok(Object.hasOwn(APP_TABLE, launch.appId), `Unknown catalog app: ${launch.appId}`);
const repository = resolve(import.meta.dir, "../..");
const native = await prepareNativeDesktopLibrary(launch, repository);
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
