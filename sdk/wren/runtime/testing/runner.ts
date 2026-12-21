import { defined } from "../../invariants.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { itemAt } from "../../../std/array.ts";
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
// `system/testing` (TestRun, TestWindow, Fake.*) reaches the running test
// only from the file's own test VM, whose TestRun and Fake bindings run in
// the active test's context (context-bindings.ts); nothing is installed
// page-wide, so no other VM on the page reaches it. One run at a time: a
// second runTests waits for the first. Each file's
// fakes are made once and bound into its test VM; each test gets them fresh
// (reset) and a context of its own, and TestRun.start()/open() boot the
// project in a program VM of its own (program-host.ts) that shares those
// fakes. The context, the program and the fakes' state last until the
// test's last interpret — the failed_ that runs afterEach included.
//
// A picture snapshot (`Snapshot.of(…).matches(name)`) is drawn by the runs'
// shared rasterizer and compared with `snapshots` (snapshots.ts): a new one is
// written and its test reported `new-snapshot` unless it fails; a
// different one fails its test. Both ride the result for review.
//
// With `debug`, each test VM carries the debugger (stop on errors on): a
// breakpoint in the test file stops, as does a failing Expect. The project's
// code is library lines in the test VM, so it never stops there; instead the
// program VMs the tests boot run under the debugger too (program-host.ts's
// `debug`), and a breakpoint in a form's or module's code, or an error it
// does not catch, stops the program VM. At most one VM is ever stopped: the
// program runs only while the test VM waits inside a driver call, and the
// test VM runs only while the program is idle. So one stop at a time is
// shown, and resume, evaluate and children go to whichever VM it is in. A
// stop in either holds every time limit: the worker clients hold the
// watchdogs' clocks (a stopped VM, and a VM parked in a host call, are not
// computing), and the page backstop is cleared until resume. Steps cross
// the boundary: Step Into on a test line starts the program's next runs as
// Step Into (program-host's `stepInto`), and a program step that runs off
// its code pauses the test VM, which stops as the driver call returns
// (wren_host.c polls on a host call's return).
//
// The module side is sdk/wren/stdlib/testie/testie.wren + testing-host.wren.
// Nothing the program wrote (a failure message) is ever spliced into Wren
// source: TestieHost_.failed_(s, t) reads the failure back through
// "testing.failure", so a `%(` in a message is never interpolated.
import { promiseFrom } from "../../../std/promise.ts";
import { createVM } from "../../index.ts";
import type { ServiceBinding } from "../../bindings/define.ts";
import type {
  WrenDebugAction,
  WrenDebugger,
  WrenDebugPause,
  WrenDebugVariable,
  WrenEvaluation,
  WrenValueRef,
  WrenVM,
} from "../../types.ts";
import type { RunFrame, RunPause } from "../runtime.ts";
import {
  preludeForms,
  preludeSource,
  runnableFormCode,
  runnableUserControlCode,
} from "../prelude.ts";
import { projectSource, STARTUP_MAIN, type ProjectDoc } from "../project-model.ts";
import { resolveLibraries } from "../libraries.ts";
import type {
  FormDriver,
  SnapshotComparison,
  TestingContext,
} from "../../../system/testing/internal/host.ts";
import { testContextBindings } from "./context-bindings.ts";
import { createFakes, DEFAULT_RANDOM_SEED, type Fakes } from "./fakes.ts";
import { createFormDriver, createWindowDriver } from "./form-driver.ts";
import { startProgramHost, type ProgramDebug, type ProgramHost } from "./program-host.ts";
import { ProgramFailure } from "./program-failure.ts";
import { endSandbox, runSandbox } from "./sandbox.ts";
import { createRasterizer, type Rasterizer } from "../../../platform/drawing/raster.ts";
import { checkSnapshotName, matchSnapshot, type SnapshotStore } from "./snapshots.ts";
import {
  DEFAULT_TEST_TIMEOUT_MS,
  filtersFile,
  matchesFilter,
  type SnapshotEntry,
  type SuitePlan,
  type TestFailure,
  type TestFilter,
  type TestOutputLine,
  type TestResult,
  type TestStackFrame,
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
  /** Narrows the run: a test runs when any filter selects it. */
  readonly filter?: TestFilter | readonly TestFilter[];
  readonly onResult: (result: TestResult) => void;
  /** System.print from a test file and from the programs its tests drive,
   *  everything, as written (the Output panel). Each result also carries
   *  what was written while its test ran (`TestResult.output`). */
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
  /** Bound into every test VM after the fakes' own (so they win). */
  readonly bindings?: readonly ServiceBinding[];
  readonly methods?: Record<string, (arg: string) => unknown>;
  /** Called with each test VM and the file it runs, after it is made. */
  readonly onVM?: (vm: WrenVM, file: TestFile) => void;
  /** Debug the run: each test VM, and each program VM a test boots, carries
   *  the debugger. A breakpoint in a test file, a form or a module stops
   *  there, and so does an error nothing catches — a failing Expect, or an
   *  error in the program's code (once continued, the driver call it failed
   *  fails the test without stopping again). While stopped the time limits
   *  wait. Resume through `TestRunHandle.debug`. */
  readonly debug?: TestDebugOptions;
  /** Called at once when another run holds the lock: this one starts when
   *  that one ends (or is stopped). */
  readonly onWaiting?: () => void;
  /** Where picture snapshots are kept (`Snapshot.of(…).matches(name)`):
   *  absent, a snapshot fails its test. */
  readonly snapshots?: SnapshotStore;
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

export interface TestDebugOptions {
  /** Breakpoint lines per file id: test files, forms and modules. */
  readonly breakpoints: ReadonlyMap<string, readonly number[]>;
  /** A VM stopped, in its files' own lines: a test file (`testPause`), or a
   *  form or module of the program the test drives (`waiting` then names
   *  the test). */
  onPause(pause: RunPause): void;
}

/** The debugger of a debugged run. Every call is a no-op when no VM is
 *  stopped (or, for setBreakpoints, the breakpoints later VMs get). Calls go
 *  to whichever VM is stopped: the test's, or the program's it drives. */
export interface TestRunDebug {
  /** Continue or step. Only while stopped. A step stays in the VM it is
   *  in: one that runs off the end of a form's handler lets the test go on. */
  resume(action: WrenDebugAction): void;
  /** Stop the running test at its next line of the test file. False when
   *  no test is running or a VM is already stopped. */
  breakNow(): boolean;
  /** Replace the breakpoints, per file id (test files, forms, modules). */
  setBreakpoints(byUnit: ReadonlyMap<string, readonly number[]>): void;
  /** Evaluate in a stopped frame (its index in the pause's frames). */
  evaluate(source: string, frame: number, expression?: boolean): Promise<WrenEvaluation>;
  children(ref: WrenValueRef): Promise<readonly WrenDebugVariable[]>;
  /** The stop, while a VM is stopped: the same object `onPause` heard. */
  paused(): RunPause | null;
}

export interface TestRunHandle {
  readonly done: Promise<TestSummary>;
  stop(): void;
  /** The debugger, for a run made with `debug`; null otherwise. */
  readonly debug: TestRunDebug | null;
}

/** A test VM's stop as an IDE's break mode shows a Run's (RunPause): the
 *  test file is the VM's user source, so its frames are that file's lines;
 *  everything else — the stdlib, the project compiled as library lines,
 *  wren-testie — is library code. */
function testPause(p: WrenDebugPause, file: string): RunPause {
  const frames = p.frames.map(
    (f, index): RunFrame => ({
      index,
      function: f.function,
      unit: f.library ? null : file,
      line: f.line,
      library: f.library,
      variables: f.variables,
    }),
  );
  const own = frames.find((f) => !f.library);
  return {
    reason: p.reason,
    ...(p.message !== undefined ? { message: p.message } : {}),
    unit: own ? file : null,
    line: own?.line ?? p.line,
    frames,
    globals: p.globals,
  };
}

/** The longest error message a debugger stop reports, in UTF-8 bytes: the
 *  engine keeps it in a 512-byte buffer (vendor/wren/wren_host.c, Debug's
 *  `error`), so a longer one arrives cut short. */
const ERROR_STOP_BYTES = 511;

/** Whether an error stop's message is `failure`'s: the same text, or — when
 *  it filled the engine's buffer — the start of it. Never an empty message. */
function isEcho(stopped: string | undefined, failure: string): boolean {
  if (!stopped) return false;
  if (stopped === failure) return true;
  // A cut may drop a split character's last bytes, so allow a few short.
  return (
    new TextEncoder().encode(stopped).length >= ERROR_STOP_BYTES - 3 && failure.startsWith(stopped)
  );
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

/** What one test printed, split into lines as it arrives: each source keeps
 *  its own partial line, so a test's write and its program's never join.
 *  Closed when the test's result is made: later writes are not its own. */
class TestOutput {
  readonly lines: TestOutputLine[] = [];
  private readonly partial = { test: "", program: "" };
  private closed = false;

  write(source: TestOutputLine["source"], text: string): void {
    if (this.closed) return;
    const parts = (this.partial[source] + text).split("\n");
    this.partial[source] = defined(parts.pop(), "parts.pop() must exist");
    for (const part of parts) this.lines.push({ source, text: part });
  }

  /** Every line, a partial one last included; nothing more is taken. */
  close(): readonly TestOutputLine[] {
    if (!this.closed) {
      this.closed = true;
      for (const source of ["test", "program"] as const)
        if (this.partial[source]) this.lines.push({ source, text: this.partial[source] });
    }
    return this.lines;
  }
}

/** The tail of the runs queued so far: a run starts when it settles. */
let runLock: Promise<void> = Promise.resolve();
/** Runs queued or running: a new one with any ahead of it waits. */
let runsPending = 0;

/** Draws the frames tests paint and snapshot (TestFrame.pixel, Snapshot):
 *  one for every run on this page, its worker started on the first frame
 *  drawn and kept, so a run does not pay for a fresh CanvasKit and its fonts
 *  inside its first test's time limit. A failed load is tried again on the
 *  next request, and a worker that does not answer within
 *  RASTER_REQUEST_TIMEOUT_MS (under a test's limit) is stopped and replaced
 *  by the next request (raster.ts), so a hang fails one test, not every
 *  later one. */
let sharedRaster: Rasterizer | null = null;

/** One test's TestingContext and what it booted. */
interface TestScope {
  readonly context: TestingContext;
  /** The test's own UI environment (testing/sandbox.ts): what the test VM
   *  shows and keeps while it runs. The program it boots has its own. */
  readonly environment: ReturnType<typeof runSandbox>;
  /** The snapshots it took that were new or different, in order. */
  readonly snapshots: readonly SnapshotEntry[];
  /** End the program it booted (or is booting); idempotent. */
  dispose(): Promise<void>;
  /** Debug: the program's breakpoints changed (its program reads them when
   *  it compiles, and takes edits from then on). */
  setBreakpoints(byUnit: ReadonlyMap<string, readonly number[]>): void;
}

/** A stopped VM (debug): what break mode shows, and where to resume it. */
interface Stop {
  readonly pause: RunPause;
  readonly debugger: WrenDebugger;
  readonly vm: "test" | "program";
  /** A program stop: the pause the program host reported (the identity a
   *  ProgramFailure carries); `pause` is it with the waiting test added. */
  readonly origin?: RunPause;
}

export function runTests(opts: RunTestsOptions): TestRunHandle {
  let stopped = false;
  const isStopped = (): boolean => stopped;
  /** Wakes a run that is still waiting for the lock (stop()). */
  let stopWaiting: (() => void) | null = null;
  /** The test running now: what this run's test VMs' TestRun and Fake see, and what stop() ends. */
  let active: TestScope | null = null;
  /** What the running test has printed (null between tests). */
  let capturing: TestOutput | null = null;
  /** Ends the running interpret of the current file's VM (stop()). */
  let interruptCurrent: (() => void) | null = null;
  // The debugger (opts.debug): the current file's VM and the stop, in the
  // test VM or in the program it drives. While a VM is stopped, the page's
  // backstop timer waits (the watchdogs' clocks are held by the worker
  // clients): `holdBackstop` clears it, `rearmBackstop` starts it again on
  // resume.
  const breakpoints = new Map(opts.debug?.breakpoints ?? []);
  let debugVM: { vm: WrenVM; file: string } | null = null;
  let stoppedAt: Stop | null = null;
  /** Program error stops that were resumed: their sheet has been shown. */
  const shownErrors = new WeakSet<RunPause>();
  /** The message of a test-VM host call that just failed with one of those
   *  errors (a ProgramFailure whose `stop` is in `shownErrors`): the test
   *  VM's error stop with exactly this message is that failure seen again,
   *  and is passed over. Forgotten at the next stop, the next failed call
   *  and the end of the interpret, so a test that catches the failure
   *  (`Fiber.try`) and then fails otherwise still stops. */
  let echo: string | null = null;
  // Stepping across the test/program boundary (one session, two VMs):
  /** Step Into on a test line: the program's runs start as Step Into until
   *  either VM stops, so the first line of form code the call reaches stops. */
  let programStep = false;
  /** A stop of the test VM's own is pending: it was resumed with a step,
   *  or the runner paused it (`returnPause`). */
  let testPending = false;
  /** The runner paused the test VM for a step in the program: whichever
   *  way that step leaves the program's code (off a handler's end, Step
   *  Out), the test stops as the driver call returns, on the line after
   *  it — even inside a test helper that made the call. Reported as a step. */
  let returnPause = false;
  /** Continue was chosen in the program while a test stop was pending: that
   *  step or pause stop is passed over, so Continue continues the test too —
   *  unless the line has a breakpoint, or a Break is pending. */
  let skipTestStep = false;
  /** The user's Break (breakNow) is pending: never passed over. */
  let userBreak = false;
  const resetStepping = () => {
    programStep = testPending = returnPause = skipTestStep = userBreak = false;
  };
  let holdBackstop: (() => void) | null = null;
  let rearmBackstop: (() => void) | null = null;
  /** Whether an interpret is running on the current file's VM. */
  let interpreting = false;
  const raster = (sharedRaster ??= createRasterizer());
  const summary = { passed: 0, failed: 0, skipped: 0, newSnapshots: 0, ms: 0 };
  const started = performance.now();
  // Nothing reaches the caller after stop(): it may have closed its view.
  const problem = (p: TestProblem) => {
    if (!isStopped()) opts.onProblem?.(p);
  };
  const report = (r: TestResult) => {
    if (isStopped()) return;
    if (r.status === "pass") summary.passed++;
    else if (r.status === "fail") summary.failed++;
    else if (r.status === "skip") summary.skipped++;
    else summary.newSnapshots++;
    opts.onResult(r);
  };

  const ahead = runLock;
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  runLock = mine;
  if (runsPending++ > 0) opts.onWaiting?.();

  const done = (async (): Promise<TestSummary> => {
    await Promise.race([ahead, new Promise<void>((resolve) => (stopWaiting = resolve))]);
    stopWaiting = null;
    if (isStopped()) {
      // Stopped while waiting: nothing ran, and the runs behind this one
      // still wait for the one ahead.
      void ahead.then(() => {
        runsPending--;
        release();
      });
      summary.ms = Math.round(performance.now() - started);
      return summary;
    }
    try {
      return await runAll();
    } finally {
      runsPending--;
      release();
    }
  })();

  async function runAll(): Promise<TestSummary> {
    const resolved = await resolveLibraries(opts.project, opts.file ?? "", (path) =>
      promiseFrom(() => opts.libraries?.get(path) ?? null),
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
      if (isStopped()) break;
      if (!filtersFile(opts.filter, file.id)) continue;
      if (libraryFailure) {
        report({
          file: file.id,
          path: [],
          status: "fail",
          ms: 0,
          failure: { message: libraryFailure, line: null },
          output: [],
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
          output: [],
        });
      } finally {
        interruptCurrent = null;
      }
    }
    summary.ms = Math.round(performance.now() - started);
    return summary;
  }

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
    const hasTimedOut = (): boolean => timedOut;
    // The desktop services both VMs see, once per file: the test VM binds
    // them once; each test resets them.
    const fakes = createFakes({ strictDialogs: true, strictHttp: true, standIns: true });
    // The UI environment the file's top level shows things in; each test
    // has its own (`TestScope.environment`). Never the page's desktop.
    const fileSandbox = runSandbox(fakes.files);
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      // The file's top level draws as each test does (Fake.random).
      randomSeed: DEFAULT_RANDOM_SEED,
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
      // TestRun and Fake reach the running test from this VM alone.
      hosts: {
        bindings: [
          ...fakes.bindings,
          ...testContextBindings(() => active?.context ?? null),
          ...(opts.bindings ?? []),
        ],
        // A test reaches no desktop service the fakes do not stand in for.
        refuseUnfaked: "desktop",
        // What it shows (a window, a popover) and what its widgets keep or
        // read is the running test's own environment's.
        caller: () => ({ environment: (active?.environment ?? fileSandbox).environment }),
      },
      write: (text) => {
        capturing?.write("test", text);
        if (!isStopped()) opts.onOutput?.(text);
      },
      onError: (type, module, line, message) => void records.push({ type, module, line, message }),
      ...(opts.debug
        ? {
            onCallFailed: (_member: string, error: unknown, message: string) => {
              echo =
                error instanceof ProgramFailure &&
                error.stop !== null &&
                shownErrors.has(error.stop) &&
                message !== ""
                  ? message
                  : null;
            },
            debug: {
              stopOnErrors: true,
              onPause: (raw: WrenDebugPause) => {
                const d = debugVM?.vm.debugger;
                if (!d) return;
                const seen = echo;
                echo = null;
                if (seen !== null && raw.reason === "error" && isEcho(raw.message, seen)) {
                  d.resume("continue");
                  return;
                }
                const pause = testPause(raw, file.id);
                // The pause word outranks a breakpoint in the engine: a stop
                // on a breakpoint's line is that breakpoint's.
                const atBreakpoint =
                  pause.unit === file.id && (breakpoints.get(file.id) ?? []).includes(pause.line);
                const pending = raw.reason === "step" || raw.reason === "pause";
                const skip = skipTestStep && pending && !userBreak && !atBreakpoint;
                const reason =
                  pending && atBreakpoint
                    ? "breakpoint"
                    : raw.reason === "pause" && returnPause && !userBreak
                      ? "step"
                      : raw.reason;
                resetStepping();
                if (skip) {
                  d.resume("continue");
                  return;
                }
                enterStop({
                  pause: reason === pause.reason ? pause : { ...pause, reason },
                  debugger: d,
                  vm: "test",
                });
              },
            },
          }
        : {}),
      watchdog: {
        budgetMs,
        timers: {
          setTimeout: (fn) => setTimeout(fn, budgetMs),
          clearTimeout: (handle) => {
            clearTimeout(handle as ReturnType<typeof setTimeout>);
          },
        },
        onNotResponding: (control) => {
          timedOut = true;
          control.end();
        },
      },
    }).catch((e: unknown) => {
      endSandbox(fileSandbox.environment);
      throw e;
    });
    if (opts.debug) {
      vm.debugger?.setBreakpoints(breakpoints.get(file.id) ?? []);
      debugVM = { vm, file: file.id };
    }
    let wake: ((outcome: Outcome) => void) | null = null;
    interruptCurrent = () => wake?.({ kind: "stopped" });

    /** One interpret, raced against the page timer and stop(). Either of
     *  those disposes the VM; a rejected interpret (the worker died) is an
     *  outcome too, never a rejection of `done`. */
    async function guarded(source: string, library: boolean): Promise<Outcome> {
      if (isStopped()) return { kind: "stopped" };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const options = {
        ...(library ? { library: true } : {}),
        ...(opts.debug ? { debug: true } : {}),
      };
      interpreting = true;
      const outcome = await Promise.race<Outcome>([
        vm.interpret(source, options).then(
          (rc): Outcome => ({ kind: "done", rc }),
          (error: unknown): Outcome => ({ kind: "dead", message: errorText(error) }),
        ),
        new Promise<Outcome>((resolve) => {
          const arm = () => {
            clearTimeout(timer);
            timer = setTimeout(
              () => {
                // The watchdog judged the VM computing and sent End: give the
                // End time to land rather than racing it.
                if (hasTimedOut())
                  timer = setTimeout(
                    () => {
                      resolve({ kind: "timeout" });
                    },
                    Math.max(END_ACK_FLOOR_MS, budgetMs),
                  );
                else resolve({ kind: "timeout" });
              },
              budgetMs + Math.max(BACKSTOP_GRACE_FLOOR_MS, budgetMs),
            );
          };
          arm();
          holdBackstop = () => {
            clearTimeout(timer);
          };
          rearmBackstop = arm;
        }),
        new Promise<Outcome>((resolve) => {
          wake = resolve;
        }),
      ]);
      clearTimeout(timer);
      interpreting = false;
      holdBackstop = rearmBackstop = null;
      stoppedAt = null;
      echo = null;
      resetStepping();
      wake = null;
      if (outcome.kind === "timeout" || outcome.kind === "stopped") vm.dispose().catch(() => {});
      return outcome;
    }

    /** A file-level failure (path []) and its Problems entry. */
    const failFile = (message: string, line: number | null, problemFile: string | null) => {
      problem({ file: problemFile, line, message });
      report({
        file: file.id,
        path: [],
        status: "fail",
        ms: 0,
        failure: { message, line },
        output: [],
      });
    };

    /** Why an interpret that did not come back ended. */
    const lost = (outcome: Outcome) =>
      outcome.kind === "dead"
        ? `The test VM stopped: ${outcome.message}`
        : `Timed out after ${String(budgetMs)} ms`;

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
      const message = hasTimedOut()
        ? `Timed out after ${String(budgetMs)} ms`
        : (records.find((r) => r.type === 1)?.message ?? records.at(0)?.message ?? "failed");
      problem({ file: file.id, line: lineOf(records), message });
    }

    try {
      // Inside the try: a throwing onVM still ends the VM and its sandbox.
      opts.onVM?.(vm, file);
      const source = projectSource(runnable).source;
      timedOut = false;
      const project = await guarded(source, true);
      if (project.kind === "stopped") return;
      if (project.kind !== "done") {
        failFile(
          project.kind === "dead"
            ? `The test VM stopped while loading the project: ${project.message}`
            : `The project's top level timed out after ${String(budgetMs)} ms`,
          null,
          null,
        );
        return;
      }
      if (project.rc !== 0) {
        const first = records.find((r) => r.type === 0) ?? records.at(0);
        const message = hasTimedOut()
          ? `The project's top level timed out after ${String(budgetMs)} ms`
          : `The project does not compile: ${first?.message ?? "unknown error"}`;
        {
          failFile(message, null, null);
          return;
        }
      }
      records = [];
      timedOut = false;
      const loaded = await guarded(file.code, false);
      if (loaded.kind === "stopped") return;
      if (loaded.kind !== "done") {
        failFile(lost(loaded), lineOf(records), file.id);
        return;
      }
      if (loaded.rc !== 0) {
        const first = records.find((r) => r.type === 0) ?? records.find((r) => r.type === 1);
        const message = hasTimedOut()
          ? `Timed out after ${String(budgetMs)} ms`
          : (first?.message ?? "The test file failed to load.");
        {
          failFile(message, lineOf(records), file.id);
          return;
        }
      }
      for (let s = 0; s < plans.length; s++) {
        const plan = defined(plans[s], "required plans[s]");
        const timeoutMs = plan.timeout ?? opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
        budgetMs = timeoutMs;
        let ran = false;
        // Increasing index order: the module reports sections as it reaches
        // the first test after them.
        for (const t of [...plan.tests].sort((a, b) => a.index - b.index)) {
          if (isStopped()) return;
          if (!matchesFilter(t.path, opts.filter, file.id)) continue;
          if (notRun !== null) {
            report(
              t.skip
                ? { file: file.id, path: t.path, status: "skip", ms: 0, output: [] }
                : {
                    file: file.id,
                    path: t.path,
                    status: "fail",
                    ms: 0,
                    failure: { message: notRun, line: null },
                    output: [],
                  },
            );
            continue;
          }
          ran = true;
          fakes.reset();
          const output = new TestOutput();
          const scope = testScope(fakes, timeoutMs, output, `${file.name}: ${t.path.join(" › ")}`);
          active = scope;
          capturing = output;
          try {
            const begun = performance.now();
            if (t.skip) {
              // The reporter hears the skip.
              await reporterCall(`TestieHost_.run_(${String(s)}, ${String(t.index)})`);
              if (isStopped()) return;
              report({
                file: file.id,
                path: t.path,
                status: "skip",
                ms: 0,
                output: output.close(),
              });
              continue;
            }
            records = [];
            expectRecord = null;
            timedOut = false;
            // Each test's own Random.new()s count afresh from the default seed,
            // so a test draws the same numbers whichever tests ran before it.
            const unseeded = await vm.setRandomSeed(fakes.random.seed()).then(
              () => null,
              (error: unknown) => errorText(error),
            );
            if (unseeded !== null) {
              report({
                file: file.id,
                path: t.path,
                status: "fail",
                ms: 0,
                failure: {
                  message: `Could not seed the test's random numbers: ${unseeded}`,
                  line: null,
                },
                output: output.close(),
              });
              continue;
            }
            const outcome = await guarded(
              `TestieHost_.run_(${String(s)}, ${String(t.index)})`,
              true,
            );
            // The interrupted test is not reported: it neither passed nor failed.
            if (outcome.kind === "stopped") return;
            const ms = Math.round(performance.now() - begun);
            if (outcome.kind === "done" && outcome.rc === 0) {
              const isNew = scope.snapshots.some((x) => x.status === "new");
              report({
                file: file.id,
                path: t.path,
                status: isNew ? "new-snapshot" : "pass",
                ms,
                output: output.close(),
                ...snapshotsOf(scope),
              });
              continue;
            }
            if (outcome.kind !== "done") {
              // The VM is gone: no failed_, and the file's other tests cannot run.
              const failure: TestFailure = {
                message: lost(outcome),
                line: lineOf(records),
                ...stackOf(records),
              };
              report({
                file: file.id,
                path: t.path,
                status: "fail",
                ms,
                failure,
                output: output.close(),
                ...snapshotsOf(scope),
              });
              notRun =
                outcome.kind === "timeout"
                  ? "Not run: an earlier test in this file timed out"
                  : "Not run: the test VM stopped";
              continue;
            }
            const message = hasTimedOut()
              ? `Timed out after ${String(timeoutMs)} ms`
              : (records.find((r) => r.type === 1)?.message ?? records.at(0)?.message ?? "failed");
            const matched = expectRecord as ExpectRecord | null;
            const failure: TestFailure = {
              message,
              line: lineOf(records),
              ...stackOf(records),
              ...(matched && !hasTimedOut()
                ? {
                    matcher: matched.matcher,
                    ...(matched.expected !== null ? { expected: matched.expected } : {}),
                    ...(matched.actual !== null ? { actual: matched.actual } : {}),
                  }
                : {}),
            };
            // The reporter hears it and afterEach runs: the module reads the
            // failure back from "testing.failure". Reported after, so the
            // result's output includes what afterEach printed.
            lastFailure = failure;
            await reporterCall(`TestieHost_.failed_(${String(s)}, ${String(t.index)})`);
            lastFailure = null;
            report({
              file: file.id,
              path: t.path,
              status: "fail",
              ms,
              failure,
              output: output.close(),
              ...snapshotsOf(scope),
            });
          } finally {
            // After the test's last interpret (failed_ ran its afterEach).
            active = null;
            capturing = null;
            output.close();
            await scope.dispose();
            fakes.reset();
          }
        }
        if (isStopped()) return;
        if (ran && notRun === null) await reporterCall(`TestieHost_.finish_(${String(s)})`);
      }
    } finally {
      if (debugVM?.vm === vm) debugVM = null;
      stoppedAt = null;
      // Not awaited: the next file need not wait for this thread to exit.
      vm.dispose().catch(() => {});
      endSandbox(fileSandbox.environment);
    }
  }

  /** One test's context: `TestRun.start()` boots the project in a program
   *  VM sharing the file's fakes and answers the startup form's driver (the
   *  same one again later in the test, until the program has ended: then
   *  it boots a fresh one); `TestRun.open(name)` boots it with that form as
   *  the startup, or shows that form on the program already running. One
   *  form is one driver (createFormDriver), so one TestWindow handle. A
   *  program ends when a step leaves no form loaded and no window open: its timers
   *  stop with its session (`endWhenClosed`); its observations remain until
   *  the next boot. */
  function testScope(fakes: Fakes, budgetMs: number, output: TestOutput, label: string): TestScope {
    // The program's lifetime is the test's: ending the scope ends a program
    // still booting too (its start rejects), so nothing it put in place —
    // its VM, its timer host, its UI environment — outlives the test.
    const lifetime = new AbortController();
    const environment = runSandbox(fakes.files);
    // A terminal project's Main.run() runs attached to the fakes' terminal
    // (TestRun.terminal); it shows no form, so TestRun.start() refuses it.
    const terminalProject = opts.project.project.app.kind === "terminal";
    let booting: Promise<ProgramHost> | null = null;
    let disposing: Promise<void> | null = null;
    /** Debug: the program's stop controls, once it has stopped (a stop in
     *  its startup comes before `booting` settles). */
    let control: ProgramDebug | null = null;
    const boot = (form?: string): Promise<ProgramHost> =>
      (booting ??= startProgramHost(opts.project, {
        fakes,
        thread: "worker",
        signal: lifetime.signal,
        ...(opts.file ? { file: opts.file } : {}),
        ...(opts.libraries ? { libraries: opts.libraries } : {}),
        ...(form !== undefined ? { startup: { form } } : {}),
        endWhenClosed: true,
        // The program under test gets the same sandbox as the test VM.
        refuseUnfaked: "desktop",
        ...(terminalProject ? { attachTerminal: true } : {}),
        watchdog: {
          budgetMs,
          onNotResponding: (control) => {
            control.end();
          },
        },
        // Debug Test: the program stops at its own breakpoints and errors,
        // while the test waits on it inside a driver call.
        ...(opts.debug
          ? {
              debug: {
                breakpoints: () => new Map(breakpoints),
                ready: (d: ProgramDebug) => {
                  control = d;
                },
                stepInto: () => programStep,
                onPause: (pause: RunPause, d: ProgramDebug) => {
                  echo = null;
                  programStep = false;
                  enterStop({
                    pause: { ...pause, waiting: label },
                    debugger: d.debugger,
                    vm: "program",
                    origin: pause,
                  });
                },
              },
            }
          : {}),
        write: (text) => {
          output.write("program", text);
          if (!isStopped()) opts.onOutput?.(text);
        },
      }));
    /** The program gone (bounded: a teardown that hangs does not hold the run). */
    const ended = async (program: Promise<ProgramHost>): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        program.then(
          (host) => host.dispose(),
          () => {},
        ),
        new Promise<void>((resolve) => (timer = setTimeout(resolve, END_ACK_FLOOR_MS))),
      ]);
      clearTimeout(timer);
    };
    /** The program running now: null when none was booted, or the one
     *  booted has ended (no form left loaded, no window open), which is
     *  disposed so the next boot starts a fresh one. */
    const running = async (): Promise<ProgramHost | null> => {
      if (booting === null) return null;
      const host = await booting;
      if (!host.hasEnded()) return host;
      const gone = booting;
      booting = null;
      control = null;
      await ended(gone);
      return null;
    };
    const snapshots: SnapshotEntry[] = [];
    const context: TestingContext = {
      fakes,
      async snapshot(frame, name): Promise<SnapshotComparison> {
        const store = opts.snapshots;
        if (!store) throw new Error("Snapshots need a project to keep them in.");
        checkSnapshotName(name);
        const size = { width: frame.width, height: frame.height };
        const image = await raster.rasterize(frame.commands, size, "light");
        const found = await matchSnapshot(store, raster, name, image);
        if (found.status !== "match")
          snapshots.push({
            name,
            status: found.status,
            expected: found.expected,
            actual: found.actual,
            diff: found.diff,
            differing: found.differing,
            regions: found.regions,
          });
        return {
          status: found.status,
          differing: found.differing,
          width: found.actual.width,
          height: found.actual.height,
          expected: found.expected && {
            width: found.expected.width,
            height: found.expected.height,
          },
        };
      },
      async start(): Promise<FormDriver> {
        if (terminalProject)
          throw new Error(
            "TestRun.start(): this project runs in a terminal and shows no form; start it with TestRun.terminal().",
          );
        const host = (await running()) ?? (await boot());
        // A Main.run() startup has no startup form: the first form it
        // showed, else the first window code built (spec deviation 11a).
        if (opts.project.project.startup !== STARTUP_MAIN)
          return createFormDriver(host, host.startupTarget(), raster);
        const form = itemAt(host.shownForms(), 0);
        if (form !== undefined) return createFormDriver(host, form, raster);
        const index = host.windows.findIndex((_, i) => host.windowOpen(i));
        if (index < 0) throw new Error("TestRun.start(): the program showed no window.");
        return createWindowDriver(host, index, raster);
      },
      async terminal(): Promise<void> {
        if (!terminalProject)
          throw new Error(
            "TestRun.terminal(): this project does not run in a terminal; start it with TestRun.start().",
          );
        if (!(await running())) await boot();
      },
      async open(form: string): Promise<FormDriver> {
        const host = await running();
        if (host === null) return createFormDriver(await boot(form), form, raster);
        return createFormDriver(host, form, raster).open(form);
      },
      async tell(verb: string, args: JsonValue): Promise<JsonValue> {
        const host = (await running()) ?? (await boot());
        const answer = await host.tell(verb, args);
        await host.settled();
        return (answer ?? null) as JsonValue;
      },
    };
    return {
      context,
      environment,
      snapshots,
      setBreakpoints(byUnit) {
        // From its debugger's start on (before any of its code runs);
        // a program not yet that far reads them when it compiles.
        control?.setBreakpoints(byUnit);
      },
      dispose() {
        lifetime.abort();
        // Ended either way: a running program is disposed by the abort, a
        // booting one tears down at its next step. Waited for (bounded), so
        // the next test starts on a clean desktop.
        return (disposing ??= (booting ? ended(booting) : Promise.resolve()).then(() => {
          endSandbox(environment.environment);
        }));
      },
    };
  }

  /** A test's new and different snapshots, as its result carries them
   *  (nothing when there are none). */
  function snapshotsOf(scope: TestScope): { snapshots?: readonly SnapshotEntry[] } {
    return scope.snapshots.length ? { snapshots: [...scope.snapshots] } : {};
  }

  /** The stack frames in the test file, innermost first, as a failure's
   *  `stack` (nothing when there are none). */
  function stackOf(records: readonly ErrorRecord[]): { stack?: readonly TestStackFrame[] } {
    const stack = records
      .filter((r) => r.type === 2 && r.module === "main" && r.line > 0)
      .map((r) => ({ line: r.line, fn: r.message }));
    return stack.length ? { stack } : {};
  }

  /** The innermost stack frame in the test file ("main" is the caller's source). */
  function lineOf(records: readonly ErrorRecord[]): number | null {
    const frame = records.find((r) => r.type === 2 && r.module === "main" && r.line > 0);
    if (frame) return frame.line;
    const compile = records.find((r) => r.type === 0 && r.module === "main" && r.line > 0);
    return compile ? compile.line : null;
  }

  /** A VM stopped (debug): the backstop waits, and the caller hears it.
   *  At most one VM is ever stopped (the program runs only while the test
   *  VM waits on it, and the reverse). A second stop breaks that: it is
   *  reported as a problem and let go at once, never put in place of the
   *  first, which would leave that VM stopped with nothing to resume it. */
  function enterStop(stop: Stop): void {
    const held = stoppedAt;
    if (held) {
      const message =
        `Debug Test: the ${stop.vm} VM stopped at line ${String(stop.pause.line)} while the ` +
        `${held.vm} VM was already stopped; it was continued without stopping.`;
      console.error(`[wrench-tests] ${message}`);
      problem({ file: null, line: null, message });
      stop.debugger.resume("continue");
      return;
    }
    holdBackstop?.();
    stoppedAt = stop;
    if (!isStopped()) opts.debug?.onPause(stop.pause);
  }

  const debug: TestRunDebug | null = opts.debug
    ? {
        resume(action) {
          const stop = stoppedAt;
          if (!stop) return;
          stoppedAt = null;
          // The program's error unwinds now and fails the driver call: the
          // test VM's own stop for that failure is not a second sheet.
          if (stop.origin && stop.pause.reason === "error") shownErrors.add(stop.origin);
          if (stop.vm === "test") {
            // Step Into a driver call goes on into the form code it runs.
            programStep = action === "stepInto";
            testPending = action !== "continue";
            returnPause = skipTestStep = false;
          } else if (action === "continue") {
            // Continue continues the test too, past a stop it had pending.
            skipTestStep = testPending;
          } else {
            // A step in the program: when it leaves the program's code the
            // test stops as the driver call returns (wren_host.c reads the
            // pause then), on the line after the call.
            if (!returnPause) debugVM?.vm.debugger?.pause();
            returnPause = testPending = true;
            skipTestStep = false;
          }
          stop.debugger.resume(action);
          rearmBackstop?.();
        },
        breakNow() {
          if (!debugVM || !interpreting || stoppedAt) return false;
          // The user's Break: never passed over by a later Continue.
          userBreak = testPending = true;
          debugVM.vm.debugger?.pause();
          return true;
        },
        setBreakpoints(byUnit) {
          breakpoints.clear();
          for (const [unit, lines] of byUnit) breakpoints.set(unit, lines);
          if (debugVM) debugVM.vm.debugger?.setBreakpoints(breakpoints.get(debugVM.file) ?? []);
          active?.setBreakpoints(new Map(breakpoints));
        },
        evaluate(source, frame, expression) {
          const d = stoppedAt?.debugger;
          return d
            ? d.evaluate(source, { frame, ...(expression !== undefined ? { expression } : {}) })
            : Promise.resolve({ ok: false, kind: "runtime", message: "No test is stopped." });
        },
        children(ref) {
          const d = stoppedAt?.debugger;
          return d ? d.children(ref) : Promise.resolve([]);
        },
        paused: () => stoppedAt?.pause ?? null,
      }
    : null;

  return {
    done,
    debug,
    // Ends the run now: the current VM is disposed, the test it was running
    // is not reported (it neither passed nor failed), and nothing after it
    // runs — no further test, no finish_, no further file.
    stop() {
      stopped = true;
      stopWaiting?.();
      interruptCurrent?.();
      void active?.dispose();
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
