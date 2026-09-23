// The run-time host bridge's pure half — bun-tested, no DOM/VFS/VM at load.
// runtime.ts owns the VM, the window and the queue; this owns the decisions
// that do not need them: coercing a value Wren hands a property setter,
// the list methods over a `list` prop, and turning one interpret's error
// records into what Output and the editor show.

import { listItems } from "./controls/instance.ts";
import type { PropValue } from "./controls/registry.ts";
import { HEX_COLOR } from "./controls/appearance.ts";
import type { RuntimeProp } from "./object-model.ts";
import type { KeyEventData, MouseButtonName, MouseEventData } from "./prelude.ts";
import {
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
  type WrenErrorRecord,
} from "../wren/diagnostics.ts";
import { USER_MODULE } from "../wren/source-lines.ts";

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

/** A ListBox's or ComboBox's items as code sees them (M1.10): the texts in
 *  the order shown (sorted when Sorted is on) and which one is selected
 *  (null: none). */
export interface ListState {
  readonly items: readonly string[];
  readonly selectedIndex: number | null;
  readonly sorted: boolean;
}

/** The ops the Wren side's items proxy and selection accessors send. */
export type ListOp =
  | "items.count"
  | "items.get"
  | "items.set"
  | "items.add"
  | "items.insert"
  | "items.removeAt"
  | "items.clear"
  | "items.indexOf"
  | "items.all"
  | "items.replace"
  | "selectedIndex"
  | "selectedIndex="
  | "selected"
  | "selected=";

export const LIST_OPS: ReadonlySet<string> = new Set<ListOp>([
  "items.count",
  "items.get",
  "items.set",
  "items.add",
  "items.insert",
  "items.removeAt",
  "items.clear",
  "items.indexOf",
  "items.all",
  "items.replace",
  "selectedIndex",
  "selectedIndex=",
  "selected",
  "selected=",
]);

/** One list op over a list's state. Indexes count from 0 in the order shown.
 *  With Sorted on, an item lands where sorting puts it (insert's index only
 *  orders it among equals), and the selection follows its item. Throws an
 *  Error whose message becomes the Wren runtime error. */
export function listOp(
  owner: string,
  state: ListState,
  op: string,
  args: readonly unknown[],
): { state: ListState; result: unknown } {
  const items = state.items;
  const text = (value: unknown, what: string): string => {
    if (typeof value !== "string") throw new Error(`${owner}.${what}: an item is text.`);
    if (value.includes("\n")) throw new Error(`${owner}.${what}: an item is one line.`);
    return value;
  };
  const index = (value: unknown, what: string, end = items.length - 1): number => {
    const n = typeof value === "number" ? value : NaN;
    if (!Number.isInteger(n) || n < 0 || n > end)
      throw new Error(
        `${owner}.${what}: ${String(value)} is not an index of the list (0 to ${end}).`,
      );
    return n;
  };
  /** A new item list, sorted when asked, with the selection kept on the
   *  item it was on (moved by `shift` when that item moved without sorting). */
  const next = (list: string[], selected: number | null): ListState => {
    if (!state.sorted) return { ...state, items: list, selectedIndex: selected };
    const chosen = selected === null ? null : list[selected]!;
    const order = list.map((item, at) => ({ item, at }));
    order.sort((a, b) => a.item.localeCompare(b.item) || a.at - b.at);
    const at = selected === null ? -1 : order.findIndex((o) => o.at === selected);
    return {
      ...state,
      items: order.map((o) => o.item),
      selectedIndex: chosen === null || at < 0 ? null : at,
    };
  };
  const sel = state.selectedIndex;
  switch (op) {
    case "items.count":
      return { state, result: items.length };
    case "items.all":
      return { state, result: [...items] };
    case "items.get":
      return { state, result: items[index(args[0], "items[]")]! };
    case "items.indexOf": {
      const at = items.indexOf(String(args[0]));
      return { state, result: at };
    }
    case "items.set": {
      const at = index(args[0], "items[]=");
      const list = [...items];
      list[at] = text(args[1], "items[]=");
      return { state: next(list, sel), result: null };
    }
    case "items.add":
      return { state: next([...items, text(args[0], "items.add")], sel), result: null };
    case "items.insert": {
      const at = index(args[0], "items.insert", items.length);
      const list = [...items.slice(0, at), text(args[1], "items.insert"), ...items.slice(at)];
      return { state: next(list, sel !== null && sel >= at ? sel + 1 : sel), result: null };
    }
    case "items.removeAt": {
      const at = index(args[0], "items.removeAt");
      const list = items.filter((_, i) => i !== at);
      const selected = sel === null || sel === at ? null : sel > at ? sel - 1 : sel;
      return { state: next(list, selected), result: items[at]! };
    }
    case "items.clear":
      return { state: { ...state, items: [], selectedIndex: null }, result: null };
    case "items.replace": {
      if (!Array.isArray(args[0])) throw new Error(`${owner}.items: give it a list of items.`);
      const list = args[0].map((v) => text(v, "items"));
      return { state: next(list, null), result: null };
    }
    case "selectedIndex":
      return { state, result: sel };
    case "selectedIndex=": {
      const at = args[0] === null ? null : index(args[0], "selectedIndex");
      return { state: { ...state, selectedIndex: at }, result: null };
    }
    case "selected":
      return { state, result: sel === null ? null : items[sel]! };
    case "selected=": {
      if (args[0] === null) return { state: { ...state, selectedIndex: null }, result: null };
      const at = items.indexOf(String(args[0]));
      if (at < 0) throw new Error(`${owner}.selected: "${String(args[0])}" is not in the list.`);
      return { state: { ...state, selectedIndex: at }, result: null };
    }
    default:
      throw new Error(`${owner} has no ${op}.`);
  }
}

/** A list control's state from its live values (`items` newline-joined). */
export function listStateOf(values: { get(key: string): unknown }): ListState {
  const raw = values.get("items");
  const sorted = values.get("sorted") === true;
  const items = listItems(typeof raw === "string" ? raw : "", sorted);
  const n = values.get("selectedIndex");
  return {
    items,
    selectedIndex: typeof n === "number" && n >= 0 && n < items.length ? n : null,
    sorted,
  };
}

export interface ErrorReport {
  readonly kind: "compile" | "runtime";
  readonly message: string;
  /** 1-based line in the form's text, or null when no user frame exists. */
  readonly line: number | null;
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

// ── Events (key, mouse) ────────────────────────────────────────────────────

export interface KeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly repeat: boolean;
  readonly composing: boolean;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** A key stroke as the Event reads it (`e.key` is the DOM key string). */
export function keyData(sample: KeySample, serial?: number): KeyEventData {
  return {
    type: sample.kind === "down" ? "KeyDown" : "KeyUp",
    key: sample.key,
    repeat: sample.repeat,
    ctrl: sample.ctrl,
    shift: sample.shift,
    alt: sample.alt,
    meta: sample.meta,
    ...(serial !== undefined ? { serial } : {}),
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

/** A pointer report as the Event reads it. A press or release names the
 *  button that changed; a move names none (`buttons` lists those held). */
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

/** What the focused control does with a key on its own, before Wrench's
 *  window-level defaults: "replay" — something its keyDefault can re-apply
 *  after a handler (a TextBox typing a character, a Button's Space);
 *  "native" — something only the browser control can do (moving the caret,
 *  a list's arrows, the clipboard chords), so the key is never held; "none"
 *  — nothing. */
export type ControlKeyDefault = "replay" | "native" | "none";

/** Keys that move the focus or the caret: the control (or the desktop) does
 *  them natively and nothing can re-apply them, so they are never held. */
const NAVIGATION = new Set([
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** A key Wrench itself gives a meaning at the window level: a menu
 *  shortcut (a Ctrl/⌘ chord, an F-key), an access key (Alt+letter), the
 *  Default button (Enter) or the Cancel button (Escape). */
export function windowKey(sample: KeySample): boolean {
  if (sample.ctrl || sample.meta) return true;
  if (sample.alt && /^(?:Key[A-Z]|Digit[0-9])$/.test(sample.code)) return true;
  if (sample.key === "Enter" || sample.key === "Escape") return true;
  return /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(sample.key);
}

/** A key a control with no keyDefault of its own leaves alone: its native
 *  typing (a list's type-ahead, a Space that ticks) is not replayable. */
export function genericKeyDefault(sample: KeySample): ControlKeyDefault {
  if (NAVIGATION.has(sample.key)) return "native";
  if (sample.ctrl || sample.meta || sample.alt) return "none";
  if (sample.key === "Enter" || sample.key === "Escape") return "none";
  return "native";
}

/** Whether a KeyDown is HELD (M1.7): the stroke is consumed at once, the
 *  handlers run, and only then — unless one called preventDefault() — is the
 *  key's default applied, by the control (`replay`) or by Wrench (a menu
 *  shortcut, an access key, Default/Cancel). A worker VM cannot answer
 *  before the browser acts, so only keys whose default can be re-applied are
 *  held; the rest pass through and their handlers run after the fact.
 *  `controlListens`: the focused control has a KeyDown handler or closure;
 *  `formListens`: the form does. */
export function holdKey(
  sample: KeySample,
  control: ControlKeyDefault | null,
  controlListens: boolean,
  formListens: boolean,
): boolean {
  if (sample.kind !== "down" || sample.composing) return false;
  if (NAVIGATION.has(sample.key) || control === "native") return false;
  if (control === "replay") return controlListens;
  return windowKey(sample) && (controlListens || formListens);
}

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
