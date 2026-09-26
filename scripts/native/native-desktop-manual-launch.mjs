import assert from "node:assert/strict";
import { isAbsolute, relative, resolve, sep } from "node:path";

export function nativeDesktopTestProfileRoot(homeDirectory) {
  assert.ok(isAbsolute(homeDirectory), "Home directory must be absolute");
  return resolve(homeDirectory, "Library/Application Support/Yore Native Test");
}

export function parseNativeDesktopManualArguments(args, homeDirectory) {
  const testRoot = nativeDesktopTestProfileRoot(homeDirectory);
  let appId = "brush";
  let profile;
  let packageRecord = "/private/tmp/yore-native-helper-phase2-sdl/package-catalog.json";
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--app" && args[index + 1]) appId = args[++index];
    else if (args[index] === "--profile" && args[index + 1]) profile = resolve(args[++index]);
    else if (args[index] === "--package-record" && args[index + 1])
      packageRecord = resolve(args[++index]);
    else throw new Error(`Unknown or incomplete option: ${args[index]}`);
  }
  assert.match(appId, /^[a-z0-9][a-z0-9-]*$/, "App id is invalid");
  profile ??= resolve(testRoot, `${appId}-profile`);
  const fromTestRoot = relative(testRoot, profile);
  assert.ok(
    fromTestRoot !== "" &&
      fromTestRoot !== ".." &&
      !fromTestRoot.startsWith(`..${sep}`) &&
      !isAbsolute(fromTestRoot),
    `Profile must be a named child of ${testRoot}`,
  );
  assert.ok(isAbsolute(packageRecord), "Package record must be absolute");
  return Object.freeze({ appId, profile, packageRecord, testRoot });
}

export function nativeDesktopManualFixture(appId, profile) {
  return Object.freeze({ schema: 1, kind: "manual", appId, vfsRoot: profile });
}
