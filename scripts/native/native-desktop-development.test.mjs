import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nativeDesktopBuildFingerprint,
  prepareNativeDesktopDevelopment,
} from "./native-desktop-development.mjs";

test("native cache observes C++ and toolchain changes while app source stays live", async () => {
  const repository = await mkdtemp(join(tmpdir(), "yore-native-inputs-"));
  const source = join(repository, "sdk/platform/native/macos-helper");
  const scripts = join(repository, "scripts/native");
  const sdlBuild = join(repository, "sdl");
  for (const directory of [source, scripts, join(sdlBuild, "install/include")])
    await mkdir(directory, { recursive: true });
  const library = join(sdlBuild, "libSDL3.dylib");
  await writeFile(library, "test SDL");
  await writeFile(
    join(sdlBuild, "build.json"),
    JSON.stringify({
      classification: "pinned-sdl3-source-build",
      library: { path: library, sha256: createHash("sha256").update("test SDL").digest("hex") },
    }),
  );
  await writeFile(join(source, "host.cc"), "native first");
  const options = { repository, sdlBuild, toolchain: "compiler one" };
  const first = await nativeDesktopBuildFingerprint(options);
  await writeFile(join(repository, "app.ts"), "changed app");
  expect(await nativeDesktopBuildFingerprint(options)).toBe(first);
  await writeFile(join(source, "host.cc"), "native changed");
  const second = await nativeDesktopBuildFingerprint(options);
  expect(second).not.toBe(first);
  expect(await nativeDesktopBuildFingerprint({ ...options, toolchain: "compiler two" })).not.toBe(
    second,
  );
});

test("development launch reuses exact native outputs, rebuilds changes and refuses failed builds", async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), "yore-native-development-"));
  let builds = 0;
  const build = async () => {
    builds++;
    const outputs = {};
    for (const name of ["helper", "addon"]) {
      const path = join(outputDirectory, name);
      const bytes = `${name}-${builds}`;
      await writeFile(path, bytes);
      outputs[name] = { path, sha256: createHash("sha256").update(bytes).digest("hex") };
    }
    await writeFile(join(outputDirectory, "build.json"), JSON.stringify({ outputs }));
  };
  const prepare = (fingerprint, builder = build) =>
    prepareNativeDesktopDevelopment({ fingerprint, outputDirectory, build: builder });
  expect((await prepare("native-1")).rebuilt).toBe(true);
  expect((await prepare("native-1")).rebuilt).toBe(false);
  expect(builds).toBe(1);
  expect((await prepare("native-2")).rebuilt).toBe(true);
  await writeFile(join(outputDirectory, "addon"), "changed by another build");
  expect((await prepare("native-2")).rebuilt).toBe(true);
  const cache = await readFile(join(outputDirectory, "development-build.json"), "utf8");
  await expect(
    prepare("native-3", async () => {
      throw new Error("compiler failed");
    }),
  ).rejects.toThrow("compiler failed");
  expect(await readFile(join(outputDirectory, "development-build.json"), "utf8")).toBe(cache);
  expect(builds).toBe(3);
});
