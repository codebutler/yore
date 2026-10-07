import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** App source/assets remain live. Only compiled native inputs invalidate this cache. */
export async function nativeDesktopBuildFingerprint({
  repository,
  cache,
  sdl,
  toolchain,
  angleCache = null,
}) {
  const inputs = { toolchain, platform: process.platform, arch: process.arch, angleCache };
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
  for (const name of ["native-input-sdl.cc", "native-input-sdl.h", "native-input-codec.h"])
    await add(resolve(repository, "sdk/platform/native/macos-helper", name));
  for (const name of [
    "build-skia-ffi.mjs",
    "build-skia-dependencies.mjs",
    "native-desktop-development.mjs",
  ])
    await add(resolve(repository, "scripts/native", name));
  await add(resolve(repository, "vendor/skia/manifest.json"));
  const manifestPath = resolve(cache, "verified-manifest.json");
  await add(manifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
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

async function readRecord(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function outputCurrent(library) {
  if (!library?.path || !library.sha256) return false;
  try {
    return hash(await readFile(library.path)) === library.sha256;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

/** The record is published only after a successful, verified native build. */
export async function prepareNativeDesktopDevelopment({ fingerprint, outputDirectory, build }) {
  const cachePath = resolve(outputDirectory, "development-build.json");
  const cached = await readRecord(cachePath);
  if (cached?.fingerprint === fingerprint && (await outputCurrent(cached.library)))
    return { library: cached.library, rebuilt: false };
  const result = await build();
  assert.ok(
    await outputCurrent(result?.library),
    "Native build did not produce a verified library",
  );
  await mkdir(outputDirectory, { recursive: true });
  const temporary = `${cachePath}.${process.pid}.tmp`;
  await writeFile(
    temporary,
    `${JSON.stringify({ fingerprint, library: result.library }, null, 2)}\n`,
  );
  await rename(temporary, cachePath);
  return { library: result.library, rebuilt: true };
}
