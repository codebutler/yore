// The host runner (spec § 2): one worker VM per test file; the project's
// forms, modules and records compiled into it as library lines (so the test
// file's lines are the user lines); every test driven as its own interpret
// (TestieHost_.run_), so an uncaught abort fails only that test. Time limits
// have two layers: the VM's watchdog Ends a test that computes past its
// suite's timeout (the VM stays usable, the file's later tests run in it),
// and a page timer later still disposes the VM when a test is still not
// back — parked in a host call that never answers, or sleeping in a loop —
// so the file's remaining tests are reported "Not run" and the next file
// gets a fresh VM. stop() disposes the current VM at once; the test it
// interrupts is not reported. Knows nothing about Wrench: the IDE hands it
// files, hears results, and shows them.
//
// The module side is sdk/wren/stdlib/testie/testie.wren + testing-host.wren.
// Nothing the program wrote (a failure message) is ever spliced into Wren
// source: TestieHost_.failed_(s, t) reads the failure back through
// "testing.failure", so a `%(` in a message is never interpolated.
import { createVM } from "../../index.ts";
import type { ServiceBinding } from "../../bindings/define.ts";
import type { VMOptions, WrenVM } from "../../types.ts";
import {
  preludeForms,
  preludeSource,
  runnableFormCode,
  runnableUserControlCode,
} from "../prelude.ts";
import { projectSource, type ProjectDoc } from "../project-model.ts";
import { resolveLibraries } from "../libraries.ts";
import {
  DEFAULT_TEST_TIMEOUT_MS,
  matchesFilter,
  type SuitePlan,
  type TestFailure,
  type TestFilter,
  type TestResult,
  type TestSummary,
} from "./protocol.ts";

export interface TestFile {
  readonly id: string;
  readonly name: string;
  readonly code: string;
}

export interface RunTestsOptions {
  /** Forms, modules and records compile into every test VM. */
  readonly project: ProjectDoc;
  /** In Project Explorer order. */
  readonly files: readonly TestFile[];
  readonly filter?: TestFilter;
  readonly onResult: (result: TestResult) => void;
  /** System.print from a test file (the Output panel). */
  readonly onOutput?: (text: string) => void;
  /** A compile error in the project or a test file: Problems. */
  readonly onProblem?: (problem: TestProblem) => void;
  /** The project's own path (library imports). */
  readonly file?: string;
  /** The libraries it imports, by absolute path → text (what
   *  `snapshotLibraries(…).texts` reads; test-run.ts takes the same map). */
  readonly libraries?: ReadonlyMap<string, string>;
  /** Overrides DEFAULT_TEST_TIMEOUT_MS for suites that set none. */
  readonly timeoutMs?: number;
  /** PR 2 fills these in; PR 1 passes none. */
  readonly bindings?: readonly ServiceBinding[];
  readonly methods?: Record<string, (arg: string) => unknown>;
  /** Called with each test VM and the file it runs, after it is made (PR 3's debugger hooks it). */
  readonly onVM?: (vm: WrenVM, file: TestFile) => void;
  readonly vm?: Pick<VMOptions, "debug">;
}

/** A Problems entry: a compile error, an unresolved library, a reporter
 *  that aborted. */
export interface TestProblem {
  /** The test file's id, or null for the project. */
  readonly file: string | null;
  /** For a project problem, the form or module (id) it is in, when known. */
  readonly unit?: string;
  readonly line: number | null;
  readonly message: string;
}

export interface TestRunHandle {
  readonly done: Promise<TestSummary>;
  stop(): void;
}

/** One `onError` record: 0 compile, 1 runtime message, 2 stack frame. */
interface ErrorRecord {
  type: number;
  module: string;
  line: number;
  message: string;
}

/** What a failing matcher posts (`testing.expect`) just before it aborts. */
interface ExpectRecord {
  matcher: string;
  expected: string | null;
  actual: string | null;
}

/** How long after a suite's timeout the page gives up on a test the
 *  watchdog could not End (parked in a host call that never answers, or
 *  sleeping in a loop), and disposes its VM: the larger of this floor and the
 *  timeout itself, so it is never the tight one on a slow host. */
const BACKSTOP_GRACE_FLOOR_MS = 1000;

/** When the backstop finds the watchdog already sent End, how much longer
 *  it waits for the interpret to come back before disposing the VM (the
 *  larger of this floor and the timeout). Both page timers are due at once
 *  after a main-thread stall; without this wait the backstop would dispose a
 *  VM whose End was merely not yet delivered, and every later test in the
 *  file would be "Not run". */
const END_ACK_FLOOR_MS = 2000;

/** How one interpret ended: on its own, by the page timer, by stop(), or
 *  with the worker gone. */
type Outcome =
  | { kind: "done"; rc: number }
  | { kind: "timeout" }
  | { kind: "stopped" }
  | { kind: "dead"; message: string };

export function runTests(opts: RunTestsOptions): TestRunHandle {
  let stopped = false;
  /** Ends the running interpret of the current file's VM (stop()). */
  let interruptCurrent: (() => void) | null = null;
  const summary = { passed: 0, failed: 0, skipped: 0, newSnapshots: 0, ms: 0 };
  const started = performance.now();
  // Nothing reaches the caller after stop(): it may have closed its view.
  const problem = (p: TestProblem) => {
    if (!stopped) opts.onProblem?.(p);
  };
  const report = (r: TestResult) => {
    if (stopped) return;
    if (r.status === "pass") summary.passed++;
    else if (r.status === "fail") summary.failed++;
    else if (r.status === "skip") summary.skipped++;
    else summary.newSnapshots++;
    opts.onResult(r);
  };

  const done = (async (): Promise<TestSummary> => {
    const resolved = await resolveLibraries(
      opts.project,
      opts.file ?? "",
      async (path) => opts.libraries?.get(path) ?? null,
    );
    // A library that cannot be read or does not export what is imported:
    // each problem once, and every file fails with it, because the project
    // would only fail to load with a less useful "Could not load module".
    // A problem inside a library (`from` set) has a line in that library,
    // not in the project, so only the program's own carry unit and line.
    for (const found of resolved.problems)
      problem(
        found.from === null
          ? { file: null, unit: found.unit, line: found.line, message: found.message }
          : { file: null, line: null, message: found.message },
      );
    const libraryFailure = resolved.problems.length
      ? `The project's libraries do not resolve: ${resolved.problems.map((x) => x.message).join("; ")}`
      : null;
    for (const file of opts.files) {
      if (stopped) break;
      if (opts.filter && opts.filter.file !== file.id) continue;
      if (libraryFailure) {
        report({
          file: file.id,
          path: [],
          status: "fail",
          ms: 0,
          failure: { message: libraryFailure, line: null },
        });
        continue;
      }
      try {
        await runFile(file, resolved.modules);
      } catch (error) {
        // The VM could not be made (or something below it threw): this file
        // fails, the next one still runs.
        const message = `The test VM failed: ${errorText(error)}`;
        problem({ file: file.id, line: null, message });
        report({
          file: file.id,
          path: [],
          status: "fail",
          ms: 0,
          failure: { message, line: null },
        });
      } finally {
        interruptCurrent = null;
      }
    }
    summary.ms = Math.round(performance.now() - started);
    return summary;
  })();

  async function runFile(file: TestFile, modules: Readonly<Record<string, string>>): Promise<void> {
    const p = opts.project;
    // Each form's class on its base class, as runtime.ts compiles it.
    const runnable: ProjectDoc = {
      ...p,
      forms: p.forms.map((f) => ({
        id: f.id,
        doc: { ...f.doc, code: runnableFormCode(f.doc.code, f.doc.form.name) ?? f.doc.code },
      })),
      userControls: p.userControls.map((u) => ({
        id: u.id,
        doc: {
          ...u.doc,
          code: runnableUserControlCode(u.doc.code, u.doc.form.name) ?? u.doc.code,
        },
      })),
    };
    const plans: SuitePlan[] = [];
    let expectRecord: ExpectRecord | null = null;
    /** The failure of the run_ that just aborted, for "testing.failure". */
    let lastFailure: TestFailure | null = null;
    let records: ErrorRecord[] = [];
    // The per-test timer is the VM's own watchdog: End only acts once the
    // watchdog has judged the VM not responding (worker-client.ts), so a
    // separate page timer could never end a spinning test. The budget is
    // fixed when the VM is made, so the clock is given a setTimeout that
    // reads the current suite's timeout instead of the budget it is passed.
    // The watchdog measures a stretch of computing without yielding: a host
    // call (a parked Timers.sleep) starts a fresh one.
    let budgetMs = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
    let timedOut = false;
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      modules,
      ...(opts.file ? { mainPath: opts.file } : {}),
      library: preludeSource(preludeForms(p.forms), preludeForms(p.userControls), p.records),
      methods: {
        "testing.suite": (arg: string) => {
          plans.push(JSON.parse(arg) as SuitePlan);
          return "driven";
        },
        "testing.expect": (arg: string) => {
          expectRecord = JSON.parse(arg) as ExpectRecord;
          return null;
        },
        "testing.failure": () =>
          JSON.stringify({
            message: lastFailure?.message ?? "",
            line: lastFailure?.line ?? null,
          }),
        ...opts.methods,
      },
      hosts: { bindings: opts.bindings ?? [] },
      write: (text) => {
        if (!stopped) opts.onOutput?.(text);
      },
      onError: (type, module, line, message) => void records.push({ type, module, line, message }),
      watchdog: {
        budgetMs,
        timers: {
          setTimeout: (fn) => setTimeout(fn, budgetMs),
          clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        },
        onNotResponding: (control) => {
          timedOut = true;
          control.end();
        },
      },
      ...opts.vm,
    });
    opts.onVM?.(vm, file);
    let wake: ((outcome: Outcome) => void) | null = null;
    interruptCurrent = () => wake?.({ kind: "stopped" });

    /** One interpret, raced against the page timer and stop(). Either of
     *  those disposes the VM; a rejected interpret (the worker died) is an
     *  outcome too, never a rejection of `done`. */
    async function guarded(source: string, library: boolean): Promise<Outcome> {
      if (stopped) return { kind: "stopped" };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race<Outcome>([
        vm.interpret(source, library ? { library: true } : undefined).then(
          (rc): Outcome => ({ kind: "done", rc }),
          (error: unknown): Outcome => ({ kind: "dead", message: errorText(error) }),
        ),
        new Promise<Outcome>((resolve) => {
          timer = setTimeout(
            () => {
              // The watchdog judged the VM computing and sent End: give the
              // End time to land rather than racing it.
              if (timedOut)
                timer = setTimeout(
                  () => resolve({ kind: "timeout" }),
                  Math.max(END_ACK_FLOOR_MS, budgetMs),
                );
              else resolve({ kind: "timeout" });
            },
            budgetMs + Math.max(BACKSTOP_GRACE_FLOOR_MS, budgetMs),
          );
        }),
        new Promise<Outcome>((resolve) => {
          wake = resolve;
        }),
      ]);
      clearTimeout(timer);
      wake = null;
      if (outcome.kind === "timeout" || outcome.kind === "stopped") vm.dispose().catch(() => {});
      return outcome;
    }

    /** A file-level failure (path []) and its Problems entry. */
    const failFile = (message: string, line: number | null, problemFile: string | null) => {
      problem({ file: problemFile, line, message });
      report({ file: file.id, path: [], status: "fail", ms: 0, failure: { message, line } });
    };

    /** Why an interpret that did not come back ended. */
    const lost = (outcome: Outcome) =>
      outcome.kind === "dead"
        ? `The test VM stopped: ${outcome.message}`
        : `Timed out after ${budgetMs} ms`;

    /** Set once the VM is gone mid-file: why the rest of its tests did not run. */
    let notRun: string | null = null;

    /** A call that only tells the reporter (and runs afterEach after a
     *  failure): no result of its own, but a reporter or afterEach that aborts
     *  or hangs is a problem in the test file, not silence. */
    async function reporterCall(source: string): Promise<void> {
      records = [];
      timedOut = false;
      const outcome = await guarded(source, true);
      if (outcome.kind === "stopped" || (outcome.kind === "done" && outcome.rc === 0)) return;
      if (outcome.kind !== "done") {
        problem({ file: file.id, line: lineOf(records), message: lost(outcome) });
        notRun =
          outcome.kind === "timeout"
            ? "Not run: a reporter or afterEach in this file timed out"
            : "Not run: the test VM stopped";
        return;
      }
      const message = timedOut
        ? `Timed out after ${budgetMs} ms`
        : (records.find((r) => r.type === 1)?.message ?? records[0]?.message ?? "failed");
      problem({ file: file.id, line: lineOf(records), message });
    }

    try {
      const source = projectSource(runnable).source;
      timedOut = false;
      const project = await guarded(source, true);
      if (project.kind === "stopped") return;
      if (project.kind !== "done")
        return failFile(
          project.kind === "dead"
            ? `The test VM stopped while loading the project: ${project.message}`
            : `The project's top level timed out after ${budgetMs} ms`,
          null,
          null,
        );
      if (project.rc !== 0) {
        const first = records.find((r) => r.type === 0) ?? records[0];
        const message = timedOut
          ? `The project's top level timed out after ${budgetMs} ms`
          : `The project does not compile: ${first?.message ?? "unknown error"}`;
        return failFile(message, null, null);
      }
      records = [];
      timedOut = false;
      const loaded = await guarded(file.code, false);
      if (loaded.kind === "stopped") return;
      if (loaded.kind !== "done") return failFile(lost(loaded), lineOf(records), file.id);
      if (loaded.rc !== 0) {
        const first = records.find((r) => r.type === 0) ?? records.find((r) => r.type === 1);
        const message = timedOut
          ? `Timed out after ${budgetMs} ms`
          : (first?.message ?? "The test file failed to load.");
        return failFile(message, lineOf(records), file.id);
      }
      for (let s = 0; s < plans.length; s++) {
        const plan = plans[s]!;
        const timeoutMs = plan.timeout ?? opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
        budgetMs = timeoutMs;
        let ran = false;
        // Increasing index order: the module reports sections as it reaches
        // the first test after them.
        for (const t of [...plan.tests].sort((a, b) => a.index - b.index)) {
          if (stopped) return;
          if (!matchesFilter(t.path, opts.filter, file.id)) continue;
          if (notRun !== null) {
            report(
              t.skip
                ? { file: file.id, path: t.path, status: "skip", ms: 0 }
                : {
                    file: file.id,
                    path: t.path,
                    status: "fail",
                    ms: 0,
                    failure: { message: notRun, line: null },
                  },
            );
            continue;
          }
          ran = true;
          const begun = performance.now();
          if (t.skip) {
            // The reporter hears the skip.
            await reporterCall(`TestieHost_.run_(${s}, ${t.index})`);
            if (stopped) return;
            report({ file: file.id, path: t.path, status: "skip", ms: 0 });
            continue;
          }
          records = [];
          expectRecord = null;
          timedOut = false;
          const outcome = await guarded(`TestieHost_.run_(${s}, ${t.index})`, true);
          // The interrupted test is not reported: it neither passed nor failed.
          if (outcome.kind === "stopped") return;
          const ms = Math.round(performance.now() - begun);
          if (outcome.kind === "done" && outcome.rc === 0) {
            report({ file: file.id, path: t.path, status: "pass", ms });
            continue;
          }
          if (outcome.kind !== "done") {
            // The VM is gone: no failed_, and the file's other tests cannot run.
            const failure: TestFailure = { message: lost(outcome), line: lineOf(records) };
            report({ file: file.id, path: t.path, status: "fail", ms, failure });
            notRun =
              outcome.kind === "timeout"
                ? "Not run: an earlier test in this file timed out"
                : "Not run: the test VM stopped";
            continue;
          }
          const message = timedOut
            ? `Timed out after ${timeoutMs} ms`
            : (records.find((r) => r.type === 1)?.message ?? records[0]?.message ?? "failed");
          const matched = expectRecord as ExpectRecord | null;
          const failure: TestFailure = {
            message,
            line: lineOf(records),
            ...(matched && !timedOut
              ? {
                  matcher: matched.matcher,
                  ...(matched.expected !== null ? { expected: matched.expected } : {}),
                  ...(matched.actual !== null ? { actual: matched.actual } : {}),
                }
              : {}),
          };
          report({ file: file.id, path: t.path, status: "fail", ms, failure });
          // The reporter hears it and afterEach runs: the module reads the
          // failure back from "testing.failure".
          lastFailure = failure;
          await reporterCall(`TestieHost_.failed_(${s}, ${t.index})`);
          lastFailure = null;
        }
        if (stopped) return;
        if (ran && notRun === null) await reporterCall(`TestieHost_.finish_(${s})`);
      }
    } finally {
      // Not awaited: the next file need not wait for this thread to exit.
      vm.dispose().catch(() => {});
    }
  }

  /** The innermost stack frame in the test file ("main" is the caller's source). */
  function lineOf(records: readonly ErrorRecord[]): number | null {
    const frame = records.find((r) => r.type === 2 && r.module === "main" && r.line > 0);
    if (frame) return frame.line;
    const compile = records.find((r) => r.type === 0 && r.module === "main" && r.line > 0);
    return compile ? compile.line : null;
  }

  return {
    done,
    // Ends the run now: the current VM is disposed, the test it was running
    // is not reported (it neither passed nor failed), and nothing after it
    // runs — no further test, no finish_, no further file.
    stop() {
      stopped = true;
      interruptCurrent?.();
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
