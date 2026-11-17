import { jsonRecord } from "../../json-values.mjs";
// A bounded static SQLite proof, with no dependency download or build.
// SCRIPTC=/cached/scriptc-cli SQLITE_ARCHIVE=/path/libsqlite3.a bun .../build.mjs <scratch> [--run]
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const probe = dirname(fileURLToPath(import.meta.url));
const sqlite = resolve(probe, "../../sqlite");
const scratchArg = process.argv[2];
if (!scratchArg) throw new Error("Pass a scratch directory outside the checkout");
const scratch = resolve(scratchArg);
const compiler = process.env.SCRIPTC;
const archive = process.env.SQLITE_ARCHIVE;
if (!compiler || !archive)
  throw new Error("Set SCRIPTC and SQLITE_ARCHIVE to existing verified artifacts");
if (!archive.endsWith(".a")) throw new Error("SQLITE_ARCHIVE must name a static archive");
mkdirSync(scratch, { recursive: true });
/** @param {string} command @param {string[]} args
 * @param {{cwd?:string}} [options] */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 16 << 20, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${command} failed (${String(result.status)}):\n${result.stdout}${result.stderr}`,
    );
  return result.stdout;
}
run("cc", [
  "-std=c11",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-O2",
  "-c",
  join(sqlite, "preferences.c"),
  "-o",
  join(scratch, "preferences.o"),
]);
run("ar", ["rcs", join(scratch, "libpreferences.a"), join(scratch, "preferences.o")]);
const manifest = jsonRecord(
  JSON.parse(readFileSync(join(sqlite, "ffi.json"), "utf8")),
  "Preferences FFI manifest",
);
manifest.libraries = [join(scratch, "libpreferences.a"), resolve(archive)];
writeFileSync(join(scratch, "ffi.json"), JSON.stringify(manifest, null, 2) + "\n");
const executable = join(scratch, "preferences");
writeFileSync(
  join(scratch, "compile.log"),
  run(compiler, [
    "build",
    join(probe, "main.ts"),
    "--ffi",
    join(scratch, "ffi.json"),
    "-o",
    executable,
  ]),
);
const dependencies = run("otool", ["-L", executable]);
for (const line of dependencies
  .split("\n")
  .slice(1)
  .filter((line) => line.trim())) {
  const library = line.trim().split(" ")[0];
  if (!library.startsWith("/usr/lib/") && !library.startsWith("/System/Library/"))
    throw new Error(`Non-system dynamic dependency: ${String(library)}`);
}
const symbols = run("nm", ["-gU", executable]);
if (!/\b_sqlite3_open_v2$/m.test(symbols))
  throw new Error("SQLite is not defined in the executable");
writeFileSync(
  join(scratch, "provenance.json"),
  JSON.stringify(
    {
      compiler: run(compiler, ["--version"]).trim(),
      sqliteArchive: resolve(archive),
      sqliteSha256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
      dependencies,
    },
    null,
    2,
  ) + "\n",
);
if (process.argv.includes("--run")) {
  const reports = [];
  const profiles = mkdtempSync(join(scratch, "profiles-"));
  for (const variant of ["baseline", "bun", "native"]) {
    const profile = join(profiles, variant);
    mkdirSync(profile, { recursive: true });
    run("bun", [join(probe, "bun.ts"), profile, "seed"]);
    const env = { ...process.env };
    if (variant !== "baseline") delete env.PREFERENCES_BASELINE;
    if (variant === "baseline" && !env.PREFERENCES_BASELINE)
      throw new Error(
        "Set PREFERENCES_BASELINE to the unchanged desktop.ts for before/after proof",
      );
    const command = variant === "native" ? executable : "bun";
    const entry = variant === "native" ? [] : [join(probe, "bun.ts")];
    const report =
      run(command, [...entry, profile], { env }) +
      run(command, [...entry, profile, "read"], { env });
    reports.push(report);
    // Cross-runtime read: each implementation reads the other one's rows.
    run(
      variant === "native" ? "bun" : executable,
      variant === "native" ? [join(probe, "bun.ts"), profile, "read"] : [profile, "read"],
    );
  }
  if (reports.some((report) => report !== reports[0]))
    throw new Error("Baseline/Bun/native output differs");
  writeFileSync(join(scratch, "result.txt"), reports[0]);
  console.log(reports[0].trim());
}
console.log(executable);
