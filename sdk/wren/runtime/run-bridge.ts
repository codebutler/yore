// The run-time host bridge's pure half — bun-tested, no DOM/VFS/VM at load.
// runtime.ts owns the VM, the window and the queue; this owns the decisions
// that do not need them: turning one interpret's error records into what
// Output and the editor show, and the key and mouse events' data.

import type { MouseButtonName, MouseEventData } from "./prelude.ts";
import type { PressSample } from "../../gui/toolkit.ts";
import {
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
  type WrenErrorRecord,
} from "../diagnostics.ts";
import { USER_MODULE } from "../source-lines.ts";
import { isLibraryImport } from "../module-names.ts";

export interface ErrorReport {
  readonly kind: "compile" | "runtime";
  readonly message: string;
  /** 1-based line in the form's text, or null when no user frame exists. */
  readonly line: number | null;
  /** A library the error is in (its path, F12): `line` is then a line of
   *  that library's module source. Absent: the program's own text. */
  readonly module?: string;
}

/** The library an import could not load because it does not compile (the
 *  VM's "Could not compile module '<path>'." runtime error), or null. */
export function uncompiledLibrary(message: string): string | null {
  const m = /^Could not compile module '(.+)'\.$/.exec(message);
  return m && isLibraryImport(m[1]!) ? m[1]! : null;
}

/** One interpret's error records → reports. `dispatch` marks an interpret of
 *  the runtime's own one-line source (boot, `WrenchHost_.run_(…)`): its
 *  `(script)` frame is the runtime's line, not the user's, so it never takes
 *  the blame. A runtime error is blamed on its innermost user frame. */
export function errorReports(
  records: readonly WrenErrorRecord[],
  dispatch: boolean,
): ErrorReport[] {
  const out: ErrorReport[] = [];
  // Libraries that did not compile: the import's "Could not compile module"
  // runtime error is only the consequence, and their own errors say why.
  const broken = new Set<string>();
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!;
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.module === USER_MODULE)
        out.push({ kind: "compile", message: rec.message, line: rec.line > 0 ? rec.line : null });
      // A library that does not compile: its own file and line.
      else if (isLibraryImport(rec.module)) {
        broken.add(rec.module);
        out.push({
          kind: "compile",
          message: rec.message,
          line: rec.line > 0 ? rec.line : null,
          module: rec.module,
        });
      }
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;
    const uncompiled = uncompiledLibrary(rec.message);
    if (uncompiled && broken.has(uncompiled)) continue;
    let line: number | null = null;
    let module: string | undefined;
    // The innermost frame of code someone wrote: the program's, or a
    // library's (a library is user code too; the stdlib is not).
    for (let j = i + 1; j < records.length && records[j]!.type === WREN_ERROR_STACK_TRACE; j++) {
      const frame = records[j]!;
      if (frame.line <= 0) continue;
      if (isLibraryImport(frame.module)) {
        line = frame.line;
        module = frame.module;
        break;
      }
      if (frame.module !== USER_MODULE) continue;
      if (dispatch && frame.message === "(script)") continue;
      line = frame.line;
      break;
    }
    out.push({ kind: "runtime", message: rec.message, line, ...(module ? { module } : {}) });
  }
  return out;
}

// ── Events (key, mouse) ────────────────────────────────────────────────────

/** The form's own click uses the window's PressSample at the last pointer position. */
export function formPress(
  form: {
    readonly width: number;
    readonly height: number;
    readonly pointer?: { x: number; y: number } | null;
    readonly id: PressSample["id"];
  },
  clickCount: number,
): PressSample {
  const at = form.pointer ?? { x: 0, y: 0 };
  const { width, height } = form;
  const bounds = { left: 0, top: 0, right: width, bottom: height, width, height };
  const modifiers = { shift: false, ctrl: false, alt: false, meta: false };
  return {
    type: "press",
    id: form.id,
    button: 0,
    clientX: at.x,
    clientY: at.y,
    clickCount,
    // The input router reports a click after activation; it has no press-time
    // activation bit to pass through to this synthesized form sample.
    activatedWindow: false,
    pointerType: "mouse",
    bounds,
    modifiers,
    ...bounds,
    x: at.x,
    y: at.y,
    ...modifiers,
    preventDefault: () => {},
    consume: () => {},
  };
}

const BUTTON_NAMES: readonly MouseButtonName[] = ["left", "right", "middle"];

/** The DOM's `button` (0 left, 1 middle, 2 right) as a name. */
export function buttonName(button: number): MouseButtonName | null {
  return button === 0 ? "left" : button === 1 ? "middle" : button === 2 ? "right" : null;
}

/** The DOM's `buttons` bits (1 left, 2 right, 4 middle) as names. */
export function buttonNames(buttons: number): MouseButtonName[] {
  return BUTTON_NAMES.filter((_, i) => (buttons & (1 << i)) !== 0);
}

export interface PointerSample {
  readonly phase: "down" | "up" | "move";
  readonly button: number;
  readonly buttons: number;
  readonly x: number;
  readonly y: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** A pointer report as a MouseSample's fields. A press or release names
 *  the button that changed; a move names none (`buttons` lists those held). */
export function mouseData(sample: PointerSample, serial?: number): MouseEventData {
  return {
    type: sample.phase === "down" ? "MouseDown" : sample.phase === "up" ? "MouseUp" : "MouseMove",
    button: sample.phase === "move" ? null : buttonName(sample.button),
    buttons: buttonNames(sample.buttons),
    x: sample.x,
    y: sample.y,
    ctrl: sample.ctrl,
    shift: sample.shift,
    alt: sample.alt,
    meta: sample.meta,
    ...(serial !== undefined ? { serial } : {}),
  };
}

/** An access key, Enter (Default) or Escape (Cancel) may activate a control
 *  only when the control itself and every container around it is visible and
 *  enabled. `reachable` is that ancestor check (a hidden or disabled Frame
 *  or Box). */
export function canActivateControl(control: {
  readonly visible: boolean;
  readonly enabled: unknown;
  readonly reachable: boolean;
}): boolean {
  return control.visible && control.enabled !== false && control.reachable;
}

/** An access-key chord's letter or digit (Alt+S → "s"), read from the
 *  physical key so a Mac's Option-composed character does not hide it. */
export function accessKeyOf(sample: {
  readonly code: string;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly kind: "down" | "up";
}): string | null {
  if (sample.kind !== "down" || !sample.alt || sample.ctrl || sample.meta) return null;
  const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(sample.code);
  if (!m) return null;
  return (m[1] ?? m[2]!).toLowerCase();
}
