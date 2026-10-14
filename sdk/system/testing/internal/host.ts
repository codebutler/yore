// The contract between `system/testing` (TestRun, TestForm, Fake.*) and the
// test runner that drives a program's forms. The runner lives in sdk/wren
// (sdk/wren/runtime/testing/runner.ts), which sdk/system may not import, so
// the Wren-facing classes only ever call `currentTest()`, and the runner
// reaches them through `runInTest`: its own bindings of TestRun and Fake,
// bound into the test VM alone (context-bindings.ts), run each member inside
// the test's context. Nothing is installed page-wide, so every other VM on
// the page — a script, a droplet, a running app — gets NO_TEST, also while a
// run is active. `setTestingHost` is for TypeScript tests (and the Help
// examples' harness) that call the classes with no VM in between.

import { YoreError } from "../../../std/errors.ts";
import type { Widget } from "../../../gui/toolkit.ts";
import type { DriverModifiers } from "../../testing.ts";
import type { PainterCommand } from "../../../platform/drawing/recording-surface.ts";

/** One frame of a Canvas, as a test reads it (`FormDriver.paint`). */
export interface FrameData {
  /** What the canvas's Paint handler drew, one value per Painter call. */
  readonly commands: readonly PainterCommand[];
  /** The painter's size, in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** The frame's pixel at (x, y), drawn in the light theme: [r, g, b, a],
   *  0–255. Throws outside the frame. */
  pixel(x: number, y: number): Promise<[number, number, number, number]>;
}

/** One form of the program under test, as the test drives it. */
export interface FormDriver {
  /** The form's name (Form1). */
  readonly name: string;
  /** The named control's live widget; throws `Form1 has no control "x"`. */
  lookup(name: string): Widget;
  /** Whether the form is on screen. */
  isShown(): boolean;
  click(name: string): Promise<void>;
  doubleClick(name: string): Promise<void>;
  type(name: string, text: string): Promise<void>;
  press(key: string, modifiers?: DriverModifiers): Promise<void>;
  select(name: string, value: string): Promise<void>;
  drag(from: string, to: string): Promise<void>;
  pointer(name: string, phase: "down" | "move" | "up", x: number, y: number): Promise<void>;
  /** One frame of the named Canvas: its form's Paint handler run with a
   *  painter that records, at the canvas's own size. */
  paint(name: string): Promise<FrameData>;
  /** Move the program's clock on: its timers due by then fire, in order. */
  advance(ms: number): Promise<void>;
  close(): Promise<void>;
  /** Another form of the same running program. */
  open(form: string): Promise<FormDriver>;
}

/** The fake desktop services a test reads and arranges: the views the
 *  `Fake.*` classes call. The runner's fakes (sdk/wren/runtime/testing/
 *  fakes.ts `createFakes`) satisfy this structurally. */
export interface FakeSet {
  readonly files: {
    read(path: string): string | null;
    write(path: string, text: string): void;
    exists(path: string): boolean;
    list(folder: string): readonly string[];
  };
  readonly dialogs: {
    answer(match: string, choice: string | boolean | null): void;
    shown(): readonly string[];
  };
  readonly http: {
    respond(url: string, body: string, status?: number): void;
    requests(): readonly string[];
  };
  readonly clock: {
    now(): number;
    set(epochMs: number): void;
    advance(ms: number): Promise<void>;
  };
  readonly clipboard: { text: string };
  readonly audio: { played(): readonly Record<string, unknown>[] };
  readonly printer: {
    pages(): readonly { readonly pages: readonly (readonly { readonly text: string }[])[] }[];
  };
}

/** The test running now, as the runner sees it. */
export interface TestingContext {
  /** Boot the project (once per test) and drive its startup form. */
  start(): Promise<FormDriver>;
  /** Boot the project with `form` as its startup form and drive it. */
  open(form: string): Promise<FormDriver>;
  readonly fakes: FakeSet;
}

let provider: (() => TestingContext | null) | null = null;
/** The context `runInTest` is running a member in, or null. */
let scoped: TestingContext | null = null;

/** A page-wide provider, for TypeScript tests and the Help examples' harness.
 *  The test runner never installs one: it binds `runInTest` into its test VM. */
export function setTestingHost(fn: (() => TestingContext | null) | null): void {
  provider = fn;
}

/** The provider installed now. */
export function testingHost(): (() => TestingContext | null) | null {
  return provider;
}

/** What TestRun and Fake abort with outside a running test. */
export function noTest(): YoreError {
  return new YoreError("TestRun and Fake work only inside a running test.", "NO_TEST");
}

/**
 * Run `fn` (one TestRun or Fake member) with `cx` as the running test.
 *
 * The scope lasts while `fn` runs synchronously: it is restored before `fn`'s
 * promise settles. That is enough because every member of
 * sdk/system/testing.ts calls `currentTest()` before its first `await`
 * (TestRun.start/open read it to call `start`/`open`; each Fake getter reads
 * it in `oneEach`); TestForm and TestApp hold their driver and never read it.
 * A member that awaited before reading it would see no test (NO_TEST).
 */
export function runInTest<T>(cx: TestingContext, fn: () => T): T {
  const previous = scoped;
  scoped = cx;
  try {
    return fn();
  } finally {
    scoped = previous;
  }
}

/** The test running now; throws when none is (TestRun and Fake work only inside a test). */
export function currentTest(): TestingContext {
  const cx = scoped ?? provider?.();
  if (!cx) throw noTest();
  return cx;
}
