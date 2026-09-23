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
//           Form_Load.
//   events  every control event goes through `fire`. No handler → nothing
//           touches the VM. Otherwise the one-line dispatch joins a promise
//           chain, so a handler parked in MsgBox is never re-entered and later
//           events wait their turn.
//   edits   Edit and Continue: `applyCode` joins the same chain, so it waits
//           for the running handler to return, then swaps the edited form
//           class's method bodies into the live VM (edit-continue.ts plans
//           it, WrenVM.hotSwap does it). Me keeps its fields; the next event
//           runs the new code. Edits outside the class, and field or
//           signature changes, need a restart.
//   errors  → Output (the real line, clickable) and the End / Continue /
//           Show Code sheet. The failing handler has already aborted.
//   hangs   The VM's watchdog (W3) raises "Not Responding: End / Wait" on the
//           run window when a handler runs past its budget without yielding.
//           End aborts just that handler: Output says so, and the form keeps
//           running for the next event.
//   end     End / Restart / the designer closing: dispose the VM immediately
//           (never waiting on a handler that may never return), close the
//           window. Closing the run window itself runs Form_Unload first when
//           the VM is idle, then ends.
//
// Every timer the run uses goes through getProc("wrench"), and the run
// registers a teardown there, so killApp/maybeQuit sweep it even if End never
// runs.

import type { Window } from "../../../sdk/gui/toolkit.ts";
import { Label } from "../../../sdk/gui/toolkit.ts";
import { getProc } from "../../app-registry.ts";
import { mountToolkitWindow } from "../../gui-app.ts";
import { formFrameFlags } from "./form-chrome.ts";
import { destroyWindowGroup, showWindowGroup } from "../../window-actions.ts";
import { alertDialog, confirmDialog, customDialog, promptDialog } from "../../dialog.ts";
import type { WrenVM } from "../../wren/index.ts";
import { WATCHDOG_MESSAGE } from "../../wren/debug-protocol.ts";
import { notRespondingSheet } from "../../wren/not-responding.ts";
import type { WrenErrorRecord } from "../../wren/diagnostics.ts";
import { CONTROL_TYPES, controlType, type PropValue } from "./controls/registry.ts";
import { FORM_OBJECT, findClass, handlerName, handlersFor, outline } from "./code-model.ts";
import {
  FORM_ID,
  FORM_RUNTIME_PROPS,
  bootSource,
  dispatchSource,
  eventObjects,
  preludeSource,
  runtimeProps,
  type RuntimeProp,
} from "./prelude.ts";
import { coerceRuntimeValue, errorReports, listCall, type ErrorReport } from "./run-bridge.ts";
import { buildRunView, type RunControl, type RunView } from "./run-view.ts";
import { planSwap, restartReason } from "./edit-continue.ts";
import type { FormDoc, FormSpec } from "./form-model.ts";

export type RunState = "starting" | "running" | "ended";

export interface RunOutput {
  readonly kind: "stdout" | "error" | "info";
  readonly text: string;
  /** The form-text line an error belongs to (clickable in Output). */
  readonly line?: number;
}

export interface RunCallbacks {
  output(entry: RunOutput): void;
  state(state: RunState): void;
  /** Marks for the code editor (a compile error, a runtime error's line). */
  diagnostics(list: readonly { line: number; message: string }[]): void;
  /** Show Code: put the editor on this line. */
  showCode(line: number): void;
  /** The form's code as the editor has it now (Edit and Continue reads it
   *  when a queued apply finally runs). */
  code(): string;
  /** What the Not Responding sheet calls the program (the project's name). */
  projectName(): string;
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
  /** Resolves when the run has ended, however it ended. */
  readonly ended: Promise<void>;
  /** Edit and Continue: apply the editor's code to the running program once
   *  no handler is running. Calls while one is queued share it (it reads the
   *  latest code when it runs). */
  applyCode(): Promise<ApplyResult>;
  /** The code the program is running (the snapshot, then each applied edit). */
  readonly appliedCode: () => string;
}

let runSerial = 0;

const APP = "wrench";
/** A Form_Unload may not hold a closing window's VM forever. */
const UNLOAD_LIMIT_MS = 2000;

export function startRun(snapshot: FormDoc, cb: RunCallbacks): RunHandle {
  const proc = getProc(APP);
  const serial = ++runSerial;
  let state: RunState = "starting";
  let vm: WrenVM | null = null;
  let win: Window | null = null;
  let view: RunView | null = null;
  let chain: Promise<void> = Promise.resolve();
  let busy = 0;
  let records: WrenErrorRecord[] = [];
  const timers = new Set<number>();
  let resolveEnded: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const form: { -readonly [K in keyof FormSpec]: FormSpec[K] } = { ...snapshot.form };
  const handlerSet = (code: string) =>
    new Set(handlersFor(outline(code), form.name, eventObjects(snapshot.controls)).keys());
  let handlers = handlerSet(snapshot.code);
  // The code the VM runs; Edit and Continue moves it forward.
  let live = snapshot.code;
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
    if (state === "running") cb.output({ kind: "info", text: "// Ended" });
    setState("ended");
    unregister();
    for (const id of timers) proc.clearTimeout(id);
    timers.clear();
    vm?.dispose();
    vm = null;
    view?.dispose();
    view = null;
    const closing = win;
    win = null;
    if (closing && !closing.isClosed()) destroyWindowGroup(closing);
    resolveEnded();
  }

  // ── Host bridge (the prelude's WrenchHost_ and the VB dialogs) ─────────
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

  function set(id: string, key: string, raw: unknown): void {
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
      return;
    }
    const c = control(id);
    const props = runtimeProps(controlType(c.spec.type).props);
    const value = coerceRuntimeValue(c.spec.name, propOf(c.spec.name, props, key), raw);
    if (key === "left" || key === "top" || key === "width" || key === "height") {
      const n = Math.round(Number(value));
      const rect = { ...c.rect };
      if (key === "left") rect.x = n;
      else if (key === "top") rect.y = n;
      else if (key === "width") rect.width = Math.max(1, n);
      else rect.height = Math.max(1, n);
      view?.setRect(id, rect);
      return;
    }
    if (key === "visible") {
      view?.setVisible(id, value === true);
      c.instance.set(key, value);
      return;
    }
    c.instance.set(key, value);
    if (c.spec.type === "radio" && key === "value" && value === true) clearOtherRadios(id);
  }

  function clearOtherRadios(id: string): void {
    for (const other of view?.controls.values() ?? [])
      if (other.spec.type === "radio" && other.spec.id !== id) other.instance.set("value", false);
  }

  function call(id: string, name: string, args: readonly unknown[]): PropValue {
    if (id === FORM_ID) {
      if (name === "close") {
        // Form_Unload runs after the handler that asked has returned.
        requestClose();
        return null;
      }
      throw new Error(`Form has no method ${name}.`);
    }
    const c = control(id);
    const i = c.instance;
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

  const json = (fn: (...args: never[]) => unknown) => (arg: string) => {
    const parsed: unknown = JSON.parse(arg);
    const value = (fn as (...a: unknown[]) => unknown)(
      ...(Array.isArray(parsed) ? parsed : [parsed]),
    );
    return JSON.stringify(value ?? null);
  };
  const title = (t: unknown) => (typeof t === "string" && t ? t : form.caption);

  const methods: Record<string, (arg: string) => unknown> = {
    "wrench.get": json((id: string, key: string) => get(id, key)),
    "wrench.set": json((id: string, key: string, value: unknown) => {
      set(id, key, value);
      return null;
    }),
    "wrench.call": json((id: string, name: string, args: unknown[]) => call(id, name, args ?? [])),
    // VB dialogs are sheets on the running form.
    "wrench.msgbox": async (arg: string) => {
      const { prompt, title: t } = JSON.parse(arg) as { prompt: string; title: string };
      await alertDialog(prompt, { title: title(t), parent: win });
      return "null";
    },
    "wrench.inputbox": async (arg: string) => {
      const { prompt, initial } = JSON.parse(arg) as { prompt: string; initial: string };
      const answer = await promptDialog(prompt, {
        title: form.caption,
        defaultValue: initial,
        parent: win,
      });
      return JSON.stringify(answer);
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
      await new Promise<void>((resolve) => {
        const id = proc.setTimeout(() => {
          timers.delete(id);
          resolve();
        }, ms);
        timers.add(id);
      });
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
  function enqueue(step: () => Promise<void>): void {
    chain = chain.then(step).catch((error: unknown) => {
      if (over()) return;
      cb.output({ kind: "error", text: `The run stopped: ${String(error)}` });
      end();
    });
  }

  function fire(object: string, event: string): void {
    const method = handlerName(object, event);
    if (!handlers.has(method) || state !== "running") return;
    enqueue(async () => {
      if (state !== "running") return;
      runningHandler = method;
      try {
        const { rc, reports } = await interpret(dispatchSource(object, event), true);
        if (rc !== 2) return;
        const runtime = reports.find((r) => r.kind === "runtime");
        if (runtime) await runtimeError(runtime, ` in ${method}`);
      } finally {
        runningHandler = null;
      }
    });
  }

  function wireEvents(): void {
    for (const c of view?.controls.values() ?? []) {
      for (const event of controlType(c.spec.type).events)
        c.instance.on(event.name, () => {
          if (c.spec.type === "radio" && c.instance.get("value") === true)
            clearOtherRadios(c.spec.id);
          fire(c.spec.name, event.name);
        });
    }
  }

  /** Form_Unload (bounded), then end — queued behind any running handler. */
  function requestClose(): void {
    enqueue(async () => {
      if (state !== "running") return;
      if (handlers.has(handlerName(FORM_OBJECT, "Unload"))) {
        await Promise.race([
          interpret(dispatchSource(FORM_OBJECT, "Unload"), true),
          new Promise<void>((resolve) => {
            const id = proc.setTimeout(resolve, UNLOAD_LIMIT_MS);
            timers.add(id);
          }),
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
    handlers = handlerSet(code);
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
          if (trimmed && state !== "ended") cb.output({ kind: "stdout", text: trimmed });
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
    wireEvents();
    showWindowGroup(mounted);

    const booted = await interpret(bootSource(form.name, userConstructor), true);
    if (over()) return;
    setState("running");
    if (booted.rc !== 0) {
      const runtime = booted.reports.find((r) => r.kind === "runtime");
      if (runtime) await runtimeError(runtime, ` in ${form.name}.new()`);
      return;
    }
    fire(FORM_OBJECT, "Load");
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
    ended,
    applyCode,
    appliedCode: () => live,
  };
}
