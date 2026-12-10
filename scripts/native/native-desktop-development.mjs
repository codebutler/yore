import assert from "node:assert/strict";
import { z } from "zod";
const librarySchema = z.looseObject({ path: z.string(), sha256: z.string() });
const recordSchema = z.looseObject({ fingerprint: z.string(), library: librarySchema });
const artifactsSchema = z.object({
  artifacts: z.array(z.object({ path: z.string(), sha256: z.string() })),
});
/** @param {unknown} error */
function missing(error) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/** @param {Uint8Array | string} bytes */
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** App source/assets remain live. Only compiled native inputs invalidate this cache. */
/** @param {{repository:string,cache:string,sdl:string,toolchain:string | readonly string[],angleCache?:string | null}} options */
export async function nativeDesktopBuildFingerprint({
  repository,
  cache,
  sdl,
  toolchain,
  angleCache = null,
}) {
  /** @type {Record<string,unknown>} */
  const inputs = { toolchain, platform: process.platform, arch: process.arch, angleCache };
  /** @param {string} path */
  const add = async (path) => {
    inputs[path] = hash(await readFile(path));
  };
  for (const directory of [
    resolve(repository, "sdk/platform/native/skia"),
    resolve(sdl, "include"),
  ]) {
    for (const name of (await readdir(directory, { recursive: true })).sort())
      if (/\.(?:cc|mm|h)$/.test(name)) await add(resolve(directory, name));
  }
  const rustCrate = resolve(repository, "sdk/platform/native/yore-native");
  for (const name of ["Cargo.toml", "Cargo.lock"]) await add(resolve(rustCrate, name));
  for (const name of (await readdir(resolve(rustCrate, "src"), { recursive: true })).sort())
    if (name.endsWith(".rs")) await add(resolve(rustCrate, "src", name));
  for (const name of [
    "build-skia-ffi.mjs",
    "build-skia-dependencies.mjs",
    "native-desktop-development.mjs",
  ])
    await add(resolve(repository, "scripts/native", name));
  await add(resolve(repository, "vendor/skia/manifest.json"));
  const manifestPath = resolve(cache, "verified-manifest.json");
  await add(manifestPath);
  const manifest = artifactsSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
  for (const artifact of manifest.artifacts) {
    if (!artifact.path.startsWith("skia/") || !artifact.path.endsWith(".a")) continue;
    const path = resolve(cache, artifact.path);
    await add(path);
    assert.equal(inputs[path], artifact.sha256, `Native archive changed: ${path}`);
  }
  await add(resolve(sdl, "lib/libSDL3.dylib"));
  if (angleCache) {
    // The native WebGL bridge compiles against the pinned ANGLE headers;
    // the libraries are verified again at every desktop start.
    for (const name of (await readdir(resolve(repository, "sdk/platform/native/webgl"))).sort())
      if (/\.(?:mm|h)$/.test(name))
        await add(resolve(repository, "sdk/platform/native/webgl", name));
    await add(resolve(repository, "vendor/angle/manifest.json"));
    await add(resolve(angleCache, "verified-manifest.json"));
  }
  return hash(JSON.stringify(inputs));
}

/** @param {string} path */
async function readRecord(path) {
  try {
    const parsed = recordSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** @param {unknown} input */
async function outputCurrent(input) {
  const parsed = librarySchema.safeParse(input);
  if (!parsed.success) return false;
  const library = parsed.data;
  if (!library.path || !library.sha256) return false;
  try {
    return hash(await readFile(library.path)) === library.sha256;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** The record is published only after a successful, verified native build. */
/** @param {{fingerprint:string,outputDirectory:string,build:()=>unknown}} options */
export async function prepareNativeDesktopDevelopment({ fingerprint, outputDirectory, build }) {
  const cachePath = resolve(outputDirectory, "development-build.json");
  const cached = await readRecord(cachePath);
  if (cached?.fingerprint === fingerprint && (await outputCurrent(cached.library)))
    return { library: cached.library, rebuilt: false };
  const result = z.object({ library: librarySchema }).parse(await build());
  assert.ok(await outputCurrent(result.library), "Native build did not produce a verified library");
  await mkdir(outputDirectory, { recursive: true });
  const temporary = `${cachePath}.${String(process.pid)}.tmp`;
  await writeFile(
    temporary,
    `${JSON.stringify({ fingerprint, library: result.library }, null, 2)}\n`,
  );
  await rename(temporary, cachePath);
  return { library: result.library, rebuilt: true };
}
