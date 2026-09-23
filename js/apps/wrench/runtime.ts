// Wrench runtime — one Run of one form. DOM-free orchestration (the no-DOM
// gate covers it): a VM, a window, a dispatch queue, and the host bridge the
// generated prelude calls.
//
//   start   snapshot the document → one worker VM (killable: a runaway loop
//           never freezes the desktop, and End terminates it) with the stdlib
//           plus the generated prelude as LIBRARY source → interpret the form's
//           text unmodified (a compile error ends the run before any window
//           exists, marked at its real line) → mount the run window sized by
//           contentWidth/contentHeight = the form's client size → boot `Me` →
//           Form_Load → the first control in Tab order takes the focus.
//   events  every control event goes through `fire`, with VB6's arguments
//           (KeyDown(keyCode, shift), MouseDown(button, shift, x, y)…). No
//           handler → nothing touches the VM. Otherwise the one-line dispatch
//           joins a promise chain, so a handler parked in MsgBox is never
//           re-entered and later events wait their turn. MouseMove and Timer
//           COALESCE: while one is queued, a newer one only updates its
//           arguments. A property assignment VB6 raises an event for
//           (Text1.text → Change) runs that handler inside the assignment,
//           through the boot class's raise_ (prelude.ts).
//   edits   Edit and Continue: `applyCode` joins the same chain, so it waits
//           for the running handler to return, then swaps the edited form
//           class's method bodies into the live VM (edit-continue.ts plans
//           it, WrenVM.hotSwap does it). Me keeps its fields; the next event
//           runs the new code. A changed set of handlers also re-swaps the
//           boot class's raise_ table. Edits outside the class, and field or
//           signature changes, need a restart.
//   errors  → Output (the real line, clickable) and the End / Continue /
//           Show Code sheet. The failing handler has already aborted.
//   hangs   The VM's watchdog (W3) raises "Not Responding: End / Wait" on the
//           run window when a handler runs past its budget without yielding.
//           End aborts just that handler: Output says so, and the form keeps
//           running for the next event.
//   end     End / Restart / the designer closing / Program.end(): dispose the
//           VM immediately (never waiting on a handler that may never
//           return), close the window. Closing the run window itself runs
//           Form_Unload first when the VM is idle, then ends.
//
// Every timer the run uses (Time.sleep, the Timer control) goes through
// getProc("wrench"), and the run registers a teardown there, so
// killApp/maybeQuit sweep it even if End never runs.

import type { KeyStrokeSample, Window } from "../../../sdk/gui/toolkit.ts";
import { Label } from "../../../sdk/gui/toolkit.ts";
import { viewport } from "../../../sdk/platform/viewport.ts";
import { getProc } from "../../app-registry.ts";
import { mountToolkitWindow } from "../../gui-app.ts";
import { beep } from "../../audio.ts";
import { storage } from "../../app-state.ts";
import { formFrameFlags } from "./form-chrome.ts";
import { destroyWindowGroup, showWindowGroup } from "../../window-actions.ts";
import { alertDialog, confirmDialog, customDialog, promptDialog } from "../../dialog.ts";
import { buildInterpretSource } from "../../wren/repl.ts";
import type { WrenVM } from "../../wren/index.ts";
import { WATCHDOG_MESSAGE } from "../../wren/debug-protocol.ts";
import { notRespondingSheet } from "../../wren/not-responding.ts";
import type { WrenErrorRecord } from "../../wren/diagnostics.ts";
import { CONTROL_TYPES, FONT_KEYS, controlType, type PropValue } from "./controls/registry.ts";
import { parseMnemonic } from "./controls/mnemonic.ts";
import { FORM_OBJECT, findClass, handlerName, handlersFor, outline } from "./code-model.ts";
import {
  FORM_ID,
  FORM_RUNTIME_PROPS,
  bootSource,
  runClassName,
  runClassSource,
  dispatchSource,
  eventObjects,
  preludeSource,
  runtimeProps,
  type RuntimeProp,
} from "./prelude.ts";
import {
  accessKeyOf,
  coerceRuntimeValue,
  errorReports,
  keyArgs,
  keyPressChar,
  listCall,
  modifierBits,
  mouseButton,
  msgBoxIcon,
  msgBoxPlan,
  msgBoxResult,
  type ErrorReport,
} from "./run-bridge.ts";
import {
  DEFAULT_PAGE_SETUP,
  printerEndDoc,
  printerGet,
  printerInit,
  printerKillDoc,
  printerNewPage,
  printerPending,
  printerPrint,
  printerSet,
  type PageSetup,
} from "./print-model.ts";
import { buildRunView, type RunControl, type RunInput, type RunView } from "./run-view.ts";
import { colorBody, fontBody, messageBody } from "./run-dialogs.ts";
import { planSwap, restartReason } from "./edit-continue.ts";
import type { FormDoc, FormSpec } from "./form-model.ts";

export type RunState = "starting" | "running" | "ended";

export interface RunOutput {
  readonly kind: "stdout" | "error" | "info" | "result" | "input";
  readonly text: string;
  /** The form-text line an error belongs to (clickable in Output). */
  readonly line?: number;
}

export interface RunCallbacks {
  /** Run log: lifecycle and errors (the Output panel). */
  output(entry: RunOutput): void;
  /** System.print and Immediate results (the Immediate window). */
  print(entry: RunOutput): void;
  state(state: RunState): void;
  /** Marks for the code editor (a compile error, a runtime error's line). */
  diagnostics(list: readonly { line: number; message: string }[]): void;
  /** Show Code: put the editor on this line. */
  showCode(line: number): void;
  /** After every event handler (and Immediate line) finishes: Watches. */
  settled?(): void;
  /** The form's code as the editor has it now (Edit and Continue reads it
   *  when a queued apply finally runs). */
  code(): string;
  /** What the Not Responding sheet calls the program (the project's name). */
  projectName(): string;
}

export interface RunInfo {
  /** Program.title — the project's name. */
  readonly title: string;
  /** Program.path — the folder it is saved in. */
  readonly path: string;
  /** Print Setup: the page PrintForm and the Printer start from. */
  readonly page?: PageSetup;
}

/** What one Edit and Continue apply did. */
export type ApplyResult =
  | { readonly status: "applied" }
  /** The program already runs this code. */
  | { readonly status: "unchanged" }
  /** The run is starting or has ended; nothing was applied. */
  | { readonly status: "not-running" }
  /** Nothing was swapped; the old code keeps running. */
  | { readonly status: "compile-error"; readonly line: number | null; readonly message: string }
  /** `reason` completes "This edit …". Nothing was swapped. */
  | { readonly status: "restart-required"; readonly reason: string };

export interface RunHandle {
  readonly state: () => RunState;
  /** The run window, once mounted. */
  readonly window: () => Window | null;
  /** End the run now (End, Restart, designer close, killApp). Idempotent. */
  end(): void;
  /** The Immediate window: run one line of Wren in the running program,
   *  between events. A bare expression prints its value. */
  evaluate(line: string): void;
  /** Watches: each expression's value (or error) after the queue settles. */
  watch(expressions: readonly string[]): Promise<readonly string[]>;
  /** Resolves when the run has ended, however it ended. */
  readonly ended: Promise<void>;
  /** Edit and Continue: apply the editor's code to the running program once
   *  no handler is running. Calls while one is queued share it (it reads the
   *  latest code when it runs). */
  applyCode(): Promise<ApplyResult>;
  /** The code the program is running (the snapshot, then each applied edit). */
  readonly appliedCode: () => string;
}

/** `localStorage["yore.wrench.runDebug"] = "1"` logs every input the run
 *  window reports and every event dispatch decision (`[wrench-run]`). */
function dbg(...args: unknown[]): void {
  if (storage.get("yore.wrench.runDebug") === "1") console.debug("[wrench-run]", ...args);
}

let runSerial = 0;
let replSerial = 0;

const APP = "wrench";
/** A Form_Unload may not hold a closing window's VM forever. */
const UNLOAD_LIMIT_MS = 2000;
/** Events that coalesce while queued: only the newest arguments run. */
const COALESCE = new Set(["MouseMove", "Timer"]);

export function startRun(snapshot: FormDoc, cb: RunCallbacks, info?: RunInfo): RunHandle {
  const proc = getProc(APP);
  const serial = ++runSerial;
  let state: RunState = "starting";
  let vm: WrenVM | null = null;
  let win: Window | null = null;
  let view: RunView | null = null;
  let chain: Promise<void> = Promise.resolve();
  let busy = 0;
  let records: WrenErrorRecord[] = [];
  /** The last interpret's printed value (watches read it). */
  let captured: string[] | null = null;
  const timers = new Set<number>();
  let resolveEnded: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const form: { -readonly [K in keyof FormSpec]: FormSpec[K] } = { ...snapshot.form };
  const page: PageSetup = info?.page ?? DEFAULT_PAGE_SETUP;
  let printer = printerInit(page);
  const objects = eventObjects(snapshot.controls);
  /** Handler method name → how many parameters it declares. */
  const handlerTable = (code: string) =>
    new Map(
      [...handlersFor(outline(code), form.name, objects)].map(([name, h]) => [
        name,
        h.member.params.length,
      ]),
    );
  let handlers = handlerTable(snapshot.code);
  // The code the VM runs; Edit and Continue moves it forward.
  let live = snapshot.code;
  // Whether the user's class declared `construct new()` at boot (the boot
  // class's constructor calls super() then; a re-swap keeps it that way).
  let bootConstructor = false;
  // The handler the chain is running, for "changes wait for …".
  let runningHandler: string | null = null;
  let applying: Promise<ApplyResult> | null = null;
  const unregister = proc.registerTeardown(() => end());

  /** Read through a call: an await may have ended the run meanwhile. */
  const over = () => state === "ended";

  function setState(next: RunState) {
    state = next;
    cb.state(next);
  }

  function end(): void {
    if (state === "ended") return;
    // VB6 sent an unfinished print job when the program ended; the run
    // window that would print it is closing here, so say what was dropped.
    if (printerPending(printer))
      cb.output({
        kind: "info",
        text: "// Printer: the unfinished document was not printed (call Printer.endDoc()).",
      });
    if (state === "running") cb.output({ kind: "info", text: "// Ended" });
    setState("ended");
    unregister();
    for (const id of timers) proc.clearTimeout(id);
    timers.clear();
    for (const t of controlTimers.values()) if (t.id !== null) proc.clearTimeout(t.id);
    controlTimers.clear();
    vm?.dispose();
    vm = null;
    view?.dispose();
    view = null;
    const closing = win;
    win = null;
    if (closing && !closing.isClosed()) destroyWindowGroup(closing);
    resolveEnded();
  }

  function later(ms: number, fn: () => void): number {
    const id = proc.setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
    return id;
  }

  // ── Host bridge (the prelude's WrenchHost_ and the library classes) ──────
  function control(id: string): RunControl {
    const found = view?.controls.get(id);
    if (!found) throw new Error("That control is not on the running form.");
    return found;
  }
  function propOf(owner: string, props: readonly RuntimeProp[], key: string): RuntimeProp {
    const prop = props.find((p) => p.key === key);
    if (!prop) throw new Error(`${owner} has no property ${key}.`);
    return prop;
  }

  function get(id: string, key: string): PropValue {
    if (id === FORM_ID) {
      switch (key) {
        case "name":
          return form.name;
        case "caption":
          return form.caption;
        case "width":
          return form.width;
        case "height":
          return form.height;
        case "backColor":
          return form.backColor;
        default:
          throw new Error(`Form has no property ${key}.`);
      }
    }
    const c = control(id);
    switch (key) {
      case "left":
        return c.rect.x;
      case "top":
        return c.rect.y;
      case "width":
        return c.rect.width;
      case "height":
        return c.rect.height;
      case "tabIndex":
        return c.spec.tabIndex;
      case "visible":
        return c.visible;
      default:
        return c.instance.get(key);
    }
  }

  /** Assign a property. Returns the handler VB6 raises for the assignment
   *  (the prelude runs it in place), or null. */
  function set(id: string, key: string, raw: unknown): string | null {
    if (id === FORM_ID) {
      const value = coerceRuntimeValue("Me", propOf("Me", FORM_RUNTIME_PROPS, key), raw);
      if (key === "caption") {
        form.caption = String(value);
        win?.title(form.caption);
      } else if (key === "width" || key === "height") {
        const n = Math.max(key === "width" ? 100 : 60, Math.round(Number(value)));
        form[key] = n;
        view?.setFormSize(form.width, form.height);
      } else if (key === "backColor") {
        form.backColor = value === null ? null : String(value);
        view?.setFormBackColor(form.backColor);
      }
      return null;
    }
    const c = control(id);
    const kind = controlType(c.spec.type);
    const props = runtimeProps(kind.props);
    const value = coerceRuntimeValue(c.spec.name, propOf(c.spec.name, props, key), raw);
    if (key === "left" || key === "top" || key === "width" || key === "height") {
      const n = Math.round(Number(value));
      const rect = { ...c.rect };
      if (key === "left") rect.x = n;
      else if (key === "top") rect.y = n;
      else if (key === "width") rect.width = Math.max(1, n);
      else rect.height = Math.max(1, n);
      view?.setRect(id, rect);
      return null;
    }
    if (key === "visible") {
      view?.setVisible(id, value === true);
      c.instance.set(key, value);
      if (value !== true) moveFocusFrom(c);
      return null;
    }
    const before = c.instance.get(key);
    c.instance.set(key, value);
    if (key === "enabled" && value === false) moveFocusFrom(c);
    if (value === true && kind.props.some((p) => p.key === key && p.exclusive)) clearOthers(c, key);
    if (kind.type === "timer" && (key === "interval" || key === "enabled")) scheduleTimer(c);
    if (before === value) return null;
    const rule = kind.firesOnSet?.find((r) => r.prop === key);
    if (!rule || (rule.when !== undefined && rule.when !== value)) return null;
    const method = handlerName(c.spec.name, rule.event);
    return handlers.has(method) ? method : null;
  }

  /** One control of a type may hold an exclusive boolean (RadioButton Value,
   *  Button Default/Cancel): the others let go without raising anything. */
  function clearOthers(c: RunControl, key: string): void {
    for (const other of view?.controls.values() ?? [])
      if (other.spec.type === c.spec.type && other.spec.id !== c.spec.id)
        other.instance.set(key, false);
  }

  async function call(id: string, name: string, args: readonly unknown[]): Promise<PropValue> {
    if (id === FORM_ID) {
      if (name === "close") {
        // Form_Unload runs after the handler that asked has returned.
        requestClose();
        return null;
      }
      if (name === "printForm") {
        view?.printForm({ title: form.caption, ...page });
        return null;
      }
      throw new Error(`Form has no method ${name}.`);
    }
    const c = control(id);
    const kind = controlType(c.spec.type);
    const i = c.instance;
    switch (name) {
      case "setFocus":
        if (!canFocus(c))
          throw new Error(
            c.visible && i.get("enabled") !== false
              ? `${c.spec.name} can't take the focus.`
              : `${c.spec.name}.setFocus: the control is hidden or disabled.`,
          );
        i.focus();
        return null;
      case "move": {
        const [left, top, width, height] = args.map((a) => (a === null ? null : Number(a)));
        for (const n of [left, top, width, height])
          if (n !== undefined && n !== null && !Number.isFinite(n))
            throw new Error(`${c.spec.name}.move takes numbers.`);
        view?.setRect(id, {
          x: Math.round(left ?? c.rect.x),
          y: Math.round(top ?? c.rect.y),
          width: Math.max(1, Math.round(width ?? c.rect.width)),
          height: Math.max(1, Math.round(height ?? c.rect.height)),
        });
        return null;
      }
      case "zOrder": {
        const position = args.length ? Number(args[0]) : 0;
        if (position !== 0 && position !== 1)
          throw new Error(`${c.spec.name}.zOrder takes 0 (front) or 1 (back).`);
        view?.setZ(id, position);
        return null;
      }
      case "refresh":
        return null;
      case "showOpen":
      case "showSave":
        return showFileDialog(c, name === "showSave");
      case "showColor":
        return showColorDialog(c);
      case "showFont":
        return showFontDialog(c);
    }
    if (!kind.methods?.some((m) => m.name === name))
      throw new Error(`${c.spec.name} has no method ${name}.`);
    const out = listCall(
      c.spec.name,
      {
        list: String(i.get("list") ?? ""),
        listIndex: Number(i.get("listIndex") ?? -1),
        sorted: i.get("sorted") === true,
      },
      name,
      args,
    );
    if (out.state.list !== i.get("list")) i.set("list", out.state.list);
    if (out.state.listIndex !== i.get("listIndex")) i.set("listIndex", out.state.listIndex);
    return out.result;
  }

  // ── CommonDialog ─────────────────────────────────────────────────────────
  const dialogTitle = (c: RunControl, fallback: string) => {
    const t = String(c.instance.get("dialogTitle") ?? "");
    return t || fallback;
  };

  async function showFileDialog(c: RunControl, save: boolean): Promise<PropValue> {
    const { pickPath } = await import("../../file-picker.ts");
    const current = String(c.instance.get("fileName") ?? "");
    const initDir = String(c.instance.get("initDir") ?? "");
    const folder =
      initDir || (current.includes("/") ? current.slice(0, current.lastIndexOf("/")) : "");
    const filter = String(c.instance.get("filter") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const picked = await pickPath({
      title: dialogTitle(c, save ? "Save As" : "Open"),
      mode: save ? "save" : "file",
      startPath: folder || "/Home/Documents",
      okLabel: save ? "Save" : "Open",
      ...(filter.length && !save ? { accept: filter } : {}),
      ...(save && current ? { defaultName: current.slice(current.lastIndexOf("/") + 1) } : {}),
      parent: win,
    });
    if (over() || picked === null) return null;
    c.instance.set("fileName", picked);
    return picked;
  }

  async function showColorDialog(c: RunControl): Promise<PropValue> {
    if (!win) return null;
    const start = String(c.instance.get("color") ?? "#000000");
    const picker = colorBody(start, win.requireEnvironment());
    const ok = await customDialog({
      title: dialogTitle(c, "Color"),
      body: picker.body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      parent: win,
    });
    if (over() || ok !== true) return null;
    c.instance.set("color", picker.value());
    return picker.value();
  }

  async function showFontDialog(c: RunControl): Promise<PropValue> {
    const read = (key: (typeof FONT_KEYS)[number]) => c.instance.get(key);
    const picker = fontBody({
      fontName: String(read("fontName") ?? ""),
      fontSize: Number(read("fontSize") ?? 14),
      fontBold: read("fontBold") === true,
      fontItalic: read("fontItalic") === true,
      fontUnderline: read("fontUnderline") === true,
    });
    const ok = await customDialog({
      title: dialogTitle(c, "Font"),
      body: picker.body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      parent: win,
    });
    if (over() || ok !== true) return null;
    const chosen = picker.value();
    for (const key of FONT_KEYS) c.instance.set(key, chosen[key]);
    return true;
  }

  // ── Timer controls ───────────────────────────────────────────────────────
  // One pending timeout per Timer; a tick re-arms itself. Setting Interval or
  // Enabled re-arms from now, as VB6 does.
  const controlTimers = new Map<string, { id: number | null }>();
  function scheduleTimer(c: RunControl): void {
    let slot = controlTimers.get(c.spec.id);
    if (!slot) controlTimers.set(c.spec.id, (slot = { id: null }));
    if (slot.id !== null) proc.clearTimeout(slot.id);
    slot.id = null;
    const interval = Math.round(Number(c.instance.get("interval") ?? 0));
    if (over() || c.instance.get("enabled") === false || !(interval > 0)) return;
    const tick = () => {
      if (!slot || over()) return;
      slot.id = proc.setTimeout(tick, interval);
      fire(c.spec.name, "Timer");
    };
    slot.id = proc.setTimeout(tick, interval);
  }

  const json =
    (fn: (...args: never[]) => unknown) =>
    async (arg: string): Promise<string> => {
      const parsed: unknown = JSON.parse(arg);
      const value = await (fn as (...a: unknown[]) => unknown)(
        ...(Array.isArray(parsed) ? parsed : [parsed]),
      );
      return JSON.stringify(value ?? null);
    };
  const title = (t: unknown) => (typeof t === "string" && t ? t : form.caption);

  const methods: Record<string, (arg: string) => unknown> = {
    "wrench.get": json((id: string, key: string) => get(id, key)),
    "wrench.set": json((id: string, key: string, value: unknown) => set(id, key, value)),
    "wrench.call": json((id: string, name: string, args: unknown[]) => call(id, name, args ?? [])),
    // MsgBox / InputBox are sheets on the running form.
    "wrench.msgbox": async (arg: string) => {
      const opts = JSON.parse(arg) as {
        prompt: string;
        title: string;
        buttons: unknown;
        icon: unknown;
      };
      const plan = msgBoxPlan(opts.buttons);
      const icon = msgBoxIcon(opts.icon);
      const answer = await customDialog({
        title: title(opts.title),
        body: messageBody(opts.prompt, icon),
        okLabel: plan.okLabel,
        ...(plan.cancelLabel ? { cancelLabel: plan.cancelLabel } : { cancel: false }),
        extraButtons: plan.extras.map((e) => ({ label: e.label, value: e.value })),
        parent: win,
      });
      return JSON.stringify(msgBoxResult(plan, answer));
    },
    "wrench.inputbox": async (arg: string) => {
      const opts = JSON.parse(arg) as { prompt: string; title: string; initial: string };
      const answer = await promptDialog(opts.prompt, {
        title: title(opts.title),
        defaultValue: opts.initial,
        parent: win,
      });
      return JSON.stringify(answer);
    },
    // The Printer object: a document built line by line, printed on endDoc.
    "wrench.printer": json((op: string, key: unknown, value: unknown) => {
      switch (op) {
        case "print":
          printer = printerPrint(printer, String(key ?? ""));
          return null;
        case "newPage":
          printer = printerNewPage(printer);
          return null;
        case "endDoc": {
          const { doc, next } = printerEndDoc(printer);
          printer = next;
          if (doc) view?.printDocument(doc, { title: `${form.caption} — Printer` });
          return null;
        }
        case "killDoc":
          printer = printerKillDoc(printer);
          return null;
        case "get":
          return printerGet(printer, String(key));
        case "set":
          printer = printerSet(printer, String(key), value);
          return null;
        default:
          throw new Error(`Printer has no member ${op}.`);
      }
    }),
    "wrench.program": json((what: string) => {
      switch (what) {
        case "title":
          return info?.title ?? form.name;
        case "path":
          return info?.path ?? "";
        case "screenWidth":
          return viewport().width;
        case "screenHeight":
          return viewport().height;
        case "beep":
          beep();
          return null;
        case "end":
          // After this host call returns: ending disposes the VM that asked.
          later(0, () => end());
          return null;
        default:
          throw new Error(`Program has no member ${what}.`);
      }
    }),
    // Watches read an expression's value through here.
    "wrench.watch": (arg: string) => {
      captured?.push(String(JSON.parse(arg)));
      return "null";
    },
    // The stdlib's Dialog, reached from a running form, sheets onto it too.
    "dialog.alert": async (arg: string) => {
      const { message, title: t } = JSON.parse(arg) as { message: string; title?: string };
      await alertDialog(message, { title: title(t), parent: win });
      return "null";
    },
    "dialog.confirm": async (arg: string) => {
      const { message, title: t } = JSON.parse(arg) as { message: string; title?: string };
      return JSON.stringify(!!(await confirmDialog(message, { title: title(t), parent: win })));
    },
    "dialog.prompt": async (arg: string) => {
      const {
        message,
        default: def,
        title: t,
      } = JSON.parse(arg) as {
        message: string;
        default?: string;
        title?: string;
      };
      const answer = await promptDialog(message, {
        title: title(t),
        ...(def != null ? { defaultValue: def } : {}),
        parent: win,
      });
      return JSON.stringify(answer);
    },
    // Time.sleep through the app's process record, so killApp sweeps it.
    "time.sleep": async (arg: string) => {
      const ms = Math.max(0, Number(JSON.parse(arg)) || 0);
      await new Promise<void>((resolve) => later(ms, resolve));
      return "null";
    },
  };

  // ── Interprets ──────────────────────────────────────────────────────────
  async function interpret(
    source: string,
    dispatch: boolean,
  ): Promise<{ rc: number; reports: ErrorReport[] }> {
    const current = vm;
    if (!current) return { rc: -1, reports: [] };
    records = [];
    busy++;
    try {
      // The runtime's own lines (boot, dispatch) are library glue: the
      // form's text stays the source user lines are attributed to.
      const rc = await current.interpret(source, dispatch ? { library: true } : undefined);
      return { rc, reports: errorReports(records, dispatch) };
    } catch (error) {
      // End disposes the VM, which rejects the interpret it interrupted
      // (a runaway loop, a handler parked in MsgBox). That is the run ending,
      // not an error.
      if (over()) return { rc: -1, reports: [] };
      throw error;
    } finally {
      busy--;
    }
  }

  function report(r: ErrorReport, where: string): void {
    const at = r.line !== null ? ` (line ${r.line})` : "";
    const label = r.kind === "compile" ? "Compile error" : "Runtime error";
    cb.output({
      kind: "error",
      text: `${label}${where}${at}: ${r.message}`,
      ...(r.line !== null ? { line: r.line } : {}),
    });
  }

  /** The runtime error sheet: End / Continue / Show Code. A handler the
   *  watchdog ended is not a script bug: say so and keep the form running. */
  async function runtimeError(r: ErrorReport, where: string): Promise<void> {
    if (r.message === WATCHDOG_MESSAGE) {
      cb.output({ kind: "info", text: `// Ended (not responding)${where}` });
      return;
    }
    report(r, where);
    if (r.line !== null) cb.diagnostics([{ line: r.line, message: r.message }]);
    if (state === "ended") return;
    const at = r.line !== null ? ` at line ${r.line}` : "";
    const choice = await customDialog({
      title: `${form.caption} — Run-time error`,
      body: new Label(`${r.message}\n\nIn ${where.replace(/^ in /, "") || "the form"}${at}.`)
        .preWrap()
        .maxW(420),
      okLabel: "End",
      cancel: false,
      extraButtons: [
        { label: "Continue", value: "continue" },
        { label: "Show Code", value: "show" },
      ],
      parent: win,
    });
    if (choice === true) end();
    else if (choice === "show") {
      // The program keeps running: fix the line and the next event runs the
      // fix (Edit and Continue).
      if (r.line !== null) cb.showCode(r.line);
    }
  }

  /** Queue one step behind every earlier one. A step that fails outside Wren
   *  (the VM worker died) ends the run and says why; the chain never rejects. */
  function enqueue(step: () => Promise<void>, settles = true): void {
    chain = chain
      .then(step)
      .catch((error: unknown) => {
        if (over()) return;
        cb.output({ kind: "error", text: `The run stopped: ${String(error)}` });
        end();
      })
      .then(() => {
        if (settles && !over() && busy === 0) cb.settled?.();
      });
  }

  /** Queued coalescing events: method → the newest arguments. */
  const coalesced = new Map<string, readonly unknown[]>();

  function fire(object: string, event: string, args: readonly unknown[] = []): void {
    const method = handlerName(object, event);
    const arity = handlers.get(method);
    dbg("fire", method, args, arity === undefined ? "(no handler)" : `arity ${arity}`, state);
    if (arity === undefined || state !== "running") return;
    if (COALESCE.has(event)) {
      const queued = coalesced.has(method);
      coalesced.set(method, args);
      if (queued) return;
    }
    enqueue(async () => {
      if (state !== "running") return;
      let now = args;
      if (COALESCE.has(event)) {
        now = coalesced.get(method) ?? args;
        coalesced.delete(method);
      }
      runningHandler = method;
      try {
        const { rc, reports } = await interpret(dispatchSource(object, event, now, arity), true);
        if (rc !== 2) return;
        const runtime = reports.find((r) => r.kind === "runtime");
        if (runtime) await runtimeError(runtime, ` in ${method}`);
      } finally {
        runningHandler = null;
      }
    });
  }

  // ── Input → events, access keys, Default / Cancel ───────────────────────
  /** Which control's host a key stroke came up through (set by the control's
   *  own report, read by the window's handler for the same stroke). */
  let keyFrom: RunControl | null = null;

  function onInput(id: string, input: RunInput): void {
    if (input.type !== "pointer" || input.phase !== "move") dbg("input", id || "(form)", input);
    const c = id === FORM_ID ? null : (view?.controls.get(id) ?? null);
    const object = c ? c.spec.name : FORM_OBJECT;
    switch (input.type) {
      case "focus":
        if (!c) return;
        if (input.focused) focusedId = c.spec.id;
        else if (focusedId === c.spec.id) focusedId = null;
        fire(object, input.focused ? "GotFocus" : "LostFocus");
        return;
      case "key": {
        // The form sees every key (below); a control its own.
        if (!c) return;
        keyFrom = c;
        keyEvents(object, input.sample);
        return;
      }
      case "pointer":
        fire(
          object,
          input.phase === "down" ? "MouseDown" : input.phase === "up" ? "MouseUp" : "MouseMove",
          [
            mouseButton(input.phase, input.button, input.buttons),
            modifierBits(input),
            input.x,
            input.y,
          ],
        );
        return;
      case "click":
        fire(FORM_OBJECT, "Click");
        return;
      case "dblclick":
        fire(FORM_OBJECT, "DblClick");
        return;
    }
  }

  function keyEvents(object: string, sample: KeyStrokeSample): void {
    if (sample.kind === "down") {
      fire(object, "KeyDown", keyArgs(sample));
      const ch = keyPressChar(sample);
      if (ch !== null) fire(object, "KeyPress", [ch]);
    } else fire(object, "KeyUp", keyArgs(sample));
  }

  /** The control holding the keyboard focus (from its focus reports). */
  let focusedId: string | null = null;

  /** VB6: disabling or hiding the focused control moves the focus to the
   *  next one in Tab order — or to the form, so keys still reach it. */
  function moveFocusFrom(c: RunControl): void {
    if (focusedId !== c.spec.id) return;
    const next = nextFocusable(c);
    if (next && next !== c) next.instance.focus();
    else view?.focusForm();
  }

  /** Access keys: each control's `&` letter (first one wins, in Tab order). */
  const accessKeys = new Map<string, RunControl>();
  function collectAccessKeys(): void {
    for (const c of view?.controls.values() ?? []) {
      if (!controlType(c.spec.type).visual) continue;
      const caption = c.instance.get("caption");
      if (typeof caption !== "string") continue;
      if (c.instance.get("useMnemonic") === false) continue;
      const key = parseMnemonic(caption).key;
      if (key && !accessKeys.has(key)) accessKeys.set(key, c);
    }
  }

  /** The next control after `from` in Tab order that can take the focus. */
  function nextFocusable(from: RunControl): RunControl | null {
    const order = [...(view?.controls.values() ?? [])];
    const start = order.indexOf(from);
    for (let k = 1; k <= order.length; k++) {
      const c = order[(start + k) % order.length]!;
      if (canFocus(c)) return c;
    }
    return null;
  }
  function canFocus(c: RunControl): boolean {
    const kind = controlType(c.spec.type);
    return (
      kind.visual &&
      c.visible &&
      c.instance.get("enabled") !== false &&
      kind.events.some((e) => e.name === "GotFocus")
    );
  }

  function onWindowKey(sample: KeyStrokeSample): boolean {
    dbg("window key", sample);
    const from = keyFrom;
    keyFrom = null;
    if (state !== "running") return false;
    // VB6's KeyPreview, always on: the form hears every key in its window.
    keyEvents(FORM_OBJECT, sample);
    const letter = accessKeyOf(sample);
    if (letter) {
      const target = accessKeys.get(letter);
      if (!target || !target.visible || target.instance.get("enabled") === false) return false;
      if (controlType(target.spec.type).accessKeyFocusesNext)
        nextFocusable(target)?.instance.focus();
      else target.instance.activate();
      return true;
    }
    if (sample.kind !== "down" || sample.ctrl || sample.meta || sample.alt) return false;
    if (sample.key === "Enter") {
      // Enter on a focused Button clicks THAT button; in a multi-line box it
      // is a new line. Anywhere else it clicks the Default button.
      if (from && (from.spec.type === "button" || from.instance.get("multiline") === true))
        return false;
      return pressFlag("default");
    }
    if (sample.key === "Escape") return pressFlag("cancel");
    return false;
  }

  function pressFlag(flag: "default" | "cancel"): boolean {
    for (const c of view?.controls.values() ?? []) {
      if (c.instance.get(flag) !== true) continue;
      if (!c.visible || c.instance.get("enabled") === false) return false;
      c.instance.activate();
      return true;
    }
    return false;
  }

  function wireEvents(): void {
    for (const c of view?.controls.values() ?? []) {
      for (const event of controlType(c.spec.type).events)
        c.instance.on(event.name, (args) => {
          if (c.spec.type === "radio" && c.instance.get("value") === true) clearOthers(c, "value");
          fire(c.spec.name, event.name, args);
        });
      if (c.spec.type === "timer") scheduleTimer(c);
    }
    view?.onInput(onInput);
    view?.onWindowKey(onWindowKey);
    collectAccessKeys();
  }

  /** Form_Unload (bounded), then end — queued behind any running handler. */
  function requestClose(): void {
    enqueue(async () => {
      if (state !== "running") return;
      if (handlers.has(handlerName(FORM_OBJECT, "Unload"))) {
        await Promise.race([
          interpret(dispatchSource(FORM_OBJECT, "Unload"), true),
          new Promise<void>((resolve) => later(UNLOAD_LIMIT_MS, resolve)),
        ]);
      }
      end();
    });
  }

  /** The run window's ×. Idle: Form_Unload gets its turn. Busy (a handler
   *  parked in a dialog, or looping): end at once — waiting could be forever. */
  function onRunWindowClose(): void {
    if (state === "starting") end();
    else if (state === "running") {
      if (busy > 0) end();
      else requestClose();
    }
  }

  // ── Immediate + Watches ────────────────────────────────────────────────
  function evaluate(line: string): void {
    if (state !== "running") {
      cb.print({ kind: "info", text: "Start the program to run code in it." });
      return;
    }
    cb.print({ kind: "input", text: line });
    const source = buildInterpretSource(line, ++replSerial);
    enqueue(async () => {
      if (state !== "running") return;
      const { rc, reports } = await interpret(source, true);
      if (rc === 0) return;
      const first = reports[0];
      cb.print({
        kind: "error",
        text: first
          ? `${first.kind === "compile" ? "Compile" : "Runtime"} error: ${first.message}`
          : "Error",
      });
    });
  }

  function watch(expressions: readonly string[]): Promise<readonly string[]> {
    return new Promise((resolve) => {
      if (state !== "running" || !expressions.length) {
        resolve(expressions.map(() => ""));
        return;
      }
      const values: string[] = [];
      enqueue(async () => {
        for (const expr of expressions) {
          if (state !== "running") break;
          captured = [];
          // A Fiber keeps a failing expression from aborting the others.
          const src = `Fiber.new {\n  Host.callJSON("wrench.watch", (${expr}).toString)\n}.try()`;
          const { rc } = await interpret(src, true);
          values.push(rc === 0 && captured.length ? captured[0]! : "<error>");
          captured = null;
        }
      }, false);
      void chain.then(() => resolve(values));
    });
  }

  const bootHandlers = () => [...handlers].map(([method, arity]) => ({ method, arity }));

  // ── Edit and Continue ────────────────────────────────────────────────────
  function applyCode(): Promise<ApplyResult> {
    if (state === "ended") return Promise.resolve({ status: "not-running" });
    if (applying) return applying;
    if (runningHandler)
      cb.output({ kind: "info", text: `// Changes apply when ${runningHandler} returns` });
    const queued = new Promise<ApplyResult>((resolve) => {
      enqueue(async () => {
        applying = null;
        try {
          resolve(await applyNow());
        } catch (error) {
          resolve({ status: "not-running" });
          throw error;
        }
      });
    });
    applying = queued;
    return queued;
  }

  async function applyNow(): Promise<ApplyResult> {
    const current = vm;
    if (state !== "running" || !current) return { status: "not-running" };
    const code = cb.code();
    const plan = planSwap(live, code, form.name);
    if (plan.kind === "unchanged") return { status: "unchanged" };
    if (plan.kind === "restart") return { status: "restart-required", reason: plan.reason };
    busy++;
    let result;
    try {
      result = await current.hotSwap(plan.source, form.name);
    } catch (error) {
      // End disposed the VM mid-swap.
      if (over()) return { status: "not-running" };
      throw error;
    } finally {
      busy--;
    }
    if (over()) return { status: "not-running" };
    if (result.status === "compile-error") return result;
    if (result.status === "restart-required")
      return { status: "restart-required", reason: restartReason(result, form.name) };
    live = code;
    const next = handlerTable(code);
    const changed =
      next.size !== handlers.size ||
      [...next].some(([name, arity]) => handlers.get(name) !== arity);
    handlers = next;
    // A new, removed or re-aritied handler: the boot class's raise_ table
    // (events raised inside a property assignment) must list the new set.
    if (changed) {
      const raise = await current.hotSwap(
        runClassSource(form.name, bootConstructor, bootHandlers(), true),
        runClassName(form.name),
        { library: true },
      );
      if (raise.status !== "ok" && !over())
        cb.output({
          kind: "error",
          text: `Could not update the event table: ${raise.status === "compile-error" ? raise.message : raise.reason}`,
        });
    }
    cb.output({ kind: "info", text: `// Applied changes to ${form.name}` });
    return { status: "applied" };
  }

  // ── Start ───────────────────────────────────────────────────────────────
  async function start(): Promise<void> {
    setState("starting");
    cb.diagnostics([]);
    cb.output({ kind: "info", text: `// Run ${form.name}` });
    const cls = findClass(outline(snapshot.code), form.name);
    if (!cls) {
      cb.output({
        kind: "error",
        text: `Compile error: the code has no class ${form.name}. The form's code must declare \`class ${form.name} is Form\`.`,
      });
      end();
      return;
    }
    const userConstructor = cls.members.some(
      (m) => m.kind === "constructor" && m.name === "new" && m.params.length === 0,
    );
    try {
      const { createVM } = await import("../../wren/index.ts");
      const created = await createVM({
        thread: "worker",
        stdlib: true,
        library: preludeSource(
          snapshot.controls,
          CONTROL_TYPES.map((t) => t.type),
        ),
        methods,
        write: (text) => {
          const trimmed = text.replace(/\n$/, "");
          if (trimmed && state !== "ended") cb.print({ kind: "stdout", text: trimmed });
        },
        onError: (type, module, line, message) => {
          records.push({ type, module, line, message });
        },
        // A handler stuck in a loop gets "Not Responding: End / Wait" on the
        // run window; End aborts that handler and the form keeps running.
        watchdog: notRespondingSheet({
          parent: () => win,
          title: "Wrench",
          name: () => cb.projectName(),
        }),
      });
      if (over()) {
        created.dispose();
        return;
      }
      vm = created;
    } catch (error) {
      cb.output({ kind: "error", text: `Could not start the Wren VM: ${String(error)}` });
      end();
      return;
    }

    // The form's text, exactly as written.
    const compiled = await interpret(snapshot.code, false);
    if (over()) return;
    if (compiled.rc === 1) {
      // Wren reports a cascade after the first syntax error; VB6 shows the
      // first, and so does Wrench (the live check marks the rest as you fix).
      const first = compiled.reports.find((r) => r.kind === "compile");
      if (first) report(first, "");
      if (first?.line) cb.diagnostics([{ line: first.line, message: first.message }]);
      end();
      if (first?.line) cb.showCode(first.line);
      return;
    }
    if (compiled.rc === 2) {
      const runtime = compiled.reports.find((r) => r.kind === "runtime");
      if (runtime) report(runtime, "");
      if (runtime?.line) cb.diagnostics([{ line: runtime.line, message: runtime.message }]);
      end();
      return;
    }

    const { win: mounted, value } = await mountToolkitWindow(
      {
        app: APP,
        title: `wrench-run:${serial}`,
        label: form.caption,
        contentWidth: form.width,
        contentHeight: form.height,
        // The frame the designer drew around the form (form-chrome.ts).
        ...formFrameFlags(form),
        center: true,
        onClose: () => onRunWindowClose(),
      },
      (runWindow) => buildRunView(runWindow, snapshot),
    );
    if (over()) {
      value?.dispose();
      destroyWindowGroup(mounted);
      return;
    }
    win = mounted;
    view = value ?? null;
    showWindowGroup(mounted);

    bootConstructor = userConstructor;
    const boot = bootSource(form.name, userConstructor, bootHandlers());
    const booted = await interpret(boot, true);
    if (over()) return;
    setState("running");
    if (booted.rc !== 0) {
      const runtime = booted.reports.find((r) => r.kind === "runtime");
      if (runtime) await runtimeError(runtime, ` in ${form.name}.new()`);
      else {
        // The boot source is generated; a compile error in it is Wrench's bug,
        // and must never leave a run that looks alive but hears nothing.
        const first = booted.reports[0];
        cb.output({
          kind: "error",
          text: `The run could not start: ${first ? first.message : "the form could not be created."}`,
        });
        end();
      }
      return;
    }
    wireEvents();
    fire(FORM_OBJECT, "Load");
    // VB6 gives the first control in Tab order the focus once the form shows.
    enqueue(async () => {
      if (state !== "running") return;
      const first = [...(view?.controls.values() ?? [])].find(canFocus);
      if (first) first.instance.focus();
      else view?.focusForm();
    });
  }
  start().catch((error: unknown) => {
    if (over()) return;
    cb.output({ kind: "error", text: `The run could not start: ${String(error)}` });
    end();
  });

  return {
    state: () => state,
    window: () => win,
    end,
    evaluate,
    watch,
    ended,
    applyCode,
    appliedCode: () => live,
  };
}
