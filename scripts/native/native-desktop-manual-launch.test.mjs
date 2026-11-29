import { expect, test } from "bun:test";
import { parseNativeDesktopManualArguments } from "./native-desktop-manual-launch.mjs";

test("native launcher defaults to shared desktop with a separate durable profile", () => {
  const values = parseNativeDesktopManualArguments([], "/Users/tester");
  expect(values.appId).toBeUndefined();
  expect(values.profile).toBe(
    "/Users/tester/Library/Application Support/Yore Native Test/desktop-profile",
  );
  expect(values.cache).toBe("/Users/tester/Library/Caches/Yore Native/skia");
  expect(parseNativeDesktopManualArguments(["--desktop"], "/Users/tester")).toEqual(values);
});

test("optional app selection keeps explicit build inputs and durable profile separate", () => {
  const values = parseNativeDesktopManualArguments(
    [
      "--app",
      "brush",
      "--skia-cache",
      "/private/tmp/skia",
      "--sdl",
      "/private/tmp/sdl/install",
      "--trace",
      "/private/tmp/trace.json",
    ],
    "/Users/tester",
  );
  expect(values.appId).toBe("brush");
  expect(values.profile).toEndWith("/brush-profile");
  expect(values.cache).toBe("/private/tmp/skia");
  expect(values.sdl).toBe("/private/tmp/sdl/install");
  expect(values.trace).toBe("/private/tmp/trace.json");
});

test("rejects profile escapes, incomplete inputs and ambiguous app identifiers", () => {
  for (const profile of [
    "/private/tmp/not-a-yore-profile",
    "/Users/tester/Library/Application Support/Yore Native Test",
    "/Users/tester/Library/Application Support/Yore Native Test/../real-data",
  ])
    expect(() =>
      parseNativeDesktopManualArguments(["--profile", profile], "/Users/tester"),
    ).toThrow(/named child/);
  expect(() => parseNativeDesktopManualArguments(["--app", "../brush"], "/Users/tester")).toThrow(
    /App id/,
  );
  expect(() => parseNativeDesktopManualArguments(["--sdl"], "/Users/tester")).toThrow(/incomplete/);
  expect(() => parseNativeDesktopManualArguments(["--old-cpu-mode"], "/Users/tester")).toThrow(
    /Unknown/,
  );
  expect(
    parseNativeDesktopManualArguments(
      ["--profile", "/Users/tester/Library/Application Support/Yore Native Test/Paint Work"],
      "/Users/tester",
    ).profile,
  ).toEndWith("/Paint Work");
});

// Setup checks use real files but never invoke a build or load a native library.
import { afterEach } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveNativeDesktopSetup } from "./native-desktop-manual-launch.mjs";
/** @type {string[]} */
const setups = [];
afterEach(async () => {
  for (const directory of setups.splice(0)) await rm(directory, { recursive: true, force: true });
});
async function setup() {
  const home = await mkdtemp(join(tmpdir(), "yore-launch-setup-"));
  setups.push(home);
  const launch = parseNativeDesktopManualArguments([], home);
  await mkdir(launch.cache, { recursive: true });
  await writeFile(join(launch.cache, "verified-manifest.json"), "{}");
  return { home, launch, sdl: join(home, "Library/Caches/Yore Native/sdl3-3.4.16/install") };
}
/** @param {string} sdl */
async function installSdl(sdl) {
  await mkdir(join(sdl, "include/SDL3"), { recursive: true });
  await mkdir(join(sdl, "lib"), { recursive: true });
  await writeFile(join(sdl, "include/SDL3/SDL.h"), "// header");
  await writeFile(
    join(sdl, "include/SDL3/SDL_version.h"),
    "#define SDL_MAJOR_VERSION 3\n#define SDL_MINOR_VERSION 4\n#define SDL_MICRO_VERSION 16\n",
  );
  await writeFile(join(sdl, "lib/libSDL3.dylib"), "test SDL library bytes");
  await writeFile(
    resolve(sdl, "../build.json"),
    JSON.stringify({
      classification: "pinned-sdl3-source-build",
      version: "3.4.16",
      library: { sha256: createHash("sha256").update("test SDL library bytes").digest("hex") },
    }),
  );
}
/** @param {string} cache @param {string} sdl */
async function rememberSdl(cache, sdl) {
  await mkdir(join(cache, "ffi"), { recursive: true });
  await writeFile(
    join(cache, "ffi/manifest.json"),
    JSON.stringify({ sdl: { path: join(sdl, "lib/libSDL3.dylib") } }),
  );
}

test("plain launch discovers a completed verified default SDL install without an FFI manifest", async () => {
  const { home, launch, sdl } = await setup();
  await installSdl(sdl);
  const resolved = await resolveNativeDesktopSetup(launch, home);
  expect(resolved).toMatchObject({ sdl, skiaManifest: {}, angleCache: null });
  // ANGLE is optional: an unbuilt default is a note, never a failure.
  expect(resolved.angleNote).toContain("ANGLE is not built");
  expect(await readdir(launch.cache)).toEqual(["verified-manifest.json"]);
});

test("an explicit ANGLE cache must be complete; --no-angle skips it silently", async () => {
  const { home, sdl } = await setup();
  await installSdl(sdl);
  const missing = join(home, "missing-angle");
  const explicit = parseNativeDesktopManualArguments(["--angle-cache", missing], home);
  const error = await resolveNativeDesktopSetup(explicit, home).catch(
    (/** @type {unknown} */ error) => error,
  );
  if (!(error instanceof Error)) throw new Error("Expected native setup to reject with Error");
  expect(error.message).toContain("ANGLE setup is not complete");
  expect(error.message).toContain("No build was started");
  const off = parseNativeDesktopManualArguments(["--no-angle"], home);
  expect(await resolveNativeDesktopSetup(off, home)).toMatchObject({
    angleCache: null,
    angleNote: null,
  });
});

test("partial Skia and SDL builds are both reported without mutation or inferred completion", async () => {
  const { home, launch, sdl } = await setup();
  await rm(join(launch.cache, "verified-manifest.json"));
  await mkdir(join(launch.cache, "skia/out/NativeMetal"), { recursive: true });
  await mkdir(resolve(sdl, "../build"), { recursive: true });
  const sentinel = join(launch.cache, "skia/out/NativeMetal/.ninja_log");
  await writeFile(sentinel, "partial build");
  const error = await resolveNativeDesktopSetup(launch, home).catch(
    (/** @type {unknown} */ error) => error,
  );
  expect(error).toBeInstanceOf(Error);
  if (!(error instanceof Error)) throw new Error("Expected native setup to reject with Error");
  expect(error.message).toContain("Skia setup is incomplete");
  expect(error.message).toContain("SDL setup is incomplete or invalid");
  expect(error.message).toContain("if it stopped, resume");
  expect(error.message).toContain("No build was started");
  expect(await readFile(sentinel, "utf8")).toBe("partial build");
  expect(await readdir(launch.cache)).toEqual(["skia"]);
});

test("explicit SDL overrides remembered/default selection; invalid explicit input never falls back", async () => {
  const { home, launch, sdl } = await setup();
  await installSdl(sdl);
  await rememberSdl(launch.cache, join(home, "missing-remembered"));
  const explicit = join(home, "explicit/install");
  await installSdl(explicit);
  expect((await resolveNativeDesktopSetup({ ...launch, sdl: explicit }, home)).sdl).toBe(explicit);
  {
    expect(
      resolveNativeDesktopSetup({ ...launch, sdl: join(home, "missing-explicit") }, home),
    ).rejects.toThrow("explicit --sdl");
    await Promise.resolve();
  }
  {
    expect(resolveNativeDesktopSetup(launch, home)).rejects.toThrow("previous native build");
    await Promise.resolve();
  }
  await rememberSdl(launch.cache, explicit);
  expect((await resolveNativeDesktopSetup(launch, home)).sdl).toBe(explicit);
});

test("default discovery rejects changed library bytes, mismatched headers and incomplete install records", async () => {
  const { home, launch, sdl } = await setup();
  await installSdl(sdl);
  await writeFile(join(sdl, "lib/libSDL3.dylib"), "tampered");
  {
    expect(resolveNativeDesktopSetup(launch, home)).rejects.toThrow("record does not match");
    await Promise.resolve();
  }
  await installSdl(sdl);
  await writeFile(join(sdl, "include/SDL3/SDL_version.h"), "#define SDL_MAJOR_VERSION 2");
  {
    expect(resolveNativeDesktopSetup(launch, home)).rejects.toThrow("pinned version 3.4.16");
    await Promise.resolve();
  }
  await installSdl(sdl);
  await rm(resolve(sdl, "../build.json"));
  {
    expect(resolveNativeDesktopSetup(launch, home)).rejects.toThrow("SDL setup is incomplete");
    await Promise.resolve();
  }
});

test("corrupt remembered manifests do not silently select another installation", async () => {
  const { home, launch, sdl } = await setup();
  await installSdl(sdl);
  await mkdir(join(launch.cache, "ffi"));
  await writeFile(join(launch.cache, "ffi/manifest.json"), "not json");
  {
    expect(resolveNativeDesktopSetup(launch, home)).rejects.toThrow("supply --sdl");
    await Promise.resolve();
  }
  expect((await resolveNativeDesktopSetup({ ...launch, sdl }, home)).sdl).toBe(sdl);
});
