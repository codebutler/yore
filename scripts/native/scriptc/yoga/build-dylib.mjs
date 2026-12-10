// Builds libyore-yoga.dylib: the exact vendored Yoga source (archive and grid
// patch pinned by vendor/yoga/manifest.json) plus bridge.cpp, for Bun's FFI
// (bun-engine.ts). A compiled `--aot` app interprets the wasm Yoga, so its
// bundle carries this library instead (`build-app.ts --yoga`).
//
//   YOGA_SOURCE_ARCHIVE=/path/to/yoga-f42d532.tar.gz \
//     bun scripts/native/scriptc/yoga/build-dylib.mjs /outside/repo/yoga-dylib
//
// The output directory must be empty and outside the checkout. It receives
// the dylib and manifest.json (input and output hashes). Apple's clang is
// used: Homebrew LLVM 22's libc++ headers lose INFINITY/FLT_MAX under
// `-include cfloat` against the macOS 27 SDK.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { prepareBuildDirectory } from "../glyphs/build-directory.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../../..");
const vendor = join(repository, "vendor/yoga");
const destination = process.argv[2];
const archive = process.env.YOGA_SOURCE_ARCHIVE;
if (!destination || !archive)
  throw new Error("Pass a fresh output directory and set YOGA_SOURCE_ARCHIVE");
if (process.platform !== "darwin" || process.arch !== "arm64")
  throw new Error("libyore-yoga.dylib is built for macOS arm64");
const output = resolve(destination);
/** @param {string} path */
function insideRepository(path) {
  const rel = relative(realpathSync(repository), path);
  return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel));
}
if (insideRepository(output)) throw new Error("Output must be outside the checkout");
prepareBuildDirectory(output);
const out = realpathSync(output);

/** @param {string} path */
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const pin = z
  .object({
    revision: z.string(),
    sha256: z.object({ "current-grid.patch": z.string() }),
  })
  .parse(JSON.parse(readFileSync(join(vendor, "manifest.json"), "utf8")));
// The same immutable source archive vendor/yoga/build.sh and the native
// probe check.
const sourceSha = "e517cb487891b49bfc2b4801eb13e737c8ecff14a3e56a9a8f39b4ac30ce3297";
if (pin.revision !== "f42d532527974a4504e644f6836946ad108d4133" || sha(archive) !== sourceSha)
  throw new Error("Yoga source does not match the verified vendor revision");
const patch = join(vendor, "current-grid.patch");
if (sha(patch) !== pin.sha256["current-grid.patch"])
  throw new Error("Changed Yoga input: current-grid.patch");

/** @param {string} command @param {string[]} argv @param {{cwd?:string,input?:string}} [options] */
function run(command, argv, options = {}) {
  const result = spawnSync(command, argv, { encoding: "utf8", maxBuffer: 64 << 20, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} ${argv.join(" ")} failed:\n${result.stderr}`);
  return typeof result.stdout === "string" ? result.stdout : "";
}

run("tar", ["-xzf", resolve(archive), "-C", out]);
const source = join(out, `yoga-${pin.revision}`);
run("patch", ["--batch", "--forward", "-p1"], { cwd: source, input: readFileSync(patch, "utf8") });
run("python3", [join(source, "enums.py")], { cwd: source });

// Through xcrun, so the compiler gets the SDK sysroot.
const compiler = ["xcrun", "clang++"];
const flags = ["-std=c++20", "-O2", "-fPIC", "-fexceptions", "-DNDEBUG", "-include", "cfloat"];
/** @param {string} dir @returns {string[]} */
const cppFiles = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cppFiles(path);
    return name.endsWith(".cpp") ? [path] : [];
  });
const units = [...cppFiles(join(source, "yoga")).sort(), join(here, "bridge.cpp")];
const objects = units.map((_, i) => join(out, `unit-${String(i)}.o`));
// Compile in parallel batches; each unit is independent.
const width = Math.max(1, Math.min(8, cpus().length));
for (let start = 0; start < units.length; start += width) {
  const batch = units.slice(start, start + width).map((unit, k) =>
    Bun.spawn([...compiler, ...flags, `-I${source}`, "-c", unit, "-o", objects[start + k] ?? ""], {
      stderr: "pipe",
    }),
  );
  for (const [k, child] of batch.entries()) {
    if ((await child.exited) !== 0)
      throw new Error(
        `Compiling ${units[start + k] ?? "?"} failed:\n${await new Response(child.stderr).text()}`,
      );
  }
}
const library = join(out, "libyore-yoga.dylib");
run("xcrun", [
  "clang++",
  "-shared",
  "-o",
  library,
  ...objects,
  "-Wl,-install_name,@rpath/libyore-yoga.dylib",
]);
writeFileSync(
  join(out, "manifest.json"),
  JSON.stringify(
    {
      revision: pin.revision,
      archiveSha256: sourceSha,
      patchSha256: pin.sha256["current-grid.patch"],
      bridgeSha256: sha(join(here, "bridge.cpp")),
      compiler: run("xcrun", ["clang++", "--version"]).split("\n")[0],
      flags,
      library: { path: "libyore-yoga.dylib", sha256: sha(library) },
    },
    null,
    2,
  ) + "\n",
);
console.log(library);
