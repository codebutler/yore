// Wrench runtime — one Run of a project. DOM-free orchestration (the no-DOM
// gate covers it): one VM, a window per shown form, a dispatch queue, and the
// host bridge the generated prelude calls.
//
//   start   snapshot the project → one worker VM (killable: a runaway loop
//           never freezes the desktop, and End terminates it) with the stdlib
//           plus the generated prelude as LIBRARY source → interpret every
//           module and form as ONE text (project-model's projectSource; a
//           compile error ends the run before any window exists, marked at
//           its file's own line) → boot one instance per form → the startup
//           object: show the startup form, or run `Main.run()`.
//   forms   the prelude runs VB6's lifecycle in Wren: show() loads the form
//           (the host builds its controls; Form_Load runs in place) and mounts
//           a window sized by contentWidth/contentHeight = the form's client
//           size, where StartUpPosition puts it; hide() drops the window and
//           keeps the controls; close() runs Form_Unload, then unloads. When
//           no form is left loaded after a step, the program has ended.
//   events  every control event goes through `fire`, with VB6's arguments
//           (KeyDown(keyCode, shift), MouseDown(button, shift, x, y)…), on the
//           form it belongs to. No handler → nothing touches the VM. Otherwise
//           the one-line dispatch joins a promise chain, so a handler parked
//           in MsgBox is never re-entered and later events wait their turn.
//           MouseMove, Paint, Resize and Timer COALESCE: while one is
//           queued, a newer one only updates it. Setting a property from
//           code raises nothing (M1.2): events come from the user.
//   drags   (F17) a Draggable control drags once it is pressed and moved a
//           few pixels (the form's pointer reports, not the kernel's
//           captured drag: capture takes a ListBox row's own click away).
//           It carries data: the dragged control, or what its DragStart
//           puts in e.data. The innermost control under the pointer whose
//           AllowDrop is on — else the form, if its own is — hears DragOver
//           enter / over / leave and takes the drop by calling e.accept()
//           (with no DragOver, AllowDrop alone takes it); the one under the
//           release hears Drop; the source then hears DragEnd. The data,
//           the acceptances and whether a Drop ran live on the Wren side
//           (WrenchDrag_). No
//           Mouse* event runs meanwhile, and only the source's own form is a
//           target. Files from Filer dropped on an AllowDrop control or form
//           raise Drop with e.paths (also its data).
//   modal   show(true) runs a message loop in the calling handler: while it
//           waits (wrench.modalWait) every event is handed to it instead of
//           the chain, which is blocked behind that handler. The modal form's
//           window is a sheet on the form that asked, and every other form
//           is inert until it is hidden or unloaded.
//   edits   Edit and Continue: `applyCode` joins the same chain, so it waits
//           for the running handler to return, then swaps each edited FORM
//           class's method bodies into the live VM (edit-continue.ts plans
//           it per form, WrenVM.hotSwap does it). The forms keep their fields;
//           the next event runs the new code. A form whose handler set changed
//           also re-swaps its boot class's raise_ table. Edits outside a form's
//           class, to a module, and field or signature changes need a restart.
//           Each swapped class compiles in a fresh range of lines past the
//           project's text, so its error lines map back to its own file.
//   errors  → Output (the file and line, clickable) and the End / Continue /
//           Show Code sheet. The failing handler has already aborted.
//   hangs   The VM's watchdog (W3) raises "Not Responding: End / Wait" on the
//           run window when a handler runs past its budget without yielding.
//           End aborts just that handler: Output says so, and the form keeps
//           running for the next event.
//   debug   Every event, Form_Load/Unload, the boot and the startup object run
//           under the debugger (F18): breakpoints per file, Break, stepping
//           and Set Next Statement stop the program's own lines (the glue
//           never stops). A runtime error nothing catches stops at its line
//           with the stack intact and asks End / Debug / Continue; Debug is
//           break mode there. While stopped, the Immediate window, Watches,
//           Quick Watch and data tips evaluate in the selected frame, and
//           Edit and Continue swaps on the stopped thread: the stopped call
//           finishes its old body, later calls run the new one. Immediate
//           lines and Watches between events are not debugged. The line
//           hook itself is installed only while something can stop (a
//           breakpoint, a step, Break): an IDE run with none costs nothing
//           (vendor/wren/wren_host.c). A made app (mode "app") has no
//           debugger at all; its errors get End / Continue.
//   menus   A form with menu items gets a titlebar menu (the chevron the
//           designer drew), built from run-menus.ts's live state each time
//           it opens; `popup` opens the same rows at the mouse. A pick, or
//           an item's shortcut while its form is focused, runs
//           WrenchHost_.menuClick_: the item's closure, else its named
//           handler on the item's own form, with an Event whose sender is
//           the item. It always enters the VM — a closure has no handler
//           name the host could check first.
//   end     End / Restart / the designer closing / Program.end(): dispose the
//           VM immediately (never waiting on a handler that may never
//           return), close every window. Closing a form's window itself runs
//           its Form_Unload first when the VM is idle.
//
// Per-form state (handlers, controls, timers, window) lives in one RunForm
// each, so a hot swap of one form class can replace just that form's
// handler table (`RunForm.handlers`).
//
// Every timer the run uses (Time.sleep, the Timer control) goes through
// getProc(info.app), and the run registers a teardown there, so
// killApp/maybeQuit sweep it even if End never runs.

import type { KeyStrokeSample, Window } from "../../sdk/gui/toolkit.ts";
import { Label } from "../../sdk/gui/toolkit.ts";
import { viewport } from "../../sdk/platform/viewport.ts";
import { getProc } from "../app-registry.ts";
import { mountToolkitWindow } from "../gui-app.ts";
import { installAuxiliaryTitleMenu } from "../document-window.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { createRunMenus, menuMethod, type RunMenu } from "./run-menus.ts";
import { beep } from "../audio.ts";
import { storage } from "../app-state.ts";
import { formFrameFlags } from "./form-chrome.ts";
import { destroyWindowGroup, showWindowGroup } from "../window-actions.ts";
import { alertDialog, confirmDialog, customDialog, promptDialog } from "../dialog.ts";
import { buildInterpretSource } from "../wren/repl.ts";
import type {
  WrenDebugAction,
  WrenDebugPause,
  WrenDebugVariable,
  WrenEvaluation,
  WrenSetLineResult,
  WrenStopReason,
  WrenValueRef,
  WrenVM,
} from "../wren/index.ts";
import { WATCHDOG_MESSAGE } from "../wren/debug-protocol.ts";
import { notRespondingSheet } from "../wren/not-responding.ts";
import type { WrenErrorRecord } from "../wren/diagnostics.ts";
import {
  CONTROL_TYPES,
  FONT_KEYS,
  controlType,
  type CallResult,
  type PropValue,
} from "./controls/registry.ts";
import { parseMnemonic } from "./controls/mnemonic.ts";
import { FORM_OBJECT, findClass, handlerName, outline } from "./code-model.ts";
import {
  FORM_EVENTS,
  FORM_RUNTIME_PROPS,
  bootClassSource,
  bootSource,
  eventSource,
  eventTuple,
  type EventData,
  type EventRoute,
  closeFormSource,
  runClassName,
  controlArg,
  formArg,
  menuClickSource,
  preludeForms,
  type DragArg,
  preludeSource,
  runtimeProps,
  startSource,
  type BootForm,
  type RuntimeProp,
} from "./prelude.ts";
import {
  accessKeyOf,
  canActivateControl,
  coerceRuntimeValue,
  errorReports,
  LIST_OPS,
  listOp,
  listStateOf,
  type ListState,
  genericKeyDefault,
  holdKey,
  keyData,
  mouseData,
  windowKey,
  msgBoxIcon,
  msgBoxPlan,
  msgBoxResult,
  nowPart,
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
import { now as wallClock } from "../time.ts";
import { planSwap, restartReason } from "./edit-continue.ts";
import {
  dragBeginSteps,
  dragEndSteps,
  dragMoveSteps,
  dragSourceOf,
  dropTargetOf,
  ghostOrigin,
  pastThreshold,
  pointerDragAction,
  type DragStep,
} from "./drag-session.ts";
import { type ControlSpec, type FormDoc, type FormSpec } from "./form-model.ts";
import {
  STARTUP_MAIN,
  hasMainRun,
  locateLine,
  projectSource,
  type ProjectDoc,
  type SourceUnit,
} from "./project-model.ts";

export type RunState = "starting" | "running" | "ended";

export interface RunOutput {
  readonly kind: "stdout" | "error" | "info" | "result" | "input";
  readonly text: string;
  /** The form or module (id) an error belongs to, and its line there
   *  (clickable in Output). */
  readonly unit?: string;
  readonly line?: number;
}

/** An editor mark: a line of one form's or module's code. */
export interface RunDiagnostic {
  readonly unit: string;
  readonly line: number;
  readonly message: string;
}

export interface RunCallbacks {
  /** Run log: lifecycle and errors (the Output panel). */
  output(entry: RunOutput): void;
  /** System.print and Immediate results (the Immediate window). */
  print(entry: RunOutput): void;
  state(state: RunState): void;
  /** Marks for the code editors (a compile error, a runtime error's line). */
  diagnostics(list: readonly RunDiagnostic[]): void;
  /** Show Code: put the editor of that form or module on this line. */
  showCode(unit: string, line: number): void;
  /** After every event handler (and Immediate line) finishes: Watches. */
  settled?(): void;
  /** A form's or module's code as the editor has it now (Edit and Continue
   *  reads it when a queued apply finally runs). */
  code(unit: string): string;
  /** What the Not Responding sheet calls the program (the project's name). */
  projectName(): string;
  /** Break mode began (or the stop moved: a step, Set Next Statement), or
   *  ended (null) when the program resumed or the run ended. */
  paused?(pause: RunPause | null): void;
}

/** One frame of a stopped program, innermost first. */
export interface RunFrame {
  /** Its index in the VM's stack (what evaluate and children take). */
  readonly index: number;
  /** Wren's name for the function: "Button1_Click()", "(script)". */
  readonly function: string;
  /** The form or module (id) the frame runs in; null for library code. */
  readonly unit: string | null;
  /** Its line in that file (the library's own line when unit is null). */
  readonly line: number;
  /** Wren's stdlib, Wrench's prelude or core: code the user did not write. */
  readonly library: boolean;
  readonly variables: readonly WrenDebugVariable[];
}

/** Break mode: where the program stopped and what it holds. */
export interface RunPause {
  readonly reason: WrenStopReason;
  /** For an "error" stop, the error. */
  readonly message?: string;
  /** The file and line it stopped at (the innermost frame of the user's own
   *  code); unit null when that is not known. */
  readonly unit: string | null;
  readonly line: number;
  readonly frames: readonly RunFrame[];
  /** The project's own top-level variables (modules' `var`s, classes). */
  readonly globals: readonly WrenDebugVariable[];
}

/** The debugger, for the IDE. Every call is a no-op after the run ends. */
export interface RunDebug {
  /** The breakpoints, per form or module id (that file's own lines). */
  setBreakpoints(byUnit: ReadonlyMap<string, readonly number[]>): void;
  /** Continue or step. Only while stopped. */
  resume(action: WrenDebugAction): void;
  /** Break: stop at the next line of the program. False when nothing is
   *  running (the program is waiting for an event). */
  breakNow(): boolean;
  /** Run To Cursor: a one-shot breakpoint there, then Continue if stopped.
   *  False when that line is in no file of the running program. */
  runToCursor(unit: string, line: number): boolean;
  /** Set Next Statement: the stopped frame goes on from that line. */
  setNextStatement(unit: string, line: number): Promise<WrenSetLineResult>;
  /** Evaluate in a stopped frame (RunFrame.index). Runs what it calls. */
  evaluate(source: string, frame: number, expression?: boolean): Promise<WrenEvaluation>;
  children(ref: WrenValueRef): Promise<readonly WrenDebugVariable[]>;
  paused(): RunPause | null;
}

/** Who hosts a run. The Wrench IDE debugs it (breakpoints, Break, stepping,
 *  stop on errors, Show Code). A made app (F10) is just the program: its VM
 *  has no debugger at all, so nothing can install the line hook. */
export type RunMode = "ide" | "app";

/** Whether a run's VM carries the debugger. */
export function runDebugs(mode: RunMode): boolean {
  return mode === "ide";
}

export interface RunInfo {
  /** The registry app the run belongs to: its windows, timers and process
   *  record ("wrench" in the IDE, the made app's own id). */
  readonly app: string;
  readonly mode: RunMode;
  /** Program.title — the project's name. */
  readonly title: string;
  /** Program.path — the folder it is saved in. */
  readonly path: string;
  /** Print Setup: the page PrintForm and the Printer start from. */
  readonly page?: PageSetup;
  /** Step Into from design: stop at the startup object's first line. */
  readonly breakAtFirstLine?: boolean;
}

/** What one Edit and Continue apply did. */
export type ApplyResult =
  | { readonly status: "applied" }
  /** The program already runs this code. */
  | { readonly status: "unchanged" }
  /** The run is starting or has ended; nothing was applied. */
  | { readonly status: "not-running" }
  /** Nothing was swapped; the old code keeps running. */
  | {
      readonly status: "compile-error";
      /** The form (id) whose edit did not compile, and the line there. */
      readonly unit: string;
      readonly line: number | null;
      readonly message: string;
    }
  /** `reason` completes "This edit …". Nothing was swapped. */
  | { readonly status: "restart-required"; readonly reason: string };

export interface RunHandle {
  readonly state: () => RunState;
  /** Every window the run has showing (a Start while running raises them). */
  readonly windows: () => readonly Window[];
  /** End the run now (End, Restart, designer close, killApp). Idempotent. */
  end(): void;
  /** The Immediate window: run one line of Wren in the running program,
   *  between events — or, in break mode, in stack frame `frame`. A bare
   *  expression prints its value. */
  evaluate(line: string, frame?: number): void;
  /** Watches: each expression's value (or error) after the queue settles —
   *  or, in break mode, evaluated in stack frame `frame` at once. */
  watch(expressions: readonly string[], frame?: number): Promise<readonly string[]>;
  readonly debug: RunDebug;
  /** Resolves when the run has ended, however it ended. */
  readonly ended: Promise<void>;
  /** Edit and Continue: apply the editor's code to the running program once
   *  no handler is running. Calls while one is queued share it (it reads the
   *  latest code when it runs). */
  applyCode(): Promise<ApplyResult>;
  /** The code the program is running, per form and module id (the
   *  snapshot, then each applied edit). */
  readonly appliedCode: () => ReadonlyMap<string, string>;
}

/** `localStorage["yore.wrench.runDebug"] = "1"` logs every input the run
 *  windows report, every event dispatch decision and every form lifecycle
 *  step (`[wrench-run]`). */
function dbg(...args: unknown[]): void {
  if (storage.get("yore.wrench.runDebug") === "1") console.debug("[wrench-run]", ...args);
}

let runSerial = 0;
let replSerial = 0;

/** A Form_Unload may not hold a closing window's VM forever. */
const UNLOAD_LIMIT_MS = 2000;
/** Events that coalesce while queued: only the newest arguments run. */
const COALESCE = new Set(["MouseMove", "Timer", "Paint", "Resize"]);

/** One form of the running project. */
interface RunForm {
  readonly id: string;
  /** The form as it was when Run began. */
  readonly doc: FormDoc;
  /** Its live form-level properties (text, size, BackColor). */
  readonly form: { -readonly [K in keyof FormSpec]: FormSpec[K] };
  /** Handler method name → how many parameters it declares. */
  handlers: Map<string, number>;
  /** Its controls, from the load until the unload. */
  view: RunView | null;
  /** Its window, while it shows. */
  win: Window | null;
  /** Wrench itself is dropping the window (a hide or unload): its close
   *  callback is not the user's. */
  dropping: boolean;
  /** Where its window was when it was last hidden: a later show puts it back. */
  lastFrame: { left: number; top: number } | null;
  /** Shown with show(true) and not yet hidden. */
  modal: boolean;
  /** The control holding the keyboard focus (from its focus reports). */
  focusedId: string | null;
  /** Which control's host a key stroke came up through (set by the control's
   *  own report, read by the window's handler for the same stroke). */
  keyFrom: RunControl | null;
  /** Access keys: each control's `&` letter (first one wins, in Tab order). */
  readonly accessKeys: Map<string, RunControl>;
  /** Timer controls: one pending timeout each. */
  readonly timers: Map<string, { id: number | null }>;
  /** Where the pointer last was over the form, in form coordinates
   *  (`popup` with no position opens there). */
  pointer: { x: number; y: number } | null;
}

/** A control being dragged (F17). One at a time, on the source's form. */
interface DragSession {
  readonly form: RunForm;
  readonly source: RunControl;
  /** One per drag: the Wren side keys the drag's data and refusals by it. */
  readonly serial: number;
  /** Where in the source the pointer held it, so the outline keeps its place. */
  readonly grab: { x: number; y: number };
  readonly size: { width: number; height: number };
  /** The page point the pointer is at. */
  at: { x: number; y: number };
  /** What it is over: a control id, "" = the form, null = nothing that
   *  takes drops. */
  target: string | null;
  /** The target takes it: it has no DragOver handler (AllowDrop said
   *  yes), or its DragOver called e.accept(). */
  accepted: boolean;
}

/** An entry for a dialog's message loop (the prelude's loop_): [form,
 *  kind, …] — "event" (eventTuple), "menu" [item, method], "close" (a
 *  window's close button), "host" [step]. */
type ModalEvent = [formId: string, kind: string, ...rest: unknown[]];

interface ModalLoop {
  readonly formId: string;
  /** The form whose handler is waiting in the loop (dialogs sheet onto it
   *  between the loop's own events). */
  readonly owner: RunForm | null;
  readonly queue: ModalEvent[];
  waiter: ((event: ModalEvent | null) => void) | null;
  done: boolean;
}

/** The methods an event can reach on a form's class: name → how many
 *  parameters it declares. Every instance method, not only `<Name>_<Event>`
 *  ones: a shared handler (`digitClick(e)`) is any method the designer hands
 *  an event to. The first declared of an overloaded name wins. */
function handlerTable(doc: FormDoc, code: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of findClass(outline(code), doc.form.name)?.members ?? [])
    if (m.kind === "method" && !out.has(m.name)) out.set(m.name, m.params.length);
  return out;
}

export function startRun(project: ProjectDoc, cb: RunCallbacks, info: RunInfo): RunHandle {
  const proc = getProc(info.app);
  const debugging = runDebugs(info.mode);
  const serial = ++runSerial;
  let state: RunState = "starting";
  let vm: WrenVM | null = null;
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
  const units: readonly SourceUnit[] = projectSource(project).units;
  const forms = new Map<string, RunForm>();
  /** Control id → the form it is on. */
  const formOfControl = new Map<string, RunForm>();
  for (const { id, doc } of project.forms) {
    const f: RunForm = {
      id,
      doc,
      form: { ...doc.form },
      handlers: handlerTable(doc, doc.code),
      view: null,
      win: null,
      dropping: false,
      lastFrame: null,
      modal: false,
      focusedId: null,
      keyFrom: null,
      accessKeys: new Map(),
      timers: new Map(),
      pointer: null,
    };
    forms.set(id, f);
    for (const c of doc.controls) formOfControl.set(c.id, f);
  }
  const modals: ModalLoop[] = [];
  /** The coalescing key of a queued modal entry. */
  const modalKeys = new WeakMap<ModalEvent, string>();
  /** The control being dragged, if any. */
  let drag: DragSession | null = null;
  /** The form whose press just ended a drag: the Click that same release
   *  raises (on the source, or on the form under both ends) is the drop's. */
  let swallowClicks: RunForm | null = null;
  /** A press on a Draggable control that has not moved far enough yet. */
  let pressed: { form: RunForm; source: RunControl; at: { x: number; y: number } } | null = null;
  let dragSerial = 0;
  /** Every menu item's live state (the Menu Editor's and code's). */
  const runMenus = createRunMenus(project.forms);
  /** The form whose event is being dispatched (a runtime error's sheet). */
  let current: RunForm | null = null;
  // Edit and Continue: the code each form and module runs (moves forward
  // with each applied edit), the handler the chain is running, and an apply
  // in flight.
  const live = new Map<string, string>([
    ...project.forms.map((f) => [f.id, f.doc.code] as const),
    ...project.modules.map((m) => [m.id, m.code] as const),
  ]);
  // Print Setup's page: this.printForm and the Printer start from it.
  const page: PageSetup = info.page ?? DEFAULT_PAGE_SETUP;
  let printer = printerInit(page);
  let runningHandler: string | null = null;
  let applying: Promise<ApplyResult> | null = null;
  /** Lines each applied edit's class compiled at (see applyNow). */
  const swapWindows: { unit: string; start: number; end: number }[] = [];
  /** Whether each form's class declared `construct new()` at boot (its boot
   *  class calls super() then; a re-swap keeps it that way). */
  const userConstructors = new Map<string, boolean>();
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
    if (pause) {
      pause = null;
      cb.paused?.(null);
    }
    setState("ended");
    unregister();
    for (const id of timers) proc.clearTimeout(id);
    timers.clear();
    for (const m of modals.splice(0)) m.waiter?.(null);
    drag = null;
    vm?.dispose();
    vm = null;
    for (const f of forms.values()) {
      clearTimers(f);
      dropWindow(f);
      f.view?.dispose();
      f.view = null;
    }
    // Controls code made (or removed) that no form holds.
    for (const c of loose.values()) c.instance.dispose();
    loose.clear();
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

  /** A combined-source line as `{ unit, line }` of one form or module. */
  function place(line: number | null): { unit: string; line: number } | null {
    if (line === null) return null;
    for (let i = swapWindows.length - 1; i >= 0; i--) {
      const w = swapWindows[i]!;
      if (line >= w.start && line < w.end) return { unit: w.unit, line: line - w.start + 1 };
    }
    const at = locateLine(units, line);
    return at ? { unit: at.unit.id, line: at.line } : null;
  }

  // ── Forms: load, show, hide, unload ──────────────────────────────────────
  function formById(id: string): RunForm {
    const f = forms.get(id);
    if (!f) throw new Error("That form is not in the running project.");
    return f;
  }

  function loadForm(f: RunForm): void {
    if (f.view) return;
    dbg("load", f.form.name);
    f.view = buildRunView(f.doc);
    wireEvents(f);
  }

  /** Mount a window around the form's live controls, where StartUpPosition
   *  (or the last hide) put it. A modal form is a sheet on the form that
   *  asked, so that form is blocked the way a MsgBox blocks it. */
  async function showForm(f: RunForm, modal: boolean, ownerId: string | null): Promise<void> {
    loadForm(f);
    if (f.win) {
      if (modal && !f.modal)
        throw new Error(`${f.form.name} is already showing; hide it before showing it modally.`);
      showWindowGroup(f.win);
      return;
    }
    const owner = modal && ownerId ? forms.get(ownerId) : undefined;
    const sheet = owner && owner !== f && owner.win ? owner.win : null;
    const manual = f.form.startPosition === "manual" || f.lastFrame !== null;
    dbg("show", f.form.name, { modal, sheet: !!sheet });
    const view = f.view!;
    const { win } = await mountToolkitWindow(
      {
        app: info.app,
        title: `wrench-run:${serial}:${f.id}`,
        label: f.form.text,
        contentWidth: f.form.width,
        contentHeight: f.form.height,
        // The frame the designer drew around the form (form-chrome.ts).
        ...formFrameFlags(f.form),
        // Its menu is the titlebar menu (pc has no menubars).
        ...(f.doc.menus.length ? { titleMenu: true } : {}),
        ...(sheet
          ? { sheet }
          : {
              // Mounted hidden, so a Manual form never flashes at the cascade.
              minimized: true,
              ...(f.form.startPosition === "center" && !manual ? { center: true } : {}),
            }),
        onClose: () => onRunWindowClose(f),
      },
      (runWindow) => view.attach(runWindow),
    );
    if (over() || f.view !== view) {
      view.detach();
      destroyWindowGroup(win);
      return;
    }
    f.win = win;
    if (f.doc.menus.length)
      installAuxiliaryTitleMenu(win, () =>
        // A modal form elsewhere blocks this one's menu too.
        activeModalBlocks(f) ? [] : runMenus.rows(runMenus.top(f.id), (item) => clickMenu(f, item)),
      );
    if (!sheet && manual) {
      const at = f.lastFrame ?? { left: f.form.left, top: f.form.top };
      win.setGeometry({ left: at.left, top: at.top });
    }
    showWindowGroup(win);
    if (modal) {
      f.modal = true;
      modals.push({ formId: f.id, owner: owner ?? null, queue: [], waiter: null, done: false });
      applyModality();
    }
    // VB6 gives the first control in Tab order the focus when a form shows.
    const first = [...view.controls.values()].find(canFocus);
    if (first) first.instance.focus();
    else view.focusForm();
  }

  function dropWindow(f: RunForm): void {
    // A drag on a form that goes away just stops (no Drop, no DragEnd).
    if (drag?.form === f) {
      f.view?.setDragGhost(null);
      drag = null;
    }
    const win = f.win;
    if (!win) return;
    f.win = null;
    if (!win.isClosed()) {
      const frame = win.frame();
      f.lastFrame = { left: frame.left, top: frame.top };
      f.view?.detach();
      f.dropping = true;
      destroyWindowGroup(win);
      f.dropping = false;
    }
  }

  function hideForm(f: RunForm): void {
    if (f.modal)
      throw new Error(`${f.form.name} is a dialog: it ends with close(result), not hide().`);
    dbg("hide", f.form.name);
    dropWindow(f);
  }

  function unloadForm(f: RunForm): void {
    dbg("unload", f.form.name);
    clearTimers(f);
    dropWindow(f);
    finishModal(f);
    f.view?.dispose();
    f.view = null;
    f.focusedId = null;
    f.keyFrom = null;
    f.accessKeys.clear();
    // A form loaded again starts where the designer put it, menus included.
    f.lastFrame = null;
    f.pointer = null;
    runMenus.reset(f.id);
    Object.assign(f.form, f.doc.form);
  }

  /** The dialog unloaded: its message loop returns. */
  function finishModal(f: RunForm): void {
    if (!f.modal) return;
    f.modal = false;
    for (const m of modals)
      if (m.formId === f.id && !m.done) {
        m.done = true;
        m.waiter?.(null);
        m.waiter = null;
      }
    applyModality();
  }

  /** While a modal form shows, every other form is inert (the owner is also
   *  under its sheet): VB6 blocks the rest of the program's windows. */
  function applyModality(): void {
    const top = modals.filter((m) => !m.done).at(-1);
    for (const f of forms.values()) f.view?.form.inert(top !== undefined && top.formId !== f.id);
  }

  /** The next entry for a dialog's loop. The form it belongs to is the one
   *  whose event runs until the loop asks again (a dialog sheets onto it). */
  function modalWait(formId: string): Promise<ModalEvent | null> {
    const loop = modals.find((m) => m.formId === formId && !m.done);
    if (!loop) return Promise.resolve(null);
    current = loop.owner;
    const handOut = (event: ModalEvent | null) => {
      if (event) current = forms.get(event[0]) ?? current;
      return event;
    };
    const next = loop.queue.shift();
    if (next) return Promise.resolve(handOut(next));
    return new Promise((resolve) => {
      loop.waiter = (event) => {
        loop.waiter = null;
        resolve(handOut(event));
      };
    });
  }

  /** Whether a modal form other than `f` is up (f's window is inert). */
  function activeModalBlocks(f: RunForm): boolean {
    const top = activeModal();
    return top !== undefined && top.formId !== f.id;
  }

  /** The innermost modal loop that is still waiting on events, if any. */
  function activeModal(): ModalLoop | undefined {
    return modals.filter((m) => !m.done).at(-1);
  }

  /** Hand an entry to a dialog's loop. `coalesce` names entries of which
   *  only the newest runs (a MouseMove, a timer tick): one still queued with
   *  the same key takes the new one's place. */
  function deliverModal(loop: ModalLoop, event: ModalEvent, coalesce?: string): void {
    if (coalesce !== undefined) {
      const at = loop.queue.findIndex((e) => modalKeys.get(e) === coalesce);
      if (at >= 0) {
        modalKeys.set(event, coalesce);
        loop.queue[at] = event;
        return;
      }
      modalKeys.set(event, coalesce);
    }
    if (loop.waiter) loop.waiter(event);
    else loop.queue.push(event);
  }

  /** After a step: a modal loop cannot outlive the handler it ran in (an
   *  error unwound it). When no form is loaded, the program has ended. */
  function afterStep(): void {
    if (over()) return;
    if (modals.length) {
      modals.length = 0;
      for (const f of forms.values()) f.modal = false;
      applyModality();
    }
    if (![...forms.values()].some((f) => f.view)) end();
  }

  // ── Host bridge (the prelude's WrenchHost_ and the library classes) ──────
  function control(id: string): RunControl {
    const found = formOfControl.get(id)?.view?.controls.get(id) ?? loose.get(id);
    if (!found) throw new Error("That control is not on a loaded form.");
    return found;
  }
  /** How code names a control in a message: its name, or its type's for one
   *  made at run time. */
  const nameOf = (c: RunControl) => c.spec.name || controlType(c.spec.type).label;

  // ── Events → handlers (F11, M1.1) ────────────────────────────────────────
  // An event runs the form's method for it — the one the designer picked in
  // Events (`spec.handlers`), else the default `<Name>_<Event>` — and then a
  // closure code gave with on<Event> {…}: both, in that order. `listeners`
  // holds which (control or form) id has a closure for which event.
  const listeners = new Map<string, Set<string>>();

  function routeOf(f: RunForm, from: RunControl | null, event: string): EventRoute | null {
    const id = from ? from.spec.id : f.id;
    const listen = listeners.get(id)?.has(event) === true;
    const picked = from?.spec.handlers?.[event];
    let method: string | null = null;
    if (picked !== undefined) method = f.handlers.has(picked) ? picked : null;
    else if (!from || from.spec.name) {
      const named = handlerName(from ? from.spec.name : FORM_OBJECT, event);
      if (f.handlers.has(named)) method = named;
    }
    if (method === null && !listen) return null;
    return { method, listen, sender: from ? from.spec.id : null };
  }

  // ── Controls made at run time (Button.new(), this.add, remove) ─────────────
  /** Controls on no form: made with new() and not yet added, or removed. */
  const loose = new Map<string, RunControl>();
  let madeSerial = 0;

  function create(type: string): string {
    const kind = controlType(type);
    const id = `rt_${serial}_${++madeSerial}`;
    const spec: ControlSpec = {
      id,
      type,
      name: "",
      x: 0,
      y: 0,
      width: kind.defaultSize.width,
      height: kind.defaultSize.height,
      // After every designed control in Tab order, in the order code made them.
      tabIndex: 100000 + madeSerial,
      props: kind.defaultProps(""),
    };
    loose.set(id, {
      spec,
      instance: kind.build("run", spec.props),
      rect: { x: 0, y: 0, width: spec.width, height: spec.height },
      visible: spec.props.visible !== false,
    });
    dbg("create", type, id);
    return id;
  }

  /** Put a control on form `formId` (inside `parent`), or — formId null —
   *  take it off the form it is on. */
  function placeControl(id: string, formId: string | null, parent: string | null): null {
    const c = control(id);
    const from = formOfControl.get(id);
    if (from?.view?.controls.get(id)) {
      moveFocusFrom(from, c);
      const slot = from.timers.get(id);
      if (slot?.id != null) proc.clearTimeout(slot.id);
      from.timers.delete(id);
      from.view.removeControl(id);
      formOfControl.delete(id);
      refreshAccessKeys(from);
    }
    if (formId === null) {
      loose.set(id, c);
      dbg("remove", id);
      return null;
    }
    const f = formById(formId);
    loadForm(f);
    if (parent !== null) {
      const container = f.view!.controls.get(parent);
      if (!container || !controlType(container.spec.type).container)
        throw new Error("Only a GroupBox, PictureBox, Row or Column can hold other controls.");
      if (parent === id) throw new Error(`${nameOf(c)} cannot hold itself.`);
    }
    loose.delete(id);
    f.view!.addControl(c, parent);
    formOfControl.set(id, f);
    wireControl(f, c);
    refreshAccessKeys(f);
    dbg("add", f.form.name, id, parent);
    return null;
  }

  /** `this.group(name)` (name null: `this.controls`): ids in Tab order. */
  function groupOf(formId: string, name: string | null): string[] {
    const f = formById(formId);
    loadForm(f);
    return [...f.view!.controls.values()]
      .filter((c) => name === null || c.instance.get("group") === name)
      .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex)
      .map((c) => c.spec.id);
  }

  /** on<Event> {…} on a control or a form (id): a closure now listens
   *  (true), or no longer does (false). */
  function listen(id: string, event: string, on: unknown): null {
    const f = forms.get(id);
    const events = f ? FORM_EVENTS : controlType(control(id).spec.type).events;
    if (!events.some((e) => e.name === event))
      throw new Error(`${f ? f.form.name : nameOf(control(id))} has no ${event} event.`);
    let set = listeners.get(id);
    if (!set) listeners.set(id, (set = new Set()));
    if (on === true) set.add(event);
    else set.delete(event);
    return null;
  }

  function refreshAccessKeys(f: RunForm): void {
    f.accessKeys.clear();
    collectAccessKeys(f);
  }
  function propOf(owner: string, props: readonly RuntimeProp[], key: string): RuntimeProp {
    const prop = props.find((p) => p.key === key);
    if (!prop) throw new Error(`${owner} has no property ${key}.`);
    return prop;
  }

  function get(id: string, key: string): PropValue {
    const f = forms.get(id);
    if (f) {
      switch (key) {
        case "name":
          return f.form.name;
        case "text":
          return f.form.text;
        case "width":
          return f.form.width;
        case "height":
          return f.form.height;
        case "backColor":
          return f.form.backColor;
        case "allowDrop":
          return f.form.allowDrop;
        default:
          throw new Error(`${f.form.name} has no property ${key}.`);
      }
    }
    const c = control(id);
    // A Row/Column places its children; Left/Top/Width/Height are that layout.
    if (key === "left" || key === "top" || key === "width" || key === "height")
      formOfControl.get(id)?.view?.syncFlow(id);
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

  /** Assign a property. Nothing is raised: events come from the user only
   *  (M1.2), so code that fills a form never runs a Change handler. */
  function set(id: string, key: string, raw: unknown): null {
    const f = forms.get(id);
    if (f) {
      const value = coerceRuntimeValue(f.form.name, propOf("Form", FORM_RUNTIME_PROPS, key), raw);
      if (key === "text") {
        f.form.text = String(value);
        f.win?.title(f.form.text);
      } else if (key === "width" || key === "height") {
        const n = Math.max(key === "width" ? 100 : 60, Math.round(Number(value)));
        f.form[key] = n;
        f.view?.setFormSize(f.form.width, f.form.height);
      } else if (key === "backColor") {
        f.form.backColor = value === null ? null : String(value);
        f.view?.setFormBackColor(f.form.backColor);
      } else if (key === "allowDrop") {
        f.form.allowDrop = value === true;
        f.view?.setFileDrop("", f.form.allowDrop);
      }
      return null;
    }
    // A control made with new() and not yet added (or removed) is on no
    // form: its values and rect wait for this.add.
    const c = control(id);
    const owner = formOfControl.get(id)?.view?.controls.get(id) ? formOfControl.get(id) : undefined;
    const kind = controlType(c.spec.type);
    const props = runtimeProps(kind.props);
    const value = coerceRuntimeValue(nameOf(c), propOf(nameOf(c), props, key), raw);
    if (key === "left" || key === "top" || key === "width" || key === "height") {
      const n = Math.round(Number(value));
      const rect = { ...c.rect };
      if (key === "left") rect.x = n;
      else if (key === "top") rect.y = n;
      else if (key === "width") rect.width = Math.max(1, n);
      else rect.height = Math.max(1, n);
      if (owner) owner.view!.setRect(id, rect);
      else c.rect = rect;
      return null;
    }
    if (key === "visible") {
      if (owner) owner.view!.setVisible(id, value === true);
      else c.visible = value === true;
      c.instance.set(key, value);
      if (owner && value !== true) moveFocusFrom(owner, c);
      return null;
    }
    // Sorted on or off from code: the selection stays on its item.
    const chosen = kind.list === "items" && key === "sorted" ? listStateOf(c.instance) : null;
    c.instance.set(key, value);
    if (chosen && chosen.selectedIndex !== null) {
      const now = listStateOf(c.instance);
      applyList(c.instance, {
        ...now,
        selectedIndex: now.items.indexOf(chosen.items[chosen.selectedIndex]!),
      });
    }
    if (!owner) return null;
    if (key === "spacing" || key === "padding" || key === "justify" || key === "align")
      owner.view?.setFlow(id);
    if (key === "enabled") owner.view?.setEnabled(id, value !== false);
    if (key === "allowDrop") owner.view?.setFileDrop(id, value === true);
    if (key === "enabled" && value === false) moveFocusFrom(owner, c);
    if (value === true && kind.props.some((p) => p.key === key && p.exclusive))
      clearOthers(owner, c, key);
    if (kind.type === "timer" && (key === "interval" || key === "enabled")) scheduleTimer(owner, c);
    return null;
  }

  /** One control of a type may hold an exclusive boolean — per form
   *  (Button Default/Cancel) or per container (RadioButton Value): the
   *  others let go without raising anything. */
  function clearOthers(f: RunForm, c: RunControl, key: string): void {
    const view = f.view;
    if (!view) return;
    const scope = controlType(c.spec.type).props.find((p) => p.key === key)?.exclusive;
    const home = view.parentOf(c.spec.id);
    for (const other of view.controls.values())
      if (
        other.spec.type === c.spec.type &&
        other.spec.id !== c.spec.id &&
        (scope !== "container" || view.parentOf(other.spec.id) === home)
      )
        other.instance.set(key, false);
  }

  async function call(id: string, name: string, args: readonly unknown[]): Promise<CallResult> {
    const form = forms.get(id);
    if (form) {
      if (name === "printForm") {
        form.view?.printForm({ title: form.form.text, ...page });
        return null;
      }
      throw new Error(`${form.form.name} has no method ${name}.`);
    }
    const owner = formOfControl.get(id);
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
            throw new Error(`${nameOf(c)}.move takes numbers.`);
        const rect = {
          x: Math.round(left ?? c.rect.x),
          y: Math.round(top ?? c.rect.y),
          width: Math.max(1, Math.round(width ?? c.rect.width)),
          height: Math.max(1, Math.round(height ?? c.rect.height)),
        };
        // A control made with new() and not added yet keeps it for its add.
        if (owner?.view?.controls.get(id)) owner.view.setRect(id, rect);
        else c.rect = rect;
        return null;
      }
      case "bringToFront":
        owner?.view?.setZ(id, 0);
        return null;
      case "sendToBack":
        owner?.view?.setZ(id, 1);
        return null;

      case "showOpen":
      case "showSave":
        return showFileDialog(owner!, c, name === "showSave");
      case "showColor":
        return showColorDialog(owner!, c);
      case "showFont":
        return showFontDialog(owner!, c);
    }
    // A list's items and selection (M1.10): a FileList answers from its
    // folder; a ListBox or ComboBox from its live values.
    if (kind.list && LIST_OPS.has(name)) {
      if (kind.list === "files") return i.call?.(name, args) ?? null;
      const before = listStateOf(i);
      const out = listOp(nameOf(c), before, name, args);
      if (out.state !== before) applyList(i, out.state);
      return out.result as CallResult;
    }
    if (!kind.methods?.some((m) => m.name === name))
      throw new Error(`${nameOf(c)} has no method ${name}.`);
    if (i.call) return i.call(name, args);
    throw new Error(`${nameOf(c)} has no method ${name}.`);
  }

  /** A list's new items and selection, written to its live values. */
  function applyList(i: RunControl["instance"], next: ListState): void {
    const items = next.items.join("\n");
    if (i.get("items") !== items) i.set("items", items);
    if (i.get("selectedIndex") !== next.selectedIndex) i.set("selectedIndex", next.selectedIndex);
  }

  /** A Menu's property or submenu, Menu.new, or a form's popup. */
  function menuStep(op: string, args: readonly unknown[]): unknown {
    const id = String(args[0] ?? "");
    switch (op) {
      case "new":
        return runMenus.create(String(args[0] ?? ""));
      case "get":
        return runMenus.get(id, String(args[1]) as Parameters<typeof runMenus.get>[1]);
      case "set":
        runMenus.set(id, String(args[1]) as Parameters<typeof runMenus.set>[1], args[2]);
        return null;
      case "items":
        return runMenus.items(id);
      case "add":
        runMenus.add(id, String(args[1]), typeof args[2] === "number" ? args[2] : null);
        return null;
      case "remove":
        runMenus.remove(id, String(args[1]));
        return null;
      case "clear":
        runMenus.clear(id);
        return null;
      case "popup":
        popup(formById(id), args[1], args[2], args[3]);
        return null;
      default:
        throw new Error(`Menu has no ${op}.`);
    }
  }

  /** `popup(menu)`: a Menu's items, or a List of Menus, at x/y in the form
   *  (else where the pointer last was over it). It returns at once; a pick
   *  runs as the next event. */
  function popup(f: RunForm, spec: unknown, x: unknown, y: unknown): void {
    const view = f.view;
    const win = f.win;
    if (!view || !win) throw new Error(`${f.form.name} is not showing, so it can't pop up a menu.`);
    const ids = typeof spec === "string" ? runMenus.items(spec) : (spec as string[]);
    const at =
      typeof x === "number" && typeof y === "number"
        ? { x, y }
        : (f.pointer ?? { x: f.form.width / 2, y: f.form.height / 2 });
    const box = view.form.rect();
    openMenu(
      {
        x: box.left + at.x,
        y: box.top + at.y,
        items: () => runMenus.rows(ids, (item) => clickMenu(f, item)),
      },
      win.requireEnvironment(),
    );
  }

  /** A menu item was picked (or its shortcut pressed) on form `f`. */
  function clickMenu(f: RunForm, item: RunMenu): void {
    if (state !== "running") return;
    // A Menu Editor item's handler is on its own form's class; an item code
    // made belongs to the form that showed it.
    const target = (item.formId ? forms.get(item.formId) : undefined) ?? f;
    const method = item.formId === target.id ? menuMethod(item, target.handlers) : null;
    dbg("menu", f.form.name, item.name ?? item.text, method ?? "(closure or nothing)");
    const loop = activeModal();
    if (loop) {
      deliverModal(loop, [target.id, "menu", item.id, method]);
      return;
    }
    enqueue(async () => {
      if (state !== "running") return;
      current = target;
      runningHandler = `${target.form.name}.${method ?? `${item.name ?? "Menu"}.onClick`}`;
      try {
        const { rc, reports } = await interpret(menuClickSource(target.id, item.id, method), true);
        if (rc !== 2) return;
        const runtime = reports.find((r) => r.kind === "runtime");
        if (runtime) await runtimeError(runtime, ` in ${runningHandler}`);
      } finally {
        runningHandler = null;
      }
    });
  }

  /** A form's lifecycle step, from the prelude's Form class. */
  async function formStep(id: string, what: string, arg: unknown): Promise<PropValue> {
    const f = formById(id);
    switch (what) {
      case "load":
        loadForm(f);
        return null;
      case "show": {
        const [modal, ownerId] = Array.isArray(arg) ? arg : [false, null];
        await showForm(f, modal === true, typeof ownerId === "string" ? ownerId : null);
        return null;
      }
      case "hide":
        hideForm(f);
        return null;
      case "unload":
        unloadForm(f);
        return null;
      case "visible":
        return f.win !== null;
      default:
        throw new Error(`Form has no ${what}.`);
    }
  }

  /** The window a dialog raised by the running code sheets onto: the form
   *  whose code asked, else the one whose event runs, else any showing form. */
  function dialogParent(formId?: unknown): Window | null {
    const asked = typeof formId === "string" ? forms.get(formId)?.win : null;
    return asked ?? current?.win ?? [...forms.values()].find((f) => f.win)?.win ?? null;
  }
  function titleFor(formId?: unknown): string {
    const f = (typeof formId === "string" ? forms.get(formId) : null) ?? current;
    return f?.form.text ?? info.title ?? "Wrench";
  }

  // ── CommonDialog ─────────────────────────────────────────────────────────
  const dialogTitle = (c: RunControl, fallback: string) => {
    const t = String(c.instance.get("dialogTitle") ?? "");
    return t || fallback;
  };

  async function showFileDialog(f: RunForm, c: RunControl, save: boolean): Promise<PropValue> {
    const { pickPath } = await import("../file-picker.ts");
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
      parent: f.win ?? dialogParent(),
    });
    if (over() || picked === null) return null;
    c.instance.set("fileName", picked);
    return picked;
  }

  async function showColorDialog(f: RunForm, c: RunControl): Promise<PropValue> {
    const parent = f.win ?? dialogParent();
    if (!parent) return null;
    const start = String(c.instance.get("color") ?? "#000000");
    const picker = colorBody(start, parent.requireEnvironment());
    const ok = await customDialog({
      title: dialogTitle(c, "Color"),
      body: picker.body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      parent,
    });
    if (over() || ok !== true) return null;
    c.instance.set("color", picker.value());
    return picker.value();
  }

  async function showFontDialog(f: RunForm, c: RunControl): Promise<PropValue> {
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
      parent: f.win ?? dialogParent(),
    });
    if (over() || ok !== true) return null;
    const chosen = picker.value();
    for (const key of FONT_KEYS) c.instance.set(key, chosen[key]);
    return true;
  }

  // ── Timer controls ───────────────────────────────────────────────────────
  // One pending timeout per Timer; a tick re-arms itself. Setting Interval or
  // Enabled re-arms from now, as VB6 does. Ticks stop when the form unloads.
  function scheduleTimer(f: RunForm, c: RunControl): void {
    let slot = f.timers.get(c.spec.id);
    if (!slot) f.timers.set(c.spec.id, (slot = { id: null }));
    if (slot.id !== null) proc.clearTimeout(slot.id);
    slot.id = null;
    const interval = Math.round(Number(c.instance.get("interval") ?? 0));
    if (over() || c.instance.get("enabled") === false || !(interval > 0)) return;
    const tick = () => {
      if (!slot || over() || !f.view) return;
      slot.id = proc.setTimeout(tick, interval);
      fire(f, c, "Timer");
    };
    slot.id = proc.setTimeout(tick, interval);
  }
  function clearTimers(f: RunForm): void {
    for (const t of f.timers.values()) if (t.id !== null) proc.clearTimeout(t.id);
    f.timers.clear();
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
  const title = (t: unknown, formId?: unknown) =>
    typeof t === "string" && t ? t : titleFor(formId);

  const methods: Record<string, (arg: string) => unknown> = {
    "wrench.get": json((id: string, key: string) => get(id, key)),
    "wrench.set": json((id: string, key: string, value: unknown) => set(id, key, value)),
    // A held key's KeyDown handler called preventDefault().
    "wrench.prevent": json((serial: unknown) => {
      if (typeof serial === "number") prevented.add(serial);
      return null;
    }),
    // A dialog's loop reached host work queued behind its events.
    "wrench.hostStep": json((id: unknown) => {
      const step = typeof id === "number" ? hostSteps.get(id) : undefined;
      hostSteps.delete(id as number);
      step?.();
      return null;
    }),
    "wrench.call": json((id: string, name: string, args: unknown[]) => call(id, name, args ?? [])),
    "wrench.dragCancel": json((serial: unknown) => dragAnswer(serial, "cancel")),
    "wrench.dragAccept": json((serial: unknown, accepted: unknown) =>
      dragAnswer(serial, "accept", accepted),
    ),
    "wrench.form": json((id: string, what: string, arg: unknown) => formStep(id, what, arg)),
    // Controls as objects (F11): new(), add / remove, on<Event>, groups.
    "wrench.create": json((type: string) => create(type)),
    "wrench.place": json((id: string, formId: string | null, parent: string | null) =>
      placeControl(id, formId, parent),
    ),
    "wrench.listen": json((id: string, event: string, handler: unknown) =>
      listen(id, event, handler),
    ),
    "wrench.group": json((formId: string, name: string | null) => groupOf(formId, name)),
    "wrench.menu": json((op: string, ...args: unknown[]) => menuStep(op, args)),
    // A modal form's message loop asks for its next event.
    "wrench.modalWait": async (arg: string) =>
      JSON.stringify(await modalWait(String(JSON.parse(arg)))),
    // MsgBox / InputBox are sheets on the form whose code asked.
    "wrench.msgbox": async (arg: string) => {
      const opts = JSON.parse(arg) as {
        form: string | null;
        prompt: string;
        title: string;
        buttons: unknown;
        icon: unknown;
      };
      const plan = msgBoxPlan(opts.buttons);
      const icon = msgBoxIcon(opts.icon);
      const answer = await customDialog({
        title: title(opts.title, opts.form),
        body: messageBody(opts.prompt, icon),
        okLabel: plan.okLabel,
        ...(plan.cancelLabel ? { cancelLabel: plan.cancelLabel } : { cancel: false }),
        extraButtons: plan.extras.map((e) => ({ label: e.label, value: e.value })),
        parent: dialogParent(opts.form),
      });
      return JSON.stringify(msgBoxResult(plan, answer));
    },
    "wrench.inputbox": async (arg: string) => {
      const opts = JSON.parse(arg) as {
        form: string | null;
        prompt: string;
        title: string;
        initial: string;
      };
      const answer = await promptDialog(opts.prompt, {
        title: title(opts.title, opts.form),
        defaultValue: opts.initial,
        parent: dialogParent(opts.form),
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
          // Printed from a showing form's window (the current one first).
          const host =
            current?.win && current.view
              ? current
              : [...forms.values()].find((f) => f.win && f.view);
          if (doc)
            host?.view?.printDocument(doc, {
              title: `${host.form.text} — Printer`,
            });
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
    "wrench.now": json((part: string) => nowPart(part, wallClock().getTime())),
    "wrench.program": json((what: string) => {
      switch (what) {
        case "title":
          return info.title ?? project.forms[0]?.doc.form.name ?? "";
        case "path":
          return info.path ?? "";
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
      await alertDialog(message, { title: title(t), parent: dialogParent() });
      return "null";
    },
    "dialog.confirm": async (arg: string) => {
      const { message, title: t } = JSON.parse(arg) as { message: string; title?: string };
      return JSON.stringify(
        !!(await confirmDialog(message, { title: title(t), parent: dialogParent() })),
      );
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
        parent: dialogParent(),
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
    debug = debugging,
  ): Promise<{ rc: number; reports: ErrorReport[] }> {
    const running = vm;
    if (!running) return { rc: -1, reports: [] };
    records = [];
    busy++;
    try {
      // The runtime's own lines (boot, dispatch, Immediate) are library
      // glue: the project's text stays the source user lines belong to.
      // Debugged glue stops only in the program's lines it calls.
      const rc = await running.interpret(
        source,
        dispatch ? { library: true, ...(debug ? { debug: true } : {}) } : { debug },
      );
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

  function unitName(unit: string): string {
    return units.find((u) => u.id === unit)?.name ?? "";
  }

  function report(r: ErrorReport, where: string): { unit: string; line: number } | null {
    const at = place(r.line);
    const label = r.kind === "compile" ? "Compile error" : "Runtime error";
    const loc = at ? ` (${unitName(at.unit)}, line ${at.line})` : "";
    cb.output({
      kind: "error",
      text: `${label}${where}${loc}: ${r.message}`,
      ...(at ? { unit: at.unit, line: at.line } : {}),
    });
    return at;
  }

  /** The runtime error sheet: End / Continue / Show Code. A handler the
   *  watchdog ended is not a script bug: say so and keep the form running. */
  async function runtimeError(r: ErrorReport, where: string): Promise<void> {
    if (r.message === WATCHDOG_MESSAGE) {
      cb.output({ kind: "info", text: `// Ended (not responding)${where}` });
      return;
    }
    const at = report(r, where);
    if (at) cb.diagnostics([{ ...at, message: r.message }]);
    if (state === "ended") return;
    // The debugger already stopped on this error and asked (End / Debug /
    // Continue); it has unwound since.
    if (errorAsked) {
      errorAsked = false;
      return;
    }
    const loc = at ? ` at line ${at.line} of ${unitName(at.unit)}` : "";
    const choice = await customDialog({
      title: `${titleFor()} — Run-time error`,
      body: new Label(`${r.message}\n\nIn ${where.replace(/^ in /, "") || "the program"}${loc}.`)
        .preWrap()
        .maxW(420),
      okLabel: "End",
      cancel: false,
      extraButtons: [
        { label: "Continue", value: "continue" },
        ...(debugging ? [{ label: "Show Code", value: "show" }] : []),
      ],
      parent: dialogParent(),
    });
    if (choice === true) end();
    else if (choice === "show") {
      // The program keeps running: fix the line and the next event runs the
      // fix (Edit and Continue).
      if (at) cb.showCode(at.unit, at.line);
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
        afterStep();
        if (settles && !over() && busy === 0) cb.settled?.();
      });
  }

  /** Queued coalescing events: key → the newest data. */
  const coalesced = new Map<string, EventData>();

  /** Raise `event` on a control (`from`) or, with null, on the form. `data`
   *  is what its Event carries (at least its type). */
  function fire(
    f: RunForm,
    from: RunControl | null,
    event: string,
    data: EventData = { type: event },
    /** Coalesce with an equal key still queued (DragOver's "over" moves,
     *  keyed per enter so an enter/leave never merges with them). */
    coalesceKey?: string,
  ): void {
    const route = routeOf(f, from, event);
    dbg(
      "fire",
      f.form.name,
      from ? nameOf(from) : FORM_OBJECT,
      event,
      data,
      route ?? "(no handler)",
    );
    if (!route || state !== "running" || !f.view) return;
    const what = route.method ?? `${from ? nameOf(from) : FORM_OBJECT}.on${event}`;
    const key = coalesceKey ?? `${f.id}:${from?.spec.id ?? ""}:${event}`;
    const coalesce = coalesceKey !== undefined || COALESCE.has(event);
    // A dialog's loop is waiting in a handler: the queue is blocked behind
    // it, so the event goes to the loop.
    const loop = activeModal();
    if (loop) {
      deliverModal(loop, eventTuple(f.id, route, data), coalesce ? key : undefined);
      return;
    }
    if (coalesce) {
      const queued = coalesced.has(key);
      coalesced.set(key, data);
      if (queued) return;
    }
    enqueue(async () => {
      if (state !== "running" || !f.view) return;
      let now = data;
      if (coalesce) {
        now = coalesced.get(key) ?? data;
        coalesced.delete(key);
      }
      current = f;
      runningHandler = `${f.form.name}.${what}`;
      try {
        const { rc, reports } = await interpret(eventSource(f.id, route, now), true);
        if (rc !== 2) return;
        const runtime = reports.find((r) => r.kind === "runtime");
        if (runtime) await runtimeError(runtime, ` in ${runningHandler}`);
      } finally {
        runningHandler = null;
      }
    });
  }

  /** Host work that must wait for the events queued before it (a held key's
   *  default): after them in the chain — or, while a dialog waits, in its
   *  loop, which calls back through wrench.hostStep. */
  const hostSteps = new Map<number, () => void>();
  let hostStepSerial = 0;
  function afterEvents(f: RunForm, step: () => void): void {
    const loop = activeModal();
    if (loop) {
      const id = ++hostStepSerial;
      hostSteps.set(id, step);
      deliverModal(loop, [f.id, "host", id]);
      return;
    }
    enqueue(async () => {
      if (state === "running") step();
    });
  }

  // ── Input → events, access keys, Default / Cancel ───────────────────────
  /** One number per held key and per press a MouseDown handler hears, so
   *  the Wren side can say which one preventDefault() was called on. */
  let eventSerial = 0;
  /** Held keys whose KeyDown handler called preventDefault(). */
  const prevented = new Set<number>();
  /** The press on each control ("" = the form) whose MouseDown has a handler,
   *  until the click it makes: that Click carries it, and does not run when
   *  the press's preventDefault() was called (the Wren side checks). */
  const presses = new Map<string, number>();

  /** A Click or DblClick, tied to the press that made it. */
  function clickData(id: string, type: "Click" | "DblClick"): EventData {
    const press = presses.get(id);
    return press === undefined ? { type } : { type, press };
  }

  function onInput(f: RunForm, id: string, input: RunInput): void {
    if (input.type !== "pointer" || input.phase !== "move")
      dbg("input", f.form.name, id || "(form)", input);
    const c = id === "" ? null : (f.view?.controls.get(id) ?? null);
    switch (input.type) {
      case "files":
        dropFiles(f, id, input);
        return;
      case "focus":
        if (!c) return;
        if (input.focused) f.focusedId = c.spec.id;
        else if (f.focusedId === c.spec.id) f.focusedId = null;
        fire(f, c, input.focused ? "GotFocus" : "LostFocus");
        return;
      case "key":
        // The window's handler raises it (on this control, then the form)
        // and decides whether to hold it.
        if (c) f.keyFrom = c;
        return;
      case "pointer": {
        f.pointer = formPoint(f, id, input.x, input.y);
        if (pointerDuringDrag(f, input)) return;
        if (pressToDrag(f, c, input)) return;
        let serial: number | undefined;
        if (input.phase === "down") {
          presses.delete(id);
          if (routeOf(f, c, "MouseDown")) presses.set(id, (serial = ++eventSerial));
        } else if (input.phase === "up") {
          // The click (if any) arrives in the same turn as the release.
          const press = presses.get(id);
          if (press !== undefined)
            later(0, () => {
              if (presses.get(id) === press) presses.delete(id);
            });
        }
        const data = mouseData(input, serial);
        fire(f, c, data.type, data);
        return;
      }
      case "click":
        if (swallowClicks !== f) fire(f, null, "Click", clickData("", "Click"));
        return;
      case "dblclick":
        if (swallowClicks !== f) fire(f, null, "DblClick", clickData("", "DblClick"));
        return;
    }
  }

  // ── Drag and drop (F17) ──────────────────────────────────────────────────
  // drag-session.ts says which events each step raises; this keeps the one
  // live drag, the outline, and the event queue. What the drag carries, and
  // which targets refused it, live on the Wren side (WrenchDrag_).
  /** The control a drag step lands on; null for the form. */
  function controlOf(f: RunForm, target: string): RunControl | null {
    return target === "" ? null : (f.view?.controls.get(target) ?? null);
  }
  function targetArg(f: RunForm, target: string) {
    return target === "" ? formArg(f.id) : controlArg(target);
  }

  /** Bumped on every enter/leave, so "over" moves coalesce only among themselves. */
  let overSerial = 0;

  function dragArg(
    s: DragSession,
    kind: DragArg["drag_"],
    on: string | null,
    state?: DragArg["state"],
  ): DragArg {
    const at = s.form.view?.localPoint(on ?? s.source.spec.id, s.at.x, s.at.y) ?? { x: 0, y: 0 };
    return {
      drag_: kind,
      serial: s.serial,
      source: controlArg(s.source.spec.id),
      target: on === null ? null : targetArg(s.form, on),
      x: at.x,
      y: at.y,
      ...(state ? { state } : {}),
    };
  }

  function raiseSteps(s: DragSession, steps: readonly DragStep[]): void {
    for (const step of steps) {
      const on = controlOf(s.form, step.target);
      const object = on ? on.spec.id : FORM_OBJECT;
      if (step.event === "Drop") {
        fire(s.form, on, "Drop", dragArg(s, "drop", step.target));
        continue;
      }
      if (step.state !== "over") overSerial++;
      fire(
        s.form,
        on,
        "DragOver",
        dragArg(s, "over", step.target, step.state),
        step.state === "over" ? `${s.form.id}:${object}:DragOver:${overSerial}` : undefined,
      );
    }
  }

  function showGhost(s: DragSession): void {
    s.form.view?.setDragGhost({
      ...ghostOrigin(s.at, s.grab),
      ...s.size,
      over: s.target !== null && s.accepted ? "target" : "none",
    });
  }

  /** Whether a target takes a drag before its DragOver has answered: only
   *  when it has no DragOver to ask. */
  function takesUnasked(f: RunForm, target: string | null): boolean {
    return target !== null && !routeOf(f, controlOf(f, target), "DragOver");
  }

  /** The drop target under a page point on the form. */
  function targetAt(f: RunForm, at: { x: number; y: number }): string | null {
    const view = f.view;
    if (!view) return null;
    return dropTargetOf(view.pointChain(at.x, at.y), (id) =>
      id === "" ? f.form.allowDrop : view.controls.get(id)?.instance.get("allowDrop") === true,
    );
  }

  /** A press on a Draggable control (or inside one) arms a drag; moving it
   *  far enough with the button held starts it. Returns true when the report
   *  started one (it is then no MouseMove). */
  function pressToDrag(
    f: RunForm,
    c: RunControl | null,
    input: Extract<RunInput, { type: "pointer" }>,
  ): boolean {
    const view = f.view;
    const at = { x: input.clientX, y: input.clientY };
    if (input.phase === "down") {
      const id =
        c && view && input.button === 0
          ? dragSourceOf(c.spec.id, view.parentOf, (candidate) => {
              const control = view.controls.get(candidate);
              return (
                !!control && control.instance.get("draggable") === true && activatable(control)
              );
            })
          : null;
      pressed = id ? { form: f, source: view!.controls.get(id)!, at } : null;
      return false;
    }
    if (!pressed || pressed.form !== f) return false;
    if (input.phase === "up" || input.buttons === 0) {
      pressed = null;
      return false;
    }
    if (!pastThreshold(pressed.at, at)) return false;
    const { source } = pressed;
    pressed = null;
    beginDrag(f, source, at);
    return true;
  }

  function beginDrag(f: RunForm, c: RunControl, at: { x: number; y: number }): void {
    if (drag) endDrag(false);
    const view = f.view;
    if (!view || !f.win || state !== "running") return;
    const box = view.bounds(c.spec.id);
    const s: DragSession = {
      form: f,
      source: c,
      serial: ++dragSerial,
      grab: box ? { x: at.x - box.left, y: at.y - box.top } : { x: 0, y: 0 },
      size: { width: box?.width ?? c.rect.width, height: box?.height ?? c.rect.height },
      at,
      target: targetAt(f, at),
      accepted: false,
    };
    s.accepted = takesUnasked(f, s.target);
    drag = s;
    dbg("drag begin", c.spec.name, s.serial);
    fire(f, c, "DragStart", dragArg(s, "start", null));
    showGhost(s);
    raiseSteps(s, dragBeginSteps(s.target));
  }

  function moveDrag(at: { x: number; y: number }): void {
    const s = drag;
    if (!s) return;
    s.at = at;
    const target = targetAt(s.form, at);
    const steps = dragMoveSteps(s.target, target);
    // A new target has not said yet whether it takes it.
    if (target !== s.target) s.accepted = takesUnasked(s.form, target);
    s.target = target;
    showGhost(s);
    raiseSteps(s, steps);
  }

  /** Drop it where it is, or stop without a drop; the source hears DragEnd
   *  either way. */
  function endDrag(drop: boolean): void {
    const s = drag;
    if (!s) return;
    drag = null;
    s.form.view?.setDragGhost(null);
    dbg("drag end", s.source.spec.name, drop ? `drop on ${s.target ?? "(nothing)"}` : "cancel");
    raiseSteps(s, dragEndSteps(s.target, drop));
    fire(s.form, s.source, "DragEnd", dragArg(s, "end", null));
  }

  /** The Wren side's answers: DragStart's preventDefault(), DragOver's
   *  accept(). */
  function dragAnswer(serial: unknown, what: "cancel" | "accept", accepted?: unknown): null {
    const s = drag;
    if (!s || s.serial !== serial) return null;
    if (what === "cancel") endDrag(false);
    else {
      s.accepted = accepted !== false;
      showGhost(s);
    }
    return null;
  }

  /** The release that ended a drag raises a click (on the source, or on the
   *  form when it was pressed and let go over different controls): it is
   *  part of the drag, not a Click. */
  function swallowReleaseClick(f: RunForm): void {
    swallowClicks = f;
    later(0, () => {
      if (swallowClicks === f) swallowClicks = null;
    });
  }

  /** A pointer report while a drag runs: it moves or ends the drag, and is no
   *  Mouse* event. Returns false when no drag is running. */
  function pointerDuringDrag(f: RunForm, input: Extract<RunInput, { type: "pointer" }>): boolean {
    const s = drag;
    if (!s) return false;
    if (s.form !== f) return true;
    const action = pointerDragAction(input.phase, input.buttons);
    if (action === "move" || action === "drop") moveDrag({ x: input.clientX, y: input.clientY });
    // Always offered: the Wren side runs the queued DragOver first and skips
    // the Drop when it did not accept — so a release that beats DragOver's
    // answer back here loses nothing. (`accepted` is only the outline.)
    if (action === "drop") endDrag(true);
    else if (action === "cancel") endDrag(false);
    if (input.phase === "up") swallowReleaseClick(f);
    return true;
  }

  /** Files from Filer dropped on an AllowDrop control or form: Drop, with
   *  their paths as the data and no source. */
  function dropFiles(f: RunForm, id: string, input: Extract<RunInput, { type: "files" }>): void {
    const at = f.view?.localPoint(id, input.clientX, input.clientY) ?? { x: 0, y: 0 };
    const arg: DragArg = {
      drag_: "drop",
      serial: ++dragSerial,
      source: null,
      target: targetArg(f, id),
      x: at.x,
      y: at.y,
      paths: [...input.paths],
    };
    fire(f, controlOf(f, id), "Drop", arg);
  }

  /** A point on control `id` ("" = the form) in the form's coordinates. */
  function formPoint(f: RunForm, id: string, x: number, y: number): { x: number; y: number } {
    const view = f.view;
    let px = x;
    let py = y;
    for (let at: string | null = id || null; at !== null && view; at = view.parentOf(at)) {
      const c = view.controls.get(at);
      if (!c) break;
      px += c.rect.x;
      py += c.rect.y;
    }
    return { x: px, y: py };
  }

  /** A key on the control it came up through (if any), then on the form,
   *  which hears every key in its window (VB6's KeyPreview, always on). */
  function raiseKey(f: RunForm, from: RunControl | null, sample: KeyStrokeSample, serial?: number) {
    const data = keyData(sample, serial);
    if (from) fire(f, from, data.type, data);
    fire(f, null, data.type, data);
  }

  /** VB6: disabling or hiding the focused control moves the focus to the
   *  next one in Tab order — or to the form, so keys still reach it. */
  function moveFocusFrom(f: RunForm, c: RunControl): void {
    if (f.focusedId !== c.spec.id) return;
    const next = nextFocusable(f, c);
    if (next && next !== c) next.instance.focus();
    else f.view?.focusForm();
  }

  function collectAccessKeys(f: RunForm): void {
    for (const c of f.view?.controls.values() ?? []) {
      if (!controlType(c.spec.type).mnemonic) continue;
      const text = c.instance.get("text");
      if (typeof text !== "string") continue;
      if (c.instance.get("useMnemonic") === false) continue;
      const key = parseMnemonic(text).key;
      if (key && !f.accessKeys.has(key)) f.accessKeys.set(key, c);
    }
  }

  /** The next control after `from` in Tab order that can take the focus. */
  function nextFocusable(f: RunForm, from: RunControl): RunControl | null {
    const order = [...(f.view?.controls.values() ?? [])];
    const start = order.indexOf(from);
    for (let k = 1; k <= order.length; k++) {
      const c = order[(start + k) % order.length]!;
      if (canFocus(c)) return c;
    }
    return null;
  }
  /** Visible, enabled, and not inside a hidden or disabled container. */
  function activatable(c: RunControl): boolean {
    return canActivateControl({
      visible: c.visible,
      enabled: c.instance.get("enabled"),
      reachable: formOfControl.get(c.spec.id)?.view?.reachable(c.spec.id) ?? true,
    });
  }
  function canFocus(c: RunControl): boolean {
    const kind = controlType(c.spec.type);
    return kind.visual && activatable(c) && kind.events.some((e) => e.name === "GotFocus");
  }

  /** Every key stroke in a run window, after the focused control's host
   *  reported which control it came up through. A KeyDown with a handler may
   *  be HELD (run-bridge's holdKey): consumed now, and its default applied
   *  only after the handlers ran without preventDefault(). */
  function onWindowKey(f: RunForm, sample: KeyStrokeSample): boolean {
    dbg("window key", f.form.name, sample);
    const from = f.keyFrom;
    f.keyFrom = null;
    if (state !== "running") return false;
    if (sample.kind === "up") {
      raiseKey(f, from, sample);
      return false;
    }
    const own = from ? (from.instance.keyDefault?.(sample) ?? genericKeyDefault(sample)) : null;
    const hold = holdKey(
      sample,
      own,
      from !== null && routeOf(f, from, "KeyDown") !== null,
      routeOf(f, null, "KeyDown") !== null,
    );
    if (!hold) {
      raiseKey(f, from, sample);
      return windowDefault(f, from, sample);
    }
    const serial = ++eventSerial;
    dbg("hold", sample.key, serial);
    raiseKey(f, from, sample, serial);
    afterEvents(f, () => {
      if (prevented.delete(serial)) {
        dbg("prevented", sample.key, serial);
        return;
      }
      if (own === "replay" && from && f.view?.controls.get(from.spec.id) === from)
        from.instance.applyKey?.(sample);
      else if (windowKey(sample)) windowDefault(f, from, sample);
    });
    return true;
  }

  /** What Wrench does with a key in a run window: a menu item's shortcut
   *  clicks it; an access key presses its control; Enter presses the Default
   *  button (unless a Button or a multi-line box has the focus) and Escape the
   *  Cancel button. True when it did something (the key goes no further). */
  function windowDefault(f: RunForm, from: RunControl | null, sample: KeyStrokeSample): boolean {
    if (sample.kind === "down" && !sample.repeat && !activeModalBlocks(f)) {
      const item = runMenus.shortcutTarget(f.id, sample);
      if (item) {
        clickMenu(f, item);
        return true;
      }
    }
    const letter = accessKeyOf(sample);
    if (letter) {
      const target = f.accessKeys.get(letter);
      if (!target || !activatable(target)) return false;
      if (controlType(target.spec.type).accessKeyFocusesNext)
        nextFocusable(f, target)?.instance.focus();
      else target.instance.activate();
      return true;
    }
    if (sample.kind !== "down" || sample.ctrl || sample.meta || sample.alt) return false;
    if (sample.key === "Enter") {
      // Enter on a focused Button clicks THAT button; in a multi-line box it
      // is a new line. Anywhere else it clicks the Default button.
      if (from && (from.spec.type === "button" || from.instance.get("multiline") === true))
        return false;
      return pressFlag(f, "default");
    }
    if (sample.key === "Escape") return pressFlag(f, "cancel");
    return false;
  }

  function pressFlag(f: RunForm, flag: "default" | "cancel"): boolean {
    for (const c of f.view?.controls.values() ?? []) {
      if (c.instance.get(flag) !== true) continue;
      if (!activatable(c)) return false;
      c.instance.activate();
      return true;
    }
    return false;
  }

  /** One control's own events (and a Timer's ticks) → its handlers. Run
   *  again when code adds the control to a form. */
  function wireControl(f: RunForm, c: RunControl): void {
    for (const event of controlType(c.spec.type).events)
      c.instance.on(event.name, () => {
        // The release that ended a drag is part of the drag, not a Click.
        if (
          (event.name === "Click" || event.name === "DblClick") &&
          (swallowClicks === f || drag?.source === c)
        )
          return;
        if (c.spec.type === "radio" && c.instance.get("value") === true) clearOthers(f, c, "value");
        const name = event.name;
        fire(
          f,
          c,
          name,
          name === "Click" || name === "DblClick" ? clickData(c.spec.id, name) : { type: name },
        );
      });
    if (c.spec.type === "timer") scheduleTimer(f, c);
  }

  function wireEvents(f: RunForm): void {
    const view = f.view!;
    for (const c of view.controls.values()) wireControl(f, c);
    view.onInput((id, input) => onInput(f, id, input));
    // The window was resized (or code set Width/Height): the form's size
    // follows its client area, and Form_Resize runs.
    view.onFormResize((width, height) => {
      if (view !== f.view) return;
      f.form.width = width;
      f.form.height = height;
      fire(f, null, "Resize");
    });
    view.onWindowKey((sample) => onWindowKey(f, sample));
    collectAccessKeys(f);
  }

  /** A form window's ×. In a modal loop: the loop unloads it. Idle:
   *  Form_Unload gets its turn (bounded). Busy (a handler parked in a
   *  dialog, or looping): end at once — waiting could be forever. */
  function onRunWindowClose(f: RunForm): void {
    if (f.dropping) return;
    if (state === "starting") end();
    else if (state === "running") {
      const loop = activeModal();
      if (loop) deliverModal(loop, [f.id, "close"]);
      else if (busy > 0) end();
      else
        enqueue(async () => {
          if (state !== "running" || !f.view) return;
          current = f;
          const outcome = await Promise.race([
            interpret(closeFormSource(f.id), true).then(() => "done" as const),
            new Promise<"late">((resolve) => later(UNLOAD_LIMIT_MS, () => resolve("late"))),
          ]);
          if (outcome === "late") end();
        });
    }
  }

  // ── Immediate + Watches ────────────────────────────────────────────────
  // Between events they run at the project's top level: controls and menu
  // items by name, a form as Forms.<Name> (there is no `this` out there).
  // In break mode they run in the selected frame, `this` included.

  function evaluate(line: string, frame = 0): void {
    if (state !== "running") {
      cb.print({ kind: "info", text: "Start the program to run code in it." });
      return;
    }
    cb.print({ kind: "input", text: line });
    if (pause) {
      void evaluateStopped(line, frame);
      return;
    }
    const source = buildInterpretSource(line, ++replSerial);
    enqueue(async () => {
      if (state !== "running") return;
      const { rc, reports } = await interpret(source, true, false);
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

  /** An Immediate line in break mode: an expression prints its value;
   *  otherwise it runs as statements. In the selected frame's scope. */
  async function evaluateStopped(line: string, frame: number): Promise<void> {
    const running = vm;
    if (!running?.debugger) return;
    let result = await running.debugger.evaluate(line, { frame, expression: true });
    if (!result.ok && result.kind === "compile")
      result = await running.debugger.evaluate(line, { frame, expression: false });
    if (over()) return;
    if (!result.ok) {
      cb.print({
        kind: "error",
        text: `${result.kind === "compile" ? "Compile" : "Runtime"} error: ${result.message}`,
      });
      return;
    }
    if (result.value.type !== "Null") cb.print({ kind: "result", text: result.value.value });
  }

  function watch(expressions: readonly string[], frame = 0): Promise<readonly string[]> {
    const stopped = pause ? vm?.debugger : undefined;
    if (stopped) {
      return (async () => {
        const values: string[] = [];
        for (const expr of expressions) {
          const r = await stopped.evaluate(expr, { frame }).catch(() => null);
          values.push(!r ? "" : r.ok ? r.value.value : `<${r.message}>`);
        }
        return values;
      })();
    }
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
          const { rc } = await interpret(src, true, false);
          values.push(rc === 0 && captured.length ? captured[0]! : "<error>");
          captured = null;
        }
      }, false);
      void chain.then(() => resolve(values));
    });
  }

  // ── Edit and Continue ────────────────────────────────────────────────────
  // Every swapped class compiles in its own range of lines past the
  // project's text (and past every earlier swap), so a line in it can never
  // be mistaken for a line of another form: `place` maps it back.
  let nextSwapLine = projectSource(project).source.split("\n").length + 1;

  function applyCode(): Promise<ApplyResult> {
    if (state === "ended") return Promise.resolve({ status: "not-running" });
    // Break mode: the queue waits behind the stopped handler, so the swap
    // runs now, on the stopped thread (WrenVM.hotSwap goes through the
    // debugger). The stopped call finishes its old body. An apply queued
    // before the stop still runs when the handler returns; this one does
    // not wait for it.
    if (pause) {
      const now = applyNow().finally(() => {
        if (applying === now) applying = null;
      });
      applying = now;
      return now;
    }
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

  /** Swap every edited form's class in turn (each on its own). A module
   *  edit needs a restart: a module may declare any number of classes and
   *  top-level variables. */
  async function applyNow(): Promise<ApplyResult> {
    const running = vm;
    if (state !== "running" || !running) return { status: "not-running" };
    for (const m of project.modules)
      if (cb.code(m.id) !== live.get(m.id))
        return { status: "restart-required", reason: `changes the module ${m.name}` };
    let applied = false;
    for (const f of forms.values()) {
      const code = cb.code(f.id);
      const plan = planSwap(live.get(f.id) ?? "", code, f.form.name);
      if (plan.kind === "unchanged") continue;
      if (plan.kind === "restart") return { status: "restart-required", reason: plan.reason };
      const start = nextSwapLine;
      const lineCount = code.split("\n").length;
      busy++;
      let result;
      try {
        result = await running.hotSwap("\n".repeat(start - 1) + plan.source, f.form.name);
      } catch (error) {
        // End disposed the VM mid-swap.
        if (over()) return { status: "not-running" };
        throw error;
      } finally {
        busy--;
      }
      if (over()) return { status: "not-running" };
      if (result.status === "compile-error") {
        const line = result.line !== null ? result.line - start + 1 : null;
        return {
          status: "compile-error",
          unit: f.id,
          line: line !== null && line >= 1 && line <= lineCount ? line : null,
          message: result.message,
        };
      }
      if (result.status === "restart-required")
        return { status: "restart-required", reason: restartReason(result, f.form.name) };
      swapWindows.push({ unit: f.id, start, end: start + lineCount });
      nextSwapLine = start + lineCount + 1;
      // The form's breakpoints now belong to the swapped class's lines.
      pushBreakpoints();
      live.set(f.id, code);
      const next = handlerTable(f.doc, code);
      const changed =
        next.size !== f.handlers.size ||
        [...next].some(([name, arity]) => f.handlers.get(name) !== arity);
      f.handlers = next;
      // A new, removed or re-aritied handler: the form's boot class's raise_
      // table (events raised inside a property assignment) must list them.
      if (changed) {
        const raise = await running.hotSwap(
          bootClassSource(
            {
              id: f.id,
              name: f.form.name,
              userConstructor: userConstructors.get(f.id) === true,
              handlers: [...f.handlers].map(([method, arity]) => ({ method, arity })),
            },
            true,
          ),
          runClassName(f.form.name),
          { library: true },
        );
        if (raise.status !== "ok" && !over())
          cb.output({
            kind: "error",
            text: `Could not update ${f.form.name}'s event table: ${raise.status === "compile-error" ? raise.message : raise.reason}`,
          });
      }
      cb.output({ kind: "info", text: `// Applied changes to ${f.form.name}` });
      applied = true;
    }
    return applied ? { status: "applied" } : { status: "unchanged" };
  }

  // ── Debugger (F18) ─────────────────────────────────────────────────────
  // Stops arrive in the program's combined numbering; `place` maps them to a
  // file. Breakpoints go the other way: a form swapped by Edit and Continue
  // runs from its latest swapped class's lines.
  let pause: RunPause | null = null;
  /** The stop's line in the program's numbering (RunPause.line is the
   *  file's). A frame stopped in a method Edit and Continue has replaced
   *  since still runs the old lines. */
  let stopLine = 0;
  let breakpointsByUnit: ReadonlyMap<string, readonly number[]> = new Map();
  /** Run To Cursor's one-shot breakpoint (combined lines). */
  let cursorStop: readonly number[] | null = null;
  /** The error sheet already asked about the error now unwinding. */
  let errorAsked = false;

  /** A file's line as lines of the running program: the project's text and
   *  every class Edit and Continue has swapped in for it. Calls made since a
   *  swap run the newest; a call already running when it happened (a stopped
   *  one, most of all) runs an older one to its end. */
  function combinedLines(unit: string, line: number): number[] {
    const lines: number[] = [];
    const u = units.find((candidate) => candidate.id === unit);
    if (u && line >= 1 && line <= u.lineCount) lines.push(u.startLine + line - 1);
    for (const w of swapWindows)
      if (w.unit === unit && line >= 1 && line <= w.end - w.start) lines.push(w.start + line - 1);
    return lines;
  }

  function pushBreakpoints(): void {
    const lines = new Set<number>();
    for (const [unit, list] of breakpointsByUnit)
      for (const line of list) for (const at of combinedLines(unit, line)) lines.add(at);
    for (const at of cursorStop ?? []) lines.add(at);
    vm?.debugger?.setBreakpoints([...lines]);
  }

  function toRunPause(p: WrenDebugPause): RunPause {
    const frames = p.frames.map((f, index): RunFrame => {
      const at = f.library ? null : place(f.line);
      return {
        index,
        function: f.function,
        unit: at?.unit ?? null,
        line: at?.line ?? f.line,
        library: f.library,
        variables: f.variables,
      };
    });
    const at = place(p.line);
    return {
      reason: p.reason,
      ...(p.message !== undefined ? { message: p.message } : {}),
      unit: at?.unit ?? null,
      line: at?.line ?? p.line,
      frames,
      globals: p.globals,
    };
  }

  /** "Button1_Click() in Form1", for the error sheet. */
  function whereStopped(p: RunPause): string {
    const frame = p.frames.find((f) => !f.library);
    if (!frame) return "the program";
    const name = frame.unit ? unitName(frame.unit) : "";
    return `${name ? `${name}.` : ""}${frame.function.replace(/\(.*\)$/, "")}`;
  }

  async function onPause(raw: WrenDebugPause): Promise<void> {
    if (over()) return;
    stopLine = raw.line;
    if (cursorStop !== null) {
      cursorStop = null;
      pushBreakpoints();
    }
    const next = toRunPause(raw);
    // A runtime error: VB6's sheet, while the program waits at the line.
    // Debug is break mode there; Continue lets the error end the handler;
    // End ends the program. (A stop that moved while already in break mode —
    // Set Next Statement — is not a new error.)
    if (next.reason === "error" && !pause) {
      const loc = next.unit ? ` at line ${next.line} of ${unitName(next.unit)}` : "";
      const choice = await customDialog({
        title: `${titleFor()} — Run-time error`,
        body: new Label(`${next.message ?? "Error"}\n\nIn ${whereStopped(next)}${loc}.`)
          .preWrap()
          .maxW(420),
        okLabel: "End",
        cancel: false,
        extraButtons: [
          { label: "Debug", value: "debug" },
          { label: "Continue", value: "continue" },
        ],
        parent: dialogParent(),
      });
      if (over()) return;
      errorAsked = true;
      if (choice === true) {
        end();
        return;
      }
      if (choice !== "debug") {
        vm?.debugger?.resume("continue");
        return;
      }
    }
    pause = next;
    cb.paused?.(next);
  }

  const debug: RunDebug = {
    setBreakpoints(byUnit) {
      breakpointsByUnit = byUnit;
      pushBreakpoints();
    },
    resume(action) {
      if (!pause || over()) return;
      pause = null;
      cb.paused?.(null);
      vm?.debugger?.resume(action);
    },
    breakNow() {
      if (state !== "running" || !vm?.debugger || busy === 0) return false;
      vm.debugger.pause();
      return true;
    },
    runToCursor(unit, line) {
      const at = combinedLines(unit, line);
      if (!at.length || over()) return false;
      cursorStop = at;
      pushBreakpoints();
      debug.resume("continue");
      return true;
    },
    async setNextStatement(unit, line) {
      const stopped = pause;
      const stoppedAt = stopLine;
      if (!stopped || !vm?.debugger) return "not-stopped";
      const debuggerApi = vm.debugger;
      const wasError = stopped.reason === "error";
      const moved = (result: WrenSetLineResult) => {
        // Moving the frame discarded the error: nothing unwinds to report.
        if (result === "moved" && wasError) errorAsked = false;
        return result;
      };
      // The file's newest lines first: after an edit, the stopped call moves
      // onto the new body there ("edit the line and run it again").
      const lines = combinedLines(unit, line);
      const newest = lines[lines.length - 1];
      let result: WrenSetLineResult = "no-statement";
      if (newest !== undefined) result = await debuggerApi.setNextStatement(newest);
      if (result !== "no-statement" || unit !== stopped.unit) return moved(result);
      // Not in the newest body: a line of the body the call started with,
      // relative to where it stopped (an older range of the file's lines).
      const older = stoppedAt + (line - stopped.line);
      if (older === newest) return result;
      return moved(await debuggerApi.setNextStatement(older));
    },
    async evaluate(source, frame, expression = true) {
      if (!pause || !vm?.debugger)
        return { ok: false, kind: "runtime", message: "The program is not stopped." };
      return vm.debugger.evaluate(source, { frame, expression });
    },
    async children(ref) {
      if (!pause || !vm?.debugger) return [];
      return vm.debugger.children(ref);
    },
    paused: () => pause,
  };

  // ── Start ───────────────────────────────────────────────────────────────
  /** A compile problem found before the VM runs: report, mark, end. */
  function refuse(text: string, unit?: string, line?: number): void {
    cb.output({ kind: "error", text, ...(unit ? { unit, line: line ?? 1 } : {}) });
    if (unit) cb.diagnostics([{ unit, line: line ?? 1, message: text }]);
    end();
  }

  async function start(): Promise<void> {
    setState("starting");
    cb.diagnostics([]);
    cb.output({ kind: "info", text: `// Run ${info.title ?? "the project"}` });
    const boot: BootForm[] = [];
    for (const { id, doc } of project.forms) {
      const cls = findClass(outline(doc.code), doc.form.name);
      if (!cls) {
        refuse(
          `Compile error: ${doc.form.name}'s code has no class ${doc.form.name}. It must declare \`class ${doc.form.name} is Form\`.`,
          id,
        );
        return;
      }
      const userConstructor = cls.members.some(
        (m) => m.kind === "constructor" && m.name === "new" && m.params.length === 0,
      );
      userConstructors.set(id, userConstructor);
      boot.push({
        id,
        name: doc.form.name,
        userConstructor,
        handlers: [...forms.get(id)!.handlers].map(([method, arity]) => ({ method, arity })),
      });
    }
    const startup = project.project.startup;
    if (startup === STARTUP_MAIN) {
      if (!hasMainRun(project)) {
        refuse(
          "Compile error: the startup object is Main.run(), but no module declares `class Main` with `static run()`.",
        );
        return;
      }
    } else if (!forms.has(startup)) {
      refuse("The project has no startup form. Choose one in Project Properties.");
      return;
    }
    try {
      const { createVM } = await import("../wren/index.ts");
      const created = await createVM({
        thread: "worker",
        stdlib: true,
        library: preludeSource(
          preludeForms(project.forms),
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
        ...(debugging ? { debug: { stopOnErrors: true, onPause: (p) => void onPause(p) } } : {}),
        // A handler stuck in a loop gets "Not Responding: End / Wait" on the
        // run window; End aborts that handler and the form keeps running.
        watchdog: notRespondingSheet({
          parent: () => dialogParent(),
          title: debugging ? "Wrench" : info.title,
          name: () => cb.projectName(),
        }),
      });
      if (over()) {
        created.dispose();
        return;
      }
      vm = created;
      pushBreakpoints();
    } catch (error) {
      cb.output({ kind: "error", text: `Could not start the Wren VM: ${String(error)}` });
      end();
      return;
    }

    // Every module and form, exactly as written, as one text.
    const compiled = await interpret(projectSource(project).source, false);
    if (over()) return;
    if (compiled.rc !== 0) {
      // Wren reports a cascade after the first syntax error; VB6 shows the
      // first, and so does Wrench (the live check marks the rest as you fix).
      const first =
        compiled.rc === 1
          ? compiled.reports.find((r) => r.kind === "compile")
          : compiled.reports.find((r) => r.kind === "runtime");
      const at = first ? report(first, "") : null;
      if (at && first) cb.diagnostics([{ ...at, message: first.message }]);
      end();
      if (at && compiled.rc === 1) cb.showCode(at.unit, at.line);
      return;
    }

    const booted = await interpret(bootSource(boot), true);
    if (over()) return;
    if (booted.rc !== 0) {
      const runtime = booted.reports.find((r) => r.kind === "runtime");
      if (runtime) {
        const at = report(runtime, " while creating the forms");
        if (at) cb.diagnostics([{ ...at, message: runtime.message }]);
      } else {
        // The boot source is generated; a compile error in it is Wrench's
        // bug, and must never leave a run that looks alive but hears nothing.
        const first = booted.reports[0];
        cb.output({
          kind: "error",
          text: `The run could not start: ${first ? first.message : "the forms could not be created."}`,
        });
      }
      end();
      return;
    }
    setState("running");
    // Step Into from design: the next line of the user's own code stops.
    // That is the startup object's first line (Form_Load, or Main.run()).
    if (info.breakAtFirstLine) vm.debugger?.pause();
    // The startup object runs as the first step: the startup form's show()
    // (Form_Load, then its window), or Main.run(). A program that has no
    // form loaded once it returns has ended.
    enqueue(async () => {
      if (state !== "running") return;
      current = startup === STARTUP_MAIN ? null : (forms.get(startup) ?? null);
      const { rc, reports } = await interpret(
        startSource(startup === STARTUP_MAIN ? "main" : { form: startup }),
        true,
      );
      if (rc === 0) return;
      const runtime = reports.find((r) => r.kind === "runtime");
      if (runtime)
        await runtimeError(
          runtime,
          startup === STARTUP_MAIN ? " in Main.run()" : ` in ${current?.form.name ?? ""}.Form_Load`,
        );
    });
  }
  start().catch((error: unknown) => {
    if (over()) return;
    cb.output({ kind: "error", text: `The run could not start: ${String(error)}` });
    end();
  });

  return {
    state: () => state,
    windows: () => [...forms.values()].flatMap((f) => (f.win ? [f.win] : [])),
    end,
    evaluate,
    watch,
    ended,
    applyCode,
    appliedCode: () => live,
    debug,
  };
}
