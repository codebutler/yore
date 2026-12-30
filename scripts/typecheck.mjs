#!/usr/bin/env bun
// Parallel runner for `bun run typecheck`.
//
// The typecheck gate is independent `tsc` projects plus a set of
// source-policy gates. The program no-DOM project includes every app and Wren
// runtime source, so their native-canvas scan needs no second `tsc` run. Running the
// tscs serially was ~27s locally / ~33s on CI's sm runners; overlapping them
// (bounded by CPU count so a 2-vCPU xs runner doesn't thrash) cuts that to
// ~16s on 4 cores. The textual gates run first, serially: they are quick, and
// one that fails should not wait for the compilers. Each part's time is printed.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { shouldRetryHeavyResult } from "./typecheck-retry.mjs";

/** @param {string} cmd @param {string[]} args @returns {Promise<{code:number,signal:NodeJS.Signals | null,out:string,seconds:number,cmd:string,args:string[]}>} */
function run(cmd, args) {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on(
      "data",
      /** @param {Buffer} d */ (d) => {
        out += d.toString();
      },
    );
    child.stderr.on(
      "data",
      /** @param {Buffer} d */ (d) => {
        out += d.toString();
      },
    );
    child.on("close", (code, signal) => {
      const seconds = (performance.now() - started) / 1000;
      resolve({ code: code ?? 1, signal, out, seconds, cmd, args });
    });
  });
}

/** Run at most `limit` promises from `factories` at a time. */
/** @param {(()=>ReturnType<typeof run>)[]} factories @param {number} limit */
async function pool(factories, limit) {
  /** @type {Awaited<ReturnType<typeof run>>[]} */
  const results = [];
  let i = 0;
  async function worker() {
    while (i < factories.length) {
      const idx = i++;
      results[idx] = await factories[idx]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, factories.length) }, () => worker()));
  return results;
}

const heavy = [
  // Force Bun to run TypeScript 7's ESM launcher; the system Node may be too old.
  () => run("bun", ["--bun", "tsc", "-p", "jsconfig.json"]),
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.json"]),
  () => run("bun", ["scripts/check-programs-nodom.mjs"]),
  () => run("bun", ["scripts/check-gui-nodom.mjs"]),
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.std.nodom.json"]),
  // Unfiltered transitive graph for the first non-browser application host.
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.calc.nodom.json"]),
  // Strict indexed reads across the system SDK, including vnet, and its imports.
  // tsconfig.vnet.json remains available for focused local checks; the system
  // project already includes that entire source set with the same options.
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.system.json"]),
  // Strict indexed reads across the terminal model and its imports.
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.terminal.json"]),
  // Strict indexed reads across the native audio pipeline and its imports.
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.audio.json"]),
  // The Atlas TIGER disc build (scripts/atlas/tiger) and the shared formats it imports.
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.atlas-tiger.json"]),
  // The documentation and blog site (scripts/site): its build and its page script.
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.site.json"]),
  // The macOS app platform root: product code under shell/ that needs node types.
  () => run("bun", ["--bun", "tsc", "-p", "scripts/native/scriptc/standalone/tsconfig.json"]),
];

/** @type {[string,string[]][]} */
const light = [
  ["bun", ["scripts/native/scriptc/glyphs-graph.mjs"]],
  ["bun", ["scripts/check-app-nodom.mjs"]],
  ["bun", ["scripts/check-dom-css-boundary.mjs"]],
  ["bun", ["scripts/check-calculator-imports.mjs"]],
  ["bun", ["scripts/build-theme-colors.mjs", "--check"]],
  ["bun", ["scripts/build-wren-bindings.mjs", "--check"]],
  ["bun", ["scripts/build-app-clients.mjs", "--check"]],
  ["bun", ["scripts/check-cross-app-load.mjs"]],
  ["bun", ["scripts/check-toyshell-dom.mjs"]],
  ["bun", ["scripts/check-gui-dom.mjs"]],
  ["bun", ["scripts/check-toolkit-purity.mjs"]],
  // JSX only in a .tsx that imports the React bindings (sdk/gui/react.ts).
  ["bun", ["scripts/check-jsx-scope.mjs"]],
  ["bun", ["scripts/check-public-toolkit-api.mjs"]],
  ["bun", ["scripts/check-retained-boundary.mjs"]],
  ["bun", ["scripts/check-retained-widget-layout.mjs"]],
  ["bun", ["scripts/check-classic-path.mjs"]],
  ["bun", ["scripts/check-widget-docs.mjs"]],
  ["bun", ["scripts/check-icon-contract.mjs"]],
  ["bun", ["scripts/check-no-native-color-input.mjs"]],
  ["bun", ["scripts/check-titlebar-menus.mjs"]],
  ["bun", ["scripts/check-home-paths.mjs"]],
  // The Wren/Wrench runtime names no widget or tray kind (.claude/rules/wren.md).
  ["bun", ["scripts/check-wren-runtime-widget-names.mjs"]],
  ["bun", ["scripts/check-ts-import-extensions.mjs"]],
  ["bun", ["scripts/check-no-inline-type-imports.mjs"]],
  ["bun", ["scripts/check-window-policy-dom.mjs"]],
  ["bun", ["scripts/check-platform-imports.mjs"]],
  ["bun", ["scripts/check-audio-core.mjs"]],
  ["bun", ["scripts/check-gui-realization-imports.mjs"]],
  ["bun", ["scripts/check-app-platform-dom.mjs"]],
  ["bun", ["scripts/check-app-structural-dom.mjs"]],
  ["bun", ["scripts/check-app-indexeddb.mjs"]],
  ["bun", ["scripts/check-app-canvas-facade.mjs"]],
  ["bun", ["scripts/check-canvas-capability-declarations.mjs"]],
  ["bun", ["scripts/check-deprecated-widget-el.mjs"]],
  ["bun", ["scripts/check-sharedjs-dom.mjs"]],
  ["bun", ["scripts/check-vnet-route-names.mjs"]],
  ["bun", ["scripts/check-workflow-paths.mjs"]],
  // The TypeScript tree reorganization (docs/superpowers/plans/2026-09-24-ts-tree-reorg.md).
  ["bun", ["scripts/check-public-imports.mjs"]],
  ["bun", ["scripts/check-layer-direction.mjs"]],
  // Renderer-boundary rule 4 (.claude/rules/platform-layering.md): shared
  // services and shell chrome stay off the DOM renderer.
  ["bun", ["scripts/check-renderer-dom-imports.mjs"]],
  // Every host seam has an entry in the platform roots' registry
  // (shell/platforms/seams.ts).
  ["bun", ["scripts/check-platform-seams.mjs"]],
  ["bun", ["scripts/migrate-tree.mjs", "--check"]],
];

const lightStarted = performance.now();
for (const [cmd, args] of light) {
  const r = await run(cmd, args);
  if (r.out) process.stdout.write(r.out);
  if (r.seconds >= 2) console.log(`${r.seconds.toFixed(1).padStart(6)} s  ${args.join(" ")}`);
  if (r.code !== 0) {
    console.error(`✗ ${cmd} ${args.join(" ")} exited ${String(r.code)}`);
    process.exit(r.code);
  }
}
console.log(
  `Policy gates passed in ${((performance.now() - lightStarted) / 1000).toFixed(1)} s; compiling.`,
);

// availableParallelism() honours container CPU quotas and affinity; cpus()
// lists every CPU on the host, which ran 8 tsc processes inside a 1.5-CPU CI
// runner. Also bounded by memory: each tsc over this tree can exceed 2.2 GiB,
// and on 2026-10-01 four of them at once on a ~4.5 GB CI runner got the big one
// SIGKILLed by the kernel's OOM killer (printed only as "exited 1"); once
// the whole job died with exit 137 because orphaned tscs held the cgroup full.
// The stricter November graph outgrew the former 1.8 GiB estimate: two
// compilers exhausted the 4.5 GB runner and killed the step shell before
// its serial retry could run. Reserve 2.5 GiB per compiler.
// Override with TYPECHECK_CONCURRENCY.
const TSC_PEAK_BYTES = 2.5 * 1024 ** 3;
const HEADROOM_BYTES = 0.7 * 1024 ** 3;

/**
 * The memory this process may actually use. Inside a container, `totalmem()`
 * reports the whole VM (13 GB on the lima runner) while the job's cgroup is
 * capped at 4.5 GB (RUNNER_MEMORY), so read the cgroup limit when there is one.
 */
function memoryBudget() {
  for (const path of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const raw = readFileSync(path, "utf8").trim();
      const limit = Number(raw);
      if (raw !== "max" && Number.isFinite(limit) && limit > 0 && limit < totalmem()) return limit;
    } catch {
      // Not on Linux, or no cgroup limit at this path.
    }
  }
  return totalmem();
}

const byMemory = Math.max(1, Math.floor((memoryBudget() - HEADROOM_BYTES) / TSC_PEAK_BYTES));
const concurrency =
  Number(process.env.TYPECHECK_CONCURRENCY) ||
  Math.max(1, Math.min(availableParallelism(), 4, byMemory));
const heavyResults = await pool(heavy, concurrency);

// A signal-killed heavy gate, including one whose nested compiler was killed,
// says nothing about the code: rerun it alone, once, before deciding the gate failed.
for (let i = 0; i < heavyResults.length; i++) {
  const r = heavyResults[i];
  if (shouldRetryHeavyResult(r)) {
    console.error(
      `! ${r.cmd} ${r.args.join(" ")} ${r.signal ? `was killed by ${r.signal}` : "had a signal-killed compiler"} (likely out of memory); rerunning alone`,
    );
    heavyResults[i] = await heavy[i]();
  }
}

let failed = false;
for (const r of heavyResults) {
  if (r.out) process.stdout.write(r.out);
  console.log(`${r.seconds.toFixed(1).padStart(6)} s  ${r.args.at(-1) ?? r.cmd}`);
  if (r.code !== 0) {
    failed = true;
    const how = r.signal
      ? `was killed by ${r.signal} (likely out of memory)`
      : `exited ${String(r.code)}`;
    console.error(`✗ ${r.cmd} ${r.args.join(" ")} ${how}`);
  }
}
if (failed) process.exit(1);
