// The run-time host bridge's pure half — bun-tested, no DOM/VFS/VM at load.
// runtime.ts owns the VM, the window and the queue; this owns the decisions
// that do not need them: coercing a value Wren hands a property setter,
// the list methods over a `list` prop, and turning one interpret's error
// records into what Output and the editor show.

import { listItems } from "./controls/instance.ts";
import { HEX_COLOR } from "./controls/appearance.ts";
import type { PropValue } from "./controls/registry.ts";
import type { RuntimeProp } from "./prelude.ts";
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
      return { state: { ...state, list: [...raw, text].join("\n") }, result: null };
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
