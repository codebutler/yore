// Builds libyore-yoga.dylib: the exact vendored Yoga source (archive and grid
// patch pinned by vendor/yoga/manifest.json) plus bridge.cpp, for Bun's FFI
// (bun-engine.ts). A compiled `--aot` app interprets the wasm Yoga, so its
// bundle carries this library instead. `build-app.ts --bun --bundle` builds
// it by itself (library.ts, cached under ~/Library/Caches/Yore Native/yoga);
// run this directly only for a library of your own:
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

/** The Yoga revision vendor/yoga pins. */
export const YOGA_REVISION = "f42d532527974a4504e644f6836946ad108d4133";
/** The immutable source archive of that revision vendor/yoga/build.sh and
 *  the native probe check (codeload.github.com/react/yoga/tar.gz/<revision>). */
export const YOGA_SOURCE_SHA256 =
  "e517cb487891b49bfc2b4801eb13e737c8ecff14a3e56a9a8f39b4ac30ce3297";
/** The compile flags of every unit. A library built with others is stale
 *  (verify-build.ts). */
export const YOGA_COMPILE_FLAGS = Object.freeze([
  "-std=c++20",
  "-O2",
  "-fPIC",
  "-fexceptions",
  "-DNDEBUG",
  "-include",
  "cfloat",
]);

/** @param {string} path */
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** @param {string} path */
function insideRepository(path) {
  const rel = relative(realpathSync(repository), path);
  return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel));
}

/** @param {string} command @param {string[]} argv @param {{cwd?:string,input?:string}} [options] */
function run(command, argv, options = {}) {
  const result = spawnSync(command, argv, { encoding: "utf8", maxBuffer: 64 << 20, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} ${argv.join(" ")} failed:\n${result.stderr}`);
  return typeof result.stdout === "string" ? result.stdout : "";
}

/** The compiler's identity (the first line of `clang++ --version`). */
export function yogaCompiler() {
  return run("xcrun", ["clang++", "--version"]).split("\n")[0] ?? "";
}

/** Builds the library from `archive` (the pinned source archive) into
 *  `output`, an empty directory outside the checkout; returns its build
 *  record, also written there as manifest.json.
 *  @param {{archive: string, output: string}} options */
export async function buildYogaDylib({ archive, output }) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("libyore-yoga.dylib is built for macOS arm64");
  output = resolve(output);
  if (insideRepository(output)) throw new Error("Output must be outside the checkout");
  prepareBuildDirectory(output);
  const out = realpathSync(output);
  const pin = z
    .object({
      revision: z.string(),
      sha256: z.object({ "current-grid.patch": z.string() }),
    })
    .parse(JSON.parse(readFileSync(join(vendor, "manifest.json"), "utf8")));
  if (pin.revision !== YOGA_REVISION || sha(archive) !== YOGA_SOURCE_SHA256)
    throw new Error("Yoga source does not match the verified vendor revision");
  const patch = join(vendor, "current-grid.patch");
  if (sha(patch) !== pin.sha256["current-grid.patch"])
    throw new Error("Changed Yoga input: current-grid.patch");
  const bridge = join(here, "bridge.cpp");
  const bridgeSha256 = sha(bridge);

  run("tar", ["-xzf", resolve(archive), "-C", out]);
  const source = join(out, `yoga-${pin.revision}`);
  run("patch", ["--batch", "--forward", "-p1"], {
    cwd: source,
    input: readFileSync(patch, "utf8"),
  });
  run("python3", [join(source, "enums.py")], { cwd: source });

  // Through xcrun, so the compiler gets the SDK sysroot.
  const compiler = ["xcrun", "clang++"];
  /** @param {string} dir @returns {string[]} */
  const cppFiles = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return cppFiles(path);
      return name.endsWith(".cpp") ? [path] : [];
    });
  const units = [...cppFiles(join(source, "yoga")).sort(), bridge];
  const objects = units.map((_, i) => join(out, `unit-${String(i)}.o`));
  // Compile in parallel batches; each unit is independent.
  const width = Math.max(1, Math.min(8, cpus().length));
  for (let start = 0; start < units.length; start += width) {
    const batch = units
      .slice(start, start + width)
      .map((unit, k) =>
        Bun.spawn(
          [
            ...compiler,
            ...YOGA_COMPILE_FLAGS,
            `-I${source}`,
            "-c",
            unit,
            "-o",
            objects[start + k] ?? "",
          ],
          { stderr: "pipe" },
        ),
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
  if (sha(bridge) !== bridgeSha256)
    throw new Error("bridge.cpp changed during the build; run again");
  const record = {
    revision: pin.revision,
    archiveSha256: YOGA_SOURCE_SHA256,
    patchSha256: pin.sha256["current-grid.patch"],
    bridgeSha256,
    compiler: yogaCompiler(),
    flags: [...YOGA_COMPILE_FLAGS],
    library: { path: "libyore-yoga.dylib", sha256: sha(library) },
  };
  writeFileSync(join(out, "manifest.json"), JSON.stringify(record, null, 2) + "\n");
  return record;
}

if (import.meta.main) {
  const destination = process.argv[2];
  const archive = process.env.YOGA_SOURCE_ARCHIVE;
  if (!destination || !archive)
    throw new Error("Pass a fresh output directory and set YOGA_SOURCE_ARCHIVE");
  await buildYogaDylib({ archive, output: destination });
  console.log(join(realpathSync(resolve(destination)), "libyore-yoga.dylib"));
}
