// Type-checks a scriptc entry with plain `tsc` against what scriptc itself
// checks against: lib.es2025 and the pinned toolchain's own Node and global
// declarations (`packages/compiler/ambient/`), with no DOM and no webworker
// lib. It reports TypeScript errors in
// seconds instead of minutes. Counts change with the desktop import graph;
// this is a diagnostic aid, not a substitute for scriptc coverage.
//
//   bun scripts/native/scriptc/types.mjs [entry …]
//
// It is the fast loop, not the ratchet: tsc knows nothing of scriptc's
// lowering (SC1090, SC2020, …), so coverage.mjs stays the count of record.
// The extra locations are mostly knock-ons of a missing global (a value that
// becomes `unknown` because the global that made it is gone).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ENTRY } from "./coverage.mjs";
import { ensureScriptc } from "./toolchain.mjs";

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The declaration files scriptc type-checks a program against. */
/** @param {string} cacheDir */
export function ambientFiles(cacheDir) {
  const ambient = join(cacheDir, "scriptc", "packages", "compiler", "ambient");
  const fallback = join(ambient, "node-fallback");
  return [
    join(ambient, "scriptc.d.ts"),
    join(ambient, "scriptc-node-fallback.d.ts"),
    join(ambient, "scriptc-overrides.d.ts"),
    ...readdirSync(fallback)
      .filter((name) => name.endsWith(".d.ts"))
      .sort()
      .map((name) => join(fallback, name)),
  ];
}

/** The nearest project config, as selected by scriptc for its entry point. */
/** @param {string} entry */
export function projectConfig(entry) {
  let directory = dirname(entry);
  for (;;) {
    const path = join(directory, "tsconfig.json");
    if (existsSync(path)) return path;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

/** A tsconfig checking `entries` against scriptc's declarations. Project
 * strictness flags are inherited, while DOM and ambient @types are excluded.
 * Like one scriptc invocation, the first entry selects the project config. */
/** @param {string[]} entries @param {string[]} ambient */
export function scriptcTsconfig(entries, ambient) {
  return {
    extends: projectConfig(entries[0]),
    include: [],
    exclude: [],
    compilerOptions: {
      lib: ["es2025", "esnext.disposable", "esnext.array", "esnext.error"],
      types: [],
      module: "esnext",
      moduleDetection: "force",
      moduleResolution: "bundler",
      target: "esnext",
      resolveJsonModule: true,
      strictNullChecks: true,
      noEmit: true,
      allowJs: true,
      // scriptc filters many JavaScript-only diagnostics itself; this loop
      // checks TypeScript, leaving JS/lowering diagnostics to coverage.
      checkJs: false,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
    },
    files: [...entries, ...ambient],
  };
}

/** Error lines of tsc's output, grouped by code and normalized message. */
/** @param {string} output */
export function summarizeTsc(output) {
  /** @type {Map<string,number>} */
  const byMessage = new Map();
  let total = 0;
  for (const line of output.split("\n")) {
    const match = /\): error (TS\d+): (.*)$/.exec(line);
    if (!match) continue;
    total++;
    const message = `${String(match[1])} ${match[2].replace(/'[^']*'/g, (quoted) =>
      match[2].startsWith("Cannot find name") ? quoted : "'…'",
    )}`;
    byMessage.set(message, (byMessage.get(message) ?? 0) + 1);
  }
  return { total, byMessage: [...byMessage].sort((a, b) => b[1] - a[1]) };
}

if (import.meta.main) {
  const entries = (process.argv.slice(2).length ? process.argv.slice(2) : [DEFAULT_ENTRY]).map(
    (entry) => resolve(REPOSITORY, entry),
  );
  const { cli } = await ensureScriptc();
  const temporary = mkdtempSync(join(tmpdir(), "yore-scriptc-types-"));
  const config = join(temporary, "tsconfig.json");
  writeFileSync(config, JSON.stringify(scriptcTsconfig(entries, ambientFiles(dirname(cli)))));
  const started = performance.now();
  /** @type {{stdout:string|null,stderr:string|null,status:number|null,error?:Error}} */
  const result = spawnSync("bun", ["--bun", "tsc", "-p", config], {
    cwd: REPOSITORY,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  rmSync(temporary, { recursive: true });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error) console.error(result.error.message);
  process.stdout.write(output);
  const { total, byMessage } = summarizeTsc(output);
  console.log(
    `\n${String(total)} errors in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
  for (const [message, count] of byMessage.slice(0, 25))
    console.log(`${String(count).padStart(5)} ${message}`);
  process.exit(result.error ? 1 : (result.status ?? 1));
}
