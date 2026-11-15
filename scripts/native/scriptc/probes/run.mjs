// Runs the scriptc capability probes (plan Task 0.3): builds each probe with
// the pinned scriptc toolchain, runs it under Bun and natively, and compares
// the two outputs with the probe's expected.txt.
//
//   bun scripts/native/scriptc/probes/run.mjs [probe …]
//
// A probe is a directory with `main.ts` and `expected.txt`. An optional
// `probe.json` changes how it is built and run:
//   bunEntry  the file Bun runs instead of main.ts (a probe whose native side
//             binds something Bun has its own of, such as WebAssembly)
//   ffi       a scriptc FFI manifest, relative to the probe; its `libraries`
//             are resolved relative to the manifest, or to `libraryRoot`
//   libraryRoot  where the manifest's libraries are, when they are built
//             outside the checkout (`$YORE_NATIVE_TARGET`, …: environment
//             variables are expanded)
//   build     a script that builds the native executable itself and prints
//             its path as the last line of its output (`node <build> <dir>`)
//   timeoutMs per run; 60 s by default
//
// Lines starting with "time " are measurements: they are reported and left
// out of the comparison. A failing probe is a useful result, but the command exits nonzero when
// any probe cannot build or differs; the summary retains every result.
import { jsonRecord, jsonString, jsonStrings } from "../json-values.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureScriptc } from "../toolchain.mjs";

const PROBES = dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {{ name: string, built: boolean, diagnostics: string[], bunOutput: string,
 *   nativeOutput: string, equal: boolean, times: { bun: string[], native: string[] } }} ProbeResult
 */

/** Every probe directory (one holding a main.ts). */
export function probeNames() {
  return readdirSync(PROBES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(PROBES, entry.name, "main.ts")))
    .map((entry) => entry.name)
    .sort();
}

/** Splits output into the lines compared and the "time " lines reported. */
/** @param {string} text */
export function splitOutput(text) {
  const lines = text.replace(/\r\n/g, "\n").trimEnd().split("\n");
  return {
    compared: lines.filter((line) => !line.startsWith("time ")).join("\n"),
    times: lines.filter((line) => line.startsWith("time ")),
  };
}

/** @param {string} command @param {string[]} args
 * @param {{cwd:string,timeoutMs:number}} options */
function run(command, args, { cwd, timeoutMs }) {
  /** @type {{status:number|null,stdout:string|null,stderr:string|null,error?:Error}} */
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error)
    return { ok: false, stdout: result.stdout ?? "", output: `${output}${result.error.message}` };
  return { ok: result.status === 0, stdout: result.stdout ?? "", output };
}

/** @param {string} value */
function expand(value) {
  return value.replace(/\$([A-Z_][A-Z0-9_]*)/g, (name) => process.env[name.slice(1)] ?? "");
}

// The manifest with its libraries made absolute, written beside the build.
/** @param {string} dir @param {{ffi:string,libraryRoot?:string}} config @param {string} out */
function resolvedManifest(dir, config, out) {
  const path = resolve(dir, config.ffi);
  const manifest = jsonRecord(JSON.parse(readFileSync(path, "utf8")), "FFI manifest");
  const root = config.libraryRoot
    ? resolve(dirname(path), expand(config.libraryRoot))
    : dirname(path);
  const libraries = jsonStrings(manifest.libraries ?? [], "FFI libraries").map((library) =>
    resolve(root, library),
  );
  manifest.libraries = libraries;
  const missing = libraries.filter((library) => !existsSync(library));
  const written = join(out, "ffi.json");
  writeFileSync(written, JSON.stringify(manifest, null, 2));
  return { path: written, missing };
}

/** Validate only the fields the runner consumes. Falsy build/ffi/libraryRoot
 * values retain their historical disabled/default meaning.
 * @param {unknown} value */
function probeConfig(value) {
  const raw = jsonRecord(value, "Probe configuration");
  const timeoutMs = raw.timeoutMs == null ? undefined : raw.timeoutMs;
  if (timeoutMs !== undefined && typeof timeoutMs !== "number")
    throw new TypeError("Probe timeoutMs must be a number");
  return {
    build: raw.build ? jsonString(raw.build, "Probe build") : undefined,
    ffi: raw.ffi ? jsonString(raw.ffi, "Probe ffi") : undefined,
    libraryRoot: raw.libraryRoot ? jsonString(raw.libraryRoot, "Probe libraryRoot") : undefined,
    bunEntry: raw.bunEntry == null ? undefined : jsonString(raw.bunEntry, "Probe bunEntry"),
    timeoutMs,
  };
}

/**
 * Builds and runs the named probes (all of them by default).
 * @param {string[]} [names]
 * @param {{ out?: string }} [options]
 * @returns {Promise<ProbeResult[]>}
 */
export async function runProbes(names = probeNames(), options = {}) {
  const { cli } = await ensureScriptc();
  const outRoot = resolve(options.out ?? join(tmpdir(), "yore-scriptc-probes"));
  /** @type {ProbeResult[]} */
  const results = [];
  for (const name of names) {
    const dir = join(PROBES, name);
    const configPath = join(dir, "probe.json");
    const config = probeConfig(
      existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {},
    );
    const timeoutMs = config.timeoutMs ?? 60_000;
    const out = join(outRoot, name);
    mkdirSync(out, { recursive: true });
    const expected = readFileSync(join(dir, "expected.txt"), "utf8").trimEnd();
    const diagnostics = [];

    let executable = join(out, name);
    let built = false;
    if (config.build) {
      const result = run("node", [resolve(dir, config.build), out], {
        cwd: dir,
        timeoutMs: 1_800_000,
      });
      built = result.ok;
      if (built) {
        const output = result.stdout.trimEnd();
        executable = output.slice(output.lastIndexOf("\n") + 1);
      } else diagnostics.push(...errorLines(result.output));
    } else {
      const args = ["build", "main.ts", "-o", executable];
      /** @type {string[]} */
      let missing = [];
      if (config.ffi) {
        const manifest = resolvedManifest(
          dir,
          { ffi: config.ffi, libraryRoot: config.libraryRoot },
          out,
        );
        args.push("--ffi", manifest.path);
        missing = manifest.missing;
      }
      if (missing.length)
        diagnostics.push(...missing.map((library) => `missing library ${library}`));
      else {
        const result = run(cli, args, { cwd: dir, timeoutMs: 900_000 });
        built = result.ok;
        if (!built) diagnostics.push(...errorLines(result.output));
      }
    }

    // Custom builds prepare libraries needed by the Bun reference too.
    const bun = run("bun", [config.bunEntry ?? "main.ts"], { cwd: dir, timeoutMs });
    if (!bun.ok) diagnostics.push("bun run failed", ...errorLines(bun.output, true));

    let native = { ok: false, output: "" };
    if (built) {
      native = run(executable, [], { cwd: dir, timeoutMs });
      if (!native.ok) diagnostics.push(...errorLines(native.output, true));
    }
    const bunOut = splitOutput(bun.output);
    const nativeOut = splitOutput(native.output);
    results.push({
      name,
      built,
      diagnostics,
      bunOutput: bunOut.compared,
      nativeOutput: nativeOut.compared,
      equal:
        built &&
        bun.ok &&
        native.ok &&
        bunOut.compared === expected &&
        nativeOut.compared === expected,
      times: { bun: bunOut.times, native: nativeOut.times },
    });
  }
  return results;
}

// The error lines of a build log (scriptc prints one "error SCnnnn" line per
// diagnostic), or the last lines of a failed run.
/** @param {string} output @param {boolean} [run] */
function errorLines(output, run = false) {
  const errors = output.split("\n").filter((line) => /\berror\b|Uncaught/.test(line));
  if (errors.length) return errors.map((line) => line.trim());
  return output
    .trimEnd()
    .split("\n")
    .slice(run ? -3 : -10);
}

if (import.meta.main) {
  const names = process.argv.slice(2);
  const results = await runProbes(names.length ? names : undefined);
  for (const result of results) {
    const verdict = result.equal ? "PASS" : result.built ? "DIFF" : "NOT BUILT";
    console.log(`${verdict} ${result.name}`);
    for (const line of result.diagnostics) console.log(`  ${line}`);
    if (result.built && !result.equal) {
      console.log(`  bun:    ${JSON.stringify(result.bunOutput)}`);
      console.log(`  native: ${JSON.stringify(result.nativeOutput)}`);
    }
    for (const line of result.times.bun) console.log(`  bun ${line}`);
    for (const line of result.times.native) console.log(`  native ${line}`);
  }
  process.exitCode = results.every((result) => result.equal) ? 0 : 1;
}
