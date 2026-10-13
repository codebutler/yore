// The host runner (spec § 2): one worker VM per test file; the project's
// forms, modules and records compiled into it as library lines (so the test
// file's lines are the user lines); every test driven as its own interpret
// (TestieHost_.run_), so an uncaught abort fails only that test; a watchdog
// End when a test computes past its suite's timeout. Knows nothing about Wrench:
// the IDE hands it files, hears results, and shows them.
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
  readonly onProblem?: (problem: {
    file: string | null;
    line: number | null;
    message: string;
  }) => void;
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

export function runTests(opts: RunTestsOptions): TestRunHandle {
  let stopped = false;
  const summary = { passed: 0, failed: 0, skipped: 0, newSnapshots: 0, ms: 0 };
  const started = performance.now();
  const report = (r: TestResult) => {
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
    for (const problem of resolved.problems)
      opts.onProblem?.({ file: null, line: problem.line, message: problem.message });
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
      await runFile(file, resolved.modules);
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
      write: (text) => opts.onOutput?.(text),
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
    try {
      const source = projectSource(runnable).source;
      if ((await vm.interpret(source, { library: true })) !== 0) {
        const first = records.find((r) => r.type === 0) ?? records[0];
        const message = `The project does not compile: ${first?.message ?? "unknown error"}`;
        opts.onProblem?.({ file: null, line: null, message });
        report({
          file: file.id,
          path: [],
          status: "fail",
          ms: 0,
          failure: { message, line: null },
        });
        return;
      }
      records = [];
      timedOut = false;
      if ((await vm.interpret(file.code)) !== 0) {
        const first = records.find((r) => r.type === 0) ?? records.find((r) => r.type === 1);
        const line = lineOf(records);
        const message = timedOut
          ? `Timed out after ${budgetMs} ms`
          : (first?.message ?? "The test file failed to load.");
        opts.onProblem?.({ file: file.id, line, message });
        report({ file: file.id, path: [], status: "fail", ms: 0, failure: { message, line } });
        return;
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
          ran = true;
          const begun = performance.now();
          if (t.skip) {
            // The reporter hears the skip.
            await reporterCall(file, `TestieHost_.run_(${s}, ${t.index})`);
            report({ file: file.id, path: t.path, status: "skip", ms: 0 });
            continue;
          }
          records = [];
          expectRecord = null;
          timedOut = false;
          const rc = await vm.interpret(`TestieHost_.run_(${s}, ${t.index})`, { library: true });
          const ms = Math.round(performance.now() - begun);
          if (rc === 0) {
            report({ file: file.id, path: t.path, status: "pass", ms });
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
          await reporterCall(file, `TestieHost_.failed_(${s}, ${t.index})`);
          lastFailure = null;
        }
        if (ran) await reporterCall(file, `TestieHost_.finish_(${s})`);
      }
    } finally {
      // Not awaited: the next file need not wait for this thread to exit.
      vm.dispose().catch(() => {});
    }

    /** A call that only tells the reporter (and runs afterEach after a
     *  failure): no result of its own, but a reporter or afterEach that aborts
     *  or spins is a problem in the test file, not silence. */
    async function reporterCall(file: TestFile, source: string): Promise<void> {
      records = [];
      timedOut = false;
      if ((await vm.interpret(source, { library: true })) === 0) return;
      const message = timedOut
        ? `Timed out after ${budgetMs} ms`
        : (records.find((r) => r.type === 1)?.message ?? records[0]?.message ?? "failed");
      opts.onProblem?.({ file: file.id, line: lineOf(records), message });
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
    // After the current test: it finishes (or times out) and is reported as
    // usual, and nothing after it runs — no further test, no finish_, no
    // further file. Ending it early would report it as an ordinary failure.
    stop() {
      stopped = true;
    },
  };
}
