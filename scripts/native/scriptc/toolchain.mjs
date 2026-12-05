// The pinned scriptc toolchain: Yore's fork, codebutler/scriptc, built from
// source at SCRIPTC_REF and cached per ref.
//
//   node scripts/native/scriptc/toolchain.mjs   # prints the cli wrapper's path
//
// A build is four steps, all inside the cache directory:
//   1. the fork's workspace at SCRIPTC_REF: `pnpm install --frozen-lockfile`
//      and `pnpm -r build`;
//   2. the darwin-arm64 runtime pack, compiled with Homebrew's llvm@22;
//   3. the LLVM codegen helper, built from the same fork checkout with
//      CMake/Ninja and llvm@22, in `packages/llvm-darwin-arm64/bin` where
//      the compiler resolves the helper from its own workspace.
//      The fork's build validates the helper's protocol, version and target;
//   4. `scriptc-cli`, an executable wrapper over the workspace's cli, which
//      gives the compiler a larger V8 heap (COMPILER_HEAP_MB).
// The `ref` stamp is written last, so an interrupted build is redone, and a
// cache stamped with another ref is refused rather than overwritten.
//
// Cache layout (default `~/Library/Caches/Yore Native/scriptc-<ref>`):
//   ref             the commit this cache was built from
//   build-revision  the preparation recipe; older same-ref caches are rebuilt
//   scriptc/        the fork's workspace
//   scriptc-cli     the wrapper `ensureScriptc` returns as `cli`
import { jsonRecord, jsonString } from "./json-values.mjs";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The codebutler/scriptc commit Yore builds and verifies against: the
 *  `packaged-apps-checker` line (upstream 0.4.17 plus the fork's fixes). */
export const SCRIPTC_REF = "097fcb60f079658b30ffc0dd152145f3a10cc261";

const FORK = "https://github.com/codebutler/scriptc";
// The pnpm the fork's lockfile was installed with (its node_modules records
// pnpm@11.1.3); npx fetches it, so pnpm need not be on PATH.
const PNPM = ["--yes", "pnpm@11.1.3"];
const HELPER_PACKAGE = "@scriptc/llvm-darwin-arm64";
const MIN_NODE_MAJOR = 24;
const BUILD_REVISION = "source-helper-2";
// The compiler's V8 heap, in MiB. A whole app's compile peaks at about
// 4.2 GB (Glyphs, 2026-12), right at Node's default limit; this leaves room.
const COMPILER_HEAP_MB = 12288;

/** The default cache directory for a ref. */
export function defaultCacheDir(ref = SCRIPTC_REF) {
  return join(homedir(), "Library", "Caches", "Yore Native", `scriptc-${ref}`);
}

/**
 * Build or reuse the fork's toolchain at SCRIPTC_REF.
 *
 * `run` and `host` exist for tests: `run(command, args, { cwd, env })`
 * resolves with the command's trimmed stdout and rejects when it fails.
 *
 * @param {{ cacheDir?: string, run?: Run, host?: { platform: string, arch: string } }} [options]
 * @returns {Promise<{ cli: string, ref: string }>}
 */
export async function ensureScriptc(options = {}) {
  const cacheDir = resolve(options.cacheDir ?? defaultCacheDir());
  const run = options.run ?? spawnRun;
  const host = options.host ?? { platform: process.platform, arch: process.arch };
  const cli = join(cacheDir, "scriptc-cli");
  const stampPath = join(cacheDir, "ref");
  const buildRevisionPath = join(cacheDir, "build-revision");

  // The wrapper runs `node`, so that is the Node that must be new enough.
  const nodeVersion = (await run("node", ["--version"])).trim();
  const major = Number(/^v(\d+)\./.exec(nodeVersion)?.[1] ?? 0);
  if (major < MIN_NODE_MAJOR)
    throw new Error(
      `scriptc needs Node >= ${String(MIN_NODE_MAJOR)}; found ${nodeVersion || "none"}`,
    );

  if (existsSync(stampPath)) {
    const stamped = (await readFile(stampPath, "utf8")).trim();
    if (stamped !== SCRIPTC_REF)
      throw new Error(
        `${cacheDir} holds scriptc ${stamped}, not ${SCRIPTC_REF}; use another cache directory`,
      );
    if (
      existsSync(cli) &&
      existsSync(buildRevisionPath) &&
      (await readFile(buildRevisionPath, "utf8")).trim() === BUILD_REVISION
    )
      return { cli, ref: SCRIPTC_REF };
  }

  if (host.platform !== "darwin" || host.arch !== "arm64")
    throw new Error(
      `the scriptc toolchain builds on darwin-arm64 only, not ${host.platform}-${host.arch}`,
    );

  // An incomplete or older recipe is rebuilt from an empty checkout.
  const checkout = join(cacheDir, "scriptc");
  await rm(stampPath, { force: true });
  await rm(buildRevisionPath, { force: true });
  await rm(cli, { force: true });
  await rm(checkout, { recursive: true, force: true });
  await rm(join(cacheDir, "helper"), { recursive: true, force: true });
  await mkdir(cacheDir, { recursive: true });

  log(`checking out ${FORK} at ${SCRIPTC_REF}`);
  await run("git", ["init", "--quiet", checkout]);
  await run("git", ["-C", checkout, "fetch", "--quiet", "--depth", "1", FORK, SCRIPTC_REF]);
  await run("git", ["-C", checkout, "checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  const head = (await run("git", ["-C", checkout, "rev-parse", "HEAD"])).trim();
  if (head !== SCRIPTC_REF) throw new Error(`checked out ${head}, expected ${SCRIPTC_REF}`);

  log("installing and building the workspace");
  await run("npx", [...PNPM, "install", "--frozen-lockfile"], { cwd: checkout });
  await run("npx", [...PNPM, "-r", "build"], { cwd: checkout });

  let llvm;
  try {
    llvm = (await run("brew", ["--prefix", "llvm@22"])).trim();
  } catch (error) {
    // Retain native interpolation of opaque tool failures, including Symbol throwing.
    // oxlint-disable-next-line typescript/restrict-template-expressions
    throw new Error(`the toolchain needs Homebrew llvm@22 (brew install llvm@22): ${error}`);
  }
  const clang = join(llvm, "bin", "clang");
  log(`building the darwin-arm64 runtime pack with ${clang}`);
  await run("node", ["scripts/build.mjs"], {
    cwd: join(checkout, "packages", "runtime-darwin-arm64"),
    env: { CC: clang, AR: join(llvm, "bin", "llvm-ar") },
  });

  const cliVersion = await packageVersion(join(checkout, "packages", "cli"));
  const helperRoot = join(checkout, "packages", "llvm-darwin-arm64");
  const helperVersion = await packageVersion(helperRoot);
  if (helperVersion !== cliVersion)
    throw new Error(
      `${HELPER_PACKAGE} is ${helperVersion} but the fork's cli is ${cliVersion}; ` +
        `the fork's codegen helper and cli package versions must agree`,
    );
  log(`building ${HELPER_PACKAGE}@${helperVersion} from the pinned checkout`);
  await run("node", ["scripts/build.mjs"], {
    cwd: helperRoot,
    env: {
      LLVM_DIR: join(llvm, "lib", "cmake", "llvm"),
      CC: clang,
      CXX: join(llvm, "bin", "clang++"),
      CMAKE_BUILD_PARALLEL_LEVEL: "2",
    },
  });
  const helper = join(helperRoot, "bin", "scriptc-llvm-codegen");
  if (!existsSync(helper))
    throw new Error(`the helper build left no codegen executable at ${helper}`);

  const main = join(checkout, "packages", "cli", "dist", "main.js");
  if (!existsSync(main)) throw new Error(`the workspace build left no cli at ${main}`);
  await writeFile(
    cli,
    `#!/bin/sh\nexec node --max-old-space-size=${String(COMPILER_HEAP_MB)} ${shellQuote(main)} "$@"\n`,
  );
  await chmod(cli, 0o755);
  await writeFile(buildRevisionPath, `${BUILD_REVISION}\n`);
  await writeFile(stampPath, `${SCRIPTC_REF}\n`);
  log(`scriptc ${SCRIPTC_REF} ready: ${cli}`);
  return { cli, ref: SCRIPTC_REF };
}

/** @typedef {(command: string, args: string[], options?: { cwd?: string, env?: Record<string, string> }) => Promise<string>} Run */

/** @type {Run} */
function spawnRun(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let stdout = "";
    child.stdout.on("data", (/** @type {unknown} */ chunk) => {
      if (!Buffer.isBuffer(chunk)) throw new TypeError("Toolchain stdout is not a Buffer");
      stdout += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) resolvePromise(stdout.trim());
      else reject(new Error(`${command} ${args.join(" ")} failed (${String(signal ?? code)})`));
    });
  });
}

/** @param {string} dir @returns {Promise<string>} */
async function packageVersion(dir) {
  const path = join(dir, "package.json");
  if (!existsSync(path)) throw new Error(`no package.json at ${dir}`);
  const pkg = jsonRecord(JSON.parse(await readFile(path, "utf8")), `Package ${path}`);
  return jsonString(pkg.version, `Package version ${path}`);
}

/** @param {string} value */
function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** @param {string} message */
function log(message) {
  process.stderr.write(`[scriptc-toolchain] ${message}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { cli } = await ensureScriptc();
  process.stdout.write(`${cli}\n`);
}
