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
//   node scripts/e2e/run-parallel.mjs [--jobs N] [--retries N] [--job-timeout SEC] "label=cmd" ...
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
//
// Memory is budgeted as well as cores. Each job's measured peak is looked up
// by label in ./memory-estimates.mjs (DEFAULT_JOB_MB when absent; a label
// written `qemu-vnet@2200` overrides it), and a job starts only while the running jobs' estimates fit in the cgroup's
// memory.max less BASE_MB for everything that is not a job (the dev server,
// this runner, page cache). A job bigger than the budget still runs, alone. The
// e2e runners are containers capped at 4500 MiB; four scenarios at once
// needed ~6 GB and the kernel OOM-killed the step (#1098). On Linux each job's
// peak anonymous RSS (its whole process tree, browser included) is sampled and
// printed, with a warning when it outgrows its estimate, so the estimates stay
// true and the next OOM is readable from the log.
//
// Every job is bounded (--job-timeout / E2E_JOB_TIMEOUT, default 300s — the
// slowest job measured under load took ~170s). The scripts await page work with
// no timeout of their own, so a wedged guest used to hold its slot forever: the
// runner never reached the retry or the summary, the workflow's 15-minute limit
// cancelled the job, and the hung script's buffered output was never printed.
// A job past the bound is killed with its whole process group (the script AND
// its chromium) and reported as a failure with whatever it printed so far.

import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { cpus } from "node:os";
import { MEMORY_ESTIMATES_MB } from "./memory-estimates.mjs";

/** @typedef {{label:string,mb:number,cmd:string}} JobSpec */
/** @typedef {JobSpec&{ok:boolean,code:number|null,ms:number,out:string,peakKb:number,flaky?:boolean}} JobResult */
const BASE_MB = 512;
const DEFAULT_JOB_MB = 1000;

const args = process.argv.slice(2);
let jobs = Number(process.env.E2E_JOBS || Math.max(2, Math.floor(cpus().length / 2)));
let retries = 1;
let jobTimeoutSec = Number(process.env.E2E_JOB_TIMEOUT || 300);
/** @type {JobSpec[]} */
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
  if (args[i] === "--job-timeout") {
    jobTimeoutSec = Number(args[++i]);
    continue;
  }
  const eq = args[i].indexOf("=");
  if (eq < 0) {
    console.error(`bad spec (want "label=command"): ${String(args[i])}`);
    process.exit(2);
  }
  const match = args[i].slice(0, eq).match(/^(.*?)(?:@(\d+))?$/);
  const label = match?.at(1);
  if (label === undefined) throw new Error("Invalid parallel job label");
  const mb = match?.at(2);
  const estimate = mb ? Number(mb) : (MEMORY_ESTIMATES_MB[label] ?? DEFAULT_JOB_MB);
  specs.push({ label, mb: estimate, cmd: args[i].slice(eq + 1) });
}
if (!specs.length) {
  console.error("no jobs given");
  process.exit(2);
}
if (!Number.isFinite(jobs) || jobs < 1) jobs = 1;
if (!Number.isFinite(jobTimeoutSec) || jobTimeoutSec <= 0) jobTimeoutSec = 300;

/** @param {number} ms */
const fmt = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** The cgroup's memory limit in MB (v2, then v1), or null when unlimited. */
function memoryLimitMb() {
  for (const file of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const bytes = Number(readFileSync(file, "utf8").trim());
      // "max" (v2) is NaN; v1 reports "unlimited" as a near-2^63 number.
      if (Number.isFinite(bytes) && bytes < 2 ** 50) return Math.floor(bytes / 2 ** 20);
      return null;
    } catch {}
  }
  return null;
}
const limitMb = memoryLimitMb();
const budgetMb = limitMb == null ? Infinity : limitMb - BASE_MB;

/** Anonymous RSS in KB of each live job's process tree (Linux only). */
/** @type {Map<number,{peakKb:number}>} */
const live = new Map(); // child pid -> job record with peakKb
function sampleMemory() {
  /** @type {Map<number,{ppid:number,anon:number}>} */
  const procs = new Map();
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const ppid = Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]);
      const anon = Number(/^RssAnon:\s+(\d+)/m.exec(status)?.[1] ?? 0);
      procs.set(Number(pid), { ppid, anon });
    } catch {}
  }
  /** @type {Map<number,number>} */
  const totals = new Map();
  for (const [pid, p] of procs) {
    // Walk up to the job's own child, if this process belongs to one.
    for (let q = pid, hops = 0; q > 1 && hops < 64; q = procs.get(q)?.ppid ?? 0, hops++) {
      if (live.has(q)) {
        totals.set(q, (totals.get(q) ?? 0) + p.anon);
        break;
      }
    }
  }
  for (const [pid, kb] of totals) {
    const job = live.get(pid);
    if (job) job.peakKb = Math.max(job.peakKb, kb);
  }
}
const canSample = (() => {
  try {
    readFileSync("/proc/self/status");
    return true;
  } catch {
    return false;
  }
})();
const sampler = canSample ? setInterval(sampleMemory, 500) : null;
/** @param {{peakKb:number}} r */
const peak = (r) => (r.peakKb ? `${String(Math.round(r.peakKb / 1024))} MB` : "—");

/** @param {JobSpec} spec @returns {Promise<JobResult>} */
function runOne(spec) {
  return new Promise((resolve) => {
    const started = Date.now();
    console.log(`::group::▶ ${spec.label}`);
    console.log(`$ ${spec.cmd}`);
    console.log("::endgroup::");
    // detached: the job leads its own process group, so a timeout can kill
    // the chromium it launched along with it.
    const child = spawn("bash", ["-lc", spec.cmd], {
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const job = { peakKb: 0 };
    const pid = child.pid;
    if (pid !== undefined) live.set(pid, job);
    let out = "";
    let timedOut = false;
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
    const timer = setTimeout(() => {
      timedOut = true;
      out += `\n[run-parallel] ${spec.label} still running after ${String(jobTimeoutSec)}s — killed\n`;
      try {
        if (pid !== undefined) process.kill(-pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, jobTimeoutSec * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (pid !== undefined) live.delete(pid);
      const ms = Date.now() - started;
      const ok = code === 0 && !timedOut;
      const mark = timedOut ? "⏱️" : ok ? "✅" : "❌";
      console.log(`::group::${mark} ${spec.label} (${fmt(ms)}, peak ${peak(job)})`);
      process.stdout.write(out.endsWith("\n") || !out ? out : out + "\n");
      console.log("::endgroup::");
      resolve({ ...spec, ok, code, ms, out, peakKb: job.peakKb });
    });
  });
}

console.log(
  limitMb == null
    ? `run-parallel: ${String(jobs)} at a time; no memory limit`
    : `run-parallel: ${String(jobs)} at a time within ${String(budgetMb)} MB (memory.max ${String(limitMb)} MB less ${String(BASE_MB)} MB base)`,
);
const queue = specs.slice();
/** @type {JobResult[]} */
const results = [];
const started = Date.now();
// Start queued jobs, in order, while a slot is free and their memory fits;
// one that does not fit is passed over for a smaller one behind it.
await new Promise((done) => {
  let running = 0;
  let reservedMb = 0;
  const pump = () => {
    if (!queue.length && !running) {
      done();
      return;
    }
    for (let i = 0; i < queue.length && running < jobs; ) {
      const spec = queue.at(i);
      if (!spec) throw new Error("Parallel job queue lost its current item");
      if (running && reservedMb + spec.mb > budgetMb) {
        i++;
        continue;
      }
      queue.splice(i, 1);
      running++;
      reservedMb += spec.mb;
      void runOne(spec).then((r) => {
        results.push(r);
        running--;
        reservedMb -= spec.mb;
        pump();
      });
    }
  };
  pump();
});

// Retry each failure alone — see the header note on contention vs real breakage.
for (let attempt = 1; attempt <= retries; attempt++) {
  const losers = results.filter((r) => !r.ok);
  if (!losers.length) break;
  console.log(
    `\n=== retrying ${String(losers.length)} failed job(s) serially (attempt ${String(attempt + 1)}/${String(retries + 1)}) ===`,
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

if (sampler) clearInterval(sampler);
const total = Date.now() - started;
const failed = results.filter((r) => !r.ok);
const flaky = results.filter((r) => r.flaky);
console.log(`\n=== e2e parallel summary (${String(jobs)} at a time, ${fmt(total)} wall) ===`);
for (const spec of specs) {
  const r = results.find((x) => x.label === spec.label);
  if (!r) throw new Error(`Missing parallel result for ${spec.label}`);
  const state = r.flaky ? "FLAKY" : r.ok ? "pass" : "FAIL";
  console.log(
    `  ${state.padEnd(5)} ${spec.label.padEnd(24)} ${fmt(r.ms).padStart(7)}  peak ${peak(r).padStart(7)} (est. ${String(spec.mb)} MB)`,
  );
}
const over = results.filter((r) => r.peakKb / 1024 > r.mb);
if (over.length) {
  console.log(
    `\nOver their memory estimate (raise them in scripts/e2e/memory-estimates.mjs): ${over.map((r) => `${r.label} ${peak(r)} > ${String(r.mb)} MB`).join(", ")}.`,
  );
}
if (flaky.length) {
  console.log(
    `\n${String(flaky.length)} job(s) failed in parallel but passed alone: ${flaky.map((r) => r.label).join(", ")}.`,
  );
  console.log("Lower --jobs (or give the runner more cores) if this keeps happening.");
}
if (failed.length) {
  for (const r of failed) {
    console.log(`\n=== output of failing job: ${r.label} (exit ${String(r.code)}) ===`);
    process.stdout.write(r.out.endsWith("\n") || !r.out ? r.out : r.out + "\n");
  }
  console.log(`\n${String(failed.length)} of ${String(results.length)} e2e job(s) failed.`);
  process.exit(1);
}
console.log(`All ${String(results.length)} e2e jobs passed.`);
