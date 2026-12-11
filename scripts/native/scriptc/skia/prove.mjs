// Reuse Task 0.3's verified static Skia/SDL build, then add these small shims.
// bun scripts/native/scriptc/skia/prove.mjs <scratch-dir>
// SCRIPTC / SKIA_CACHE / SDL_SOURCE / SDL_SHARED / SKIA_FRAME_CACHE retain
// the capability probe builder's meanings. No source/dependency downloads.
import { jsonRecord, jsonArray, jsonStrings } from "../json-values.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { ensureScriptc } from "../toolchain.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../../..");
const scratchArg = process.argv[2];
if (!scratchArg) throw new Error("Pass a scratch directory outside the checkout");
const scratch = resolve(scratchArg);
if (scratch === repository || scratch.startsWith(repository + "/"))
  throw new Error("Native build output must be outside the checkout");
mkdirSync(scratch, { recursive: true });
/** @param {string} command @param {string[]} args
 * @param {{env?:NodeJS.ProcessEnv,cwd?:string}} [options] */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${command} failed (${String(result.status)})\n${result.stdout}${result.stderr}`,
    );
  return result;
}
const scriptc = process.env.SCRIPTC || (await ensureScriptc()).cli;
const base = join(scratch, "frame");
run(process.execPath, [join(here, "../probes/skia-frame-static/build.mjs"), base], {
  env: { ...process.env, SCRIPTC: scriptc },
});
const skiaCache = resolve(
  process.env.SKIA_CACHE || join(homedir(), "Library/Caches/Yore Native/pc-agent-skia-1557"),
);
const frameCache = resolve(
  process.env.SKIA_FRAME_CACHE || join(tmpdir(), "skia-frame-static/cache"),
);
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
  "-I" + join(frameCache, "sdl3-static/install/include"),
];
const rendererSources = [join(here, "strings.cc"), join(here, "callbacks.cc")];
const sources = [...rendererSources, join(here, "probe.mm")];
const objects = sources.map((_, index) => join(scratch, `shim-${String(index)}.o`));
for (let index = 0; index < sources.length; index++)
  run("xcrun", ["clang++", ...flags, "-c", sources[index], "-o", objects[index]]);
const probeRustTarget = join(scratch, "yore-native-probe-target");
run(
  "cargo",
  [
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    join(repository, "sdk/platform/native/yore-native/Cargo.toml"),
    "--no-default-features",
    "--features",
    "input,pdfkit,macos,skia,probe-text-ax",
  ],
  {
    env: {
      ...process.env,
      CARGO_TARGET_DIR: probeRustTarget,
      MACOSX_DEPLOYMENT_TARGET: "14.0",
    },
  },
);
const probeRustArchive = join(probeRustTarget, "release/libyore_native.a");
const manifest = jsonRecord(
  JSON.parse(readFileSync(join(base, "link/ffi.json"), "utf8")),
  "Frame FFI manifest",
);
const rendererFunctions = [
  ...jsonArray(
    jsonRecord(
      JSON.parse(readFileSync(join(here, "symbols.ffi.json"), "utf8")),
      "Skia FFI manifest",
    ).functions,
    "Skia FFI functions",
  ),
  ...jsonArray(
    jsonRecord(
      JSON.parse(readFileSync(join(here, "callbacks.ffi.json"), "utf8")),
      "Callback FFI manifest",
    ).functions,
    "Callback FFI functions",
  ),
];
const frameLibraries = jsonStrings(manifest.libraries, "Frame FFI libraries").map((path) =>
  resolve(base, "link", path),
);
const rendererProfile = {
  ...manifest,
  functions: rendererFunctions,
  libraries: [...objects.slice(0, rendererSources.length), ...frameLibraries],
};
writeFileSync(join(scratch, "renderer.ffi.json"), JSON.stringify(rendererProfile, null, 2) + "\n");
manifest.functions = [
  ...rendererFunctions,
  {
    name: "probeTreeFrame",
    symbol: "ysc_probe_tree_frame",
    params: ["i32", "mutable-bytes"],
    returns: "i32",
  },
  {
    name: "probeTextFrame",
    symbol: "ax_frame",
    params: ["i32", "u64", "u64", "mutable-bytes"],
    returns: "i32",
  },
];
const probeFrameLibraries = frameLibraries.map((path) =>
  path.endsWith("/libyore_native.a") ? probeRustArchive : path,
);
manifest.libraries = [...objects, ...probeFrameLibraries];
const ffi = join(scratch, "ffi.json");
writeFileSync(ffi, JSON.stringify(manifest, null, 2) + "\n");
const executable = join(scratch, "skia-static-api");
run(scriptc, ["build", join(here, "probe.ts"), "--ffi", ffi, "-o", executable]);
const result = run(executable, [], { timeout: 30_000 });
const expected =
  [
    "static Skia pixels, offset spans and strings: pass",
    "retained frame callback replacement and retirement: pass",
    "retained text callback replacement and closed-host cleanup: pass",
  ].join("\n") + "\n";
writeFileSync(join(scratch, "stdout.txt"), result.stdout);
writeFileSync(join(scratch, "stderr.txt"), result.stderr);
if (result.stdout !== expected)
  throw new Error(`Unexpected native proof output:\n${result.stdout}${result.stderr}`);
const libraries = run("otool", ["-L", executable]).stdout;
writeFileSync(join(scratch, "dynamic-libraries.txt"), libraries);
const foreign = libraries
  .split("\n")
  .slice(1)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("/System/Library/") && !line.startsWith("/usr/lib/"));
if (foreign.length) throw new Error(`Unexpected dynamic dependencies: ${foreign.join(", ")}`);
process.stdout.write(result.stdout);
