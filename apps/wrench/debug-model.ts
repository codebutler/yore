// Wrench debugger (F18) — the pure half: the breakpoints of one project
// window, the Call Stack's rows and the Locals tree's nodes for a stop.
// Headless (bun-tested); the widgets live in debug-view.ts, the VM side in
// runtime.ts.
//
// Breakpoints are per file (a form's or module's own line numbers) and
// belong to the project WINDOW for the session: they survive End, Restart
// and closing a Code tab, but are not saved in the .wrench file. VB6 kept
// them per session too, and storing them would make every F9 a document
// edit (dirty flag, undo, a save) of a file that did not change.

import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import type { TreeNode } from "../../sdk/gui/toolkit.ts";
import type { WrenDebugVariable, WrenValueRef } from "../../sdk/wren/index.ts";
import type { RunFrame, RunPause, RuntimeErrorChoice } from "../../sdk/wren/runtime/runtime.ts";

export type BreakpointMap = ReadonlyMap<string, readonly number[]>;

export interface BreakpointStore {
  /** Every file's breakpoint lines (sorted), by form or module id. */
  readonly lines: ReadSignal<BreakpointMap>;
  of(unit: string): readonly number[];
  toggle(unit: string, line: number): void;
  /** Replace one file's set (an edit moved them). */
  set(unit: string, lines: readonly number[]): void;
  /** Forget a file (it was removed from the project). */
  drop(unit: string): void;
  clear(): void;
}

const NONE: readonly number[] = [];

export function createBreakpointStore(): BreakpointStore {
  const lines = signal<BreakpointMap>(new Map());
  const write = (unit: string, next: readonly number[]) => {
    const map = new Map(lines.get());
    const sorted = [...new Set(next.filter((n) => Number.isInteger(n) && n > 0))].sort(
      (a, b) => a - b,
    );
    const before = map.get(unit) ?? NONE;
    if (before.length === sorted.length && before.every((n, i) => n === sorted[i])) return;
    if (sorted.length) map.set(unit, sorted);
    else map.delete(unit);
    lines.set(map);
  };
  const store: BreakpointStore = {
    lines,
    of: (unit) => lines.get().get(unit) ?? NONE,
    toggle(unit, line) {
      const current = store.of(unit);
      write(unit, current.includes(line) ? current.filter((n) => n !== line) : [...current, line]);
    },
    set: write,
    drop(unit) {
      write(unit, []);
    },
    clear() {
      if (lines.get().size) lines.set(new Map());
    },
  };
  return store;
}

// ── Call Stack ────────────────────────────────────────────────────────────

export interface StackRow {
  readonly id: string;
  readonly label: string;
  /** The frame (RunFrame.index) a click selects; null for collapsed
   *  library frames. */
  readonly frame: number | null;
}

/** "button1_Click()" → "button1_Click"; "(script)" stays. */
function procedureName(fn: string): string {
  return fn.startsWith("(") ? fn : fn.replace(/\(.*\)$/, "");
}

/** How a frame reads in the Call Stack and the error sheet:
 *  `Form1.button1_Click` (line 12), `Contacts (top level)`. */
export function frameLabel(frame: RunFrame, unitName: (unit: string) => string): string {
  const lib = frame.imported;
  if (lib)
    return `${lib.title} › ${lib.module}${frame.function === "(script)" ? " (top level)" : `.${procedureName(frame.function)}`}, line ${String(frame.line)}`;
  if (frame.library || !frame.unit) return "[Library code]";
  const name = unitName(frame.unit);
  return frame.function === "(script)"
    ? `${name} (top level), line ${String(frame.line)}`
    : `${name}.${procedureName(frame.function)}, line ${String(frame.line)}`;
}

/** Innermost first; each run of library frames (Wren's stdlib, Wrench's
 *  prelude, core) is one "[Library code]" row. A frame in a project this one
 *  imports is a row of its own: that is code someone wrote. */
export function stackRows(pause: RunPause, unitName: (unit: string) => string): StackRow[] {
  const rows: StackRow[] = [];
  for (const frame of pause.frames) {
    if (frame.library && !frame.imported) {
      if (rows[rows.length - 1]?.frame === null) continue;
      rows.push({ id: `lib${String(frame.index)}`, label: "[Library code]", frame: null });
      continue;
    }
    rows.push({
      id: `f${String(frame.index)}`,
      label: frameLabel(frame, unitName),
      frame: frame.index,
    });
  }
  // Under Debug Test, a stop in the program: the test waiting on it is the
  // last row. Its frames are not available while it waits inside a driver
  // call, so the row cannot be selected.
  if (pause.waiting !== undefined)
    rows.push({ id: "waiting", label: `${pause.waiting} (waiting on the program)`, frame: null });
  return rows;
}

/** The frame a stop shows first: the innermost one of the user's code. */
export function firstUserFrame(pause: RunPause): number {
  return pause.frames.find((f) => !f.library)?.index ?? 0;
}

// ── Locals ───────────────────────────────────────────────────────────────
// Node ids name the value: "f<frame>.<index>" (a frame's variable) or
// "g.<index>" (a top-level variable), then "/<child>" per level.

export const GLOBALS_NODE = "globals";
const PLACEHOLDER = "…";

export function frameKey(frame: number, index: number): string {
  return `f${String(frame)}.${String(index)}`;
}

export function globalKey(index: number): string {
  return `g.${String(index)}`;
}

/** The value a Locals node id names, or null for anything else. */
export function refOfKey(key: string): WrenValueRef | null {
  const [head, ...rest] = key.split("/");
  if (head === undefined) return null;
  const path = rest.map(Number);
  if (path.some((n) => !Number.isInteger(n) || n < 0)) return null;
  const frame = /^f(\d+)\.(\d+)$/.exec(head);
  if (frame) {
    const frameId = frame[1];
    const index = frame[2];
    if (frameId === undefined || index === undefined) return null;
    return { root: { kind: "frame", frame: Number(frameId), index: Number(index) }, path };
  }
  const global = /^g\.(\d+)$/.exec(head);
  const index = global?.[1];
  if (index !== undefined) return { root: { kind: "global", index: Number(index) }, path };
  return null;
}

/** The program's class for a class the runtime reports: a window's run class
 *  (`Window1__Run_`), its base (`Window1__Window_`) and an Edit and Continue swap
 *  (`Window1__Swap2`) are the window's class, `Window1`. */
export function programClassName(type: string): string {
  return type.replace(/__(?:Run_|Window_|Swap\d+)$/, "");
}

/** A value as the debugger shows it after its name: `as Contact =
 *  Contact(Ada)`, its class as a program would write it. A class object has
 *  no type a program writes, so it is `= Contacts`. */
export function typedValue(type: string | null, value: string): string {
  // The VM writes an object as `instance of <its class>`: the run class too.
  const text = value.replace(
    /^instance of (\w+)$/,
    (_, cls: string) => `instance of ${programClassName(cls)}`,
  );
  return type && type !== "Class" && !type.endsWith(" metaclass")
    ? `as ${programClassName(type)} = ${text}`
    : `= ${text}`;
}

export function variableLabel(v: WrenDebugVariable): string {
  return `${v.name} ${typedValue(v.type, v.value)}`;
}

/** A value's node; its children come from `loaded` once expanded (until
 *  then one placeholder row keeps the expand arrow). */
export function valueNode(
  key: string,
  v: WrenDebugVariable,
  loaded: ReadonlyMap<string, readonly WrenDebugVariable[]>,
): TreeNode {
  if (v.children <= 0) return { id: key, label: variableLabel(v) };
  const children = loaded.get(key);
  return {
    id: key,
    label: variableLabel(v),
    children: children
      ? children.map((child, i) => valueNode(`${key}/${String(i)}`, child, loaded))
      : [{ id: `${key}/${PLACEHOLDER}`, label: PLACEHOLDER, muted: true }],
  };
}

/** The Locals tree for frame `frame` of a stop: its variables, then a
 *  Globals branch with the project's own top-level variables. */
export function localsNodes(
  pause: RunPause,
  frame: number,
  loaded: ReadonlyMap<string, readonly WrenDebugVariable[]>,
): TreeNode[] {
  const vars = pause.frames.find((f) => f.index === frame)?.variables ?? [];
  const nodes = vars.map((v, i) => valueNode(frameKey(frame, i), v, loaded));
  // Edit and Continue compiles each swap as `Name__SwapN`. Those classes are
  // the debugger's, not the project's globals.
  const globals = pause.globals
    .map((v, i) => ({ v, i }))
    .filter(({ v }) => !/__Swap\d+$/.test(v.name));
  if (globals.length)
    nodes.push({
      id: GLOBALS_NODE,
      label: "Globals",
      children: globals.map(({ v, i }) => valueNode(globalKey(i), v, loaded)),
    });
  return nodes;
}

// ── Debug Test stops ─────────────────────────────────────────────────────
// A test's stop goes where a Run's does: a breakpoint or step straight into
// break mode; an error (a failing Expect) first asks the Run-time error
// sheet — End stops the test run, Debug enters break mode at the line,
// Continue lets the test fail.

/** "In Test1.test(_,_) block argument at line 9 of Test1." — the sheet's
 *  second line, as a Run words it. */
export function stopWhere(pause: RunPause, unitName: (unit: string) => string): string {
  const frame = pause.frames.find((f) => !f.library);
  if (!frame) return "In the test.";
  const name = frame.unit ? unitName(frame.unit) : "";
  const fn = `${name ? `${name}.` : ""}${frame.function.replace(/\(.*\)$/, "")}`;
  const loc = pause.unit ? ` at line ${String(pause.line)} of ${unitName(pause.unit)}` : "";
  return `In ${fn}${loc}.`;
}

export interface TestStopActions {
  /** The Run-time error sheet (askRuntimeError). */
  ask(message: string, where: string): Promise<RuntimeErrorChoice>;
  /** Enter break mode at this stop. */
  enterBreak(pause: RunPause): void;
  /** Let the test go on (an error then fails it). */
  resume(): void;
  /** End the test run. */
  end(): void;
  /** Still the stop the sheet was asked for (the run was not stopped or replaced). */
  current(): boolean;
}

/** One stop of a debugged test, handled as a Run's stop is. */
export async function handleTestStop(
  pause: RunPause,
  unitName: (unit: string) => string,
  act: TestStopActions,
): Promise<void> {
  if (pause.reason !== "error") {
    act.enterBreak(pause);
    return;
  }
  const choice = await act.ask(pause.message ?? "Error", stopWhere(pause, unitName));
  if (!act.current()) return;
  if (choice === "end") act.end();
  else if (choice === "debug") act.enterBreak(pause);
  else act.resume();
}

// ── One debug session per window ──────────────────────────────────────────

/** What a project window is running: a program (a Run, starting or
 *  started) and whether a Debug Test run is under way. */
export interface DebugSessions {
  readonly run: boolean;
  readonly debugTest: boolean;
}

/** One debugger per window: a Debug Test is refused while the program
 *  runs, and Start (F5, Step Into) while a test is being debugged. The
 *  Output line that says why, or null when `want` may start. */
export function refuseDebugSession(want: "run" | "debug-test", s: DebugSessions): string | null {
  if (want === "debug-test" && s.run)
    return "// Debug Test is not available while the program runs. End it first.";
  if (want === "run" && s.debugTest)
    return "// Start is not available while a test is being debugged. End it first.";
  return null;
}

/** What End ends: the Debug Test run when one is under way (a program
 *  cannot run beside it), else the program. */
export function endTarget(s: DebugSessions): "debug-test" | "run" | null {
  return s.debugTest ? "debug-test" : s.run ? "run" : null;
}
