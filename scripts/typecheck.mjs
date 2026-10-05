#!/usr/bin/env bun
// Parallel runner for `bun run typecheck`.
//
// The typecheck gate is four independent `tsc` projects (jsconfig, tsconfig,
// app nodom, GUI nodom) plus a handful of cheap textual gates. Running the
// tscs serially was ~27s locally / ~33s on CI's sm runners; overlapping them
// (bounded by CPU count so a 2-vCPU xs runner doesn't thrash) cuts that to
// ~16s on 4 cores. The textual gates stay serial afterwards — they are
// sub-second and several share walk-the-tree work that isn't worth forking.

import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";

/** @param {string} cmd @param {string[]} args */
function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("close", (code) => resolve({ code: code ?? 1, out, cmd, args }));
  });
}

/** Run at most `limit` promises from `factories` at a time. */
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
  // check-app-nodom.mjs shells out to `tsc -p tsconfig.nodom.json`.
  () => run("bun", ["scripts/check-app-nodom.mjs"]),
  () => run("bun", ["scripts/check-programs-nodom.mjs"]),
  () => run("bun", ["scripts/check-gui-nodom.mjs"]),
  // Unfiltered transitive graph for the first non-browser application host.
  () => run("bun", ["--bun", "tsc", "-p", "tsconfig.calc.nodom.json"]),
];

const light = [
  ["bun", ["scripts/check-dom-css-boundary.mjs"]],
  ["bun", ["scripts/check-calculator-imports.mjs"]],
  ["bun", ["scripts/build-theme-colors.mjs", "--check"]],
  ["bun", ["scripts/build-wren-bindings.mjs", "--check"]],
  ["bun", ["scripts/check-toyshell-dom.mjs"]],
  ["bun", ["scripts/check-gui-dom.mjs"]],
  ["bun", ["scripts/check-toolkit-purity.mjs"]],
  ["bun", ["scripts/check-public-toolkit-api.mjs"]],
  ["bun", ["scripts/check-retained-boundary.mjs"]],
  ["bun", ["scripts/check-retained-widget-layout.mjs"]],
  ["bun", ["scripts/check-classic-path.mjs"]],
  ["bun", ["scripts/check-widget-docs.mjs"]],
  ["bun", ["scripts/check-icon-contract.mjs"]],
  ["bun", ["scripts/check-no-native-color-input.mjs"]],
  ["bun", ["scripts/check-ts-import-extensions.mjs"]],
  ["bun", ["scripts/check-no-inline-type-imports.mjs"]],
  ["bun", ["scripts/check-window-policy-dom.mjs"]],
  ["bun", ["scripts/check-platform-imports.mjs"]],
  ["bun", ["scripts/check-audio-core.mjs"]],
  ["bun", ["scripts/check-gui-realization-imports.mjs"]],
  ["bun", ["scripts/check-app-platform-dom.mjs"]],
  ["bun", ["scripts/check-app-structural-dom.mjs"]],
  ["bun", ["scripts/check-app-canvas-facade.mjs"]],
  ["bun", ["scripts/check-canvas-capability-declarations.mjs"]],
  ["bun", ["scripts/check-deprecated-widget-el.mjs"]],
  ["bun", ["scripts/check-sharedjs-dom.mjs"]],
  ["bun", ["scripts/check-vnet-route-names.mjs"]],
  ["bun", ["scripts/check-workflow-paths.mjs"]],
  // The TypeScript tree reorganization (docs/superpowers/plans/2026-09-24-ts-tree-reorg.md).
  ["bun", ["scripts/check-public-imports.mjs"]],
  ["bun", ["scripts/check-layer-direction.mjs"]],
  ["bun", ["scripts/migrate-tree.mjs", "--check"]],
];

// availableParallelism() honours container CPU quotas and affinity; cpus()
// lists every CPU on the host, which ran 8 tsc processes inside a 1.5-CPU CI
// runner. Capped at 4 because each tsc is memory-hungry and CI runners have a
// 4.5 GB limit.
const concurrency = Math.max(1, Math.min(availableParallelism(), 4));
const heavyResults = await pool(heavy, concurrency);

let failed = false;
for (const r of heavyResults) {
  if (r.out) process.stdout.write(r.out);
  if (r.code !== 0) {
    failed = true;
    console.error(`✗ ${r.cmd} ${r.args.join(" ")} exited ${r.code}`);
  }
}
if (failed) process.exit(1);

for (const [cmd, args] of light) {
  const r = await run(cmd, args);
  if (r.out) process.stdout.write(r.out);
  if (r.code !== 0) {
    console.error(`✗ ${cmd} ${args.join(" ")} exited ${r.code}`);
    process.exit(r.code);
  }
}
