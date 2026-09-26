import assert from "node:assert/strict";
import { isAbsolute, relative, resolve, sep } from "node:path";

export function nativeDesktopTestProfileRoot(homeDirectory) {
  assert.ok(isAbsolute(homeDirectory), "Home directory must be absolute");
  return resolve(homeDirectory, "Library/Application Support/Yore Native Test");
}

export function parseNativeDesktopManualArguments(args, homeDirectory) {
  const testRoot = nativeDesktopTestProfileRoot(homeDirectory);
  let appId = "brush";
  let desktop = false;
  let profile;
  let sdlBuild;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--app" && args[index + 1]) appId = args[++index];
    else if (args[index] === "--desktop") desktop = true;
    else if (args[index] === "--profile" && args[index + 1]) profile = resolve(args[++index]);
    else if (args[index] === "--sdl-build" && args[index + 1]) sdlBuild = resolve(args[++index]);
    else throw new Error(`Unknown or incomplete option: ${args[index]}`);
  }
  assert.match(appId, /^[a-z0-9][a-z0-9-]*$/, "App id is invalid");
  profile ??= resolve(testRoot, `${desktop ? "desktop" : appId}-profile`);
  const fromTestRoot = relative(testRoot, profile);
  assert.ok(
    fromTestRoot !== "" &&
      fromTestRoot !== ".." &&
      !fromTestRoot.startsWith(`..${sep}`) &&
      !isAbsolute(fromTestRoot),
    `Profile must be a named child of ${testRoot}`,
  );
  return Object.freeze({ appId, desktop, profile, sdlBuild, testRoot });
}

/** Rebuild every launch: a partial source-hash list cannot establish freshness. */
export async function buildNativeDesktopForLaunch({ sdlBuild, bundle, run }) {
  await run(["scripts/native/build-macos-helper-phase2-sdl.mjs", "--sdl-build", sdlBuild]);
  await run([
    "scripts/native/package-macos-helper-phase2-sdl.mjs",
    "--catalog-desktop",
    "--bundle",
    bundle,
  ]);
}

export function nativeDesktopManualFixture(appId, profile, desktop = false) {
  return Object.freeze(
    desktop
      ? { schema: 1, kind: "desktop", vfsRoot: profile }
      : { schema: 1, kind: "manual", appId, vfsRoot: profile },
  );
}
