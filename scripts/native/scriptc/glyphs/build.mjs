// Builds the real single-app entry with static Skia/SDL and actual SQLite storage.
// node scripts/native/scriptc/glyphs/build.mjs <scratch> [--run]
// SCRIPTC selects an explicit compiler; the repository pin is the default.
import { jsonRecord, jsonArray, jsonStrings } from "../json-values.mjs";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { defaultCacheDir } from "../toolchain.mjs";
import { inventoryAssets } from "../glyphs-acceptance/assets.mjs";
import { sourceRecord, fileRecord } from "../glyphs-acceptance/provenance.mjs";
import { inspectImportGraph } from "../../../renderer/import-graph.mjs";
import { prepareBuildDirectory } from "./build-directory.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const scratchArg = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (!scratchArg) throw new Error("Pass a scratch directory outside the checkout");
const scratch = resolve(scratchArg);
if (scratch === root || scratch.startsWith(root + "/"))
  throw new Error("Build outside the checkout");
prepareBuildDirectory(scratch);
const compiler = resolve(process.env.SCRIPTC || join(defaultCacheDir(), "scriptc-cli"));
if (!existsSync(compiler)) throw new Error("Prepare the pinned compiler or set SCRIPTC explicitly");
const compilerRoot = resolve(
  process.env.SCRIPTC_SOURCE ||
    (existsSync(join(dirname(compiler), "packages/compiler"))
      ? dirname(compiler)
      : join(dirname(compiler), "scriptc")),
);
const assetsRoot = resolve(process.env.GLYPHS_ASSETS || root);
const nativeCache = join(homedir(), "Library/Caches/Yore Native");
const skiaCache = resolve(process.env.SKIA_CACHE || join(nativeCache, "pc-agent-skia-1557"));
const frameCache = resolve(
  process.env.SKIA_FRAME_CACHE || join(tmpdir(), "skia-frame-static/cache"),
);
const env = {
  ...process.env,
  SCRIPTC: compiler,
  NODE_OPTIONS: process.env.NODE_OPTIONS || "--max-old-space-size=8192",
};
/** @param {string} executable @param {string[]} argv @param {string} label
 * @param {{cwd?:string,env?:NodeJS.ProcessEnv,timeout?:number}} [options] */
function run(executable, argv, label, options = {}) {
  console.error(`[glyphs-build] ${label}`);
  /** @type {{stdout:string|null,stderr:string|null,error?:Error,status:number|null}} */
  const result = spawnSync(executable, argv, {
    cwd: root,
    env,
    encoding: "utf8",
    maxBuffer: 64 << 20,
    timeout: 600_000,
    ...options,
  });
  writeFileSync(join(scratch, `${label}.log`), `${result.stdout ?? ""}${result.stderr ?? ""}`);
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${label} failed (${String(result.status)}); inspect ${join(scratch, `${label}.log`)}`,
    );
  return (result.stdout ?? "").trim();
}
const assets = inventoryAssets(assetsRoot);
const frame = join(scratch, "frame");
run(process.execPath, [join(here, "../probes/skia-frame-static/build.mjs"), frame], "static-skia");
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
const objects = [];
for (const name of ["strings", "callbacks"]) {
  const object = join(scratch, `${name}.o`);
  run("xcrun", ["clang++", ...flags, "-c", join(here, `../skia/${name}.cc`), "-o", object], name);
  objects.push(object);
}
const preferences = join(scratch, "preferences.o");
run(
  "xcrun",
  [
    "clang",
    "-std=c11",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-O2",
    "-c",
    join(here, "../sqlite/preferences.c"),
    "-o",
    preferences,
  ],
  "preferences",
);
objects.push(preferences);
const sdk = run("xcrun", ["--show-sdk-path"], "sdk");
const ffi = jsonRecord(
  JSON.parse(readFileSync(join(frame, "link/ffi.json"), "utf8")),
  "Frame FFI manifest",
);
ffi.functions = [
  ...jsonArray(
    jsonRecord(
      JSON.parse(readFileSync(join(here, "../skia/symbols.ffi.json"), "utf8")),
      "Skia FFI manifest",
    ).functions,
    "Skia FFI functions",
  ),
  ...jsonArray(
    jsonRecord(
      JSON.parse(readFileSync(join(here, "../skia/callbacks.ffi.json"), "utf8")),
      "Callback FFI manifest",
    ).functions,
    "Callback FFI functions",
  ),
  ...jsonArray(
    jsonRecord(
      JSON.parse(readFileSync(join(here, "../sqlite/ffi.json"), "utf8")),
      "SQLite FFI manifest",
    ).functions,
    "SQLite FFI functions",
  ),
];
const libraries = [
  ...objects,
  ...jsonStrings(ffi.libraries, "Frame FFI libraries").map((file) => resolve(frame, "link", file)),
  join(sdk, "usr/lib/libsqlite3.tbd"),
];
ffi.libraries = libraries;
const ffiPath = join(scratch, "ffi.json");
writeFileSync(ffiPath, JSON.stringify(ffi, null, 2) + "\n");
const selectedApp = process.argv.includes("--app=toolkit") ? "toolkit" : "glyphs";
const entryName = selectedApp === "toolkit" ? "toolkit-main.ts" : "main.ts";
const entry = join(here, entryName);
const binary = join(scratch, selectedApp);
const argv = ["build", entry, "--ffi", ffiPath, "-o", binary];
// Capture the exact source being read, including the statically discovered child.
const source = sourceRecord(root);
const graph = inspectImportGraph({
  root,
  entries: [
    `scripts/native/scriptc/glyphs/${entryName}`,
    "scripts/native/scriptc/standalone/bidi-worker.ts",
  ],
  trusted: (file) =>
    file.startsWith("vendor/") || file.includes("node_modules/") || file.startsWith("../"),
});
const runtimeGraph = inspectImportGraph({
  root,
  entries: [
    `scripts/native/scriptc/glyphs/${entryName}`,
    "scripts/native/scriptc/standalone/bidi-worker.ts",
  ],
  traverseTypeOnly: false,
  trusted: (file) =>
    file.startsWith("vendor/") || file.includes("node_modules/") || file.startsWith("../"),
});
const forbidden = graph.files.filter(
  (file) =>
    file.startsWith("sdk/wren/") ||
    file === "sdk/system/apps.ts" ||
    file === "sdk/system/apps/internal/app-runtime.ts" ||
    (selectedApp === "toolkit" && file.startsWith("apps/")),
);
writeFileSync(
  join(scratch, "graph.json"),
  JSON.stringify(
    {
      runtime: runtimeGraph.files.length,
      withTypes: graph.files.length,
      forbidden,
      files: graph.files,
    },
    null,
    2,
  ),
);
if (forbidden.length)
  throw new Error(`Single-app graph contains unrelated runtime: ${forbidden.join(", ")}`);
console.error(
  `[glyphs-build] ${selectedApp} graph ${String(runtimeGraph.files.length)} runtime / ${String(graph.files.length)} with types`,
);
const paths = new Set([
  ...source.files.map((file) => file.path),
  ...graph.files,
  "tsconfig.json",
  "package.json",
  "bun.lock",
]);
source.files = [...paths]
  .sort()
  .filter((file) => existsSync(resolve(root, file)) && statSync(resolve(root, file)).isFile())
  .map((file) => ({ ...fileRecord(resolve(root, file)), path: file }));
source.root = root;
source.sha256 = createHash("sha256").update(JSON.stringify(source.files)).digest("hex");
writeFileSync(join(scratch, "build-source.json"), JSON.stringify(source, null, 2));
run(compiler, argv, "scriptc");
for (const file of source.files)
  if (fileRecord(resolve(root, file.path)).sha256 !== file.sha256)
    throw new Error(`Source changed during compilation: ${file.path}`);
/** @param {string} directory @returns {string[]} */
function filesBelow(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesBelow(join(directory, entry.name))
      : entry.isFile()
        ? [join(directory, entry.name)]
        : [],
  );
}
const artifacts = [{ ...fileRecord(compiler), kind: "launcher" }];
for (const [directory, kind] of [
  ["packages/cli/dist", "compiler"],
  ["packages/compiler/dist", "compiler"],
  ["packages/llvm-darwin-arm64/bin", "llvm-helper"],
  ["packages/runtime-darwin-arm64", "runtime"],
  ["packages/libnode-darwin-arm64", "runtime"],
])
  for (const file of filesBelow(join(compilerRoot, directory)))
    artifacts.push({ ...fileRecord(file), kind });
const compilerCommit = run("git", ["-C", compilerRoot, "rev-parse", "HEAD"], "compiler-revision");
const manifest = {
  schema: 1,
  source,
  assets: { root: assetsRoot, sha256: assets.sha256, files: assets.files },
  compiler: {
    sourceRoot: compilerRoot,
    sourceCommit: compilerCommit,
    artifacts,
    experimental: compiler !== join(defaultCacheDir(), "scriptc-cli"),
  },
  binary: fileRecord(binary),
  command: { executable: compiler, argv, cwd: root },
  inputs: {
    entry,
    configuration: [join(here, "tsconfig.json"), join(root, "tsconfig.json")].map((file) => ({
      ...fileRecord(file),
      implicit: true,
    })),
    ffi: [fileRecord(ffiPath)],
    nativeArchives: libraries
      .filter((file) => /\.(a|o)$/.test(file))
      .map((file) => fileRecord(realpathSync(file))),
    workerEntries: [join(here, "bidi-worker.ts")],
  },
};
writeFileSync(join(scratch, "build-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.error(
  `[glyphs-build] native graph ${String(graph.files.length)} modules; executable ${String(statSync(binary).size)} bytes`,
);
if (process.argv.includes("--run"))
  run(
    binary,
    [
      `--assets=${assetsRoot}`,
      `--profile=${join(scratch, "profile")}`,
      "--frames=120",
      `--capture=${join(scratch, "glyphs.png")}`,
      `--snapshot=${join(scratch, "glyphs.json")}`,
    ],
    "native-run",
  );
console.log(binary);
