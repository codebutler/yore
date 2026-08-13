#!/usr/bin/env node
// Run several e2e scripts concurrently against ONE dev server.
//
// The guest-services CI job used to run its ~11 emulator e2e scripts as ~11
// serial workflow steps: 4m11s of wall clock on an 8-vCPU runner where each
// script drives a single browser (~1 core). The scripts are independent — they
// share nothing but the (threaded) dev server, each takes the port as an
// argument, and each writes uniquely-named screenshots — so they parallelize
// with no coordination.
//
// Usage:
//   node scripts/e2e/run-parallel.mjs [--jobs N] [--retries N] "label=cmd" ...
//
// Concurrency defaults to E2E_JOBS, else one job per two cores (min 2). Two per
// four cores is the measured safe ratio: at one job per core the guests boot ~3x
// slower and the scripts' fixed 30s waits start expiring — a booting emulator is
// CPU-bound, so oversubscribing turns into timeouts, not just slower runs.
//
// Output is buffered per job and flushed in one block when that job finishes, so
// interleaved emulator logs stay readable; a failing job's output is repeated in
// the final summary. Every job runs to completion before the exit code is
// decided — one flaky emulator shouldn't hide a second, real failure.
//
// A failed job is retried once, ALONE (nothing else running), which is the
// no-contention configuration these scripts were written for. A retry that
// passes is reported as FLAKY and does not fail the run; a retry that fails
// again is a real failure. Retries are serial and bounded, so the worst case is
// one extra pass over the failures.

import { spawn } from "node:child_process";
import { cpus } from "node:os";

const args = process.argv.slice(2);
let jobs = Number(process.env.E2E_JOBS || Math.max(2, Math.floor(cpus().length / 2)));
let retries = 1;
const specs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--jobs") {
    jobs = Number(args[++i]);
    continue;
  }
  if (args[i] === "--retries") {
    retries = Number(args[++i]);
    continue;
  }
  const eq = args[i].indexOf("=");
  if (eq < 0) {
    console.error(`bad spec (want "label=command"): ${args[i]}`);
    process.exit(2);
  }
  specs.push({ label: args[i].slice(0, eq), cmd: args[i].slice(eq + 1) });
}
if (!specs.length) {
  console.error("no jobs given");
  process.exit(2);
}
if (!Number.isFinite(jobs) || jobs < 1) jobs = 1;

const fmt = (ms) => `${(ms / 1000).toFixed(1)}s`;

function runOne(spec) {
  return new Promise((resolve) => {
    const started = Date.now();
    console.log(`::group::▶ ${spec.label}`);
    console.log(`$ ${spec.cmd}`);
    console.log("::endgroup::");
    const child = spawn("bash", ["-lc", spec.cmd], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      const ms = Date.now() - started;
      const ok = code === 0;
      console.log(`::group::${ok ? "✅" : "❌"} ${spec.label} (${fmt(ms)})`);
      process.stdout.write(out.endsWith("\n") || !out ? out : out + "\n");
      console.log("::endgroup::");
      resolve({ ...spec, ok, code, ms, out });
    });
  });
}

const queue = specs.slice();
const results = [];
const started = Date.now();
await Promise.all(
  Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let spec = queue.shift(); spec; spec = queue.shift()) {
      results.push(await runOne(spec));
    }
  }),
);

// Retry each failure alone — see the header note on contention vs real breakage.
for (let attempt = 1; attempt <= retries; attempt++) {
  const losers = results.filter((r) => !r.ok);
  if (!losers.length) break;
  console.log(
    `\n=== retrying ${losers.length} failed job(s) serially (attempt ${attempt + 1}/${retries + 1}) ===`,
  );
  // Let the parallel phase's browsers actually exit first. A script that dies
  // on an assertion never reaches browser.close(), so its chromium lingers for
  // a moment — retrying into that is not the quiet machine the retry is for.
  await new Promise((r) => setTimeout(r, 5000));
  for (const loser of losers) {
    const again = await runOne(loser);
    if (again.ok) {
      Object.assign(loser, again, { flaky: true });
      console.log(`⚠️  ${loser.label} passed on retry — FLAKY under parallel load, not a failure`);
    } else {
      loser.ms = again.ms;
      loser.out = again.out;
      loser.code = again.code;
    }
  }
}

const total = Date.now() - started;
const failed = results.filter((r) => !r.ok);
const flaky = results.filter((r) => r.flaky);
console.log(`\n=== e2e parallel summary (${jobs} at a time, ${fmt(total)} wall) ===`);
for (const spec of specs) {
  const r = results.find((x) => x.label === spec.label);
  const state = r.flaky ? "FLAKY" : r.ok ? "pass" : "FAIL";
  console.log(`  ${state.padEnd(5)} ${spec.label.padEnd(24)} ${fmt(r.ms)}`);
}
if (flaky.length) {
  console.log(
    `\n${flaky.length} job(s) failed in parallel but passed alone: ${flaky.map((r) => r.label).join(", ")}.`,
  );
  console.log("Lower --jobs (or give the runner more cores) if this keeps happening.");
}
if (failed.length) {
  for (const r of failed) {
    console.log(`\n=== output of failing job: ${r.label} (exit ${r.code}) ===`);
    process.stdout.write(r.out.endsWith("\n") || !r.out ? r.out : r.out + "\n");
  }
  console.log(`\n${failed.length} of ${results.length} e2e job(s) failed.`);
  process.exit(1);
}
console.log(`All ${results.length} e2e jobs passed.`);
