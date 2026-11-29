// Build the exact vendored Yoga source and run the shared layout core natively.
// No download, compiler promotion, app rewriting, or prebuilt engine substitution.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { prepareBuildDirectory } from "../../glyphs/build-directory.mjs";
import { jsonRecord } from "../../json-values.mjs";

const probe = dirname(fileURLToPath(import.meta.url));
const repository = resolve(probe, "../../../../..");
const adapter = resolve(probe, "../../yoga");
const vendor = join(repository, "vendor/yoga");
const args = process.argv.slice(2);
const destination = args.find((arg) => !arg.startsWith("--"));
if (
  !destination ||
  args.some((arg) => arg.startsWith("--") && arg !== "--sanitize" && arg !== "--scene")
)
  throw new Error("Pass a fresh scratch directory and optionally --sanitize and --scene");
if (process.platform !== "darwin" || process.arch !== "arm64")
  throw new Error("This native probe is currently verified for macOS arm64");
const compiler = process.env.SCRIPTC;
const archive = process.env.YOGA_SOURCE_ARCHIVE;
const llvm = process.env.LLVM_BIN;
if (!compiler || !archive || !llvm)
  throw new Error("Set SCRIPTC, YOGA_SOURCE_ARCHIVE and LLVM_BIN to existing pinned inputs");
const sanitize = args.includes("--sanitize");
const includeScene = args.includes("--scene");
const output = resolve(destination);
/** @param {string} path */
function isWithinRepository(path) {
  const rel = relative(realpathSync(repository), path);
  return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel));
}
if (isWithinRepository(output)) throw new Error("Output must be outside the checkout");
prepareBuildDirectory(output);
const physicalOutput = realpathSync(output);
if (isWithinRepository(physicalOutput)) throw new Error("Output resolves inside the checkout");
/** @param {string} path */
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const pin = z
  .object({
    revision: z.string(),
    sha256: z.object({ "current-grid.patch": z.string(), "yoga.mjs": z.string() }),
  })
  .parse(JSON.parse(readFileSync(join(vendor, "manifest.json"), "utf8")));
// Same immutable source archive as vendor/yoga/build.sh, independently checked.
const sourceSha = "e517cb487891b49bfc2b4801eb13e737c8ecff14a3e56a9a8f39b4ac30ce3297";
if (pin.revision !== "f42d532527974a4504e644f6836946ad108d4133" || sha(archive) !== sourceSha)
  throw new Error("Yoga source does not match the verified vendor revision");
for (const name of ["current-grid.patch", "yoga.mjs"])
  if (sha(join(vendor, name)) !== pin.sha256[name]) throw new Error(`Changed Yoga input: ${name}`);
const env = { ...process.env, PATH: `${resolve(llvm)}:${process.env.PATH ?? ""}` };
/** @type {{step:string, argv:string[], status:number|null, signal:string|null, ms:number}[]} */
const commands = [];
/** spawnSync may return null streams on launch/timeout errors.
 * @param {unknown} output */
function textOutput(output) {
  return typeof output === "string" ? output : "";
}

/** @param {string} step @param {string} command @param {string[]} argv
 * @param {{cwd?:string,input?:string,timeout?:number}} [options] */
function run(step, command, argv, options = {}) {
  const started = performance.now();
  const result = spawnSync(command, argv, {
    encoding: "utf8",
    env,
    maxBuffer: 64 << 20,
    timeout: 180_000,
    ...options,
  });
  writeFileSync(join(output, `${step}.stdout`), textOutput(result.stdout));
  writeFileSync(join(output, `${step}.stderr`), textOutput(result.stderr));
  commands.push({
    step,
    argv: [command, ...argv],
    status: result.status,
    signal: result.signal,
    ms: performance.now() - started,
  });
  writeFileSync(join(output, "commands.json"), JSON.stringify(commands, null, 2) + "\n");
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${step} failed; see ${output}/${step}.stderr`);
  return result.stdout;
}
const toolVersion = run("clang-version", join(llvm, "clang++"), ["--version"]);
if (!toolVersion.includes("clang version 22.1.8")) throw new Error("Use verified LLVM 22.1.8");
const compilerVersion = run("compiler-version", compiler, ["--version"]).trim();
run("extract", "tar", ["-xzf", resolve(archive), "-C", physicalOutput]);
const source = join(physicalOutput, `yoga-${pin.revision}`);
run("patch", "patch", ["--batch", "--forward", "-p1"], {
  cwd: source,
  input: readFileSync(join(vendor, "current-grid.patch"), "utf8"),
});
run("enums", "python3", [join(source, "enums.py")], { cwd: source });
const sanitizerFlags = sanitize ? ["-fsanitize=address,undefined"] : [];
const build = join(physicalOutput, "yoga-build");
run("configure", "cmake", [
  "-S",
  join(source, "yoga"),
  "-B",
  build,
  "-G",
  "Ninja",
  "-DCMAKE_BUILD_TYPE=Release",
  `-DCMAKE_C_COMPILER=${join(llvm, "clang")}`,
  `-DCMAKE_CXX_COMPILER=${join(llvm, "clang++")}`,
  `-DCMAKE_CXX_FLAGS=-include cfloat ${sanitizerFlags.join(" ")}`,
]);
run("engine", "cmake", ["--build", build, "--parallel", "2"]);
const object = join(physicalOutput, "bridge.o");
run("bridge", join(llvm, "clang++"), [
  "-std=c++20",
  "-O2",
  "-fPIC",
  "-fexceptions",
  "-Wall",
  "-Wextra",
  "-Werror",
  ...sanitizerFlags,
  `-I${source}`,
  "-c",
  join(adapter, "bridge.cpp"),
  "-o",
  object,
]);
const manifest = jsonRecord(
  JSON.parse(readFileSync(join(adapter, "ffi.json"), "utf8")),
  "Yoga FFI",
);
const yogaArchive = join(build, "libyogacore.a");
manifest.libraries = [object, yogaArchive];
const ffi = join(physicalOutput, "ffi.json");
writeFileSync(ffi, JSON.stringify(manifest, null, 2) + "\n");
const oracle = run("oracle", "bun", [join(probe, "oracle.ts")]);
if (oracle !== readFileSync(join(probe, "expected.txt"), "utf8"))
  throw new Error("Wasm reference changed; inspect before adjusting any expectation");
const sceneOracle = includeScene
  ? run("scene-oracle", "bun", [join(probe, "scene-oracle.ts")])
  : null;
if (includeScene && sceneOracle !== readFileSync(join(probe, "scene-expected.txt"), "utf8"))
  throw new Error("Scene reference changed; inspect before adjusting any expectation");
const results = [];
for (const name of includeScene ? ["main", "policy", "scene-main"] : ["main", "policy"]) {
  const executable = join(physicalOutput, name);
  run(`${name}-compile`, compiler, [
    "build",
    join(probe, `${name}.ts`),
    "--ffi",
    ffi,
    ...(sanitize ? ["--sanitize"] : []),
    "-o",
    executable,
  ]);
  const stdout = run(`${name}-run`, executable, []);
  const stderr = readFileSync(join(output, `${name}-run.stderr`), "utf8");
  const expected =
    name === "main"
      ? oracle
      : name === "scene-main"
        ? sceneOracle
        : readFileSync(join(probe, "policy-expected.txt"), "utf8");
  if (stdout !== expected || stderr !== "")
    throw new Error(`${name} output differs; see retained logs`);
  results.push({ name, binarySha256: sha(executable), stdout });
}
const inputNames = [
  ...["engine.ts", "values.ts", "bridge.cpp", "ffi.json"].map((name) => join(adapter, name)),
  ...["scenario.ts", "main.ts", "oracle.ts", "policy.ts", "build.mjs"].map((name) =>
    join(probe, name),
  ),
  ...(includeScene
    ? ["scene-main.ts", "scene-oracle.ts", "scene-scenario.ts", "scene-expected.txt"].map((name) =>
        join(probe, name),
      )
    : []),
  ...(includeScene ? [join(repository, "sdk/platform/renderer/scene-layout-core.ts")] : []),
  ...["yoga-layout-core.ts", "yoga-engine.ts", "plain-equal.ts"].map((name) =>
    join(repository, "sdk/platform/renderer", name),
  ),
];
writeFileSync(
  join(output, "result.json"),
  JSON.stringify(
    {
      success: true,
      sanitize,
      sceneIncluded: includeScene,
      compilerVersion,
      toolVersion,
      source: {
        revision: pin.revision,
        archiveSha256: sourceSha,
        patchSha256: pin.sha256["current-grid.patch"],
      },
      engineSha256: sha(yogaArchive),
      bridgeSha256: sha(object),
      inputs: inputNames.map((path) => ({ path: relative(repository, path), sha256: sha(path) })),
      results,
      measurementCallCountParity: false,
      leakSanitizerClaim: false,
    },
    null,
    2,
  ) + "\n",
);
console.error(
  `Native Yoga shared-core and ownership probes passed${sanitize ? " with sanitizers" : ""}: ${output}`,
);

// The capability runner consumes the final stdout line as the executable path.
console.log(join(physicalOutput, "main"));
