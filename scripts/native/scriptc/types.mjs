// Type-checks a scriptc entry with plain `tsc` against what scriptc itself
// checks against: lib.es2025 and the pinned toolchain's own Node and global
// declarations (`packages/compiler/ambient/`), with no DOM and no webworker
// lib. It reports every error location scriptc's preflight reports, in
// seconds instead of minutes (desktop-session.ts, 2026-11-05: 3.3 s and 650
// locations, covering all 519 of scriptc coverage's, which took 177 s).
//
//   bun scripts/native/scriptc/types.mjs [entry …]
//
// It is the fast loop, not the ratchet: tsc knows nothing of scriptc's
// lowering (SC1090, SC2020, …), so coverage.mjs stays the count of record.
// The extra locations are mostly knock-ons of a missing global (a value that
// becomes `unknown` because the global that made it is gone).
import { spawnSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ENTRY } from "./coverage.mjs";
import { ensureScriptc } from "./toolchain.mjs";

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The declaration files scriptc type-checks a program against. */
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

/** A tsconfig checking `entries` the way scriptc's preflight does. */
export function scriptcTsconfig(entries, ambient) {
  return {
    compilerOptions: {
      lib: ["es2025"],
      types: [],
      module: "es2022",
      moduleResolution: "bundler",
      target: "es2022",
      strict: true,
      noEmit: true,
      allowJs: true,
      checkJs: false,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
    },
    files: [...entries, ...ambient],
  };
}

/** Error lines of tsc's output, grouped by code and normalized message. */
export function summarizeTsc(output) {
  const byMessage = new Map();
  let total = 0;
  for (const line of output.split("\n")) {
    const match = /\): error (TS\d+): (.*)$/.exec(line);
    if (!match) continue;
    total++;
    const message = `${match[1]} ${match[2].replace(/'[^']*'/g, (quoted) =>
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
  const config = join(tmpdir(), `yore-scriptc-tsconfig-${process.pid}.json`);
  writeFileSync(config, JSON.stringify(scriptcTsconfig(entries, ambientFiles(dirname(cli)))));
  const started = performance.now();
  const result = spawnSync("bun", ["--bun", "tsc", "-p", config], {
    cwd: REPOSITORY,
    encoding: "utf8",
  });
  const output = `${result.stdout}${result.stderr}`;
  process.stdout.write(output);
  const { total, byMessage } = summarizeTsc(output);
  console.log(`\n${total} errors in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  for (const [message, count] of byMessage.slice(0, 25))
    console.log(`${String(count).padStart(5)} ${message}`);
  process.exit(total ? 1 : 0);
}
