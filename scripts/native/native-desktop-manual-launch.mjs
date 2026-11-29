import assert from "node:assert/strict";
import { z } from "zod";
import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
/** @typedef {{cache:string,sdl?:string,angleCache?:string|null,angleExplicit?:boolean}} NativeDesktopSetupOptions */
/** @param {unknown} error */
function missing(error) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

import { createHash } from "node:crypto";
import { access, readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** @param {string} path */
async function exists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** Inspect completed dependency artifacts only. Never start or repair a build. */
/** @param {NativeDesktopSetupOptions} launch
 * @param {string} homeDirectory */
export async function resolveNativeDesktopSetup(launch, homeDirectory) {
  const problems = [];
  const skiaManifestPath = resolve(launch.cache, "verified-manifest.json");
  /** @type {Record<string,unknown> | undefined} */
  let skiaManifest;
  try {
    skiaManifest = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(await readFile(skiaManifestPath, "utf8")));
  } catch (error) {
    if (!missing(error))
      throw new Error(`Cannot read Skia build manifest: ${skiaManifestPath}`, { cause: error });
    const started = await exists(resolve(launch.cache, "skia"));
    problems.push(
      `Skia setup ${started ? "is incomplete" : "has not been built"}: ${skiaManifestPath} is missing. ${started ? "Wait for an active build to finish; if it stopped, resume" : "Build it with"}: bun scripts/native/build-skia-dependencies.mjs --cache ${JSON.stringify(launch.cache)} ${started ? "" : "--fetch "}--build.`,
    );
  }
  let sdl = launch.sdl;
  let selection = "explicit --sdl";
  if (!sdl) {
    const ffiManifestPath = resolve(launch.cache, "ffi/manifest.json");
    try {
      const previous = parseSdlBuildManifest(await readFile(ffiManifestPath, "utf8"));
      if (!isAbsolute(previous.sdl.path)) throw new Error("SDL library path must be absolute");
      sdl = resolve(previous.sdl.path, "../..");
      selection = "previous native build";
    } catch (error) {
      if (!missing(error))
        throw new Error(
          `Cannot read SDL selection from ${ffiManifestPath}; supply --sdl <installation> explicitly.`,
          { cause: error },
        );
      sdl = resolve(homeDirectory, "Library/Caches/Yore Native/sdl3-3.4.16/install");
      selection = "documented default";
    }
  }
  try {
    for (const name of ["include/SDL3/SDL.h", "include/SDL3/SDL_version.h", "lib/libSDL3.dylib"])
      if (!(await stat(resolve(sdl, name))).isFile())
        throw new Error(`Not an installed file: ${name}`);
    const version = await readFile(resolve(sdl, "include/SDL3/SDL_version.h"), "utf8");
    for (const [part, value] of [
      ["MAJOR", 3],
      ["MINOR", 4],
      ["MICRO", 16],
    ])
      if (
        !new RegExp(`#define\\s+SDL_${String(part)}_VERSION\\s+${String(value)}\\b`).test(version)
      )
        throw new Error("SDL headers must match pinned version 3.4.16");
    const recordPath = resolve(sdl, "../build.json");
    if (selection === "documented default" || (await exists(recordPath))) {
      const record = z
        .object({
          classification: z.string(),
          version: z.string(),
          library: z.object({ sha256: z.string() }).optional(),
        })
        .parse(JSON.parse(await readFile(recordPath, "utf8")));
      const digest = createHash("sha256")
        .update(await readFile(resolve(sdl, "lib/libSDL3.dylib")))
        .digest("hex");
      if (
        record.classification !== "pinned-sdl3-source-build" ||
        record.version !== "3.4.16" ||
        record.library?.sha256 !== digest
      )
        throw new Error("SDL build record does not match the installed library");
    }
  } catch (error) {
    problems.push(
      `SDL setup is incomplete or invalid (${selection}): ${sdl}. ${errorMessage(error)} Finish the pinned SDL recipe in docs/native-desktop-manual.md, or pass --sdl <completed-installation>. A source/build directory is not an installation.`,
    );
  }
  // ANGLE is optional: without it, worker WebGL canvases (Teapot) fail
  // visibly. An explicitly selected cache must verify; the default is used
  // when it is complete.
  /** @type {string | null} */
  let angleCache = null;
  /** @type {string | null} */
  let angleNote = null;
  if (launch.angleCache) {
    const record = resolve(launch.angleCache, "verified-manifest.json");
    const build = `bun scripts/native/build-angle-dependencies.mjs --cache ${JSON.stringify(launch.angleCache)} --fetch --build`;
    if (await exists(record)) {
      try {
        const { verifyAngleArtifacts } =
          await import("../../sdk/platform/native/webgl/artifacts.ts");
        await verifyAngleArtifacts(launch.angleCache);
        angleCache = launch.angleCache;
      } catch (error) {
        const message = `ANGLE cache does not match the pinned build: ${launch.angleCache}. ${errorMessage(error)} Rebuild it with: ${build}.`;
        if (launch.angleExplicit) problems.push(message);
        else angleNote = `${message} Starting without native WebGL.`;
      }
    } else if (launch.angleExplicit)
      problems.push(`ANGLE setup is not complete: ${record} is missing. Build it with: ${build}.`);
    else
      angleNote = `ANGLE is not built, so worker WebGL apps (Teapot) are unavailable. Build it with: ${build}.`;
  }
  if (problems.length)
    throw new Error(
      `Native dependencies are not ready:\n${problems.join("\n")}\nNo build was started and no cache was changed.`,
    );
  assert.ok(skiaManifest, "Native Skia build manifest is unavailable");
  return { sdl, skiaManifest, angleCache, angleNote };
}

/** @param {string} homeDirectory */
export function nativeDesktopTestProfileRoot(homeDirectory) {
  assert.ok(isAbsolute(homeDirectory), "Home directory must be absolute");
  return resolve(homeDirectory, "Library/Application Support/Yore Native Test");
}

/** @param {readonly string[]} args
 * @param {string} homeDirectory */
export function parseNativeDesktopManualArguments(args, homeDirectory) {
  const testRoot = nativeDesktopTestProfileRoot(homeDirectory);
  let appId;
  let profile;
  let cache = resolve(homeDirectory, "Library/Caches/Yore Native/skia");
  let sdl;
  let trace;
  /** @type {string | null} */
  let angleCache = resolve(homeDirectory, "Library/Caches/Yore Native/angle");
  let angleExplicit = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--desktop") continue;
    if (args[index] === "--app" && args[index + 1]) appId = args[++index];
    else if (args[index] === "--profile" && args[index + 1]) profile = resolve(args[++index]);
    else if (args[index] === "--skia-cache" && args[index + 1]) cache = resolve(args[++index]);
    else if (args[index] === "--sdl" && args[index + 1]) sdl = resolve(args[++index]);
    else if (args[index] === "--trace" && args[index + 1]) trace = resolve(args[++index]);
    else if (args[index] === "--angle-cache" && args[index + 1]) {
      angleCache = resolve(args[++index]);
      angleExplicit = true;
    } else if (args[index] === "--no-angle") {
      angleCache = null;
      angleExplicit = false;
    } else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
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
  return Object.freeze({ appId, profile, cache, sdl, trace, testRoot, angleCache, angleExplicit });
}
