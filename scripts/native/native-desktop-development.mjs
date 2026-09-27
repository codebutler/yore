import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Only native build inputs participate. App/shell edits are read by Bun at launch. */
export async function nativeDesktopBuildFingerprint({ repository, sdlBuild, toolchain }) {
  const inputs = {
    toolchain,
    bun: process.version,
    platform: process.platform,
    arch: process.arch,
  };
  for (const directory of [
    "/opt/homebrew/opt/node/include/node",
    "/usr/local/opt/node/include/node",
  ]) {
    let names;
    try {
      names = await readdir(directory);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    for (const name of names.sort())
      if (name.endsWith(".h"))
        inputs[resolve(directory, name)] = hash(await readFile(resolve(directory, name)));
  }
  for (const directory of [
    resolve(repository, "sdk/platform/native/macos-helper"),
    resolve(sdlBuild, "install/include"),
  ]) {
    for (const name of (await readdir(directory, { recursive: true })).sort()) {
      if (/\.(?:cc|mm|h)$/.test(name))
        inputs[resolve(directory, name)] = hash(await readFile(resolve(directory, name)));
    }
  }
  const scripts = resolve(repository, "scripts/native");
  for (const name of (await readdir(scripts)).sort()) {
    if (/^(?:build-macos-helper-.*|calc-frame-queue|test-calc-frame-queue)\.mjs$/.test(name))
      inputs[resolve(scripts, name)] = hash(await readFile(resolve(scripts, name)));
  }
  const sdl = JSON.parse(await readFile(resolve(sdlBuild, "build.json"), "utf8"));
  assert.equal(sdl.classification, "pinned-sdl3-source-build");
  inputs.sdl = sdl;
  inputs.sdlLibrary = hash(await readFile(sdl.library.path));
  assert.equal(inputs.sdlLibrary, sdl.library.sha256, "SDL build library changed");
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

async function outputsCurrent(outputs) {
  if (!outputs?.helper?.path || !outputs?.addon?.path) return false;
  for (const output of [outputs.helper, outputs.addon]) {
    try {
      if (hash(await readFile(output.path)) !== output.sha256) return false;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  }
  return true;
}

/** Cache compiled native artifacts; never build, bundle, or copy JavaScript/assets. */
export async function prepareNativeDesktopDevelopment({ fingerprint, outputDirectory, build }) {
  const cachePath = resolve(outputDirectory, "development-build.json");
  const cached = await readRecord(cachePath);
  if (cached?.fingerprint === fingerprint && (await outputsCurrent(cached.outputs)))
    return { ...cached.outputs, rebuilt: false };
  await build();
  const record = await readRecord(resolve(outputDirectory, "build.json"));
  assert.ok(await outputsCurrent(record?.outputs), "Native build did not produce verified outputs");
  const temporary = `${cachePath}.${process.pid}.tmp`;
  await writeFile(
    temporary,
    `${JSON.stringify({ fingerprint, outputs: record.outputs }, null, 2)}\n`,
  );
  await rename(temporary, cachePath);
  return { ...record.outputs, rebuilt: true };
}
