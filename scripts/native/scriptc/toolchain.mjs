// The pinned scriptc toolchain: Yore's fork, codebutler/scriptc, built from
// source at SCRIPTC_REF and cached per ref.
//
//   node scripts/native/scriptc/toolchain.mjs   # prints the cli wrapper's path
//
// A build is four steps, all inside the cache directory:
//   1. the fork's workspace at SCRIPTC_REF: `pnpm install --frozen-lockfile`
//      and `pnpm -r build`;
//   2. the darwin-arm64 runtime pack, compiled with Homebrew's llvm@22;
//   3. the LLVM codegen helper, from npm `@scriptc/llvm-darwin-arm64` at the
//      fork's `packages/cli` version, copied into the workspace's own
//      `packages/llvm-darwin-arm64/bin` (where the compiler resolves it; the
//      SCRIPTC_LLVM_HELPER override would turn off scriptc's executable cache).
//      The helper speaks a protocol versioned with the cli, so a helper whose
//      version differs from the fork's cli fails the build;
//   4. `scriptc-cli`, an executable wrapper over the workspace's cli.
// The `ref` stamp is written last, so an interrupted build is redone, and a
// cache stamped with another ref is refused rather than overwritten.
//
// Cache layout (default `~/Library/Caches/Yore Native/scriptc-<ref>`):
//   ref          the commit this cache was built from
//   scriptc/     the fork's workspace
//   helper/      the npm install the codegen helper is copied from
//   scriptc-cli  the wrapper `ensureScriptc` returns as `cli`
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The codebutler/scriptc `main` commit Yore builds and verifies against. */
export const SCRIPTC_REF = "dbfc88bf8d66b1600626bd6ba54711f01ef7c338";

const FORK = "https://github.com/codebutler/scriptc";
// The pnpm the fork's lockfile was installed with (its node_modules records
// pnpm@11.1.3); npx fetches it, so pnpm need not be on PATH.
const PNPM = ["--yes", "pnpm@11.1.3"];
const HELPER_PACKAGE = "@scriptc/llvm-darwin-arm64";
const MIN_NODE_MAJOR = 24;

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

  // The wrapper runs `node`, so that is the Node that must be new enough.
  const nodeVersion = (await run("node", ["--version"])).trim();
  const major = Number(/^v(\d+)\./.exec(nodeVersion)?.[1] ?? 0);
  if (major < MIN_NODE_MAJOR)
    throw new Error(`scriptc needs Node >= ${MIN_NODE_MAJOR}; found ${nodeVersion || "none"}`);

  if (existsSync(stampPath)) {
    const stamped = (await readFile(stampPath, "utf8")).trim();
    if (stamped !== SCRIPTC_REF)
      throw new Error(
        `${cacheDir} holds scriptc ${stamped}, not ${SCRIPTC_REF}; use another cache directory`,
      );
    if (existsSync(cli)) return { cli, ref: SCRIPTC_REF };
  }

  if (host.platform !== "darwin" || host.arch !== "arm64")
    throw new Error(
      `the scriptc toolchain builds on darwin-arm64 only, not ${host.platform}-${host.arch}`,
    );

  // No stamp: nothing here is trusted. Start again from an empty checkout.
  const checkout = join(cacheDir, "scriptc");
  const helperPrefix = join(cacheDir, "helper");
  await rm(stampPath, { force: true });
  await rm(cli, { force: true });
  await rm(checkout, { recursive: true, force: true });
  await rm(helperPrefix, { recursive: true, force: true });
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
    throw new Error(`the runtime pack needs Homebrew llvm@22 (brew install llvm@22): ${error}`);
  }
  const clang = join(llvm, "bin", "clang");
  log(`building the darwin-arm64 runtime pack with ${clang}`);
  await run("node", ["scripts/build.mjs"], {
    cwd: join(checkout, "packages", "runtime-darwin-arm64"),
    env: { CC: clang, AR: join(llvm, "bin", "llvm-ar") },
  });

  const cliVersion = await packageVersion(join(checkout, "packages", "cli"));
  log(`installing ${HELPER_PACKAGE}@${cliVersion}`);
  await mkdir(helperPrefix, { recursive: true });
  await run("npm", [
    "install",
    "--prefix",
    helperPrefix,
    "--no-save",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    `${HELPER_PACKAGE}@${cliVersion}`,
  ]);
  const helperRoot = join(helperPrefix, "node_modules", ...HELPER_PACKAGE.split("/"));
  const helperVersion = await packageVersion(helperRoot);
  if (helperVersion !== cliVersion)
    throw new Error(
      `${HELPER_PACKAGE} is ${helperVersion} but the fork's cli is ${cliVersion}; ` +
        `the codegen helper protocol may differ, so build the helper from the fork`,
    );
  const workspaceBin = join(checkout, "packages", "llvm-darwin-arm64", "bin");
  await rm(workspaceBin, { recursive: true, force: true });
  await cp(join(helperRoot, "bin"), workspaceBin, { recursive: true });

  const main = join(checkout, "packages", "cli", "dist", "main.js");
  if (!existsSync(main)) throw new Error(`the workspace build left no cli at ${main}`);
  await writeFile(cli, `#!/bin/sh\nexec node ${shellQuote(main)} "$@"\n`);
  await chmod(cli, 0o755);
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
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) resolvePromise(stdout.trim());
      else reject(new Error(`${command} ${args.join(" ")} failed (${signal ?? code})`));
    });
  });
}

async function packageVersion(dir) {
  const path = join(dir, "package.json");
  if (!existsSync(path)) throw new Error(`no package.json at ${dir}`);
  return JSON.parse(await readFile(path, "utf8")).version;
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function log(message) {
  process.stderr.write(`[scriptc-toolchain] ${message}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { cli } = await ensureScriptc();
  process.stdout.write(`${cli}\n`);
}
