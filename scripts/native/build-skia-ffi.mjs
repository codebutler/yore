// Native build tooling only. Runtime loads the verified local dylib offline.
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  skiaPinSchema,
  skiaBuildRecordSchema,
  patchSetSha256,
  verifyArtifacts,
  verifyNativeSource,
} from "./build-skia-dependencies.mjs";
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** @param {string} path */
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
/** @param {{cache:string,sdl:string,output?:string,angleCache?:string}} options */
export function buildSkiaFfi({ cache, sdl, output = join(cache, "ffi"), angleCache }) {
  // ANGLE headers come from the verified ANGLE cache's pinned checkout; the
  // libraries are verified again by the desktop before it loads them.
  const angleSource = angleCache ? join(resolve(angleCache), "angle") : undefined;
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("The native Metal binding currently requires macOS arm64");
  cache = resolve(cache);
  sdl = resolve(sdl);
  output = resolve(output);
  const source = join(cache, "skia");
  verifyNativeSource(source);
  const manifest = skiaBuildRecordSchema.parse(
    JSON.parse(readFileSync(join(cache, "verified-manifest.json"), "utf8")),
  );
  verifyArtifacts(cache, manifest);
  const pin = skiaPinSchema.parse(
    JSON.parse(readFileSync(join(repository, "vendor/skia/manifest.json"), "utf8")),
  );
  if (manifest.sourceCommit !== pin.commit || manifest.patchSha256 !== patchSetSha256(pin))
    throw new Error("Native Skia build provenance differs from the repository pin");
  const archives = manifest.artifacts.filter(
    (entry) => entry.path.startsWith("skia/") && entry.path.endsWith(".a"),
  );
  if (!archives.some((entry) => entry.path.endsWith("/libskia.a")))
    throw new Error("Missing Skia library");
  for (const entry of archives)
    if (hash(join(cache, entry.path)) !== entry.sha256)
      throw new Error(`Changed native archive: ${entry.path}`);
  const native = join(repository, "sdk/platform/native/skia");
  const rustCrate = join(repository, "sdk/platform/native/yore-native");
  const inputs = [
    "abi.h",
    "bindings.cc",
    "paragraph-jobs.cc",
    "svg.cc",
    "fonts.mm",
    "metal.mm",
    "camera.mm",
    "file-drag.h",
    "file-drag.mm",
    "file-receive.h",
    "file-receive.mm",
    "../macos/file-panels.h",
    "../macos/file-panels.mm",
    "../macos/menu-bar.h",
    "../macos/menu-bar.mm",
    "text-accessibility.h",
    "text-accessibility.mm",
    "accessibility-tree.h",
    "accessibility-tree.mm",
  ].map((name) => join(native, name));
  const rustInputs = ["Cargo.toml", "Cargo.lock", "src/lib.rs", "src/input.rs", "src/pdfkit.rs"];
  const rustFeatures = ["input", "pdfkit"];
  if (angleSource) {
    inputs.push(join(native, "../webgl/frames.h"), join(native, "../webgl/skia-image.mm"));
    rustInputs.push("src/webgl.rs");
    rustFeatures.push("webgl");
  }
  for (const name of rustInputs) inputs.push(join(rustCrate, name));
  let angle = null;
  if (angleSource) {
    if (!angleCache) throw new Error("ANGLE source is missing its cache selection");
    const pinPath = join(repository, "vendor/angle/manifest.json");
    const pin = z.object({ commit: z.string() }).parse(JSON.parse(readFileSync(pinPath, "utf8")));
    const revision = spawnSync("git", ["-C", resolve(angleSource), "rev-parse", "HEAD"], {
      encoding: "utf8",
    });
    const clean = spawnSync("git", ["-C", resolve(angleSource), "status", "--porcelain"], {
      encoding: "utf8",
    });
    if (
      revision.status !== 0 ||
      revision.stdout.trim() !== pin.commit ||
      clean.status !== 0 ||
      clean.stdout.trim()
    )
      throw new Error("ANGLE headers require the exact clean pinned source revision");
    inputs.push(pinPath);
    angle = { cache: resolve(angleCache), source: resolve(angleSource), commit: pin.commit };
  }
  const inputHashes = Object.fromEntries(
    inputs.map(/** @returns {[string,string]} */ (path) => [path, hash(path)]),
  );
  mkdirSync(output, { recursive: true });
  const rustTarget = join(output, "yore-native-target");
  const cargoArgs = [
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    join(rustCrate, "Cargo.toml"),
    "--no-default-features",
    "--features",
    rustFeatures.join(","),
  ];
  const cargoResult = spawnSync("cargo", cargoArgs, {
    encoding: "utf8",
    env: {
      ...process.env,
      CARGO_TARGET_DIR: rustTarget,
      MACOSX_DEPLOYMENT_TARGET: "14.0",
    },
  });
  if (cargoResult.status !== 0) {
    writeFileSync(join(output, "rust-build.log"), cargoResult.stdout + cargoResult.stderr);
    throw new Error(cargoResult.stderr || String(cargoResult.error));
  }
  const rustArchive = join(rustTarget, "release/libyore_native.a");
  const library = join(output, "libyore-skia.dylib");
  const temporaryLibrary = join(output, `libyore-skia.${String(process.pid)}.tmp.dylib`);
  const args = [
    "clang++",
    "-std=c++20",
    "-O2",
    "-DNDEBUG",
    "-fPIC",
    "-dynamiclib",
    "-fobjc-arc",
    "-fvisibility=hidden",
    "-DSK_GANESH",
    "-DSK_METAL",
    "-DSK_UNICODE_ICU_IMPLEMENTATION",
    "-mmacosx-version-min=14.0",
    "-I" + source,
    "-I" + join(sdl, "include"),
    join(native, "bindings.cc"),
    join(native, "paragraph-jobs.cc"),
    join(native, "svg.cc"),
    join(native, "fonts.mm"),
    join(native, "metal.mm"),
    join(native, "camera.mm"),
    join(native, "file-drag.mm"),
    join(native, "file-receive.mm"),
    join(native, "print.mm"),
    join(native, "../macos/file-panels.mm"),
    join(native, "../macos/menu-bar.mm"),
    join(native, "text-accessibility.mm"),
    join(native, "accessibility-tree.mm"),
    `-Wl,-force_load,${rustArchive}`,
    ...archives.map((entry) => join(cache, entry.path)),
    "-L" + join(sdl, "lib"),
    "-lSDL3",
    "-Wl,-rpath," + join(sdl, "lib"),
  ];
  if (angleSource) args.push(join(native, "../webgl/skia-image.mm"));
  for (const framework of [
    "Metal",
    "MetalKit",
    "QuartzCore",
    "Cocoa",
    "CoreFoundation",
    "CoreGraphics",
    "CoreText",
    "ImageIO",
    "PDFKit",
    "AVFoundation",
    "CoreVideo",
    "Vision",
    "UniformTypeIdentifiers",
  ])
    args.push("-framework", framework);
  args.push("-Wl,-install_name," + library, "-o", temporaryLibrary);
  writeFileSync(
    join(output, "build-command.json"),
    JSON.stringify(["xcrun", ...args], null, 2) + "\n",
  );
  const result = spawnSync("xcrun", args, { encoding: "utf8" });
  writeFileSync(join(output, "build.log"), result.stdout + result.stderr);
  if (result.status !== 0) {
    rmSync(temporaryLibrary, { force: true });
    throw new Error(result.stderr || String(result.error));
  }
  for (const [path, before] of Object.entries(inputHashes))
    if (hash(path) !== before) {
      rmSync(temporaryLibrary, { force: true });
      throw new Error(`Native source changed during compilation: ${path}`);
    }
  renameSync(temporaryLibrary, library);
  const provenance = {
    schema: 1,
    abi: 1,
    skia: manifest.sourceCommit,
    ...(angle ? { angle } : {}),
    patch: manifest.patchSha256,
    inputs: inputHashes,
    archives,
    sdl: { path: join(sdl, "lib/libSDL3.dylib"), sha256: hash(join(sdl, "lib/libSDL3.dylib")) },
    library: { path: library, sha256: hash(library) },
  };
  writeFileSync(join(output, "manifest.json"), JSON.stringify(provenance, null, 2) + "\n");
  return provenance;
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  /** @param {string} name */
  const option = (name) => {
    const index = args.indexOf(name);
    return index < 0 ? undefined : args[index + 1];
  };
  const cache = option("--cache"),
    sdl = option("--sdl");
  if (!cache || !sdl)
    throw new Error(
      "Usage: bun scripts/native/build-skia-ffi.mjs --cache <verified-native-cache> --sdl <SDL-install> [--output <directory>] [--angle-cache <verified-ANGLE-cache>]",
    );
  console.log(
    JSON.stringify(
      buildSkiaFfi({
        cache,
        sdl,
        output: option("--output"),
        angleCache: option("--angle-cache"),
      }),
      null,
      2,
    ),
  );
}
