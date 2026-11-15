import { jsonRecord } from "../../json-values.mjs";
// Build the real SQLite host against an existing compiler and SQLite archive.
// No dependency downloads or rebuilds. Output belongs outside the checkout.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const probe = dirname(fileURLToPath(import.meta.url));
const checkout = resolve(probe, "../../../../..");
const sqlite = resolve(probe, "../../sqlite");
const inodes = process.argv.includes("--inodes");
const catalog = process.argv.includes("--catalog");
const records = process.argv.includes("--records");
const identity = process.argv.includes("--identity");
if ([inodes, catalog, records, identity].filter(Boolean).length > 1)
  throw new Error("Choose one of --inodes, --catalog, --records or --identity");
const selectedProbe = identity
  ? resolve(probe, "../identity")
  : records
    ? resolve(probe, "../record-store")
    : probe;
const mainEntry = join(
  selectedProbe,
  catalog ? "catalog-main.ts" : inodes ? "inode-main.ts" : "main.ts",
);
const bunEntry = join(
  selectedProbe,
  catalog ? "catalog-bun.ts" : inodes ? "inode-bun.ts" : "bun.ts",
);
const compiler = process.env.SCRIPTC;
const archive = process.env.SQLITE_ARCHIVE;
const scratchArg = process.argv[2];
if (!compiler || !archive || !scratchArg)
  throw new Error("Set SCRIPTC and SQLITE_ARCHIVE; pass an external scratch directory");
if (!archive.endsWith(".a")) throw new Error("SQLITE_ARCHIVE must be a static archive");
const include = process.env.SQLITE_INCLUDE_DIR || resolve(dirname(archive), "../include");
const scratch = resolve(scratchArg);
if (scratch === checkout || scratch.startsWith(checkout + "/"))
  throw new Error("Use a scratch directory outside the checkout");
mkdirSync(scratch, { recursive: true });
/** @param {string} command @param {string[]} args @param {string} [log] @param {number} [timeout] */
function run(command, args, log, timeout = 120_000) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 16 << 20, timeout });
  if (log) writeFileSync(join(scratch, log), result.stdout + result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${command} failed (${String(result.status)}); see ${log || "output"}:\n${result.stdout}${result.stderr}`,
    );
  return result.stdout;
}
const files = [
  resolve(archive),
  join(include, "sqlite3.h"),
  join(sqlite, "database.c"),
  join(sqlite, "database-ffi.json"),
  resolve(probe, "../../sqlite.ts"),
  resolve(checkout, "sdk/system/files/internal/backends/sqlite-host.ts"),
  resolve(checkout, "sdk/system/files/internal/backends/sqlite-owner.ts"),
  resolve(checkout, "sdk/platform/native/record-store-contract.ts"),
  join(
    selectedProbe,
    catalog ? "catalog-scenario.ts" : inodes ? "inode-scenario.ts" : "scenario.ts",
  ),
  mainEntry,
  bunEntry,
  ...(records || identity ? [resolve(checkout, "scripts/native/record-store-core.ts")] : []),
  ...(identity
    ? [
        resolve(checkout, "scripts/native/portable-identity.ts"),
        resolve(checkout, "scripts/native/scriptc/identity.ts"),
        resolve(checkout, "scripts/native/portable-value-codec.ts"),
      ]
    : []),
  ...(catalog
    ? [
        join(probe, "catalog-host.ts"),
        resolve(checkout, "sdk/system/apps/internal/catalog-vfs.ts"),
        resolve(checkout, "sdk/system/apps/internal/app-volumes.ts"),
        resolve(checkout, "sdk/system/files/internal/vfs-instance.ts"),
        resolve(checkout, "shell/native-app-table.ts"),
        resolve(checkout, "apps/calc/calc.wap"),
      ]
    : []),
  ...(inodes || catalog
    ? [
        resolve(checkout, "sdk/system/files/internal/backends/sqlite-user-fs.ts"),
        resolve(checkout, "sdk/system/files/internal/user-fs-core.ts"),
        resolve(checkout, "sdk/system/files/internal/user-fs-contract.ts"),
        resolve(checkout, "sdk/system/files/internal/version-ledger.ts"),
        resolve(checkout, "sdk/system/files/internal/versions-policy.ts"),
      ]
    : []),
];
function hashes() {
  return Object.fromEntries(
    files.map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]),
  );
}
const inputs = hashes();
run(
  "cc",
  [
    "-std=c11",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-O2",
    "-I",
    include,
    "-c",
    join(sqlite, "database.c"),
    "-o",
    join(scratch, "database.o"),
  ],
  "bridge-compile.log",
);
run("ar", ["rcs", join(scratch, "libfilesystem-sqlite.a"), join(scratch, "database.o")]);
const manifest = jsonRecord(
  JSON.parse(readFileSync(join(sqlite, "database-ffi.json"), "utf8")),
  "SQLite FFI manifest",
);
manifest.libraries = [join(scratch, "libfilesystem-sqlite.a"), resolve(archive)];
const ffi = join(scratch, "ffi.json");
writeFileSync(ffi, JSON.stringify(manifest, null, 2) + "\n");
const executable = join(
  scratch,
  identity
    ? "sqlite-identity"
    : records
      ? "sqlite-record-store"
      : catalog
        ? "sqlite-catalog-vfs"
        : inodes
          ? "sqlite-user-fs"
          : "sqlite-filesystem",
);
run(compiler, ["build", mainEntry, "--ffi", ffi, "-o", executable], "compile.log", 600_000);
const dependencies = run("otool", ["-L", executable], "dependencies.log");
for (const line of dependencies
  .split("\n")
  .slice(1)
  .filter((line) => line.trim())) {
  const library = line.trim().split(" ")[0];
  if (!library.startsWith("/usr/lib/") && !library.startsWith("/System/Library/"))
    throw new Error(`Non-system dynamic dependency: ${String(library)}`);
}
if (!/\b_sqlite3_open_v2$/m.test(run("nm", ["-gU", executable])))
  throw new Error("SQLite is not defined in the executable");
if (JSON.stringify(inputs) !== JSON.stringify(hashes())) throw new Error("Build inputs changed");
writeFileSync(
  join(scratch, "provenance.json"),
  JSON.stringify({ compiler: run(compiler, ["--version"]).trim(), inputs, dependencies }, null, 2) +
    "\n",
);
if (process.argv.includes("--run")) {
  const profiles = mkdtempSync(join(scratch, "profiles-"));
  const reports = [];
  for (const host of ["bun", "scriptc"]) {
    const root = join(profiles, host);
    mkdirSync(root);
    const command = host === "bun" ? "bun" : executable;
    const prefix = host === "bun" ? [bunEntry] : [];
    const report =
      run(command, [...prefix, root], `${host}-write.log`) +
      run(command, [...prefix, root, "read"], `${host}-reopen.log`);
    // Both runtimes must read the other one's on-disk SQLite records too.
    run(
      host === "bun" ? executable : "bun",
      host === "bun" ? [root, "read"] : [bunEntry, root, "read"],
      `${host}-cross-read.log`,
    );
    reports.push(report);
  }
  if (reports[0] !== reports[1]) throw new Error("Bun/scriptc SQLite proof outputs differ");
  writeFileSync(join(scratch, "result.txt"), reports[0]);
  console.log(reports[0].trim());
}
console.log(executable);
