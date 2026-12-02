// Builds the real-files probe: the packaged app's file stack (real files,
// held files, Yore attributes, the shared SQLite records) with the C units a
// packaged app links (scripts/native/scriptc/standalone/build.ts): the
// SQLite database shim over macOS's libsqlite3 and the attribute shim.
// Prints the executable's path last.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { jsonRecord } from "../../json-values.mjs";
import { ensureScriptc } from "../../toolchain.mjs";

const probe = dirname(fileURLToPath(import.meta.url));
const native = resolve(probe, "../..");
const out = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("Pass the output directory");
mkdirSync(out, { recursive: true });
const sdk = execFileSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }).trim();
/** @param {string} source @param {string} object */
function compile(source, object) {
  execFileSync(
    "xcrun",
    ["clang", "-O2", "-Wall", "-Wextra", "-Werror", "-c", source, "-o", object],
    {
      stdio: "inherit",
    },
  );
  return object;
}
/** A manifest's function bindings. @param {string} path @returns {unknown[]} */
function functions(path) {
  const bindings = jsonRecord(JSON.parse(readFileSync(path, "utf8")), path).functions;
  if (!Array.isArray(bindings)) throw new TypeError(`${path} has no functions`);
  return bindings;
}
const manifest = {
  ffi_format: 7,
  functions: [
    ...functions(join(native, "sqlite/database-ffi.json")),
    ...functions(join(native, "real-files/ffi.json")),
  ],
  libraries: [
    compile(join(native, "sqlite/database.c"), join(out, "database.o")),
    compile(join(native, "real-files/real-files.c"), join(out, "real-files.o")),
    join(sdk, "usr/lib/libsqlite3.tbd"),
  ],
  system_libraries: [],
};
const ffi = join(out, "ffi.json");
writeFileSync(ffi, JSON.stringify(manifest, null, 2) + "\n");
// The compiler a packaged build uses ($SCRIPTC, as standalone/build.ts), or
// the pinned toolchain.
const cli = process.env.SCRIPTC ?? (await ensureScriptc()).cli;
const executable = join(out, "real-files");
execFileSync(
  cli,
  ["build", join(probe, "main.ts"), "--node-islands=off", "--ffi", ffi, "-o", executable],
  {
    stdio: "inherit",
  },
);
if (process.argv.includes("--run")) {
  // Each runtime against expected.txt, then the cross-runtime pass: one
  // runtime writes a document and its records, the other reopens the same
  // folder and records, saves by the id, and the first sees that save.
  const expected = readFileSync(join(probe, "expected.txt"), "utf8");
  /** @param {string} command @param {string[]} args */
  const output = (command, args) =>
    execFileSync(command, args, { cwd: probe, encoding: "utf8", timeout: 120_000 });
  /** @typedef {{ label: string, command: string, args: string[] }} Runtime */
  /** @type {Runtime} */
  const bun = { label: "bun", command: "bun", args: [join(probe, "bun.ts")] };
  /** @type {Runtime} */
  const native = { label: "scriptc", command: executable, args: [] };
  for (const runtime of [bun, native]) {
    if (output(runtime.command, runtime.args) !== expected)
      throw new Error(`${runtime.label} output differs from expected.txt`);
    console.log(`${runtime.label} matches expected.txt`);
  }
  for (const [first, second] of [
    [bun, native],
    [native, bun],
  ]) {
    const dir = mkdtempSync(join(out, "cross-"));
    /** @param {Runtime} runtime @param {string} mode */
    const run = (runtime, mode) => output(runtime.command, [...runtime.args, mode, dir]);
    const report = run(first, "write") + run(second, "read") + run(first, "check");
    process.stdout.write(report);
    if (/ false$/m.test(report)) throw new Error("The two runtimes disagree on a document");
  }
  // Holding a FIFO: each runtime's opener returns at once and holds nothing.
  const fifoDir = mkdtempSync(join(out, "fifo-"));
  execFileSync("mkfifo", [join(fifoDir, "pipe")]);
  for (const runtime of [bun, native]) {
    const report = execFileSync(runtime.command, [...runtime.args, "fifo", fifoDir], {
      cwd: probe,
      encoding: "utf8",
      timeout: 20_000,
    });
    process.stdout.write(report.replace(/^(?=.)/gm, `${runtime.label} `));
    if (report !== "fifo opener null\nfifo hold null\n")
      throw new Error(`${runtime.label} held a FIFO or could not open one`);
  }
}
console.log(executable);
