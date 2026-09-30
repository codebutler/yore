import assert from "node:assert/strict";
import { isAbsolute, relative, resolve, sep } from "node:path";

export function nativeDesktopTestProfileRoot(homeDirectory) {
  assert.ok(isAbsolute(homeDirectory), "Home directory must be absolute");
  return resolve(homeDirectory, "Library/Application Support/Yore Native Test");
}

export function parseNativeDesktopManualArguments(args, homeDirectory) {
  const testRoot = nativeDesktopTestProfileRoot(homeDirectory);
  let appId;
  let profile;
  let cache = resolve(homeDirectory, "Library/Caches/Yore Native/skia");
  let sdl;
  let trace;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--desktop") continue;
    if (args[index] === "--app" && args[index + 1]) appId = args[++index];
    else if (args[index] === "--profile" && args[index + 1]) profile = resolve(args[++index]);
    else if (args[index] === "--skia-cache" && args[index + 1]) cache = resolve(args[++index]);
    else if (args[index] === "--sdl" && args[index + 1]) sdl = resolve(args[++index]);
    else if (args[index] === "--trace" && args[index + 1]) trace = resolve(args[++index]);
    else throw new Error(`Unknown or incomplete option: ${args[index]}`);
  }
  if (appId !== undefined) assert.match(appId, /^[a-z0-9][a-z0-9-]*$/, "App id is invalid");
  profile ??= resolve(testRoot, `${appId ?? "desktop"}-profile`);
  const fromTestRoot = relative(testRoot, profile);
  assert.ok(
    fromTestRoot !== "" &&
      fromTestRoot !== ".." &&
      !fromTestRoot.startsWith(`..${sep}`) &&
      !isAbsolute(fromTestRoot),
    `Profile must be a named child of ${testRoot}`,
  );
  return Object.freeze({ appId, profile, cache, sdl, trace, testRoot });
}
