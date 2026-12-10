import { promiseFrom } from "../../sdk/std/promise.ts";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nativeDesktopBuildFingerprint,
  prepareNativeDesktopDevelopment,
} from "./native-desktop-development.mjs";
/** @param {string|Uint8Array} bytes */
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("native cache tracks compiler, native sources, SDL headers and verified libraries; app source stays live", async () => {
  const repository = await mkdtemp(join(tmpdir(), "yore-native-inputs-"));
  try {
    const source = join(repository, "sdk/platform/native/skia");
    const rustSource = join(repository, "sdk/platform/native/yore-native");
    const scripts = join(repository, "scripts/native");
    const sdl = join(repository, "sdl");
    const cache = join(repository, "cache");
    for (const directory of [
      source,
      join(rustSource, "src"),
      scripts,
      join(sdl, "include"),
      join(sdl, "lib"),
      join(cache, "skia"),
      join(repository, "vendor/skia"),
    ])
      await mkdir(directory, { recursive: true });
    await writeFile(join(rustSource, "Cargo.toml"), '[package]\nname = "yore-native"\n');
    await writeFile(join(rustSource, "Cargo.lock"), "version = 4\n");
    for (const name of ["lib.rs", "input.rs", "pdfkit.rs"])
      await writeFile(join(rustSource, "src", name), name);
    for (const name of [
      "build-skia-ffi.mjs",
      "build-skia-dependencies.mjs",
      "native-desktop-development.mjs",
    ])
      await writeFile(join(scripts, name), name);
    await writeFile(join(repository, "vendor/skia/manifest.json"), "{}");
    await writeFile(join(cache, "skia/libskia.a"), "Skia");
    await writeFile(
      join(cache, "verified-manifest.json"),
      JSON.stringify({ artifacts: [{ path: "skia/libskia.a", sha256: hash("Skia") }] }),
    );
    await writeFile(join(sdl, "lib/libSDL3.dylib"), "SDL");
    await writeFile(join(sdl, "include/SDL.h"), "header");
    await writeFile(join(source, "metal.mm"), "native first");
    const options = { repository, cache, sdl, toolchain: "compiler one" };
    const first = await nativeDesktopBuildFingerprint(options);
    await writeFile(join(repository, "app.ts"), "changed app");
    expect(await nativeDesktopBuildFingerprint(options)).toBe(first);
    await writeFile(join(source, "metal.mm"), "native changed");
    const second = await nativeDesktopBuildFingerprint(options);
    expect(second).not.toBe(first);
    await writeFile(join(rustSource, "src/input.rs"), "rust changed");
    const third = await nativeDesktopBuildFingerprint(options);
    expect(third).not.toBe(second);
    expect(await nativeDesktopBuildFingerprint({ ...options, toolchain: "compiler two" })).not.toBe(
      third,
    );
    await writeFile(join(sdl, "include/SDL.h"), "header changed");
    expect(await nativeDesktopBuildFingerprint(options)).not.toBe(third);
    await writeFile(join(cache, "skia/libskia.a"), "modified");
    {
      expect(nativeDesktopBuildFingerprint(options)).rejects.toThrow("Native archive changed");
      await Promise.resolve();
    }
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
});

test("launch cache reuses exact FFI output and retains record across failed or corrupt rebuild", async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), "yore-native-development-"));
  try {
    let builds = 0;
    const build = async () => {
      const bytes = `library-${String(++builds)}`;
      const path = join(outputDirectory, "libyore-skia.dylib");
      await writeFile(path, bytes);
      return { library: { path, sha256: hash(bytes) } };
    };
    /** @param {string} fingerprint @param {typeof build} [builder] */
    const prepare = (fingerprint, builder = build) =>
      prepareNativeDesktopDevelopment({ fingerprint, outputDirectory, build: builder });
    expect((await prepare("native-1")).rebuilt).toBe(true);
    expect((await prepare("native-1")).rebuilt).toBe(false);
    expect(builds).toBe(1);
    expect((await prepare("native-2")).rebuilt).toBe(true);
    await writeFile(join(outputDirectory, "libyore-skia.dylib"), "changed by another build");
    expect((await prepare("native-2")).rebuilt).toBe(true);
    const cache = await readFile(join(outputDirectory, "development-build.json"), "utf8");
    {
      expect(
        prepare("native-3", () => {
          return promiseFrom(() => {
            throw new Error("compiler failed");
          });
        }),
      ).rejects.toThrow("compiler failed");
      await Promise.resolve();
    }
    {
      expect(
        prepare("native-3", () =>
          promiseFrom(() => ({
            library: { path: join(outputDirectory, "libyore-skia.dylib"), sha256: "wrong" },
          })),
        ),
      ).rejects.toThrow("verified library");
      await Promise.resolve();
    }
    expect(await readFile(join(outputDirectory, "development-build.json"), "utf8")).toBe(cache);
    expect(builds).toBe(3);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});
