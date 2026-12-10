// Capability probe: one Skia frame in an SDL window from a scriptc executable
// that links a STATIC libyore-skia.a + static SDL3 through ffi.json (format 7),
// compared with the same drawing (frame.ts) run under Bun (main.bun.ts) against
// the dylib build. --run runs both and compares them.
//
// Usage: node scripts/native/scriptc/probes/skia-frame-static/build.mjs <scratch> [--run]
//   SCRIPTC     scriptc CLI (default: the pinned fork build in the native cache)
//   SKIA_CACHE  verified native Skia cache (default: pc-agent-skia-1557)
//   SDL_SOURCE  SDL3 3.4.16 source tree / SDL_SHARED its shared install
//   SKIA_FRAME_CACHE  heavy build cache (default: $TMPDIR/skia-frame-static/cache)
// It writes under <scratch> and the cache; the probe directory is read only.
// stdout's last line is the executable's absolute path (probe runner contract).
import { z } from "zod";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { ensureScriptc } from "../../toolchain.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64")
  throw new Error("This probe targets macOS arm64 (Metal)");
const args = process.argv.slice(2);
const scratchArg = args.find((a) => !a.startsWith("--"));
if (!scratchArg) throw new Error("Pass a scratch directory outside the checkout");
const scratch = resolve(scratchArg);
const shouldRun = args.includes("--run");
const probe = dirname(fileURLToPath(import.meta.url));
const repository = resolve(probe, "../../../../..");
const nativeCache = join(homedir(), "Library/Caches/Yore Native");
const scriptc = process.env.SCRIPTC || (await ensureScriptc()).cli;
const skiaCache = resolve(process.env.SKIA_CACHE || join(nativeCache, "pc-agent-skia-1557"));
const sdlSource = resolve(process.env.SDL_SOURCE || join(nativeCache, "sdl3-3.4.16/SDL3-3.4.16"));
const sdlShared = resolve(process.env.SDL_SHARED || join(nativeCache, "sdl3-3.4.16/install"));
/** @param {string} path */
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
/** @param {...unknown} parts */
const log = (...parts) => {
  console.error("[build]", ...parts);
};

/** @param {string} command @param {string[]} commandArgs
 * @param {{cwd?:string,allowFailure?:boolean,env?:NodeJS.ProcessEnv}} [options] */
function run(command, commandArgs, options = {}) {
  const started = performance.now();
  const result = spawnSync(command, commandArgs, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    ...options,
  });
  const ms = performance.now() - started;
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure)
    throw new Error(
      `${command} ${commandArgs.join(" ")} failed (${String(result.status)}):\n${result.stdout}${result.stderr}`,
    );
  return { ...result, ms };
}

// Heavy artifacts (static SDL3, objects, the archive, the dylib) are cached
// apart from the output dir, so a fresh output dir does not rebuild them.
const cache = resolve(process.env.SKIA_FRAME_CACHE || join(tmpdir(), "skia-frame-static/cache"));
mkdirSync(scratch, { recursive: true });
mkdirSync(cache, { recursive: true });

// 1. Provenance: the verified Skia cache must be the repository's pin.
const verified = z
  .looseObject({
    sourceCommit: z.string(),
    patchSha256: z.string(),
    artifacts: z.array(z.looseObject({ path: z.string(), sha256: z.string() })),
  })
  .parse(JSON.parse(readFileSync(join(skiaCache, "verified-manifest.json"), "utf8")));
const pin = z
  .looseObject({ commit: z.string(), patches: z.array(z.looseObject({ sha256: z.string() })) })
  .parse(JSON.parse(readFileSync(join(repository, "vendor/skia/manifest.json"), "utf8")));
const { patchSetSha256 } = await import("../../../build-skia-dependencies.mjs");
if (verified.sourceCommit !== pin.commit || verified.patchSha256 !== patchSetSha256(pin))
  throw new Error(`Skia cache ${skiaCache} does not match vendor/skia/manifest.json`);
const skiaArchives = verified.artifacts.filter(
  (a) => a.path.startsWith("skia/") && a.path.endsWith(".a"),
);
for (const a of skiaArchives)
  if (sha(join(skiaCache, a.path)) !== a.sha256) throw new Error(`Changed Skia archive ${a.path}`);
log("skia", verified.sourceCommit, `${String(skiaArchives.length)} archives`);

// 2. Static SDL3, cached.
const sdlStatic = join(cache, "sdl3-static");
const sdlArchive = join(sdlStatic, "install/lib/libSDL3.a");
if (
  !existsSync(sdlArchive) ||
  !existsSync(join(sdlStatic, "install/include/SDL3/SDL.h")) ||
  !existsSync(join(sdlStatic, "install/include/SDL3/SDL_platform_defines.h"))
) {
  log("building static SDL3");
  const configure = run("cmake", [
    "-S",
    sdlSource,
    "-B",
    join(sdlStatic, "build"),
    "-G",
    "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_INSTALL_PREFIX=${join(sdlStatic, "install")}`,
    "-DCMAKE_OSX_ARCHITECTURES=arm64",
    "-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0",
    "-DCMAKE_DISABLE_FIND_PACKAGE_PkgConfig=TRUE",
    "-DSDL_SHARED=OFF",
    "-DSDL_STATIC=ON",
    "-DSDL_TEST_LIBRARY=OFF",
    "-DSDL_TESTS=OFF",
    "-DSDL_EXAMPLES=OFF",
    "-DSDL_HIDAPI_LIBUSB=OFF",
  ]);
  const build = run("cmake", ["--build", join(sdlStatic, "build"), "--parallel", "4"]);
  run("cmake", ["--install", join(sdlStatic, "build")]);
  log(`static SDL3 built in ${((configure.ms + build.ms) / 1000).toFixed(1)}s`);
}
log("sdl", sdlArchive, statSync(sdlArchive).size);

// 3. Static libyore-skia.a + libyore_native.a: the dylib's sources
//    (build-skia-ffi.mjs), one object each, same flags without -dynamiclib.
//    ANGLE is left out.
const native = join(repository, "sdk/platform/native/skia");
const rustCrate = join(repository, "sdk/platform/native/yore-native");
const sources = [
  "bindings.cc",
  "paragraph-jobs.cc",
  "svg.cc",
  "fonts.mm",
  "metal.mm",
  "camera.mm",
  "file-drag.mm",
  "file-receive.mm",
  "print.mm",
  "../macos/file-panels.mm",
  "../macos/menu-bar.mm",
  "text-accessibility.mm",
  "accessibility-tree.mm",
].map((name) => join(native, name));
const headers = [
  "abi.h",
  "file-drag.h",
  "file-receive.h",
  "print.h",
  "../macos/file-panels.h",
  "../macos/menu-bar.h",
  "text-accessibility.h",
  "accessibility-tree.h",
].map((name) => join(native, name));
const rustInputs = ["Cargo.toml", "Cargo.lock", "src/lib.rs", "src/input.rs", "src/pdfkit.rs"].map(
  (name) => join(rustCrate, name),
);
const rustTarget = join(cache, "yore-native-target");
const rustArchive = join(rustTarget, "release/libyore_native.a");
const rustKey = createHash("sha256")
  .update(JSON.stringify(rustInputs.map((p) => [p, sha(p)])))
  .digest("hex");
const rustKeyFile = join(cache, "libyore_native.key");
if (
  !existsSync(rustArchive) ||
  !existsSync(rustKeyFile) ||
  readFileSync(rustKeyFile, "utf8") !== rustKey
) {
  log("compiling libyore_native.a");
  run(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      join(rustCrate, "Cargo.toml"),
      "--no-default-features",
      "--features",
      "input,pdfkit",
    ],
    {
      env: {
        ...process.env,
        CARGO_TARGET_DIR: rustTarget,
        MACOSX_DEPLOYMENT_TARGET: "14.0",
      },
    },
  );
  writeFileSync(rustKeyFile, rustKey);
}
log("rust archive", rustArchive, statSync(rustArchive).size);
const flags = [
  "-std=c++20",
  "-O2",
  "-DNDEBUG",
  "-fPIC",
  "-fobjc-arc",
  "-fvisibility=hidden",
  "-DSK_GANESH",
  "-DSK_METAL",
  "-DSK_UNICODE_ICU_IMPLEMENTATION",
  "-mmacosx-version-min=14.0",
  "-I" + join(skiaCache, "skia"),
  "-I" + join(sdlStatic, "install/include"),
];
const objects = join(cache, "objects");
mkdirSync(objects, { recursive: true });
const archive = join(cache, "libyore-skia.a");
const inputKey = createHash("sha256")
  .update(JSON.stringify([flags, ...[...sources, ...headers].map((p) => [p, sha(p)])]))
  .digest("hex");
const keyFile = join(cache, "libyore-skia.key");
if (!existsSync(archive) || !existsSync(keyFile) || readFileSync(keyFile, "utf8") !== inputKey) {
  log("compiling libyore-skia.a");
  const started = performance.now();
  /** @type {string[]} */
  const objectPaths = [];
  // Two compilers at a time: the host is shared.
  const pending = sources.map(
    /** @returns {[string,string[]]} */ (source) => {
      const object = join(objects, basename(source).replace(/\.(cc|mm)$/, ".o"));
      objectPaths.push(object);
      return ["xcrun", ["clang++", ...flags, "-c", source, "-o", object]];
    },
  );
  const { spawn } = await import("node:child_process");
  const failures = [];
  async function worker() {
    for (let next; (next = pending.shift()); ) {
      const [cmd, a] = next;
      await new Promise((done) => {
        const child = spawn(cmd, a, { stdio: ["ignore", "pipe", "pipe"] });
        let err = "";
        child.stderr.on("data", (/** @type {unknown} */ d) => {
          if (!Buffer.isBuffer(d)) throw new TypeError("Native compiler stderr is not a Buffer");
          err += d.toString();
        });
        child.on("close", (code) => {
          if (code !== 0) failures.push(`${String(a.at(-3))}:\n${err}`);
          done();
        });
      });
    }
  }
  await Promise.all([worker(), worker()]);
  if (failures.length) throw new Error(failures.join("\n"));
  rmSync(archive, { force: true });
  run("ar", ["rcs", archive, ...objectPaths]);
  writeFileSync(keyFile, inputKey);
  log(`libyore-skia.a built in ${((performance.now() - started) / 1000).toFixed(1)}s`);
}
log("archive", archive, statSync(archive).size);

// 4. The Bun reference: the canonical dylib build, into scratch.
const dylibDir = join(cache, "dylib");
const dylib = join(dylibDir, "libyore-skia.dylib");
// Key the reference against THIS checkout, not paths recorded by a previous
// worktree's manifest. inputKey covers current native sources/headers (also
// print.mm, omitted by the canonical builder's manifest input list).
const dylibKey = createHash("sha256")
  .update(
    JSON.stringify([
      inputKey,
      rustKey,
      sha(join(repository, "scripts/native/build-skia-ffi.mjs")),
      sha(join(repository, "scripts/native/build-skia-dependencies.mjs")),
      verified.sourceCommit,
      verified.patchSha256,
      skiaArchives,
      sdlShared,
      sha(join(sdlShared, "lib/libSDL3.dylib")),
    ]),
  )
  .digest("hex");
const dylibKeyFile = join(dylibDir, "probe-inputs.key");
const dylibCurrent = () => {
  if (
    !existsSync(dylibKeyFile) ||
    readFileSync(dylibKeyFile, "utf8") !== dylibKey ||
    !existsSync(join(dylibDir, "manifest.json")) ||
    !existsSync(dylib)
  )
    return false;
  const m = z
    .looseObject({ library: z.looseObject({ sha256: z.string() }) })
    .parse(JSON.parse(readFileSync(join(dylibDir, "manifest.json"), "utf8")));
  return m.library.sha256 === sha(dylib);
};
if (!dylibCurrent()) {
  log("building libyore-skia.dylib (build-skia-ffi.mjs)");
  const started = performance.now();
  const { buildSkiaFfi } = await import("../../../build-skia-ffi.mjs");
  buildSkiaFfi({ cache: skiaCache, sdl: sdlShared, output: dylibDir });
  writeFileSync(dylibKeyFile, dylibKey);
  log(`dylib built in ${((performance.now() - started) / 1000).toFixed(1)}s`);
}
log("dylib", dylib, statSync(dylib).size);

// 5. The link directory: ffi.json's relative library paths resolve here.
const link = join(scratch, "link");
rmSync(link, { recursive: true, force: true });
mkdirSync(join(link, "skia"), { recursive: true });
const manifest = z
  .looseObject({ libraries: z.array(z.string()) })
  .parse(JSON.parse(readFileSync(join(probe, "ffi.json"), "utf8")));
const listed = new Set(manifest.libraries);
for (const a of skiaArchives) {
  const rel = `./skia/${basename(a.path)}`;
  if (!listed.has(rel)) throw new Error(`ffi.json does not list ${rel}`);
  symlinkSync(join(skiaCache, a.path), join(link, rel));
}
symlinkSync(archive, join(link, "libyore-skia.a"));
symlinkSync(rustArchive, join(link, "libyore_native.a"));
symlinkSync(sdlArchive, join(link, "libSDL3.a"));
for (const rel of manifest.libraries)
  if (!existsSync(join(link, rel))) throw new Error(`ffi.json lists a missing library: ${rel}`);
copyFileSync(join(probe, "ffi.json"), join(link, "ffi.json"));

// The Bun entry finds the dylib at a fixed path (the probe runner runs it with
// no arguments or environment from here).
const fixedDylib = join(tmpdir(), "skia-frame-static/libyore-skia.dylib");
mkdirSync(dirname(fixedDylib), { recursive: true });
rmSync(fixedDylib, { force: true });
symlinkSync(dylib, fixedDylib);

// 6. Compile. scriptc writes main.ll beside the output, so the probe
//    directory is left as it is.
const executable = join(scratch, "skia-frame");
const version = run(scriptc, ["--version"]).stdout.trim();
log(`scriptc ${version}: building`);
const build = run(
  scriptc,
  ["build", join(probe, "main.ts"), "--ffi", join(link, "ffi.json"), "-o", executable],
  { allowFailure: true, cwd: probe },
);
writeFileSync(join(scratch, "scriptc-build.log"), build.stdout + build.stderr);
if (build.status !== 0) {
  console.error(build.stdout + build.stderr);
  throw new Error(
    `scriptc build failed (${String(build.status)}); log: ${join(scratch, "scriptc-build.log")}`,
  );
}
log(
  `scriptc build ${(build.ms / 1000).toFixed(1)}s; ${executable} ${String(statSync(executable).size)} bytes`,
);
if (build.stderr.trim()) log("scriptc stderr:\n" + build.stderr.trim());

// 7. --run: run both as the probe runner does (cwd = the probe dir), each
//    into its own output dir, and compare.
if (shouldRun) {
  const out = join(scratch, "out");
  mkdirSync(out, { recursive: true });
  /** @param {string} text */
  const filtered = (text) =>
    text
      .split("\n")
      .filter((line) => !line.startsWith("time "))
      .join("\n");
  /** @param {string} label @param {string} command @param {string[]} commandArgs */
  function timed(label, command, commandArgs) {
    const r = run(command, commandArgs, { cwd: probe, allowFailure: true });
    writeFileSync(join(out, `${label}.stdout`), r.stdout);
    writeFileSync(join(out, `${label}.stderr`), r.stderr);
    log(`${label}: exit ${String(r.status)}, wall ${r.ms.toFixed(0)}ms`);
    if (r.stderr.trim()) log(`${label} stderr:\n${r.stderr.trim()}`);
    return r;
  }
  const bunRun = timed("bun", "bun", [join(probe, "main.bun.ts"), out]);
  const nativeRun = timed("native", executable, [out]);
  const expectedPath = join(probe, "expected.txt");
  const expected = existsSync(expectedPath) ? readFileSync(expectedPath, "utf8") : null;
  /** @param {string} a @param {string} b */
  const same = (a, b) => existsSync(a) && existsSync(b) && sha(a) === sha(b);
  const bunOut = filtered(bunRun.stdout + bunRun.stderr);
  const nativeOut = filtered(nativeRun.stdout + nativeRun.stderr);
  const report = {
    bunExit: bunRun.status,
    nativeExit: nativeRun.status,
    bunMatchesExpected: expected === null ? null : bunOut === filtered(expected),
    nativeMatchesExpected: expected === null ? null : nativeOut === filtered(expected),
    outputIdentical: bunOut === nativeOut,
    pngByteIdentical: same(join(out, "bun.png"), join(out, "native.png")),
    rgbaByteIdentical: same(join(out, "bun.rgba"), join(out, "native.rgba")),
    bunWallMs: Math.round(bunRun.ms),
    nativeWallMs: Math.round(nativeRun.ms),
    executableBytes: statSync(executable).size,
  };
  log("report\n" + JSON.stringify(report, null, 2));
  if (
    bunRun.status !== 0 ||
    nativeRun.status !== 0 ||
    !report.bunMatchesExpected ||
    !report.nativeMatchesExpected ||
    !report.pngByteIdentical ||
    !report.rgbaByteIdentical
  )
    throw new Error("Skia frame parity failed; inspect the report above");
}
// The probe runner's contract: the executable's absolute path is stdout's last line.
console.log(executable);
