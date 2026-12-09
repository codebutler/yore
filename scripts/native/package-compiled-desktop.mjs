#!/usr/bin/env bun
import { z } from "zod";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { patchSetSha256, skiaPinSchema } from "./build-skia-dependencies.mjs";
import { compiledResourcePaths } from "./compiled-resource-paths.mjs";
import { nativeRtcLibrary, DEFAULT_RTC_LIBRARY } from "./rtc-library.ts";
import { verifyAngleArtifacts } from "../../sdk/platform/native/webgl/artifacts.ts";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
/** @param {string} file */
const hash = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
/** @param {string[]} command @param {string} [cwd] */
function run(command, cwd = repository) {
  const result = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, `${String(command[0])}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

// Copy the entire non-system dependency closure; rewrite every edge to the
// copied sibling and remove developer-machine rpaths before ad-hoc signing.
/** @param {string} source @param {string} directory @param {Map<string,string>} [copied] @returns {Promise<string>} */
export async function copyNativeLibrary(source, directory, copied = new Map()) {
  source = await realpath(source);
  const name = basename(source);
  if (copied.has(name)) {
    assert.equal(copied.get(name), source, `Conflicting native library name: ${name}`);
    return join(directory, name);
  }
  copied.set(name, source);
  await mkdir(directory, { recursive: true });
  const target = join(directory, name);
  await copyFile(source, target);
  const load = run(["/usr/bin/otool", "-l", source]);
  const rpaths = [...load.matchAll(/cmd LC_RPATH\s+cmdsize \d+\s+path (.+) \(offset/g)].map(
    (m) => m[1],
  );
  const expand = /** @param {string} path */ (path) =>
    path.replace(/^@loader_path/, dirname(source));
  const dependencies = run(["/usr/bin/otool", "-L", source])
    .split("\n")
    .slice(2)
    .map(/** @param {string} line */ (line) => line.trim().split(" (compatibility version")[0])
    .filter(Boolean);
  for (const dependency of dependencies) {
    if (dependency.startsWith("/usr/lib/") || dependency.startsWith("/System/Library/")) continue;
    const candidates = dependency.startsWith("@rpath/")
      ? rpaths.map((path) => join(expand(path), dependency.slice(7)))
      : [expand(dependency)];
    let selected;
    for (const candidate of candidates) {
      if (!candidate.startsWith("/")) continue;
      try {
        selected = await realpath(candidate);
        break;
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      }
    }
    assert.ok(selected, `Cannot resolve ${String(dependency)} from ${source}`);
    const child = await copyNativeLibrary(selected, directory, copied);
    run([
      "/usr/bin/install_name_tool",
      "-change",
      dependency,
      `@loader_path/${basename(child)}`,
      target,
    ]);
  }
  run(["/usr/bin/install_name_tool", "-id", `@rpath/${name}`, target]);
  for (const path of rpaths) run(["/usr/bin/install_name_tool", "-delete_rpath", path, target]);
  run(["/usr/bin/codesign", "--force", "--sign", "-", target]);
  return target;
}

/** Ad-hoc signs a whole `.app` bundle (its libraries already are), then
 * verifies it strictly. @param {string} bundle */
export function signBundle(bundle) {
  run(["/usr/bin/codesign", "--force", "--sign", "-", bundle]);
  run(["/usr/bin/codesign", "--verify", "--deep", "--strict", bundle]);
}

const libraryRecord = z.looseObject({ path: z.string(), sha256: z.string() });
/** A built libyore-skia.dylib's manifest.json (build-skia-ffi.mjs). */
export const nativeBuildRecord = z.looseObject({
  abi: z.number(),
  skia: z.string(),
  patch: z.string(),
  library: libraryRecord,
  sdl: libraryRecord,
  inputs: z.record(z.string(), z.string()),
  angle: z.looseObject({ cache: z.string() }).optional(),
});
/** A built libyore-skia.dylib's manifest.json, checked against this
 *  checkout: the library and its SDL unchanged since the build, the Skia pin
 *  and patches the checkout's, and every native source it was compiled from
 *  as the checkout has it. A library built from another revision (missing an
 *  export the TypeScript side binds) fails here with the file that differs,
 *  not later at dlopen. Rebuild it with scripts/native/build-skia-ffi.mjs.
 *  @param {string} library */
export async function verifiedNativeBuild(library) {
  const manifest = nativeBuildRecord.parse(
    JSON.parse(await readFile(join(dirname(library), "manifest.json"), "utf8")),
  );
  assert.equal(await hash(library), manifest.library.sha256, "Native library changed since build");
  const pin = skiaPinSchema.parse(
    JSON.parse(await readFile(join(repository, "vendor/skia/manifest.json"), "utf8")),
  );
  assert.equal(manifest.skia, pin.commit, "Native Skia pin differs from checkout");
  assert.equal(manifest.patch, patchSetSha256(pin), "Native Skia patches differ from checkout");
  for (const [path, expected] of Object.entries(manifest.inputs)) {
    const match = path.match(/\/(sdk|vendor)\/(.+)$/);
    assert.ok(match, `Unrecognized native build input: ${path}`);
    assert.equal(
      await hash(join(repository, match[1], match[2])),
      expected,
      `Stale native source: ${path} (rebuild with scripts/native/build-skia-ffi.mjs)`,
    );
  }
  const sdl = resolve(dirname(library), manifest.sdl.path);
  assert.equal(await hash(sdl), manifest.sdl.sha256, "SDL changed since build");
  return manifest;
}

/** @param {{library:string,output:string,rtc?:string}} options */
export async function packageCompiledDesktop({ library, output, rtc = DEFAULT_RTC_LIBRARY }) {
  assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64");
  output = resolve(output);
  assert.ok(output.endsWith(".app"), "Output must end in .app");
  try {
    await lstat(output);
    throw new Error(`Output already exists: ${output}`);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  library = resolve(library);
  const manifest = await verifiedNativeBuild(library);
  const sdl = resolve(dirname(library), manifest.sdl.path);
  const rtcSelection = nativeRtcLibrary(repository, rtc);
  assert.ok(
    "path" in rtcSelection,
    `WebRTC is required for packaging: ${"unavailable" in rtcSelection ? rtcSelection.unavailable : ""}`,
  );
  await mkdir(dirname(output), { recursive: true });
  const staging = await mkdtemp(join(dirname(output), ".yore-package-"));
  const contents = join(staging, "Contents");
  const frameworks = join(contents, "Resources/native");
  const runtime = join(contents, "Resources/runtime");
  try {
    await mkdir(join(contents, "MacOS"), { recursive: true });
    await mkdir(runtime, { recursive: true });
    const roots = new Set([
      "apps",
      "sdk",
      "shell",
      "vendor",
      "fonts",
      "img",
      "documents",
      "docs",
      "music",
      "roms",
      "data",
      "soundfonts",
      "templates",
      "web",
      "blog",
    ]);
    // A tracked-file allowlist avoids copying profiles, node_modules, credentials,
    // screenshots and local caches. Worker modules retain their source layout.
    const files = run(["git", "ls-files", "-z"])
      .split("\0")
      .filter(
        (path) =>
          roots.has(path.split("/")[0]) &&
          !/(?:^|\/)(?:test-fixtures|fixtures)\//.test(path) &&
          !/\.(?:test|spec)\.[^/]+$/.test(path),
      );
    for (const path of files) {
      assert.ok(
        (await lstat(join(repository, path))).isFile(),
        `Resource must be a regular file: ${path}`,
      );
      const destination = join(runtime, path);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(repository, path), destination);
    }
    /** @type {Map<string,string>} */
    const copied = new Map();
    const packagedLibrary = await copyNativeLibrary(library, frameworks, copied);
    assert.equal(basename(packagedLibrary), "libyore-skia.dylib");
    const packagedSdl = await copyNativeLibrary(sdl, frameworks, copied);
    const packagedRtc = await copyNativeLibrary(rtc, frameworks, copied);
    const provenance = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(await readFile(join(dirname(rtc), "provenance.json"), "utf8")));
    await writeFile(
      join(frameworks, "provenance.json"),
      JSON.stringify({ ...provenance, sha256: await hash(packagedRtc) }, null, 2) + "\n",
    );
    let angle;
    if (manifest.angle?.cache) {
      const cache = resolve(dirname(library), manifest.angle.cache);
      const source = await verifyAngleArtifacts(cache);
      const destination = join(frameworks, "angle/angle/out/YoreMetal");
      /** @type {Map<string,string>} */
      const angleLibraries = new Map();
      const record = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(await readFile(join(cache, "verified-manifest.json"), "utf8")));
      /** @type {Record<string,string>} */
      const libraries = {};
      for (const name of ["libEGL.dylib", "libGLESv2.dylib"]) {
        const file = await copyNativeLibrary(join(source, name), destination, angleLibraries);
        libraries[name] = await hash(file);
      }
      await writeFile(
        join(frameworks, "angle/verified-manifest.json"),
        JSON.stringify({ ...record, libraries }, null, 2) + "\n",
      );
      angle = { cache: "angle" };
    }
    await writeFile(
      join(frameworks, "manifest.json"),
      JSON.stringify(
        {
          schema: 1,
          abi: manifest.abi,
          skia: manifest.skia,
          patch: manifest.patch,
          library: { path: basename(packagedLibrary), sha256: await hash(packagedLibrary) },
          sdl: { path: basename(packagedSdl), sha256: await hash(packagedSdl) },
          ...(angle ? { angle } : {}),
        },
        null,
        2,
      ) + "\n",
    );
    const build = await Bun.build({
      entrypoints: [join(repository, "scripts/native/compiled-desktop.mjs")],
      target: "bun",
      compile: {
        outfile: join(contents, "MacOS/Yore"),
        autoloadDotenv: false,
        autoloadBunfig: false,
      },
      plugins: [compiledResourcePaths(repository)],
    });
    assert.ok(build.success, build.logs.map(String).join("\n"));
    await writeFile(
      join(contents, "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Yore</string>
<key>CFBundleIdentifier</key><string>computer.yore.desktop</string>
<key>CFBundleName</key><string>Yore</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSCameraUsageDescription</key><string>Yore uses your camera when you open a camera app.</string>
<key>NSMicrophoneUsageDescription</key><string>Yore uses your microphone when you record audio.</string>
</dict></plist>\n`,
    );
    await writeFile(
      join(contents, "Resources/package.json"),
      JSON.stringify(
        {
          schema: 1,
          classification: "adhoc-local-compiled-desktop",
          bun: Bun.version,
          revision: run(["git", "rev-parse", "HEAD"]).trim(),
          // The working tree is packaged, so HEAD alone does not name it.
          dirty: run(["git", "status", "--porcelain"]).trim() !== "",
          resources: files.length,
          angle: Boolean(angle),
        },
        null,
        2,
      ) + "\n",
    );
    signBundle(staging);
    await rename(staging, output);
    console.log(output);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  /** @type {{library?:string,output?:string,rtc:string}} */
  const options = { rtc: DEFAULT_RTC_LIBRARY };
  for (let i = 2; i < process.argv.length; i += 2) {
    const flag = process.argv[i];
    const key =
      flag === "--library"
        ? "library"
        : flag === "--output"
          ? "output"
          : flag === "--rtc"
            ? "rtc"
            : undefined;
    assert.ok(
      key && process.argv[i + 1],
      `Unknown or incomplete option: ${String(process.argv[i])}`,
    );
    options[key] = resolve(process.argv[i + 1]);
  }
  assert.ok(
    options.library && options.output,
    "Usage: bun run native:package --library <built-libyore-skia.dylib> --output <Yore.app> [--rtc <libyore-rtc.dylib>]",
  );
  await packageCompiledDesktop({
    library: options.library,
    output: options.output,
    rtc: options.rtc,
  });
}
