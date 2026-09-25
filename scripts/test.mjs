#!/usr/bin/env bun
// `bun run test`: `bun test --parallel` over the given paths, and a second
// pass when a worker process crashes.
//
// A crashed --parallel worker takes every file queued behind it down with it:
// Bun marks them "aborted" and the run fails with hundreds of tests that never
// ran (the Bun 1.4.2 FinalizationRegistry SIGSEGV did this to CI; see
// scripts/test-preload.js). This wrapper names the file the worker died in,
// with Bun's crash-report link, then runs the crashed and aborted files again
// in one fresh isolated worker, so a real failure among them still fails the
// run and a crash cannot hide one. The exit status is the first pass's when
// nothing crashed; otherwise it fails if any test that ran failed in either
// pass.
//
// Usage: bun scripts/test.mjs [bun test flags and paths…]

import { appendFileSync } from "node:fs";
import { filesToRerun, parseWorkerCrashes } from "./test-crash-report.mjs";

const PARALLEL = "--parallel=4";

/** Runs `bun test` with output streamed through and returns it with the exit code. */
async function bunTest(args) {
  const proc = Bun.spawn(["bun", "test", ...args], { stdout: "pipe", stderr: "pipe" });
  let output = "";
  const pump = async (stream, sink) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      sink.write(chunk);
      output += decoder.decode(chunk, { stream: true });
    }
  };
  await Promise.all([pump(proc.stdout, process.stdout), pump(proc.stderr, process.stderr)]);
  return { code: await proc.exited, output };
}

function report(lines) {
  const text = lines.join("\n");
  console.error(`\n${"=".repeat(72)}\n${text}\n${"=".repeat(72)}\n`);
  if (process.env.GITHUB_ACTIONS) {
    // An annotation, so a crash that the second pass recovered is still seen.
    console.error(`::warning title=bun test worker crashed::${lines.join("%0A")}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### bun test worker crash\n\n${text}\n\n`);
    }
  }
}

const args = process.argv.slice(2);
const first = await bunTest([PARALLEL, ...args]);
const crashes = parseWorkerCrashes(first.output);
if (crashes.crashed.length === 0 && crashes.aborted.length === 0) process.exit(first.code);

const rerun = filesToRerun(crashes);
report([
  ...crashes.crashed.map((c) => `A test worker crashed (${c.signal}) while running ${c.file}.`),
  ...crashes.reports.map((url) => `Crash report: ${url}`),
  `${crashes.aborted.length} file(s) queued on the dead worker never ran.`,
  `Running the ${rerun.length} crashed and aborted file(s) again in one isolated worker.`,
]);

// The flags stay (write them as --flag=value); the paths become exactly the
// files to rerun.
const flags = args.filter((a) => a.startsWith("-"));
const second = await bunTest(["--parallel=1", ...flags, ...rerun.map((f) => `./${f}`)]);
const again = parseWorkerCrashes(second.output);
const ok = !crashes.ranFailures && second.code === 0;
report([
  `Second pass over ${rerun.length} file(s): ${second.code === 0 ? "passed" : "FAILED"}.`,
  ...(again.crashed.length ? again.crashed.map((c) => `It crashed again in ${c.file}.`) : []),
  crashes.ranFailures
    ? "The first pass also had failing tests; see its (fail) lines above."
    : "The first pass had no failing tests outside the crash.",
  `Result: ${ok ? "PASS (the crash is reported above)" : "FAIL"}.`,
]);
process.exit(ok ? 0 : 1);
