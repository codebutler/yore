// The contract between `system/testing` (TestRun, TestForm, Fake.*) and the
// test runner that drives a program's forms. The runner lives in sdk/wren
// (sdk/wren/runtime/testing/runner.ts), which sdk/system may not import, so it
// installs itself here with `setTestingHost` and the Wren-facing classes only
// ever call `currentTest()`. Nothing is installed at import: outside a running
// test every TestRun and Fake member aborts with NO_TEST.

import { YoreError } from "../../../std/errors.ts";
import type { Widget } from "../../../gui/toolkit.ts";
import type { DriverModifiers } from "../../testing.ts";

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

/** Installed by the test runner (sdk/wren/runtime/testing/runner.ts). */
export function setTestingHost(fn: (() => TestingContext | null) | null): void {
  provider = fn;
}

/** The provider installed now (a runner restores it when its run ends). */
export function testingHost(): (() => TestingContext | null) | null {
  return provider;
}

/** The test running now; throws when none is (TestRun and Fake work only inside a test). */
export function currentTest(): TestingContext {
  const cx = provider?.();
  if (!cx) throw new YoreError("TestRun and Fake work only inside a running test.", "NO_TEST");
  return cx;
}
