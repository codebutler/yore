// The run-time host bridge's pure half — bun-tested, no DOM/VFS/VM at load.
// runtime.ts owns the VM, the window and the queue; this owns the decisions
// that do not need them: coercing a value Wren hands a property setter,
// the list methods over a `list` prop, and turning one interpret's error
// records into what Output and the editor show.

import { listItems } from "./controls/instance.ts";
import { HEX_COLOR } from "./controls/appearance.ts";
import type { PropValue } from "./controls/registry.ts";
import type { RuntimeProp } from "./object-model.ts";
import {
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
  type WrenErrorRecord,
} from "../../wren/diagnostics.ts";
import { USER_MODULE } from "../../wren/source-lines.ts";

/** A value from Wren (already JSON-decoded) for property `prop` of `owner`.
 *  Throws an Error whose message becomes the Wren runtime error. */
export function coerceRuntimeValue(owner: string, prop: RuntimeProp, value: unknown): PropValue {
  const what = `${owner}.${prop.key}`;
  switch (prop.kind) {
    case "number": {
      const n = typeof value === "number" ? value : Number(value);
      if (typeof value === "boolean" || value === null || !Number.isFinite(n))
        throw new Error(`${what} must be a number.`);
      return n;
    }
    case "boolean":
      if (typeof value !== "boolean") throw new Error(`${what} must be true or false.`);
      return value;
    case "color": {
      if (value === null || value === "") return null;
      const text = String(value).trim().toLowerCase();
      if (!HEX_COLOR.test(text)) throw new Error(`${what} must be a colour like "#336699".`);
      return text;
    }
    default:
      return value === null || value === undefined ? "" : String(value);
  }
}

export interface ListState {
  readonly list: string;
  readonly listIndex: number;
  readonly sorted: boolean;
}

/** One list method (`addItem`, `removeItem`, `clear`, `listCount`) over a
 *  control's list state. Indexes count in DISPLAY order (sorted when Sorted),
 *  as ListIndex does. Returns the next state and the method's result. */
export function listCall(
  owner: string,
  state: ListState,
  name: string,
  args: readonly unknown[],
): { state: ListState; result: PropValue } {
  const raw = state.list === "" ? [] : state.list.split("\n");
  switch (name) {
    case "listCount":
      return { state, result: raw.length };
    case "addItem": {
      const text = String(args[0] ?? "");
      if (text.includes("\n")) throw new Error(`${owner}.addItem: an item is one line.`);
      if (args.length < 2 || args[1] === null)
        return { state: { ...state, list: [...raw, text].join("\n") }, result: null };
      const index = Number(args[1]);
      if (!Number.isInteger(index) || index < 0 || index > raw.length)
        throw new Error(`${owner}.addItem: no place ${String(args[1])} in the list.`);
      // In a sorted list the item lands where sorting puts it; the index only
      // orders the underlying items, as VB6's Sorted lists ignore it too.
      const next = [...raw.slice(0, index), text, ...raw.slice(index)];
      const listIndex =
        state.listIndex >= index && !state.sorted ? state.listIndex + 1 : state.listIndex;
      return { state: { ...state, list: next.join("\n"), listIndex }, result: null };
    }
    case "item": {
      const index = Number(args[0]);
      const shown = listItems(state.list, state.sorted);
      if (!Number.isInteger(index) || index < 0 || index >= shown.length)
        throw new Error(`${owner}.item: no item ${String(args[0])}.`);
      return { state, result: shown[index]! };
    }
    case "removeItem": {
      const index = Number(args[0]);
      const shown = listItems(state.list, state.sorted);
      if (!Number.isInteger(index) || index < 0 || index >= shown.length)
        throw new Error(`${owner}.removeItem: no item ${String(args[0])}.`);
      const at = raw.indexOf(shown[index]!);
      const next = raw.filter((_, i) => i !== at);
      const listIndex =
        state.listIndex === index
          ? -1
          : state.listIndex > index
            ? state.listIndex - 1
            : state.listIndex;
      return { state: { ...state, list: next.join("\n"), listIndex }, result: null };
    }
    case "clear":
      return { state: { ...state, list: "", listIndex: -1 }, result: null };
    default:
      throw new Error(`${owner} has no method ${name}.`);
  }
}

export interface ErrorReport {
  readonly kind: "compile" | "runtime";
  readonly message: string;
  /** 1-based line in the form's text, or null when no user frame exists. */
  readonly line: number | null;
}

/** One interpret's error records → reports. `dispatch` marks an interpret of
 *  the runtime's own one-line source (boot, `Me.Button1_Click()`): its
 *  `(script)` frame is the runtime's line, not the user's, so it never takes
 *  the blame. A runtime error is blamed on its innermost user frame. */
export function errorReports(
  records: readonly WrenErrorRecord[],
  dispatch: boolean,
): ErrorReport[] {
  const out: ErrorReport[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!;
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.module === USER_MODULE)
        out.push({ kind: "compile", message: rec.message, line: rec.line > 0 ? rec.line : null });
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;
    let line: number | null = null;
    for (let j = i + 1; j < records.length && records[j]!.type === WREN_ERROR_STACK_TRACE; j++) {
      const frame = records[j]!;
      if (frame.module !== USER_MODULE || frame.line <= 0) continue;
      if (dispatch && frame.message === "(script)") continue;
      line = frame.line;
      break;
    }
    out.push({ kind: "runtime", message: rec.message, line });
  }
  return out;
}

// ── Event arguments (key, mouse) ──────────────────────────────────────────

export interface ModifierSample {
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
}

/** VB6's `shift` bitmask: Shift 1, Ctrl 2, Alt 4 (Modifiers.shift …). */
export function modifierBits(m: ModifierSample): number {
  return (m.shift ? 1 : 0) | (m.ctrl ? 2 : 0) | (m.alt ? 4 : 0);
}

export interface KeyArgSample extends ModifierSample {
  readonly key: string;
  readonly keyCode: number;
  readonly meta: boolean;
  readonly composing: boolean;
}

/** KeyDown/KeyUp's `(keyCode, shift)`. */
export function keyArgs(sample: KeyArgSample): [number, number] {
  return [sample.keyCode, modifierBits(sample)];
}

/** KeyPress's `key`: the character a key types, "\n" for Enter, or null for
 *  a key that types nothing (arrows, a Ctrl chord, an IME composition). */
export function keyPressChar(sample: KeyArgSample): string | null {
  if (sample.composing || sample.ctrl || sample.meta) return null;
  if (sample.key === "Enter") return "\n";
  return [...sample.key].length === 1 ? sample.key : null;
}

/** The mouse events' `button`: Mouse.left 1, right 2, middle 4. A press or
 *  release names the button that changed; a move names every button held
 *  (the DOM's `buttons` already uses VB6's bits). */
export function mouseButton(
  phase: "down" | "up" | "move",
  button: number,
  buttons: number,
): number {
  if (phase === "move") return buttons & 7;
  return button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0;
}

/** An access-key chord's letter or digit (Alt+S → "s"), read from the
 *  physical key so a Mac's Option-composed character does not hide it. */
/** An access key, Enter (Default) or Escape (Cancel) may activate a control
 *  only when the control itself and every container around it is visible and
 *  enabled. `reachable` is that ancestor check (a hidden or disabled GroupBox
 *  or PictureBox). */
export function canActivateControl(control: {
  readonly visible: boolean;
  readonly enabled: unknown;
  readonly reachable: boolean;
}): boolean {
  return control.visible && control.enabled !== false && control.reachable;
}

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

// ── MsgBox ────────────────────────────────────────────────────────────────

/** How one MsgBox button set maps onto the system dialog: its OK (primary)
 *  button, its Cancel button (Escape and the close box land there, or on
 *  `dismiss` when there is none), and any buttons between them. */
export interface MsgBoxPlan {
  readonly okLabel: string;
  readonly okResult: string;
  readonly cancelLabel: string | null;
  /** What Escape / the close box / Cancel returns. */
  readonly dismiss: string;
  readonly extras: readonly { readonly label: string; readonly value: string }[];
}

const MSGBOX_PLANS: Readonly<Record<string, MsgBoxPlan>> = {
  ok: { okLabel: "OK", okResult: "ok", cancelLabel: null, dismiss: "ok", extras: [] },
  okCancel: { okLabel: "OK", okResult: "ok", cancelLabel: "Cancel", dismiss: "cancel", extras: [] },
  yesNo: { okLabel: "Yes", okResult: "yes", cancelLabel: "No", dismiss: "no", extras: [] },
  yesNoCancel: {
    okLabel: "Yes",
    okResult: "yes",
    cancelLabel: "Cancel",
    dismiss: "cancel",
    extras: [{ label: "No", value: "no" }],
  },
  retryCancel: {
    okLabel: "Retry",
    okResult: "retry",
    cancelLabel: "Cancel",
    dismiss: "cancel",
    extras: [],
  },
  abortRetryIgnore: {
    okLabel: "Ignore",
    okResult: "ignore",
    cancelLabel: null,
    dismiss: "abort",
    extras: [
      { label: "Abort", value: "abort" },
      { label: "Retry", value: "retry" },
    ],
  },
};

export function msgBoxPlan(buttons: unknown): MsgBoxPlan {
  const key = buttons === null || buttons === undefined || buttons === "" ? "ok" : String(buttons);
  const plan = MSGBOX_PLANS[key];
  if (!plan)
    throw new Error(
      `MsgBox.show: "${key}" is not a button set (use MsgBox.ok, okCancel, yesNo, yesNoCancel, retryCancel or abortRetryIgnore).`,
    );
  return plan;
}

/** The dialog's answer (true = OK, false = Cancel/dismissed, or an extra
 *  button's value) as the MsgBox result string. */
export function msgBoxResult(plan: MsgBoxPlan, answer: unknown): string {
  if (answer === true) return plan.okResult;
  if (typeof answer === "string") return answer;
  return plan.dismiss;
}

const MSGBOX_ICONS: Readonly<Record<string, string>> = {
  info: "info-box",
  warning: "warning-diamond",
  error: "square-alert",
  question: "wrench-question",
};

/** The glyph for a MsgBox icon value, or null for none. */
export function msgBoxIcon(icon: unknown): string | null {
  if (icon === null || icon === undefined || icon === "") return null;
  const glyph = MSGBOX_ICONS[String(icon)];
  if (!glyph)
    throw new Error(
      `MsgBox.show: "${String(icon)}" is not an icon (use MsgBox.info, warning, error or question).`,
    );
  return glyph;
}

/** One part of the local date and time `ms` (epoch milliseconds) — the Now
 *  class. Month and day count from 1; Weekday is VB6's: 1 = Sunday. */
export function nowPart(part: string, ms: number): number {
  const d = new Date(ms);
  switch (part) {
    case "year":
      return d.getFullYear();
    case "month":
      return d.getMonth() + 1;
    case "day":
      return d.getDate();
    case "weekday":
      return d.getDay() + 1;
    case "hour":
      return d.getHours();
    case "minute":
      return d.getMinutes();
    case "second":
      return d.getSeconds();
    default:
      throw new Error(`Now has no member ${part}.`);
  }
}
