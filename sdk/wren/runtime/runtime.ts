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
//   events  every control and form event goes through `fire`, with the
//           value its widget or window reports (a KeySample, a MouseSample,
//           a PressSample…), on the form it belongs to. No handler → nothing touches the VM. Otherwise
//           the one-line dispatch joins a promise chain, so a handler parked
//           in a Dialog is never re-entered and later events wait their
//           turn. MouseMove, Paint and Resize COALESCE: while one is queued,
//           a newer one only updates it (and a Timer's tick waits once). Setting a property from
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
//   modal   showDialog(arg) runs a message loop in the calling handler: while it
//           waits (wrench.modalWait) every event is handed to it instead of
//           the chain, which is blocked behind that handler. The modal form's
//           window is a sheet on the form that asked, and every other form
//           is inert until it closes (close(result) is showDialog's answer).
//           A timer's tick that comes meanwhile runs in that loop too.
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
// Per-form state (handlers, controls, window) lives in one RunForm
// each, so a hot swap of one form class can replace just that form's
// handler table (`RunForm.handlers`).
//
// Every timer the run uses (Time.sleep, Timers.every/after) goes through
// getProc(info.app), and the run registers a teardown there, so
// killApp/maybeQuit sweep it even if End never runs. The stdlib's Dialog,
// Timer and the Printer are the run's own implementations of their
// descriptors (createVM `hosts`): a Dialog sheets onto the form whose code
// asked; a timer belongs to the form that made it, stops when it unloads,
// and ticks through the dispatch queue (or a dialog's loop) like an event.

import type { KeyStrokeSample, Widget, Window } from "../../gui/toolkit.ts";
import { Label } from "../../gui/toolkit.ts";
import { viewport } from "../../platform/viewport.ts";
import { getProc } from "../../system/apps.ts";
import { presentToolkitWindow } from "../../system/windows/toolkit-app.ts";
import { loadGeom, saveGeom } from "../../system/windows/internal/window-geom-store.ts";
import { installAuxiliaryTitleMenu } from "../../system/documents.ts";
import { openMenu } from "../../gui/menu.ts";
import { createRunMenus, menuHosts, menuMethod, type RunMenu } from "./run-menus.ts";
import { beep } from "../../system/audio.ts";
import { storage } from "../../system/prefs/app-state.ts";
import { formFrameFlags } from "./form-chrome.ts";
import { destroyWindowGroup, hideWindowGroup, showWindowGroup } from "../../system/windows.ts";
import { customDialog } from "../../system/dialog.ts";
import { buildInterpretSource } from "../repl.ts";
import type {
  WrenDebugAction,
  WrenDebugPause,
  WrenDebugVariable,
  WrenEvaluation,
  WrenSetLineResult,
  WrenStopReason,
  WrenValueRef,
  WrenVM,
} from "../index.ts";
import { WATCHDOG_MESSAGE } from "../debug-protocol.ts";
import { notRespondingSheet } from "../not-responding.ts";
import type { WrenErrorRecord } from "../diagnostics.ts";
import { controlType, type PropValue } from "./controls/registry.ts";
import { ROUTED_EVENTS, designTypeOf } from "./controls/widget-control.ts";
import { wrapWidget } from "../generated/gui/toolkit/host.ts";
import { wrapForm } from "../generated/gui/form/host.ts";
import type { HostBindings } from "../bindings/dispatch.ts";
import { pointLabels } from "./label-targets.ts";
import { FORM_OBJECT, findClass, handlerName, outline } from "./code-model.ts";
import {
  FORM_EVENTS,
  bootClassSource,
  bootSource,
  formObjects,
  eventSource,
  eventTuple,
  type EventData,
  type EventRoute,
  closeFormSource,
  runClassName,
  formArg,
  type ObjectRef,
  menuClickSource,
  preludeForms,
  type DragArg,
  preludeSource,
  startSource,
  type BootForm,
} from "./prelude.ts";
import {
  accessKeyOf,
  canActivateControl,
  errorReports,
  genericKeyDefault,
  holdKey,
  mouseData,
  windowKey,
  type ErrorReport,
} from "./run-bridge.ts";
import { DEFAULT_PAGE_SETUP, printerDocument, type PageSetup } from "./print-model.ts";
import { implement, type Caller, type ClassDesc, type Instance } from "../bindings/define.ts";
import { Form } from "../../gui/form.ts";
import { WRENCH_DESCRIPTORS } from "./model/index.ts";
import { Program, Screen } from "./model/library.ts";
import { wrenLiteral } from "../bindings/dispatch.ts";
import { Printer } from "./model/printer.ts";
import { buildRunView, type RunControl, type RunInput, type RunView } from "./run-view.ts";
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
  /** Wren's name for the function: "button1_Click()", "(script)". */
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
  /** What a form with StartUpPosition "remember" keys its last place by,
   *  with its form id: the project (the IDE: its file's inode), or the made
   *  app's id. */
  readonly placeKey: string;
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

/** `localStorage["yore.wrench.debugTrace"] = "1"` traces the debugger's
 *  handshake (`[wrench-debug]`): Step Into from design, each debugged
 *  interpret, and — from the worker's debug engine — every arm, change in
 *  the pause word and stop. */
function debugTraceOn(): boolean {
  return storage.get("yore.wrench.debugTrace") === "1";
}
function dtrace(...args: unknown[]): void {
  if (debugTraceOn()) console.debug("[wrench-debug]", ...args);
}

let runSerial = 0;
let replSerial = 0;

/** A Form_Unload may not hold a closing window's VM forever. */
const UNLOAD_LIMIT_MS = 2000;
/** Events that coalesce while queued: only the newest arguments run. */
const COALESCE = new Set(["MouseMove", "Paint", "Resize"]);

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
  /** The toolkit Form its Wren object has adopted: made unshown, shown by
   *  show()/showDialog(), closed by the unload (a fresh one replaces it). */
  host: Form | null;
  /** Its window, while it is on the desktop (shown, or hidden by hide()). */
  win: Window | null;
  /** hide() put it away: still loaded, its window kept. */
  hidden: boolean;
  /** Wrench itself is dropping the window (a hide or unload): its close
   *  callback is not the user's. */
  dropping: boolean;
  /** Where its window was when it was last hidden: a later show puts it back. */
  lastFrame: { left: number; top: number } | null;
  /** Shown with showDialog and not yet closed. */
  modal: boolean;
  /** The control holding the keyboard focus (from its focus reports). */
  focusedId: string | null;
  /** Which control's host a key stroke came up through (set by the control's
   *  own report, read by the window's handler for the same stroke). */
  keyFrom: RunControl | null;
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

/** An entry for a waiting dialog (the prelude's dispatch_): [form, kind,
 *  …] — "event" (eventTuple), "menu" [item, method], "close" (a window's
 *  close button), "block" [op, id, json], "host" [step]. */
type ModalEvent = [formId: string, kind: string, ...rest: unknown[]];

interface ModalLoop {
  readonly formId: string;
  /** The form whose handler is waiting in showDialog (dialogs sheet onto
   *  it between the dialog's own events). */
  readonly owner: RunForm | null;
  /** Entries waiting for the parked call to wait again (a MouseMove
   *  coalesces here): it takes one at a time. */
  readonly queue: ModalEvent[];
  /** Set while the parked showDialog call waits: hands it one entry. */
  waiter: ((event: ModalEvent) => void) | null;
  /** Settles the parked call: the dialog unloaded (or the run ended). */
  readonly finish: () => void;
  readonly finished: Promise<string>;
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
  /** Step Into from design, until the first stop (see interpret). */
  let stepPending = false;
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
      host: null,
      win: null,
      hidden: false,
      dropping: false,
      lastFrame: null,
      modal: false,
      focusedId: null,
      keyFrom: null,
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
  // Print Setup's page: this.printForm and Printer.print start from it.
  const page: PageSetup = info.page ?? DEFAULT_PAGE_SETUP;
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
    if (state === "running") cb.output({ kind: "info", text: "// Ended" });
    if (pause) {
      pause = null;
      cb.paused?.(null);
    }
    setState("ended");
    unregister();
    for (const id of timers) proc.clearTimeout(id);
    timers.clear();
    runLifetime.abort();
    for (const life of formLifetimes.values()) life.abort();
    formLifetimes.clear();
    blocks.clear();
    for (const m of modals.splice(0)) m.finish();
    drag = null;
    vm?.dispose();
    vm = null;
    for (const f of forms.values()) {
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

  /** The toolkit Form form `f` is now: the one its Wren object adopted, or
   *  a fresh one (its first, or the next after an unload closed the last).
   *  Its frame is the designer's (form-chrome.ts), fixed when it is made. */
  function hostForm(f: RunForm): Form {
    if (f.host && !f.host.isClosed()) return f.host;
    const host = new Form({
      frame: {
        name: `wrench-run:${serial}:${f.id}`,
        label: f.doc.form.text,
        ...formFrameFlags(f.doc.form),
        // Its menu is the titlebar menu (pc has no menubars).
        ...(f.doc.menus.length ? { titleMenu: true } : {}),
        // Mounted hidden, so a placed form never flashes at the cascade.
        minimized: true,
      },
    }).setBodySize(f.doc.form.width, f.doc.form.height);
    f.host = host;
    return host;
  }
  /** The form's title now (code may have changed it). */
  const titleOf = (f: RunForm) => f.host?.getTitle() ?? f.form.text;

  /** Put the form's toolkit Form on the desktop around its live controls,
   *  where StartUpPosition (or the last hide) put it. A modal form is a
   *  sheet on the form that asked, so that form is blocked the way a Dialog
   *  blocks it. */
  async function showForm(f: RunForm, modal: boolean, ownerId: string | null): Promise<void> {
    loadForm(f);
    if (f.win) {
      if (modal && !f.modal)
        throw new Error(`${f.form.name} is already showing; hide it before showing it modally.`);
      f.hidden = false;
      showWindowGroup(f.win);
      return;
    }
    const owner = modal && ownerId ? forms.get(ownerId) : undefined;
    const sheet = owner && owner !== f && owner.win ? owner.win : null;
    // Remember position: where the user last left this form's window (the
    // window system's geometry store), else centred like Center.
    const placeKey = `wrench-run:${info.placeKey}:${f.id}`;
    const remembered = f.form.startPosition === "remember" ? loadGeom(placeKey) : null;
    const placed = f.lastFrame ?? remembered;
    dbg("show", f.form.name, { modal, sheet: !!sheet });
    const view = f.view!;
    const win = hostForm(f);
    view.setFormSize(win.getWidth(), win.getHeight());
    view.attach(win);
    await presentToolkitWindow(win, {
      app: info.app,
      title: win.name(),
      contentWidth: win.getWidth(),
      contentHeight: win.getHeight(),
      ...(sheet ? { sheet } : placed ? {} : { center: true }),
      onClose: () => onRunWindowClose(f),
    });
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
    if (!sheet && placed) {
      // A resizable form's remembered size comes back too.
      const size =
        remembered && !f.lastFrame && f.form.titlebar && f.form.resizable
          ? { width: remembered.width, height: remembered.height }
          : {};
      win.setGeometry({ left: placed.left, top: placed.top, ...size });
    }
    if (!sheet && f.form.startPosition === "remember")
      win.onGeometryChange((frame) => saveGeom(placeKey, frame));
    showWindowGroup(win);
    if (modal) {
      f.modal = true;
      let finish!: () => void;
      const finished = new Promise<string>((resolve) => (finish = () => resolve("null")));
      modals.push({
        formId: f.id,
        owner: owner ?? null,
        queue: [],
        waiter: null,
        finish,
        finished,
        done: false,
      });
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
    if (!f.win || f.hidden) return;
    f.hidden = true;
    hideWindowGroup(f.win);
  }

  function unloadForm(f: RunForm): void {
    dbg("unload", f.form.name);
    // What its code started stops with it (Timers.every/after, Bus.on).
    formLifetimes.get(f.id)?.abort();
    formLifetimes.delete(f.id);
    dropWindow(f);
    finishModal(f);
    // Its toolkit Form is done; the Wren object adopts a fresh one.
    if (f.host && !f.host.isClosed()) f.host.dispose();
    f.host = null;
    f.hidden = false;
    f.view?.dispose();
    f.view = null;
    f.focusedId = null;
    f.keyFrom = null;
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
        dbg("modal finished", f.form.name);
        m.done = true;
        m.waiter = null;
        m.finish();
      }
    applyModality();
  }

  /** While a modal form shows, every other form is inert (the owner is also
   *  under its sheet): VB6 blocks the rest of the program's windows. */
  function applyModality(): void {
    const top = modals.filter((m) => !m.done).at(-1);
    for (const f of forms.values()) f.view?.form.inert(top !== undefined && top.formId !== f.id);
  }

  /** The parked showDialog call of the dialog `formId`: each time it waits
   *  it takes the next entry (the form it belongs to is the one whose event
   *  runs until it waits again — a dialog sheets onto it); it settles when
   *  the dialog unloads. */
  function modalWait(formId: string): Promise<string> {
    const loop = modals.find((m) => m.formId === formId && !m.done);
    if (!loop || !bindings || dispatcher === null) {
      dbg("modal wait: none", formId, { loop: !!loop, dispatcher });
      return Promise.resolve("null");
    }
    const through = dispatcher;
    return bindings.park(loop.finished, (run) => {
      // Closed by one of its own entries: the call settles with nothing more.
      if (loop.done) return;
      current = loop.owner;
      dbg("modal waits", formId, { queued: loop.queue.length });
      const hand = (event: ModalEvent) => {
        loop.waiter = null;
        current = forms.get(event[0]) ?? current;
        dbg("modal hands", formId, event[1], event[2]);
        run(through, JSON.stringify([event]));
      };
      const next = loop.queue.shift();
      if (next) hand(next);
      else loop.waiter = hand;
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

  /** Hand an entry to a waiting dialog. `coalesce` names entries of which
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
  // Events (`spec.handlers`), else the default `<Name>_<Event>`. Blocks code
  // gave with on<Event> {…} are the widget's (or the form's window's) own:
  // the bindings deliver them.
  function routeOf(f: RunForm, from: RunControl | null, event: string): EventRoute | null {
    const picked = from?.spec.handlers?.[event];
    let method: string | null = null;
    if (picked !== undefined) method = f.handlers.has(picked) ? picked : null;
    else if (!from || from.spec.name) {
      const named = handlerName(from ? from.spec.name : FORM_OBJECT, event);
      if (f.handlers.has(named)) method = named;
    }
    if (method === null) return null;
    return {
      method,
      arity: f.handlers.get(method) ?? 0,
      sender: from ? widgetRef(from) : null,
    };
  }

  // ── Controls as the widgets they are ─────────────────────────────────────
  // A control is its toolkit widget; Wren holds the widget's generated handle,
  // interned in the VM's own bindings (createVM's onBindings).
  let bindings: HostBindings | null = null;
  /** The prelude's dispatcher block (WrenchHost_.listen_), a Callbacks_ id. */
  let dispatcher: number | null = null;
  function widgetRef(c: RunControl): ObjectRef {
    if (!bindings) throw new Error("The run's bindings are not ready.");
    return bindings.ref(wrapWidget.wrap(c.instance.widget)) as ObjectRef;
  }
  /** A control's event as the Wren side makes its sample value of it: what
   *  its hook fired with (`{ e: sample }`), marshalled as a block gets it. */
  function sampleData(
    c: RunControl,
    event: string,
    args: Record<string, unknown>,
    extra: { serial?: number; press?: number } = {},
  ): EventData {
    const sample = controlType(c.spec.type).sampleOf(event);
    if (!sample || !bindings) return { type: event, ...extra };
    const [fields] = bindings.eventWire(wrapWidget.wrap(c.instance.widget), event, args);
    return { type: event, sample_: sample, fields_: fields ?? null, ...extra };
  }

  /** The form's own event as its window's sample (what an on<Event> block
   *  on the form gets): FORM_EVENTS says which. */
  function formSample(
    f: RunForm,
    event: string,
    args: Record<string, unknown>,
    extra: { serial?: number; press?: number } = {},
  ): EventData {
    const sample = FORM_EVENTS.find((e) => e.name === event)?.sample ?? null;
    if (!sample || !bindings || !f.host) return { type: event, ...extra };
    const [fields] = bindings.eventWire(wrapForm.wrap(f.host), event, args);
    return { type: event, sample_: sample, fields_: fields ?? null, ...extra };
  }
  /** A click on the form itself, as the PressSample its window's onClick
   *  would give (where the pointer last was over it). */
  function formPress(f: RunForm, clickCount: number) {
    const at = f.pointer ?? { x: 0, y: 0 };
    const width = f.form.width,
      height = f.form.height;
    const bounds = { left: 0, top: 0, right: width, bottom: height, width, height };
    const modifiers = { shift: false, ctrl: false, alt: false, meta: false };
    return {
      type: "press",
      id: f.host?.id ?? 0,
      button: 0,
      clientX: at.x,
      clientY: at.y,
      clickCount,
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

  // ── Controls made at run time (Button.new(), this.add, remove) ─────────────
  /** Controls on no form: made with new() and added, then removed. */
  const loose = new Map<string, RunControl>();
  /** Every control this run knows, by its widget. */
  const byWidget = new WeakMap<Widget, RunControl>();
  let madeSerial = 0;

  /** The running control a widget Wren handed back is: one on a form, or —
   *  a widget code made with `Button.new()` — a new one around it. */
  function controlOfRef(ref: unknown): RunControl {
    const instance = bindings?.resolve(ref);
    if (!instance) throw new Error("That control no longer exists.");
    const widget = wrapWidget.unwrap(instance);
    const known = byWidget.get(widget);
    if (known) return known;
    const type = designTypeOf(widget);
    if (!type)
      throw new Error("Only the Toolbox's controls (Button, Label, Input …) can be put on a form.");
    const kind = controlType(type);
    const id = `rt_${serial}_${++madeSerial}`;
    const width = widget.getWidth() || kind.defaultSize.width;
    const height = widget.getHeight() || kind.defaultSize.height;
    const spec: ControlSpec = {
      id,
      type,
      name: "",
      x: widget.getLeft(),
      y: widget.getTop(),
      width,
      height,
      // After every designed control in Tab order, in the order code made them.
      tabIndex: 100000 + madeSerial,
      props: {},
    };
    const c: RunControl = {
      spec,
      instance: kind.adopt(widget),
      rect: { x: spec.x, y: spec.y, width, height },
    };
    byWidget.set(widget, c);
    loose.set(id, c);
    dbg("adopt", type, id);
    return c;
  }

  /** Put a control on form `formId` (inside `parent`), or — formId null —
   *  take it off the form it is on. */
  function placeControl(ref: unknown, formId: string | null, parentRef: unknown): null {
    const c = controlOfRef(ref);
    const id = c.spec.id;
    const from = formOfControl.get(id);
    if (from?.view?.controls.get(id)) {
      moveFocusFrom(from, c);
      from.view.removeControl(id);
      formOfControl.delete(id);
      refreshLabels(from);
    }
    if (formId === null) {
      loose.set(id, c);
      dbg("remove", id);
      return null;
    }
    const f = formById(formId);
    loadForm(f);
    let parent: string | null = null;
    if (parentRef !== null) {
      const container = controlOfRef(parentRef);
      if (formOfControl.get(container.spec.id) !== f || !controlType(container.spec.type).container)
        throw new Error("A control goes inside a GroupBox, PictureBox, Row or Column on the form.");
      if (container === c) throw new Error(`${nameOf(c)} cannot hold itself.`);
      parent = container.spec.id;
    }
    loose.delete(id);
    f.view!.addControl(c, parent);
    formOfControl.set(id, f);
    wireControl(c);
    refreshLabels(f);
    dbg("add", f.form.name, id, parent);
    return null;
  }

  /** `this.group(name)` (name null: `this.controls`): the controls, in Tab order. */
  function groupOf(f: RunForm, name: string | null) {
    loadForm(f);
    return [...f.view!.controls.values()]
      .filter((c) => name === null || c.instance.get("group") === name)
      .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex)
      .map((c) => wrapWidget.wrap(c.instance.widget));
  }

  /** Code added or took off a control: each Label's access key follows the
   *  Tab order it now labels. */
  function refreshLabels(f: RunForm): void {
    if (f.view) pointLabels(f.view.controls.values());
  }
  // ── Host instances (the descriptors' implementations) ─────────────────────
  // A form's and a menu item's host id is its designer id: `instances`
  // resolves it on every call. A control is its widget's generated handle
  // (the VM's bindings intern it), so it is not here.
  const hostIds = new WeakMap<object, string>();

  const menuHostOf = menuHosts(runMenus);
  const menuIdOf = menuHostOf.idOf;
  /** A menu item a ref from Wren names ({"__ref": ["Menu", id]}). */
  function menuOfRef(ref: unknown): string {
    const id = (ref as { __ref?: readonly [string, string] } | null)?.__ref?.[1];
    if (typeof id !== "string" || !runMenus.item(id)) throw new Error("That is not a menu item.");
    return id;
  }

  /** The host instance an id names: a menu item. (A form is its toolkit
   *  Form, a control its widget: the bindings' own handles.) */
  function hostOf(id: string): Instance<ClassDesc> | undefined {
    if (runMenus.item(id)) return menuHostOf.host(id) as unknown as Instance<ClassDesc>;
    return undefined;
  }

  /** `popup(menu)`: a Menu's items, or a List of Menus, at x/y in the form
   *  (else where the pointer last was over it). It returns at once; a pick
   *  runs as the next event. */
  function popup(f: RunForm, ids: readonly string[], x: number | null, y: number | null): void {
    const view = f.view;
    const win = f.win;
    if (!view || !win) throw new Error(`${f.form.name} is not showing, so it can't pop up a menu.`);
    const at =
      x !== null && y !== null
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
        try {
          await showForm(f, modal === true, typeof ownerId === "string" ? ownerId : null);
        } catch (e) {
          dbg("show failed", f.form.name, e instanceof Error ? e.stack : e);
          throw e;
        }
        return null;
      }
      case "hide":
        hideForm(f);
        return null;
      case "unload":
        unloadForm(f);
        return null;
      case "visible":
        return f.win !== null && !f.hidden;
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
    return (f ? titleOf(f) : null) ?? info.title ?? "Wrench";
  }

  // ── Who calls the generated services (Dialog, Timer, Bus…) ───────────
  // A Dialog comes up as a sheet on the form whose code asked. What a call
  // starts (a timer, a bus subscription) belongs to that form: it ends when
  // the form unloads, and everything ends when the program does.
  const runLifetime = new AbortController();
  const formLifetimes = new Map<string, AbortController>();
  function formLifetime(id: string): AbortSignal {
    let life = formLifetimes.get(id);
    if (!life) formLifetimes.set(id, (life = new AbortController()));
    return life.signal;
  }
  function caller(): Caller {
    return {
      window: dialogParent(),
      signal: current ? formLifetime(current.id) : runLifetime.signal,
    };
  }
  /** The form each block handed to the host belongs to (a timer's tick
   *  runs on it): the form whose code handed it over. */
  const blockOwners = new Map<number, string | null>();

  const programHost = implement(Program, {
    props: {
      title: { get: () => info.title ?? project.forms[0]?.doc.form.name ?? "" },
      path: { get: () => info.path ?? "" },
    },
    // After this host call returns: ending disposes the VM that asked.
    end: () => void later(0, () => end()),
    beep: () => beep(),
  });
  const screenHost = implement(Screen, {
    props: { width: { get: () => viewport().width }, height: { get: () => viewport().height } },
  });

  const printerHost = implement(Printer, {
    print: ({ doc, options }) => {
      const printed = printerDocument(doc, options ?? null, page);
      // Printed from a showing form's window (the current one first).
      const host =
        current?.win && current.view ? current : [...forms.values()].find((f) => f.win && f.view);
      if (printed) host?.view?.printDocument(printed, { title: `${titleOf(host)} — Printer` });
    },
  });

  /** Blocks whose call is queued and not yet run: a tick waits once. */
  const blocks = new Set<number>();

  /** The host calls a Wren block back (a timer's tick) or lets it go. It
   *  runs like an event on the form it belongs to: in the dispatch queue,
   *  or — while a dialog waits — in the dialog's loop. */
  function deliverBlock(op: "fire" | "release", id: number, json: string | null): void {
    if (over()) return;
    const owner = blockOwners.get(id);
    if (op === "release") blockOwners.delete(id);
    const f = (owner != null ? forms.get(owner) : null) ?? current;
    const loop = activeModal();
    if (loop) {
      deliverModal(
        loop,
        [f?.id ?? loop.formId, "block", op, id, json],
        op === "fire" ? `block:${id}` : undefined,
      );
      return;
    }
    const glue = `WrenchHost_.block_(${f ? wrenLiteral(f.id) : "null"}, "${op}", ${id}, ${json === null ? "null" : wrenLiteral(json)})`;
    if (op === "fire") {
      if (blocks.has(id)) return;
      blocks.add(id);
    }
    enqueue(async () => {
      blocks.delete(id);
      if (state !== "running") return;
      // A tick for a form that unloaded meanwhile does not run; letting a
      // block go still does (its closure would otherwise stay in the VM).
      if (op === "fire" && f && !f.view) return;
      current = f;
      runningHandler = f ? `${f.form.name}'s timer` : "a timer";
      try {
        const { rc, reports } = await interpret(glue, true);
        if (rc !== 2) return;
        const runtime = reports.find((r) => r.kind === "runtime");
        if (runtime) await runtimeError(runtime, ` in ${runningHandler}`);
      } finally {
        runningHandler = null;
      }
    }, op === "fire");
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
  const methods: Record<string, (arg: string) => unknown> = {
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
    "wrench.dragCancel": json((serial: unknown) => dragAnswer(serial, "cancel")),
    "wrench.dragAccept": json((serial: unknown, accepted: unknown) =>
      dragAnswer(serial, "accept", accepted),
    ),
    "wrench.form": json((id: string, what: string, arg: unknown) => formStep(id, what, arg)),
    // A designed control's widget, as its handle ref (a form's getter).
    "wrench.control": json((id: string) => widgetRef(control(id))),
    // this.add(control, container?) / this.remove(control).
    "wrench.place": json((ref: unknown, formId: string | null, parent: unknown) =>
      placeControl(ref, formId, parent),
    ),
    // A form's toolkit Form, as its handle ref: the Wren object adopts it
    // at boot and after each unload.
    "wrench.formRef": json((id: string) => {
      if (!bindings) throw new Error("The run's bindings are not ready.");
      return bindings.ref(wrapForm.wrap(hostForm(formById(id))));
    }),
    // this.controls (name null) and this.group(name).
    "wrench.group": json((id: string, name: string | null) => {
      if (!bindings) throw new Error("The run's bindings are not ready.");
      const b = bindings;
      return groupOf(formById(id), name).map((w) => b.ref(w));
    }),
    "wrench.printForm": json((id: string) => {
      const f = formById(id);
      f.view?.printForm({ title: titleOf(f), ...page });
      return null;
    }),
    // popup(menu, x?, y?): a Menu (its items) or a List of Menus.
    "wrench.popup": json((id: string, menu: unknown, x: unknown, y: unknown) => {
      popup(
        formById(id),
        Array.isArray(menu) ? menu.map(menuOfRef) : runMenus.items(menuOfRef(menu)),
        typeof x === "number" ? x : null,
        typeof y === "number" ? y : null,
      );
      return null;
    }),
    // Menu.new(text): a new item, placed nowhere.
    "wrench.makeMenu": json((text: string) => runMenus.create(String(text))),
    // A dialog's showDialog waits, parked, for its events (prelude wait_).
    "wrench.modalWait": (arg: string) => modalWait(String(JSON.parse(arg))),
    // The held block a waiting dialog's entries run through (listen_).
    "wrench.dispatcher": json((id: unknown) => {
      dispatcher = typeof id === "number" ? id : null;
      return null;
    }),
    // Watches read an expression's value through here.
    "wrench.watch": (arg: string) => {
      captured?.push(String(JSON.parse(arg)));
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
      // Step Into from design: every debugged interpret starts as a step
      // until one stops, so the first user line that runs is where it
      // stops, even when the startup object runs none (a form with no load).
      const step = debug && stepPending ? { stepInto: true } : {};
      if (debug && stepPending) dtrace("interpret armed as Step Into");
      const rc = await running.interpret(
        source,
        dispatch
          ? { library: true, ...(debug ? { debug: true, ...step } : {}) }
          : { debug, ...step },
      );
      return { rc, reports: errorReports(records, dispatch) };
    } catch (error) {
      // End disposes the VM, which rejects the interpret it interrupted
      // (a runaway loop, a handler parked in a Dialog). That is the run ending,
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
    }).result();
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

  /** The form's Click or DoubleClick, tied to the press that made it. */
  function clickData(f: RunForm, type: "Click" | "DoubleClick"): EventData {
    const press = presses.get("");
    return formSample(
      f,
      type,
      { e: formPress(f, type === "Click" ? 1 : 2) },
      press === undefined ? {} : { press },
    );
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
        {
          const event = input.focused ? "Focus" : "Blur";
          fire(f, c, event, sampleData(c, event, { e: {} }));
        }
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
        if (c) {
          // A control hears its widget's MouseSample (what onMouseDown gives).
          const { button, buttons, x, y, shift, ctrl, alt, meta } = data;
          const sample = { button, buttons, x, y, shift, ctrl, alt, meta };
          fire(
            f,
            c,
            data.type,
            sampleData(c, data.type, { e: sample }, serial === undefined ? {} : { serial }),
          );
        } else {
          // The form hears its window's MouseSample.
          const { button, buttons, x, y, shift, ctrl, alt, meta } = data;
          const sample = { button, buttons, x, y, shift, ctrl, alt, meta };
          fire(
            f,
            null,
            data.type,
            formSample(f, data.type, { e: sample }, serial === undefined ? {} : { serial }),
          );
        }
        return;
      }
      case "click":
        if (swallowClicks !== f) fire(f, null, "Click", clickData(f, "Click"));
        return;
      case "dblclick":
        if (swallowClicks !== f) fire(f, null, "DoubleClick", clickData(f, "DoubleClick"));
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
    const c = controlOf(f, target);
    return c ? widgetRef(c) : formArg(f.id);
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
      source: widgetRef(s.source),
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
    const type = sample.kind === "down" ? "KeyDown" : "KeyUp";
    const extra = serial === undefined ? {} : { serial };
    // A control hears its widget's KeySample; the form, its window's.
    if (from) fire(f, from, type, sampleData(from, type, { e: sample }, extra));
    fire(f, null, type, formSample(f, type, { e: sample }, extra));
  }

  /** VB6: disabling or hiding the focused control moves the focus to the
   *  next one in Tab order — or to the form, so keys still reach it. */
  function moveFocusFrom(f: RunForm, c: RunControl): void {
    if (f.focusedId !== c.spec.id) return;
    const next = nextFocusable(f, c);
    if (next && next !== c) next.instance.focus();
    else f.view?.focusForm();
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
      visible: c.instance.widget.isVisible(),
      enabled: c.instance.widget.isEnabled(),
      reachable: formOfControl.get(c.spec.id)?.view?.reachable(c.spec.id) ?? true,
    });
  }
  function canFocus(c: RunControl): boolean {
    const kind = controlType(c.spec.type);
    return activatable(c) && kind.events.some((e) => e.name === "Focus");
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
    // An access key (the toolkit's: a caption's &x): the key was held
    // while the handlers ran, so it is pressed here, not by the window.
    const letter = accessKeyOf(sample);
    if (letter) return f.win?.pressAccessKey(letter) ?? false;
    if (sample.kind !== "down" || sample.ctrl || sample.meta || sample.alt) return false;
    if (sample.key === "Enter") {
      // Enter on a focused Button clicks THAT button; in a multi-line box it
      // is a new line. Anywhere else it clicks the Default button.
      if (from && (from.spec.type === "Button" || from.spec.type === "TextArea")) return false;
      return pressFlag(f, "default");
    }
    if (sample.key === "Escape") return pressFlag(f, "cancel");
    return false;
  }

  function pressFlag(f: RunForm, flag: "default" | "cancel"): boolean {
    for (const c of f.view?.controls.values() ?? []) {
      if (c.instance.get(flag) !== true) continue;
      if (!activatable(c)) return false;
      c.instance.press();
      return true;
    }
    return false;
  }

  /** One control's own events → its handlers. Run
   *  again when code adds the control to a form. */
  /** A control's own events (Click, Change, Input, ItemDoubleClick…) →
   *  the handlers of the form it is on now: subscribed once per control
   *  (its widget's hooks cannot be taken back), through the widget's
   *  generated adapter so the handler's `e` is what a block gets. Keys, the
   *  pointer and the focus come through the run view instead (onInput). */
  const wired = new WeakSet<RunControl>();
  function wireControl(c: RunControl): void {
    if (wired.has(c)) return;
    wired.add(c);
    const kind = controlType(c.spec.type);
    for (const { name } of kind.events) {
      if (ROUTED_EVENTS.has(name) || !kind.sampleOf(name)) continue;
      c.instance.on(name, (args) => {
        const f = formOfControl.get(c.spec.id);
        if (!f?.view?.controls.get(c.spec.id)) return;
        const click = name === "Click" || name === "DoubleClick";
        // The release that ended a drag is part of the drag, not a Click.
        if (click && (swallowClicks === f || drag?.source === c)) return;
        const press = click ? presses.get(c.spec.id) : undefined;
        fire(f, c, name, sampleData(c, name, args, press === undefined ? {} : { press }));
      });
    }
  }

  function wireEvents(f: RunForm): void {
    const view = f.view!;
    for (const c of view.controls.values()) {
      byWidget.set(c.instance.widget, c);
      wireControl(c);
    }
    view.onInput((id, input) => onInput(f, id, input));
    // The window was resized (or code set Width/Height): the form's size
    // follows its client area, and Form_Resize runs.
    view.onFormResize((width, height) => {
      if (view !== f.view) return;
      f.form.width = width;
      f.form.height = height;
      fire(
        f,
        null,
        "Resize",
        formSample(f, "Resize", { e: { type: "resize", id: f.host?.id ?? 0, width, height } }),
      );
    });
    view.onWindowKey((sample) => onWindowKey(f, sample));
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
  // Between events they run at the project's top level: a form as
  // Forms.<Name>, its controls and menu items as Forms.<Name>.button1 (there
  // is no `this` out there, and controls belong to their form).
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
          bootClassSource({
            id: f.id,
            name: f.form.name,
            userConstructor: userConstructors.get(f.id) === true,
            handlers: [...f.handlers].map(([method, arity]) => ({ method, arity })),
            objects: formObjects(f.doc),
          }),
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

  /** "button1_Click() in Form1", for the error sheet. */
  function whereStopped(p: RunPause): string {
    const frame = p.frames.find((f) => !f.library);
    if (!frame) return "the program";
    const name = frame.unit ? unitName(frame.unit) : "";
    return `${name ? `${name}.` : ""}${frame.function.replace(/\(.*\)$/, "")}`;
  }

  async function onPause(raw: WrenDebugPause): Promise<void> {
    dtrace("paused", raw.reason, "line", raw.line, "frames", raw.frames.length);
    stepPending = false;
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
      }).result();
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
        objects: formObjects(doc),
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
      const { createVM } = await import("../index.ts");
      const created = await createVM({
        thread: "worker",
        stdlib: true,
        library: preludeSource(preludeForms(project.forms)),
        methods,
        hosts: {
          bindings: [printerHost, programHost, screenHost],
          caller,
          classes: WRENCH_DESCRIPTORS.filter((d) => d.kind === "class"),
          instances: {
            resolve: hostOf,
            idOf: (instance) => {
              const id = hostIds.get(instance);
              if (id !== undefined) return id;
              try {
                return menuIdOf(instance);
              } catch {
                return undefined;
              }
            },
          },
          onBindings: (made) => {
            bindings = made;
          },
          callbacks: {
            fire: (id, json) => deliverBlock("fire", id, json),
            release: (id) => deliverBlock("release", id, null),
            adopt: (id) => blockOwners.set(id, current?.id ?? null),
          },
        },
        write: (text) => {
          const trimmed = text.replace(/\n$/, "");
          if (trimmed && state !== "ended") cb.print({ kind: "stdout", text: trimmed });
        },
        onError: (type, module, line, message) => {
          records.push({ type, module, line, message });
        },
        ...(debugging
          ? {
              debug: {
                stopOnErrors: true,
                onPause: (p) => void onPause(p),
                ...(debugTraceOn() ? { trace: (line: string) => dtrace("engine:", line) } : {}),
              },
            }
          : {}),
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
    // Step Into from design: the startup interpret is armed as a step, so
    // the first line of the user's own code it runs stops — Form_Load, or
    // Main.run(). A pause() cannot do it: requested between interprets, the
    // next one discards it, and nothing reads it before the first line.
    stepPending = debugging && info.breakAtFirstLine === true;
    // The startup object runs as the first step: the startup form's show()
    // (Form_Load, then its window), or Main.run(). A program that has no
    // form loaded once it returns has ended.
    enqueue(async () => {
      if (state !== "running") return;
      current = startup === STARTUP_MAIN ? null : (forms.get(startup) ?? null);
      dtrace("startup interpret begins", startup, "stepInto", stepPending);
      const { rc, reports } = await interpret(
        startSource(startup === STARTUP_MAIN ? "main" : { form: startup }),
        true,
      );
      dtrace("startup interpret returned rc", rc);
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
