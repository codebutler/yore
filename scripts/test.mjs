#!/usr/bin/env bun
// `bun run test`: `bun test --parallel` over the given paths, then a second
// look at failures that say nothing about the code under test.
//
// A crashed --parallel worker takes every file queued behind it down with it:
// Bun marks them "aborted" and the run fails with hundreds of tests that never
// ran (the Bun 1.4.2 FinalizationRegistry SIGSEGV did this to CI; see
// scripts/test-preload.js). This wrapper names the file the worker died in,
// with Bun's crash-report link, then runs the crashed and aborted files again
// in one fresh isolated worker, so a real failure among them still fails the
// run and a crash cannot hide one.
//
// A test that fails ONLY by running past its timeout is run again too. CI's
// `check (checks, xs)` job runs on the self-hosted lima runners that share a
// Mac with every local agent, and under that load tests time out that take a
// fraction of their budget on an idle machine (#1180, #1182: the formatter
// 40 s, Step Into, Minesweeper 12 s, the generator fixtures 5–7 s). Their
// files are run again once with one isolated worker, and the run passes only
// if they pass then. Every retry is printed and annotated, so the flakiness
// stays visible. Any other failure — an assertion, an error outside a test, a
// failure this script cannot attribute — fails the run at once, unretried.
//
// A Bun worker can also spin after a synchronous child exits, never reaching
// its per-test timeout. Stop the process group after three minutes with no
// output, then retry the same shard once with one isolated worker. Explicit
// --serial runs retain their original shared-process semantics.
//
// Every `bun test` in the workflows goes through here, so these checks apply
// everywhere: `bun run test` (the unit tests, --parallel=2) and
// `bun run test:renderer` (scripts/renderer/, whose canvas hosts have always
// run in one process: `--serial` keeps that, and without workers there is no
// worker to crash, so only the timeout retry applies).
//
// Usage: bun scripts/test.mjs [--serial] [bun test flags and paths…]

import { appendFileSync, existsSync } from "node:fs";
import { runWithIdleWatchdog } from "./test-idle-watchdog.mjs";
import {
  classifyFailures,
  filesOf,
  filesToRerun,
  parseTestFailures,
  parseWorkerCrashes,
} from "./test-crash-report.mjs";

// Match the 2-vCPU CI runner. Four CPU-bound test processes contend with each
// other and with emulator jobs on the same host, causing timeout retries.
const PARALLEL = "--parallel=2";
// Bun does not read a default timeout from bunfig.toml. Apply the same budget
// on the first pass and any retry; per-test timeout arguments still win.
const DEFAULT_TIMEOUT = "--timeout=15000";
// A Bun worker can spin in userspace after a synchronous child exits. Per-test
// timeouts cannot interrupt it, so stop a shard that produces no output.
const IDLE_TIMEOUT_MS = Number(process.env.BUN_TEST_IDLE_TIMEOUT_MS ?? 180_000);

/** Runs `bun test` with output streamed through and returns it with the exit code. */
/** @param {string[]} args */
async function bunTest(args) {
  return runWithIdleWatchdog("bun", ["test", ...args], {
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    // The suite shares CPUs across test workers locally as well as in CI.
    // Tests with wall-clock budgets already use CI to log instead of assert.
    env: { ...process.env, CI: process.env.CI ?? "1" },
  });
}

/** A GitHub workflow-command property/message, escaped. */
const escapeCommand = /** @param {string} text */ (text) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/** @param {string} title @param {string[]} lines */
function report(title, lines) {
  const text = lines.join("\n");
  console.error(`\n${"=".repeat(72)}\n${text}\n${"=".repeat(72)}\n`);
  if (process.env.GITHUB_ACTIONS) {
    // An annotation, so what a second pass recovered is still seen.
    console.error(`::warning title=${escapeCommand(title)}::${escapeCommand(text)}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${title}\n\n${text}\n\n`);
    }
  }
}

/**
 * Runs `bun test` again over exactly `files`. A file this script cannot find,
 * or a rerun Bun says matched nothing, is a bug in how the first pass's output
 * was read, never a flaky test: it stops the run with that said, instead of
 * reporting a rerun that "failed" without running anything.
 */
/** @param {string[]} extra @param {string[]} files */
async function rerun(extra, files) {
  const missing = files.filter((f) => !existsSync(f));
  /** @param {string} output */
  const noMatches = (output) => /Test filter .* had no matches|No tests found/.test(output);
  if (missing.length === 0) {
    const result = await bunTest([...extra, ...files.map((f) => `./${f}`)]);
    if (!noMatches(result.output)) return result;
  }
  console.error(
    `\nscripts/test.mjs misread Bun's output: it tried to rerun ${files.join(", ")}, ` +
      `but ${missing.length ? `${missing.join(", ")} does not exist` : "Bun matched no test file"}. ` +
      "This is a bug in scripts/test-crash-report.mjs, not a flaky test; the run fails.",
  );
  process.exit(1);
}

// `--serial` is ours, not Bun's: the first pass runs without --parallel.
const serial = process.argv.includes("--serial");
const args = process.argv.slice(2).filter((a) => a !== "--serial");
// The flags stay (write them as --flag=value), except --shard: a retry must
// run its exact failed files rather than apply a second partition to them.
const retryArgs = args.filter((arg) => arg !== "--parallel" && !arg.startsWith("--parallel="));
const flags = retryArgs.filter((a) => a.startsWith("-") && !a.startsWith("--shard="));
// One worker preserves each file's module/mocking realm. Dropping --parallel
// would combine those realms and can introduce unrelated failures on retry.
const retryMode = serial ? [] : ["--parallel=1"];
const retryLabel = serial ? "Serial" : "Isolated single-worker";

const first = await bunTest(
  serial ? [DEFAULT_TIMEOUT, ...args] : [PARALLEL, DEFAULT_TIMEOUT, ...args],
);
if (first.idle) {
  report("bun test shard stopped after no output", [
    `No output for ${String(IDLE_TIMEOUT_MS / 1000)} seconds; stopped this shard and its child processes.`,
    `Retrying this shard once: ${retryLabel.toLowerCase()}.`,
  ]);
  const retry = await bunTest([...retryMode, DEFAULT_TIMEOUT, ...retryArgs]);
  report("bun test shard retry", [
    retry.idle
      ? `No output for another ${String(IDLE_TIMEOUT_MS / 1000)} seconds; stopped the retry.`
      : `${retryLabel} retry ${retry.code === 0 ? "passed" : "failed"}.`,
  ]);
  process.exit(retry.idle ? 1 : retry.code);
}
// Bun's own verdict wins when it passed: a test that prints `(fail)`-shaped
// text must not fail a green run.
if (first.code === 0) process.exit(0);
const crashes = parseWorkerCrashes(first.output);
const crashed = crashes.crashed.length > 0 || crashes.aborted.length > 0;
const { timedOut, hard } = classifyFailures(parseTestFailures(first.output), { crashed });
if (!crashed && timedOut.length === 0) process.exit(first.code);

const crashFiles = filesToRerun(crashes);
if (crashed) {
  report("bun test worker crashed", [
    ...crashes.crashed.map((c) => `A test worker crashed (${c.signal}) while running ${c.file}.`),
    ...crashes.reports.map((url) => `Crash report: ${url}`),
    `${String(crashes.aborted.length)} file(s) queued on the dead worker never ran.`,
  ]);
}
if (hard.length > 0) {
  // A real failure is not retried: a rerun could only hide it.
  console.error(
    `\nNot rerunning anything: ${String(hard.length)} failure(s) other than a timeout:\n` +
      hard.map((h) => `  ${h}`).join("\n"),
  );
  process.exit(1);
}

let ok = true;
if (crashed) {
  console.error(
    `Running the ${String(crashFiles.length)} crashed and aborted file(s) in one worker.`,
  );
  const second = await rerun(["--parallel=1", DEFAULT_TIMEOUT, ...flags], crashFiles);
  const again = parseWorkerCrashes(second.output);
  ok &&= second.code === 0;
  report("bun test worker crash: second pass", [
    `Second pass over ${String(crashFiles.length)} file(s): ${second.code === 0 ? "passed" : "FAILED"}.`,
    ...again.crashed.map((c) => `It crashed again in ${c.file}.`),
  ]);
}

// A timed-out file the crash pass already ran again is not run a third time.
const slow = timedOut.filter((f) => !crashFiles.includes(f.file));
if (slow.length > 0) {
  const files = filesOf(slow);
  console.error(
    `\nRunning the ${String(files.length)} file(s) with timed-out tests again: ${retryLabel.toLowerCase()}.`,
  );
  const retry = await rerun([...retryMode, DEFAULT_TIMEOUT, ...flags], files);
  ok &&= retry.code === 0;
  report("bun test retried after timeout under load", [
    `Retried after timeout under load: ${String(slow.length)} test(s) in ${String(files.length)} file(s).`,
    ...slow.map(
      (f) =>
        `  ${f.file}: ${f.title}` +
        (f.ms !== null && f.timeoutMs !== null
          ? ` (${String(f.ms)} ms, limit ${String(f.timeoutMs)} ms)`
          : ""),
    ),
    `${retryLabel} rerun: ${retry.code === 0 ? "passed" : "FAILED"}.`,
  ]);
}
console.error(`Result: ${ok ? "PASS (the retries are reported above)" : "FAIL"}.`);
process.exit(ok ? 0 : 1);
