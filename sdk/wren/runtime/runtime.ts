import { defined } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// Wrench runtime — one Run of a project. DOM-free orchestration (the no-DOM
// gate covers it): one VM, a window per shown form, and the
// host bridge the generated prelude calls.
//
//   start   snapshot the project → one worker VM (killable: a runaway loop
//           never freezes the desktop, and End terminates it) with the stdlib
//           plus the generated prelude as LIBRARY source → interpret every
//           module and form as ONE text (project-model's projectSource; a
//           compile error ends the run before any window exists, marked at
//           its file's own line) → boot one instance per form → the startup
//           object: show the startup form, or run `Main.run()`.
//   forms   every designed window IS a toolkit Window (gui/toolkit) its Wren makes on first
//           use (the prelude's WrenchForms_.boot_, the generated late
//           constructor): its Load and Unload are Wren blocks the Form
//           awaits (its controls are built in its Load, control-source.ts),
//           show()/showDialog()/hide()/close() are the Form's, and one post
//           (wrench.form) tells the host which run id it is, so the host
//           gives it its drawing thread and its teardown when it goes.
//           When no form is left loaded when the VM goes quiet, the program
//           ends.
//   docs    a document app's files are its document kind's (lib/documents,
//           emitted at boot by documentsSource): the kind opens each in a
//           copy of the document form made with the document, which gives
//           the window its document chrome; the startup step is its start().
//   events  generated form classes subscribe their Properties wiring as
//           ordinary toolkit blocks. No handler means no subscription.
//           Bindings deliver blocks into a parked handler's host call, so
//           other events run during a Dialog, sleep or connection wait.
//           Events whose toolkit descriptor coalesces (MouseMove, Resize,
//           DragOver's "over" moves: EventDesc.coalesce) merge: while one is
//           queued, a newer one only updates it (and a Timer's tick waits
//           once). Setting a property from
//           code raises nothing (M1.2): events come from the user.
//   drags   (F17) the toolkit's drag and drop (Widget.draggable, allowDrop,
//           dropFilter): a control's DragStart / DragOver / Drop / DragEnd
//           route like any control event, the form's DragOver and Drop are
//           its window's. DragStart's e.preventDefault() cancels the drag
//           (the widget's cancelDrag) after the handler; DragOver's "over"
//           moves coalesce per enter; a DragOver's or Drop's data is read when its
//           handler runs, so a queued DragStart that set it is seen. No
//           Mouse* event runs while a drag does. Files from Filer dropped on
//           a control or form whose AllowDrop takes files raise Drop with
//           e.paths.
//   modal   showDialog(arg) is the toolkit Form's: its host call parks until
//           the form closes. Ordinary blocks answer it early; the window is
//           a sheet on its caller (or a screen modal). close(result) answers
//           showDialog.
//   edits   Edit and Continue swaps on the stopped thread, or when the VM
//           next goes quiet after running code (including a parked call).
//           It swaps each edited FORM
//           class's method bodies into the live VM (edit-continue.ts plans
//           it per form, WrenVM.hotSwap does it). Only a run the IDE hands
//           the planner to (RunInfo.editAndContinue) can apply edits. The forms keep their fields;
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
//   debug   Every block, the form's Load/Unload, the boot and the startup object run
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
//   commands A form's Commands-panel commands are toolkit Commands on its
//           run window (run-commands.ts), built each time it loads, with its
//           toolbar slot, its title list and its designed popups (Menus of
//           the commands' rows). The window's title opens the Command
//           Palette, as every window's does. A run — a palette pick, its
//           key, a toolbar button, a popup row — sends Run to the command's
//           wired handler (a CommandRunEvent: e.command, and e.source, the
//           same command), and blocks code gave onRun run through the
//           bindings after it. A shared document's kind adds YoreLink…. A tray
//           Store's history is the window's UndoHistory (History, Undo,
//           Redo) and a tray Share's Share… a Command, both the form's own
//           Wren (the prelude emits them).
//           `this.popupMenu(menu)` is the toolkit's.
//   end     End / Restart / the designer closing / Program.end(): dispose the
//           VM immediately (never waiting on a handler that may never
//           return), close every window. Closing a form's window itself runs
//           its Unload as a block, even while another handler waits.
//
// Per-form state (handlers, controls, window) lives in one RunWindow
// each, so a hot swap of one form class can replace just that form's
// handler table (`RunWindow.handlers`).
//
// Every timer the run uses (Time.sleep, Timers.every/after) goes through
// getProc(info.app), and the run registers a teardown there, so
// killApp/maybeQuit sweep it even if End never runs. The generated services
// get the run as their caller (createVM `hosts.caller`): a Dialog sheets onto
// the form whose code asked, and Printer.print prints from it on the project's
// Print Setup; a timer belongs to the form that made it, stops when it
// unloads, and ticks through the bindings' block delivery like an
// event; Program answers for the project.

import type { JsonValue } from "../../std/json-value.ts";
import { setWindowDrawing } from "../../gui/internal/window-drawing.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import type { DesktopLayerKind } from "../../system/wallpaper.ts";
import type { Window } from "../../gui/toolkit.ts";
import { getProc } from "../../system/apps.ts";
import {
  onKeptWindowClosed,
  windowsKeptBy,
  windowsKeptOpen,
} from "../../gui/internal/window-presenter.ts";
import * as browserVfs from "../../system/files.ts";
import { YoreError } from "../../std/errors.ts";
import { storage } from "../../system/prefs/app-state.ts";
import { outputLine } from "./terminal-io.ts";
import { messageDialog } from "../../system/dialog.ts";
import { buildEvalSource, buildPrintResultSource } from "../repl.ts";
import type {
  WrenDebugAction,
  WrenDebugFrame,
  WrenDebugPause,
  WrenDebugVariable,
  WrenEvaluation,
  WrenSetLineResult,
  WrenStopReason,
  WrenValueRef,
} from "../index.ts";
import { WATCHDOG_MESSAGE } from "../debug-protocol.ts";
import { notRespondingSheet } from "../not-responding.ts";
import type { HostBindings } from "../bindings/dispatch.ts";
import { findClass, outline } from "./code-model.ts";
import { docFormId } from "./form-copies.ts";
import {
  formBaseName,
  formBaseSource,
  documentsRelaunchSource,
  newCopySource,
  runnableFormCode,
  programErrorText,
  bootFormParts,
} from "./prelude.ts";
import { prepareProgram, type PreparedProgram } from "./program-source.ts";
import { ProgramSession, type SessionForm, type SessionVM } from "./program-session.ts";
import { desktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import {
  fiberEnding,
  postFailureCounter,
  uncompiledLibrary,
  type ErrorReport,
} from "./run-bridge.ts";
import { DEFAULT_PAGE_SETUP, type PageSetup } from "./print-model.ts";
import {
  abandonAsks,
  answersAsk,
  deliverIntent,
  noteLaunchUrl,
  waitingIntents,
  type ProgramIntent,
  type ProgramSource,
  type ProgramTerminal,
} from "../../system/program/internal/program.ts";
import { locateLibraryLine, type LibraryReader, type ResolvedLibraries } from "./libraries.ts";
import { readText } from "../../system/files.ts";
import {
  breakpointLines,
  libraryFrame as libraryFrameOf,
  placeLine,
  runPauseOf,
  passesThrough,
  stepsOn,
  unitLines,
  type ProgramLines,
} from "./debug-lines.ts";
import type { EditAndContinue } from "./edit-continue.ts";
import { withMobileOverrides, type WindowDoc } from "./form-model.ts";
import { trayKind, trayRowWith } from "./tray-model.ts";
import { isMobile } from "../../system/environment.ts";
import {
  STARTUP_MAIN,
  projectSource,
  projectResource,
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
  /** The error that ended the run with no Run-time error sheet (the VM's
   *  thread died, a host-initiated interpret failed): a made app, which has
   *  no Output, shows it, so the end is never silent. */
  readonly stopped?: true;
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
  /** When the program goes quiet after running code: refresh Watches. */
  settled?(): void;
  /** A form's or module's current editor code (read when the apply runs). */
  code(unit: string): string;
  /** What the Not Responding sheet calls the program (the project's name). */
  projectName(): string;
  /** Break mode began (or the stop moved: a step, Set Next Statement), or
   *  ended (null) when the program resumed or the run ended. */
  paused?(pause: RunPause | null): void;
  /** A bound row pushed a value to its control (F16 § 8.1: the designer
   *  pulses the cord): the designer's form and control ids and the row's
   *  key (`text`). */
  bindingPushed?(formId: string, controlId: string, key: string): void;
  /** A bound row's formula failed (§ 8.1: the cord turns amber): the
   *  designer's form id and the binding's label (`status.Text`). */
  bindingFailed?(formId: string, label: string): void;
}

/** One frame of a stopped program, innermost first. */
export interface RunFrame {
  /** Its index in the VM's stack (what evaluate and children take). */
  readonly index: number;
  /** Wren's name for the function: "addContact(_)", "(script)". */
  readonly function: string;
  /** The form or module (id) the frame runs in; null for library code. */
  readonly unit: string | null;
  /** Its line in that file (the library's own line when unit is null). */
  readonly line: number;
  /** Wren's stdlib, Wrench's prelude or core: code the user did not write
   *  — or another project's (then `imported` says which). */
  readonly library: boolean;
  /** A frame in a project this one imports (F12): which, and where. */
  readonly imported?: ImportedFrame;
  readonly variables: readonly WrenDebugVariable[];
}

/** Where a frame in an imported project runs. */
export interface ImportedFrame {
  /** The library's file. */
  readonly path: string;
  /** Its project name. */
  readonly title: string;
  /** The module the frame is in, by id and by name. */
  readonly moduleId: string;
  readonly module: string;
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
  /** Under Debug Test, a stop in the program a test drives: the test that
   *  waits on it ("ScoreTest: A › one"). It is the Call Stack's last row;
   *  its own frames are not available while it waits inside a driver call. */
  readonly waiting?: string;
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

/** Whether a run has an Output window for the errors of code that went on
 *  (failed posts). A made app has none: they go on its error sheet. */
export function runShowsOutput(mode: RunMode): boolean {
  return mode === "ide";
}

/** Report a host event sample that could not be encoded for its Wren block. */
export function reportEventSampleError(
  output: RunCallbacks["output"],
  id: number,
  wiring: { readonly object: string; readonly event: string } | undefined,
  formName: string | undefined,
  error: unknown,
): void {
  const object =
    wiring && (wiring.object === "" || wiring.object === "Window")
      ? (formName ?? "Window")
      : wiring?.object;
  const where = wiring ? `${String(object)}.${wiring.event}` : `callback ${String(id)}`;
  const message = error instanceof Error ? error.message : String(error);
  output({ kind: "error", text: `Event sample error in ${where}: ${message}` });
}

export interface RunInfo {
  /** The registry app the run belongs to: its windows, timers and process
   *  record ("wrench" in the IDE, the made app's own id). */
  readonly app: string;
  /** A terminal app's attached process streams. */
  readonly terminal?: {
    readonly args: readonly string[];
    readLine(): Promise<string | null>;
    write(text: string): void;
  };
  readonly mode: RunMode;
  /** Program.title — the project's name. */
  readonly title: string;
  /** A made app that ships with the desktop (a bundled `.wap`): trusted
   *  like the desktop's own code (ProgramSessionOptions.shipped). */
  readonly shipped?: boolean;
  /** Program.path — the folder it is saved in. */
  readonly path: string;
  /** What is run, as its file has it (ProgramSpec.source). */
  readonly source?: ProgramSource;
  /** A packaged app (ProgramSpec.packaged). */
  readonly packaged?: boolean;
  /** What a form with StartUpPosition "remember" keys its last place by,
   *  with its form id: the project (the IDE: its file's inode), or the made
   *  app's id. */
  readonly placeKey: string;
  /** Print Setup: the page PrintForm and the Printer start from. */
  readonly page?: PageSetup;
  /** Step Into from design: stop at the startup object's first line. */
  readonly breakAtFirstLine?: boolean;
  /** Edit and Continue's planner (edit-continue.ts), which the IDE hands
   *  its runs. Absent (a made app): applyCode() rejects, and the run's
   *  code carries no planner. */
  readonly editAndContinue?: EditAndContinue;
  /** The project's own file: its relative `import "….wrench"` lines are
   *  resolved against it (F12). Absent: only absolute library paths work. */
  readonly file?: string;
  /** Reads a library's text (F12); the VFS by default. A made app reads the
   *  copies Make App kept first. */
  readonly readLibrary?: LibraryReader;
  /** Program.resource: reads a file beside the project by its checked
   *  name. Absent: an IDE run reads the project's folder (`file`'s); a made
   *  app has none unless it ships with the desktop (made-app.ts). */
  readonly readResource?: (name: string) => Promise<Uint8Array>;
  /** Started for a file action that runs in the background: the program
   *  loads, but its startup object waits for `begin()`. It ends once the
   *  action's handler is done and nothing it opened is left. */
  readonly background?: boolean;
  /** A made wallpaper or screensaver: the first form shown is
   *  put full-desktop as that kind's layer instead of in a window, sized to
   *  the desktop (its anchored controls follow). Other forms show in windows. */
  readonly desktop?: {
    readonly kind: DesktopLayerKind;
  };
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
  /** Watches: each expression's value (or error) after running code settles —
   *  or, in break mode, evaluated in stack frame `frame` at once. */
  watch(expressions: readonly string[], frame?: number): Promise<readonly WatchValue[]>;
  readonly debug: RunDebug;
  /** Resolves when the run has ended, however it ended. */
  readonly ended: Promise<void>;
  /** Edit and Continue: swap now if idle or stopped, otherwise when running
   *  code goes quiet. Concurrent requests share one apply. */
  applyCode(): Promise<ApplyResult>;
  /** The code the program is running, per form and module id (the
   *  snapshot, then each applied edit). */
  readonly appliedCode: () => ReadonlyMap<string, string>;
  /** A launch from the desktop (a made app's file, URL or relaunch): the
   *  program hears it through Program.onOpen / onUrl / onLaunch, or when it
   *  first listens. Ignored once the run has ended. */
  deliver(intent: ProgramIntent): void;
  /** Run the startup object of a run started in the background (its app was
   *  launched meanwhile). False when it has run, or was never held back. */
  begin(): boolean;
  /** A relaunch: show every loaded form's window, the hidden ones too. */
  raise(): void;
  /** A relaunch with Launch "new window": a new copy of the startup form (a
   *  document app: a new document, or the Open dialog of one that only
   *  views files). */
  newWindow(): void;
  /** `Apps.tell(app, verb, args)`: the program's `Verbs.<verb>(args)`, run
   *  between events; resolves with what it returned. */
  callVerb(verb: string, args: unknown): Promise<unknown>;
}

/** A watch's value as the program has it: its text, and its class (null
 *  when the expression failed). */
export interface WatchValue {
  readonly value: string;
  readonly type: string | null;
}

/** What the Run-time error sheet's buttons answer. */
export type RuntimeErrorChoice = "end" | "debug" | "continue";

/** A run's terminal streams as the program's Terminal (system/terminal). */
function programTerminal(terminal: NonNullable<RunInfo["terminal"]>): ProgramTerminal {
  return {
    args: () => terminal.args,
    readLine: () => terminal.readLine(),
    write: (text) => {
      terminal.write(text);
    },
  };
}

/** VB6's Run-time error sheet, while a stopped program waits at the failing
 *  line: End ends it, Debug enters break mode there, Continue lets the error
 *  go on (it ends the call). A Run's error stop asks it, and so does a test's
 *  under Debug Test. Anything but End or Debug is "continue". */
export async function askRuntimeError(opts: {
  /** The program's (or test's) name; the title reads "<title> — Run-time error". */
  readonly title: string;
  readonly message: string;
  /** "In Form1.go_Click at line 4 of Form1." */
  readonly where: string;
  readonly parent: Window | null;
  readonly signal?: AbortSignal;
}): Promise<RuntimeErrorChoice> {
  const choice = await messageDialog(`${opts.message}\n\n${opts.where}`, {
    title: `${opts.title} — Run-time error`,
    buttons: ["End", "Debug", "Continue"],
    parent: opts.parent,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return choice === "End" ? "end" : choice === "Debug" ? "debug" : "continue";
}

/** A library read from the VFS; null when there is no such file. */
async function readVfsText(path: string): Promise<string | null> {
  try {
    return await readText(path);
  } catch {
    return null;
  }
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
function currentDbg(...args: unknown[]): void {
  if (storage.get("yore.wrench.currentDebug") === "1") console.debug("[wrench-current]", ...args);
}
function applyDbg(...args: unknown[]): void {
  if (storage.get("yore.wrench.applyDebug") === "1") console.debug("[wrench-apply]", ...args);
}

let runSerial = 0;
let replSerial = 0;

/** One window object of the running project, from its first use (its Wren
 *  made its toolkit Window and told the host, wrench.window) until its Window is
 *  disposed. A window closed and shown again is a fresh object: a RunWindow of
 *  its own under the same run id. */
interface RunWindow extends SessionForm {
  /** Its run id: the designer window's id for its default copy, `<docId>~<n>`
   *  for a copy its class made (a document's copy too). */
  readonly id: string;
  /** The designer window it is a copy of, as this device lays it out. */
  readonly doc: WindowDoc;
  /** Handler method name → how many parameters it declares. */
  handlers: Map<string, number>;
  /** The toolkit Window its Wren object is. */
  readonly host: Window;
}

/** A designer window: what each of its run windows starts from. */
interface RunDesign {
  readonly doc: WindowDoc;
  /** Handler method name → how many parameters it declares (Edit and
   *  Continue replaces it). */
  handlers: Map<string, number>;
}

/** The methods an event can reach on a form's class: name → how many
 *  parameters it declares. Every instance method: a handler is any method
 *  the project wires an event to. The first declared of an overloaded name
 *  wins. */
function handlerTable(doc: WindowDoc, code: string): Map<string, number> {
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
  let stdoutCount = 0;
  let vm: SessionVM | null = null;
  let busy = 0;
  /** Step Into from design, until the first stop (see interpret). */
  let stepPending = false;
  let resolveEnded: (completion: void | PromiseLike<void>) => void = () => {};
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const units: readonly SourceUnit[] = projectSource(project).units;
  /** The form objects in use, by run id (wrench.form). */
  const forms = new Map<string, RunWindow>();
  /** Each designer form, by its id. */
  const designs = new Map<string, RunDesign>();
  /** A form as this device runs it: a phone's own values applied. */
  const onThisDevice = <T extends { readonly doc: WindowDoc }>(f: T): T =>
    isMobile() ? { ...f, doc: withMobileOverrides(f.doc) } : f;
  /** A form's tray item that takes the program's launch invite (a kind
   *  with an `invite` row: a Share) and that row's label, or null. */
  function trayInviteTaker(): { readonly name: string; readonly row: string } | null {
    for (const f of project.forms)
      for (const t of f.doc.tray ?? []) {
        const row = trayRowWith(trayKind(t.kind), "invite");
        if (row) return { name: t.name, row: row.label };
      }
    return null;
  }
  // ── Documents (G7, R8): a document app's files are its document kind's
  // (lib/documents.ts, emitted by documentsSource): the kind opens each in a
  // copy of its document form, made with the document, and runs the rest.
  const docSpec = project.project.app.document;
  const docForm = docSpec ? project.forms.find((f) => f.id === docSpec.form) : undefined;
  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

  // Edit and Continue: the code each form and module runs and an apply in flight.
  const live = new Map<string, string>([
    ...project.forms.map((f) => [f.id, f.doc.code] as const),
    ...project.modules.map((m) => [m.id, m.code] as const),
    ...project.userControls.map((u) => [u.id, u.doc.code] as const),
  ]);
  for (const { id, doc } of project.forms.map(onThisDevice))
    designs.set(id, { doc, handlers: handlerTable(doc, live.get(id) ?? doc.code) });
  // Print Setup's page: every form window's page setup (this.print() and
  // Printer.print start from it).
  const page: PageSetup = info.page ?? DEFAULT_PAGE_SETUP;
  let applying: Promise<ApplyResult> | null = null;
  let pendingIdleApply: {
    resolve(this: void, result: ApplyResult): void;
    reject(this: void, error: unknown): void;
  } | null = null;
  let errorSheetOpen = false;
  /** Lines each applied edit's class compiled at (see applyNow). */
  const swapWindows: { unit: string; start: number; end: number }[] = [];
  const unregister = proc.registerTeardown(() => {
    end();
    return ended;
  });
  // The run is an explicit process service while its VM is alive. A form can
  // close during a waiting handler, which may still show another form. The
  // registry releases a windowless process only after this run ends.
  const releaseRun = proc.keepAlive();

  /** Read through a call: an await may have ended the run meanwhile. */
  const over = () => state === "ended";
  const currentState = (): RunState => state;

  function setState(next: RunState) {
    state = next;
    cb.state(next);
  }

  function end(): void {
    if (state === "ended") return;
    if (state === "running") cb.output({ kind: "info", text: "// Ended" });
    pendingIdleApply?.resolve({ status: "not-running" });
    pendingIdleApply = null;
    if (pause) {
      pause = null;
      cb.paused?.(null);
    }
    setState("ended");
    unregister();
    releaseRun();
    // Every window the program shows is kept by its lifetime (a form's by
    // its own, Window.show): they leave as their lifetimes end, without an
    // Unload — the program is over. A form never shown goes with its Form.
    const disposal = session.dispose().catch((error: unknown) => {
      dbg("end failed", errorText(error));
    });
    startupDone();
    vm = null;
    resolveEnded(disposal);
  }

  /** The project's own files' lines, swaps included (debug-lines.ts). */
  const fileLines: ProgramLines = { units, swaps: swapWindows };

  /** A combined-source line as `{ unit, line }` of one form or module. */
  function place(line: number | null): { unit: string; line: number } | null {
    return placeLine(fileLines, line);
  }

  // ── Forms: each form object's toolkit Form ───────────────────────────────
  // A form's Wren makes its toolkit Form on first use and builds its
  // controls in it when it loads (control-source.ts): its Load and Unload
  // are Wren blocks the Form awaits, and show(), showDialog(), hide() and
  // close() are the Form's (the prelude's WrenchForms_). The host hears ONE
  // thing (wrench.form): which run id a Form is. It gives it what only the
  // host has — its drawing thread, its page setup, a document's chrome —
  // and lets it go when it is disposed.

  /** Observe a window adopted by the session; keep the IDE's design metadata. */
  function adoptWindow(owned: SessionForm): void {
    const design = defined(designs.get(docFormId(owned.id)), "adopted window design");
    const f: RunWindow = { ...owned, doc: design.doc, handlers: design.handlers };
    forms.set(f.id, f);
    dbg("adopt", design.doc.form.name, f.id);
    f.host.pageSetup(page);
    setWindowDrawing(f.host, vm?.drawing ?? null);
  }

  function teardownForm(owned: SessionForm): void {
    const f = forms.get(owned.id);
    if (!f || f.host !== owned.host) return;
    dbg("teardown", f.doc.form.name, f.id);
    forms.delete(f.id);
    queueMicrotask(maybeEnd);
  }

  /** Whether form `f`'s window is on its desktop — its Unload running
   *  included (it is closed then and still there, the parent of a "Save
   *  changes?" its Unload asks). */
  function showing(f: RunWindow): boolean {
    return windowSystem(f.host).onDesktop();
  }

  // ── Verbs (G3.4): Apps.tell(app, verb, args) on a made app ────────────
  /** Settles once the startup object is queued (or the run could not
   *  start): verb calls queue behind it. */
  let startupDone: () => void = () => {};
  const startupQueued = new Promise<void>((resolve) => (startupDone = resolve));
  /** Launches that came while the program was loading: it hears them once
   *  its forms exist, so a handler a module subscribed as it loaded can show
   *  one. */
  const early: ProgramIntent[] = [];
  /** The startup object waits for `begin()` (RunInfo.background). */
  let held = info.background === true;
  /** The relaunch of a document app under way: its Open dialog is up. */
  let relaunching = false;
  /** True once the startup step has run: a URL delivered before it is the
   *  one the program was launched with (Program.launchUrl). */
  let startedUp = false;

  /** `Apps.tell(app, verb, args)`: whatever the program registered with
   *  Program.onVerb (the prelude registers a project's Verbs statics there),
   *  asked after the startup object; its answer. A verb it does not answer
   *  is VERB_NOT_IMPLEMENTED. */
  async function callVerb(verb: string, args: unknown): Promise<unknown> {
    // The session applies the same admission to this public call and asks
    // originating inside services, then tracks the delivered callback.
    return session.ask("verb", verb, (args ?? {}) as JsonValue);
  }

  async function admitAsk(kind: "verb" | "export", name: string): Promise<void> {
    if (over()) throw new Error("The app has ended.");
    await startupQueued;
    if (state !== "running") throw new Error("The app has ended.");
    if (kind === "verb" && !answersAsk(program, "verb", name))
      throw Object.assign(new Error(`the app answers no verb ${name}`), {
        code: "VERB_NOT_IMPLEMENTED",
      });
  }

  /** A relaunch with Launch set to "new window": a new copy of the startup
   *  form, shown (Main.run() has no form to copy: its forms show again). A
   *  document app's form shows a document, so its kind opens one. */
  function newWindow(): void {
    if (over()) return;
    const startup = project.project.startup;
    if (docSpec && docForm && startup === docForm.id) {
      // One at a time: the launch's Open dialog, or the last relaunch's, is
      // still up.
      if (!startedUp || relaunching) return;
      relaunching = true;
      const source = documentsRelaunchSource(docSpec.content === "view");
      guard(async () => {
        try {
          if (state !== "running") return;
          const { rc, reports } = await interpret(source, true);
          const runtime = rc === 0 ? undefined : stoppedBy(reports);
          if (runtime) await runtimeError(runtime, ` opening ${docForm.doc.form.name}'s documents`);
        } finally {
          relaunching = false;
        }
      });
      return;
    }
    const design = startup === STARTUP_MAIN ? undefined : designs.get(startup);
    if (!design) {
      raise();
      return;
    }
    const name = design.doc.form.name;
    guard(async () => {
      if (state !== "running") return;
      const { rc, reports, failedBlock } = await interpret(newCopySource(name), true);
      const runtime = rc === 0 ? undefined : stoppedBy(reports);
      if (runtime)
        await runtimeError(
          runtime,
          ` in ${failedBlock === null ? `a new ${name}` : labelOf(failedBlock, runtime)}`,
        );
    });
  }

  /** A relaunch: every window the run has shows again, hidden ones too —
   *  its forms' (a made visual's layer included) and its code's. */
  function raise(): void {
    if (over()) return;
    dbg("raise", { sessionBusy: session.busy, busy });
    if (info.desktop)
      guard(async () => {
        await interpret("WrenchWindows_.raiseLayers_()", true, false);
      });
    for (const win of runWindows()) reshow(win);
  }

  /** Show a window the run already put on the desktop again (restored, in
   *  front); one still opening shows by itself. */
  function reshow(win: Window): void {
    if (win.lifecycle !== "mounted") return;
    // It answers once the window is up; a show that fails (the window was
    // closed meanwhile) is no error of the program's.
    win.show().catch((error: unknown) => {
      dbg("reshow failed", errorText(error));
    });
  }

  /** The windows the program's code showed (`Window.new()…show()`, a form's
   *  `show()`): kept by the run's lifetime or a form's. Not the app's other
   *  windows — in the IDE the app is Wrench, its designer and every other
   *  run included. */
  function codeWindows(): Window[] {
    const lifetimes = [session.signal, ...[...forms.values()].map((f) => f.signal)];
    return [...new Set(lifetimes.flatMap((signal) => windowsKeptBy(signal)))];
  }

  /** Every window the run has on the desktop: its forms' and its code's. */
  function runWindows(): Window[] {
    const formWindows = [...forms.values()].flatMap((f) => (showing(f) ? [f.host] : []));
    return [...new Set([...formWindows, ...codeWindows()])];
  }

  function vmBusy(): boolean {
    return busy > 0 || bindings?.blocksBusy() === true;
  }

  function maybeEnd(): void {
    // A Run-time error sheet is waiting for its answer: the program has not
    // ended under it (a made app's failed Load would vanish with its sheet).
    // Its answer ends the run or looks again.
    if (state !== "running" || vmBusy() || errorSheetOpen) {
      dbg("maybeEnd", { state, busy, blocksBusy: bindings?.blocksBusy() ?? false });
      return;
    }
    // A form keeps the program going while it is loaded: its Load ran and
    // its own close has not finished (`isLoaded()` goes false then). Not
    // `isClosed()`: that also reads true for a form its window system put
    // away, and a hidden form (`hide()`, a made app's hide, the close box
    // closing to the tray) is still loaded — its program must not end
    // under its tray icon. An Unload still running keeps the VM busy, so
    // the run does not end under it either.
    const loaded = [...forms.values()].some((f) => f.host.isLoaded());
    const windows = windowsKeptOpen(session.signal);
    dbg(
      "maybeEnd",
      JSON.stringify({
        loaded,
        windows,
        busy,
        forms: [...forms.values()].map((f) => ({
          id: f.id,
          loaded: f.host.isLoaded(),
          closed: f.host.isClosed(),
          showing: showing(f),
        })),
      }),
    );
    if (!loaded && windows === 0) end();
  }

  // ── The VM's bindings (createVM's onBindings): the handles Wren holds ────
  let bindings: HostBindings | null = null;

  /** The window a dialog raised by the running code sheets onto: the form
   *  whose code asked, else the one whose event runs, else any showing form. */
  function dialogParent(formId?: unknown): Window | null {
    // A closed form whose window is still leaving (its Unload is running)
    // can hold no sheet: the window is unmounted before the sheet mounts.
    const holds = (f: RunWindow) =>
      showing(f) && !f.host.isClosed() && f.host.lifecycle === "mounted";
    const asked = typeof formId === "string" ? forms.get(formId) : undefined;
    if (asked && holds(asked)) return asked.host;
    const current = currentForm();
    if (current && holds(current)) return current.host;
    return [...forms.values()].find(holds)?.host ?? null;
  }
  function titleFor(formId?: unknown): string {
    const f = (typeof formId === "string" ? forms.get(formId) : null) ?? currentForm();
    return (f ? f.host.getTitle() : null) ?? info.title;
  }

  // ── Who calls the generated services (Dialog, Timer, Bus…) ───────────
  // A Dialog comes up as a sheet on the form whose code asked. What a call
  // starts (a timer, a bus subscription) belongs to that form: it ends when
  // the form unloads, and everything ends when the program does.
  // Program.resource: an IDE run reads beside the project's file.
  const folder = info.file ? info.file.slice(0, info.file.lastIndexOf("/")) : "";
  const externalResource =
    info.readResource ??
    (info.mode === "ide" && folder
      ? async (name: string) => {
          const path = `${folder}/${name}`;
          if (!(await browserVfs.stat(path)))
            throw new YoreError(`There is no ${name} beside the project.`, "NOT_FOUND");
          return new Uint8Array(await (await browserVfs.readBlob(path)).arrayBuffer());
        }
      : undefined);
  const readResource = project.resources?.length
    ? async (name: string) => {
        const embedded = projectResource(project, name);
        if (embedded) return embedded;
        if (externalResource) return externalResource(name);
        throw new YoreError(`There is no ${name} in the project.`, "NOT_FOUND");
      }
    : externalResource;
  // What it reads from the user's own library files as it starts. An embedder
  // that reads them itself says so in its source: a made app has the texts it
  // was made with, and Wrench those the user was asked about.
  const imported: string[] = [];
  const readLibrary: LibraryReader =
    info.readLibrary ??
    (async (path) => {
      const text = await readVfsText(path);
      // Only what comes with Yore needs no question: a disc or a neighbor's
      // folder is no more the user's for being read-only.
      const ours =
        path.startsWith("/Apps/") && (await browserVfs.stat(path).catch(() => null))?.shipped;
      if (text !== null && ours !== true) imported.push(text);
      return text;
    });
  // The program Program answers for: the project (a made app's, too).
  const session = new ProgramSession({
    environment: desktopEnvironment(),
    beforeAsk: admitAsk,
    ending: end,
    adopted: adoptWindow,
    released: teardownForm,
    bindingPushed: cb.bindingPushed?.bind(cb),
    bindingFailed: cb.bindingFailed?.bind(cb),
    blockAdopted: (id, owned, objectId, event) => {
      const f = owned ? forms.get(owned.id) : null;
      const object =
        objectId === "Window"
          ? "Window"
          : (f?.doc.controls.find((c) => c.id === objectId)?.name ?? objectId ?? "");
      if (event) {
        blockEvents.set(id, { object, event });
        wiringTrace("adopt", id, event, object, f?.doc.form.name);
      }
      dbg("block adopted", id, f?.doc.form.name ?? "program");
    },
    ...(info.shipped ? { shipped: true } : {}),
    program: {
      title: info.title,
      path: info.path,
      app: info.app,
      ...(info.source
        ? {
            source: () => ({
              text: "",
              ...info.source,
              imported: [...(info.source?.imported ?? []), ...imported],
            }),
          }
        : {}),
      ...(info.packaged ? { packaged: true } : {}),
      ...(readResource ? { resource: readResource } : {}),
      // A terminal app's process streams are its Terminal (system/terminal).
      ...(info.terminal ? { terminal: programTerminal(info.terminal) } : {}),
    },
  });
  const program = session.program;
  onKeptWindowClosed(session.signal, () => {
    if (!over()) maybeEnd();
  });
  function currentForm(): RunWindow | null {
    const owned = session.currentForm();
    currentDbg("current", owned?.id ?? null, bindings?.callingBlock() ?? null);
    return owned ? (forms.get(owned.id) ?? null) : null;
  }
  /** What each event block subscribed to (the object's name on its form,
   *  and the event): what a sample it cannot be given is reported as. */
  const blockEvents = new Map<number, { object: string; event: string }>();
  const wiringDbg = storage.get("yore.wrench.wiringDebug") === "1";
  const wiringTrace = (...args: unknown[]) => {
    if (wiringDbg) console.debug("[wrench-wiring]", ...args);
  };

  /** What a failing block is called: its form and the method its error's
   *  frame runs ("Form1.button1_Click"), else its form's, else the program's. */
  function labelOf(id: number, report?: ErrorReport): string {
    const owner = session.blockOwner(id);
    const form = owner ? forms.get(owner) : null;
    const method = report?.frame?.replace(/\(.*$/, "");
    if (form) return method ? `${form.doc.form.name}.${method}` : `${form.doc.form.name}'s code`;
    return method ?? "the program's code";
  }
  // ── Interprets ──────────────────────────────────────────────────────────
  async function interpret(
    source: string | PreparedProgram,
    dispatch: boolean,
    debug = debugging,
    settles = true,
    /** The caller shows the posts' failures itself (the Immediate pane). */
    ownPosts = false,
  ): Promise<{
    rc: number;
    reports: ErrorReport[];
    failedBlock: number | null;
  }> {
    const running = vm;
    if (!running) return { rc: -1, reports: [], failedBlock: null };
    busy++;
    try {
      // The runtime's own lines (boot, dispatch, Immediate) are library
      // glue: the project's text stays the source user lines belong to.
      // Debugged glue stops only in the program's lines it calls.
      // Step Into from design: every debugged interpret starts as a step
      // until one stops, so the first user line that runs is where it
      // stops, even when the startup object runs none (a form with no load).
      if (debug && stepPending) dtrace("interpret armed as Step Into");
      const options = () => {
        const step = debug && stepPending ? { stepInto: true } : {};
        return dispatch
          ? { library: true, ...(debug ? { debug: true, ...step } : {}) }
          : { debug, ...step };
      };
      let result;
      dbg("interpret queued", typeof source === "string" ? source.slice(0, 60) : "program");
      if (typeof source === "string") result = await session.execute(source, options());
      else {
        const started = await session.start(source, options);
        if (started.followup?.rc === 0) postFailures(started.followup.reports);
        result = started.primary;
      }
      const { rc, reports } = result;
      // An interpret that went on can still report runtime errors: posts (a
      // property setter, a fluent method) the page failed to apply, each an
      // Output line at the line that made it; the program goes on.
      if (rc === 0 && !ownPosts) postFailures(reports);
      return result;
    } catch (error) {
      // End disposes the VM, which rejects the interpret it interrupted
      // (a runaway loop, a handler parked in a Dialog). That is the run ending,
      // not an error.
      if (over()) return { rc: -1, reports: [], failedBlock: null };
      throw error;
    } finally {
      busy--;
      if (state === "running" && busy === 0 && !bindings?.blocksBusy()) {
        if (settles) cb.settled?.();
        maybeEnd();
        void applyWhenIdle();
      }
    }
  }

  function unitName(unit: string): string {
    return units.find((u) => u.id === unit)?.name ?? "";
  }

  function report(r: ErrorReport, where: string): { unit: string; line: number } | null {
    if (r.module) {
      // In a library: its name, its module and that module's own line. (Not
      // clickable: the library is another file.)
      const lib = resolved?.libraries.get(r.module);
      const at = lib && r.line !== null ? locateLibraryLine(lib, r.line) : null;
      const label = r.kind === "compile" ? "Compile error" : "Runtime error";
      const loc = at
        ? ` (${defined(lib, "lib must exist").title} › ${at.module}, line ${String(at.line)})`
        : ` (${lib?.title ?? r.module})`;
      cb.output({ kind: "error", text: `${label}${where}${loc}: ${r.message}` });
      return null;
    }
    const at = place(r.line);
    const label = r.kind === "compile" ? "Compile error" : "Runtime error";
    const loc = at ? ` (${unitName(at.unit)}, line ${String(at.line)})` : "";
    cb.output({
      kind: "error",
      text: `${label}${where}${loc}: ${r.message}`,
      ...(at ? { unit: at.unit, line: at.line } : {}),
    });
    return at;
  }

  /** The runtime error sheet: End / Continue / Show Code. A handler the
   *  watchdog ended is not a script bug: say so and keep the form running. */
  /** Runtime errors of code that went on: posts the page could not apply
   *  (VMHost.post). Each is an Output line at the line that made it, never
   *  the error sheet (the program did not stop); the same failure again (a
   *  loop's) is counted, not printed, and its count shown at 10, 100, 1000….
   *  A made app has no Output: the first of each is its error sheet, so a
   *  failure is never silent there (a Canvas whose Paint handler a thread
   *  that draws nothing refused). */
  const postFailureSeen = postFailureCounter();
  /** Failed blocks whose error has been shown (each its own sheet). */
  let blockFailures = 0;
  function postFailures(reports: readonly ErrorReport[]): void {
    for (const r of fiberEnding(reports, false).posts) {
      const seen = postFailureSeen(r);
      if (seen === "print" && !runShowsOutput(info.mode)) showRuntimeError(r, "");
      else if (seen === "print") report(r, "");
      else if (typeof seen === "number") {
        const at = r.module ? null : place(r.line);
        const where = at
          ? `${unitName(at.unit)}, line ${String(at.line)}`
          : (r.module ?? "the program");
        cb.output({
          kind: "error",
          text: `(the same error at ${where}, ${String(seen)} times: ${r.message})`,
          ...(at ? { unit: at.unit, line: at.line } : {}),
        });
      }
    }
  }
  /** The report that ended a fiber (the sheet's); the other runtime
   *  reports on the way (failed posts, an earlier error that did not stop
   *  it) are Output lines (run-bridge.ts fiberEnding). */
  function stoppedBy(reports: readonly ErrorReport[]): ErrorReport | undefined {
    const { posts, ending } = fiberEnding(reports);
    postFailures(posts);
    return ending;
  }

  /** The sheet for an error nothing awaits: one that cannot open is said
   *  where a developer looks, never lost as an unhandled rejection. */
  function showRuntimeError(r: ErrorReport, where: string): void {
    runtimeError(r, where).catch((error: unknown) => {
      console.error("[wren-run] the Run-time error sheet could not open:", error);
      cb.output({
        kind: "error",
        text: `The Run-time error sheet could not open: ${String(error)}`,
      });
    });
  }

  async function runtimeError(r: ErrorReport, where: string): Promise<void> {
    if (r.message === WATCHDOG_MESSAGE) {
      cb.output({ kind: "info", text: `// Ended (not responding)${where}` });
      return;
    }
    const at = report(r, where);
    if (at) cb.diagnostics([{ ...at, message: r.message }]);
    if (state === "ended" || errorSheetOpen) return;
    // The debugger already stopped on this error and asked (End / Debug /
    // Continue); it has unwound since.
    if (errorAsked) {
      errorAsked = false;
      return;
    }
    // The callback may have unwound inside another form's waiting dialog.
    // Its captured owner, not that outer caller, owns the error sheet.
    const ownerId = r.context ? session.blockOwner(r.context) : undefined;
    const owner = ownerId ? forms.get(ownerId) : undefined;
    if (
      r.context &&
      (!session.hasBlock(r.context) || (ownerId && (!owner || owner.signal.aborted)))
    )
      return;
    const loc = at ? ` at line ${String(at.line)} of ${unitName(at.unit)}` : "";
    errorSheetOpen = true;
    const choice = await messageDialog(
      `${r.message}\n\nIn ${where.replace(/^ in /, "") || "the program"}${loc}.`,
      {
        title: `${titleFor(ownerId)} — Run-time error`,
        buttons: ["End", "Continue", ...(debugging ? ["Show Code"] : [])],
        parent: dialogParent(ownerId),
        signal: session.signal,
      },
    ).finally(() => {
      errorSheetOpen = false;
    });
    if (choice === "End") end();
    else {
      if (choice === "Show Code") {
        // The program keeps running: fix the line and the next event runs the
        // fix (Edit and Continue).
        if (at) cb.showCode(at.unit, at.line);
      }
      // Continue: a program with nothing left open has ended.
      maybeEnd();
    }
  }

  /** Run one host-initiated interpret; the VM serializes interprets itself. */
  function guard(step: () => Promise<void>): void {
    void step().catch((error: unknown) => {
      if (over()) return;
      cb.output({ kind: "error", text: `The run stopped: ${String(error)}`, stopped: true });
      end();
    });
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
    const plan = buildEvalSource(line, ++replSerial);
    guard(async () => {
      if (state !== "running") return;
      const stdoutBefore = stdoutCount;
      const { rc, reports } = await interpret(plan.source, true, false, true, true);
      // The line's failed posts print here, as its other errors do; a line
      // that stopped prints what stopped it last.
      const { posts, ending } = fiberEnding(reports, rc !== 0);
      for (const r of posts) cb.print({ kind: "error", text: `Runtime error: ${r.message}` });
      if (rc === 0) {
        if (plan.resultVar !== null && stdoutCount === stdoutBefore && !over()) {
          await interpret(buildPrintResultSource(plan.resultVar), true, false, true, true);
        }
        return;
      }
      const ended = reports.find((r) => r.kind === "compile") ?? ending;
      cb.print({
        kind: "error",
        text: ended
          ? `${ended.kind === "compile" ? "Compile" : "Runtime"} error: ${ended.message}`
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

  function watch(expressions: readonly string[], frame = 0): Promise<readonly WatchValue[]> {
    const stopped = pause ? vm?.debugger : undefined;
    if (stopped) {
      return (async () => {
        const values: WatchValue[] = [];
        for (const expr of expressions) {
          const r = await stopped.evaluate(expr, { frame }).catch(() => null);
          values.push(
            !r
              ? { value: "", type: null }
              : r.ok
                ? { value: r.value.value, type: r.value.type }
                : { value: `<${programErrorText(r.message)}>`, type: null },
          );
        }
        return values;
      })();
    }
    if (state !== "running" || !expressions.length)
      return Promise.resolve(expressions.map(() => ({ value: "", type: null })));
    return (async () => {
      const values: WatchValue[] = [];
      for (const expr of expressions) {
        if (currentState() !== "running" || !vm) break;
        // Counted as running code, so the run cannot end under it.
        busy++;
        try {
          // Through the session's queue: a watch reads the state left by
          // every interpret asked for before it (a raise, an Immediate line).
          dbg("watch", expr, { sessionBusy: session.busy, busy });
          const r = await session.evaluateValue(expr).catch(() => null);
          dbg("watch answered", expr, r);
          // A failure reads as break mode's does: its message.
          values.push(
            r?.ok
              ? { value: r.value, type: r.type }
              : { value: r ? `<${programErrorText(r.message)}>` : "<error>", type: null },
          );
        } finally {
          busy--;
        }
      }
      // An edit applied while the watches ran waits for the VM to go
      // quiet, which it now is.
      if (currentState() === "running" && !vmBusy()) {
        maybeEnd();
        void applyWhenIdle();
      }
      return values;
    })();
  }

  // ── Edit and Continue ────────────────────────────────────────────────────
  // Every swapped class compiles in its own range of lines past the
  // project's text (and past every earlier swap), so a line in it can never
  // be mistaken for a line of another form: `place` maps it back.
  let nextSwapLine = projectSource(project).source.split("\n").length + 1;

  function applyCode(): Promise<ApplyResult> {
    if (!info.editAndContinue)
      return Promise.reject(
        new Error("Edit and Continue is not available: this run was not started by the IDE"),
      );
    if (state === "ended") return Promise.resolve({ status: "not-running" });
    if (pause) {
      applyDbg("request", "stopped");
      // A parked apply may already be waiting for idle. A breakpoint is an
      // earlier safe swap point, so perform this edit on the stopped VM and
      // settle the earlier request with the same result.
      const pending = pendingIdleApply;
      pendingIdleApply = null;
      const now = applyNow().finally(() => {
        if (applying === now) applying = null;
      });
      if (pending) void now.then(pending.resolve, pending.reject);
      applying = now;
      return now;
    }
    if (applying) return applying;
    if (!vmBusy()) {
      applyDbg("request", "idle");
      const now = applyNow().finally(() => {
        if (applying === now) applying = null;
      });
      applying = now;
      return now;
    }
    if (bindings?.parked()) {
      applyDbg("request", "parked");
      cb.output({ kind: "info", text: "// Changes apply when the program next goes quiet" });
      return queueIdleApply();
    }
    applyDbg("request", "computing");
    cb.output({ kind: "info", text: "// Changes apply when the running code returns" });
    // Read the editor when the running interpret returns. Later typing pauses
    // share this request, and the last text the user left is the text swapped.
    return queueIdleApply();
  }

  function queueIdleApply(): Promise<ApplyResult> {
    const atIdle = new Promise<ApplyResult>((resolve, reject) => {
      pendingIdleApply = { resolve, reject };
    });
    const tracked = atIdle.finally(() => {
      if (applying === tracked) applying = null;
    });
    applying = tracked;
    return tracked;
  }

  /** A parked call can finish with a newly queued block already entered, so
   * apply after the VM is quiet instead of arming a pause in that block. */
  async function applyWhenIdle(): Promise<void> {
    const pending = pendingIdleApply;
    if (!pending || vmBusy()) return;
    pendingIdleApply = null;
    applyDbg("fallback-idle");
    try {
      const result = await applyNow();
      pending.resolve(result);
    } catch (error) {
      pending.reject(error);
    }
  }

  /** Swap every edited form's class in turn (each on its own). A module
   *  edit needs a restart: a module may declare any number of classes and
   *  top-level variables. */
  async function applyNow(): Promise<ApplyResult> {
    const running = vm;
    if (state !== "running" || !running) return { status: "not-running" };
    // applyCode() refused a run without one before anything queued.
    const { planSwap, restartReason } = defined(info.editAndContinue, "Edit and Continue");
    for (const m of project.modules)
      if (cb.code(m.id) !== live.get(m.id))
        return { status: "restart-required", reason: `changes the module ${m.name}` };
    let applied = false;
    // One swap per designer form: its copies are objects of the same class.
    for (const [id, design] of designs) {
      const f = { id, doc: design.doc, handlers: design.handlers, form: design.doc.form };
      const code = cb.code(f.id);
      const plan = planSwap(live.get(f.id) ?? "", code, f.form.name);
      if (plan.kind === "unchanged") continue;
      if (plan.kind === "restart") return { status: "restart-required", reason: plan.reason };
      const start = nextSwapLine;
      const lineCount = code.split("\n").length;
      busy++;
      let result;
      try {
        // The class compiles against its base, as the project's text did.
        const source = runnableFormCode(plan.source, f.form.name) ?? plan.source;
        result = await running.hotSwap("\n".repeat(start - 1) + source, f.form.name);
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
      design.handlers = next;
      for (const g of forms.values()) if (docFormId(g.id) === f.id) g.handlers = next;
      // A new, removed or re-aritied handler: the form's base class's raise_
      // table must list them.
      if (changed) {
        // The base class compiles with the project's text (projectSource),
        // so it is swapped as a user class is: on fresh lines past the text.
        const baseStart = nextSwapLine;
        const base = formBaseSource({
          id: f.id,
          name: f.form.name,
          handlers: [...next].map(([method, arity]) => ({ method, arity })),
          // The getters, the tray, the bound rows and the Repeaters (F16)
          // stay on the swapped base.
          ...bootFormParts(f.doc),
        });
        nextSwapLine = baseStart + base.split("\n").length + 1;
        const raise = await running.hotSwap(
          "\n".repeat(baseStart - 1) + base,
          formBaseName(f.form.name),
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
    const result: ApplyResult = applied ? { status: "applied" } : { status: "unchanged" };
    applyDbg("applied", result.status);
    return result;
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
  /** An error stopped the program since it was last idle (passesThrough). */
  let errorStopped = false;

  /** A file's line as lines of the running program: the project's text and
   *  every class Edit and Continue has swapped in for it. Calls made since a
   *  swap run the newest; a call already running when it happened (a stopped
   *  one, most of all) runs an older one to its end. */
  function combinedLines(unit: string, line: number): number[] {
    return unitLines(fileLines, unit, line);
  }

  function pushBreakpoints(): void {
    vm?.debugger?.setBreakpoints(breakpointLines(fileLines, breakpointsByUnit, cursorStop ?? []));
  }

  /** The program's lines, imported libraries included (set at start). */
  const programLines = (): ProgramLines =>
    resolved ? { ...fileLines, libraries: resolved.libraries } : fileLines;

  function toRunPause(p: WrenDebugPause): RunPause {
    return runPauseOf(programLines(), p);
  }

  /** "Contacts › Contacts, line 12" when the innermost frame anyone wrote
   *  is in a library, else null. */
  function libraryFrame(frames: readonly WrenDebugFrame[]): string | null {
    return libraryFrameOf(programLines(), frames);
  }

  /** "addContact(_) in Form1", for the error sheet. */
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
    // A step that landed in a form's generated base class — lines of the
    // project's text no unit owns — steps on, as the engine does through
    // the bootstrap's lines, until it reaches the program's own.
    if (stepsOn(programLines(), raw, next)) {
      vm?.debugger?.resume("stepInto");
      return;
    }
    // An error passing through a form's base class after it already stopped
    // the program (a show whose Load failed: the Load's own error stopped
    // at its line) does not stop again. One that starts in the glue (a
    // dialog's hide(), a UserControl's undeclared raise) stops as any does.
    if (errorStopped && passesThrough(programLines(), raw, next)) {
      vm?.debugger?.resume("continue");
      return;
    }
    if (next.reason === "error") errorStopped = true;
    // An import of a library that does not compile: its compile error, not
    // this stop, says why (errorReports), so let the import fail.
    if (next.reason === "error" && !pause && uncompiledLibrary(next.message ?? "")) {
      vm?.debugger?.resume("continue");
      return;
    }
    // A runtime error: VB6's sheet, while the program waits at the line.
    // Debug is break mode there; Continue lets the error end the handler;
    // End ends the program. (A stop that moved while already in break mode —
    // Set Next Statement — is not a new error.)
    if (next.reason === "error" && !pause) {
      if (errorSheetOpen) {
        vm?.debugger?.resume("continue");
        return;
      }
      const ownerId = raw.context ? session.blockOwner(raw.context) : undefined;
      const owner = ownerId ? forms.get(ownerId) : undefined;
      if (
        raw.context &&
        (!session.hasBlock(raw.context) || (ownerId && (!owner || owner.signal.aborted)))
      ) {
        vm?.debugger?.resume("continue");
        return;
      }
      const loc = next.unit ? ` at line ${String(next.line)} of ${unitName(next.unit)}` : "";
      // Raised inside a library: say where there, then the call that got it.
      const lib = libraryFrame(raw.frames);
      const where = lib
        ? `In ${lib}, called from ${whereStopped(next)}${loc}.`
        : `In ${whereStopped(next)}${loc}.`;
      errorSheetOpen = true;
      const choice = await askRuntimeError({
        title: titleFor(ownerId),
        message: next.message ?? "Error",
        where,
        parent: dialogParent(ownerId),
        signal: session.signal,
      }).finally(() => {
        errorSheetOpen = false;
      });
      if (over()) return;
      errorAsked = true;
      if (choice === "end") {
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
      if (state !== "running" || !vm?.debugger || !vmBusy()) return false;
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
      const newest = itemAt(lines, lines.length - 1);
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

  /** The program as prepared to run, once it is. */
  let toStart: PreparedProgram | null = null;
  /** The libraries the project imports (F12), once they are read. */
  let resolved: ResolvedLibraries | null = null;

  async function start(): Promise<void> {
    setState("starting");
    cb.diagnostics([]);
    cb.output({ kind: "info", text: `// Run ${info.title}` });
    const preparation = await prepareProgram(project, {
      file: info.file,
      readLibrary,
      presentation: {
        mobile: isMobile(),
        rowsDebug: storage.get("yore.wrench.rowsDebug") === "1",
        run: `wrench-run:${String(serial)}`,
        placeKey: info.placeKey,
        desktop: info.desktop?.kind,
      },
    });
    if (over()) return;
    if (!preparation.ok) {
      const problem = preparation.problem;
      if (problem.kind === "project") refuse(problem.message, problem.unit, problem.line);
      else {
        const bad = defined(problem.problems[0], "library problem");
        if (bad.from === null) refuse(`Compile error: ${bad.message}`, bad.unit, bad.line);
        else refuse(`Compile error in the library ${problem.title ?? bad.from}: ${bad.message}`);
      }
      return;
    }
    const prepared = preparation.program;
    toStart = prepared;
    resolved = prepared.resolved;
    try {
      const created = await session.open(prepared, {
        thread: "worker",
        // The VM's thread died under the program (#2894: a drawing host
        // refused its canvas). An idle program hears of it from nothing
        // else, and would otherwise stay "running" with no window.
        onDeath: (error) => {
          if (over()) return;
          cb.output({
            kind: "error",
            text: `The program stopped: ${error.message}`,
            stopped: true,
          });
          end();
        },
        // The project's run-time type checks: an IDE run only, never a made app.
        ...(debugging && project.project.checkTypes ? { checkAnnotations: true } : {}),
        ...(info.file ? { mainPath: info.file } : {}),
        hosts: {
          bindings: [],
          onBindings: (made) => {
            bindings = made;
          },
          onEventError: (id, error) => {
            const owner = session.blockOwner(id);
            const form = owner ? forms.get(owner) : null;
            reportEventSampleError(
              (entry) => {
                cb.output(entry);
              },
              id,
              blockEvents.get(id),
              form?.doc.form.name,
              error,
            );
          },
          onBlockSettled: ({ kind, id, failed, idle, reports }) => {
            // A failed block's own error is the last; the earlier ones are
            // posts it made (fiberEnding). A block that did not fail made
            // only posts.
            const runtime = failed !== null ? stoppedBy(reports) : undefined;
            wiringTrace(
              "settled",
              kind,
              id,
              failed,
              idle,
              failed === null ? null : labelOf(failed, runtime),
            );
            if (failed !== null && runtime) {
              blockFailures++;
              showRuntimeError(runtime, ` in ${labelOf(runtime.context ?? failed, runtime)}`);
            } else if (failed === null) postFailures(reports);
            if (kind === "release") {
              blockEvents.delete(id);
              wiringTrace("release", id);
            }
            if (kind === "fire" && idle && busy === 0 && !over()) cb.settled?.();
            if (idle && busy === 0) {
              errorStopped = false;
              // An ask still open once the program is idle: its handler
              // finished without answering (one that failed was rejected
              // with its own error above, and one may call req.fail).
              abandonAsks(program, () => new Error("The app did not answer."));
              maybeEnd();
              void applyWhenIdle();
            }
          },
        },
        write: (text) => {
          if (text.length > 0) stdoutCount += text.length;
          const line = outputLine(text);
          if (line !== null && state !== "ended") cb.print({ kind: "stdout", text: line });
        },
        ...(debugging
          ? {
              debug: {
                stopOnErrors: true,
                onPause: (p) => void onPause(p),
                blocks: { stepInto: () => stepPending },
                ...(debugTraceOn()
                  ? {
                      trace: (line: string) => {
                        dtrace("engine:", line);
                      },
                    }
                  : {}),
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
      if (over()) return;
      vm = created;
      pushBreakpoints();
    } catch (error) {
      if (over()) return;
      cb.output({ kind: "error", text: `Could not start the Wren VM: ${String(error)}` });
      end();
      return;
    }

    // Every module and form, exactly as written, as one text — each form's
    // class on its base class (runnableFormCode; same lines).
    busy++;
    let bootstrap;
    try {
      bootstrap = await session.bootstrap(prepared, {
        pulsing: !!cb.bindingPushed,
        placeKey: info.placeKey,
        options: (library) =>
          library ? { library: true, ...(debugging ? { debug: true } : {}) } : { debug: debugging },
        executed: (_stage, result) => {
          if (result.rc === 0) postFailures(result.reports);
        },
      });
    } finally {
      busy--;
    }
    const compiled = bootstrap.result;
    if (over()) return;
    if (bootstrap.stage === "compile" && compiled.rc !== 0) {
      // Wren reports a cascade after the first syntax error; VB6 shows the
      // first, and so does Wrench (the live check marks the rest as you fix).
      // A library that does not compile fails its import at run time (rc 2),
      // and its compile error is the one that says why.
      const first =
        compiled.reports.find((r) => r.kind === "compile") ??
        compiled.reports.find((r) => r.kind === "runtime");
      const at = first ? report(first, "") : null;
      if (at && first) cb.diagnostics([{ ...at, message: first.message }]);
      end();
      if (at && compiled.rc === 1) cb.showCode(at.unit, at.line);
      return;
    }

    if (bootstrap.stage === "answers" && bootstrap.result.rc !== 0) {
      cb.output({
        kind: "error",
        text: "The run could not reach its Verbs class.",
      });
      end();
      return;
    }
    const booted = bootstrap.result;
    if (booted.rc !== 0) {
      const runtime = stoppedBy(booted.reports);
      if (runtime) {
        const at = report(runtime, " while creating the forms");
        if (at) cb.diagnostics([{ ...at, message: runtime.message }]);
      } else {
        // The boot source is generated; a compile error in it is Wrench's
        // bug, and must never leave a run that looks alive but hears nothing.
        const first = itemAt(booted.reports, 0);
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
    // the first line of the user's own code it runs stops — the form's Load, or
    // Main.run(). A pause() cannot do it: requested between interprets, the
    // next one discards it, and nothing reads it before the first line.
    stepPending = debugging && info.breakAtFirstLine === true;
    for (const intent of early.splice(0)) deliverIntent(program, intent);
    if (held) runInBackground();
    else startUp(prepared);
  }

  /** The program is loaded for a file action alone, and its handler has it
   *  now. The run ends when nothing is left to do; an action nothing answers
   *  is said, never dropped. */
  function runInBackground(): void {
    const [unheard] = waitingIntents(program, "action");
    if (unheard) {
      cb.output({
        kind: "error",
        text: `Nothing answers the file action "${unheard.action}": subscribe with Program.onFileAction in a module, outside its classes.`,
        stopped: true,
      });
      end();
      return;
    }
    maybeEnd();
  }

  /** The startup object of a run held back, once its app is launched. */
  function begin(): boolean {
    if (!held || over()) return false;
    held = false;
    // Still loading: the start goes on to it.
    if (state === "running" && toStart) startUp(toStart);
    return true;
  }

  function startUp(prepared: PreparedProgram): void {
    const startup = project.project.startup;
    // The startup object runs as the first step: the startup form's show()
    // (the form's Load, then its window), or Main.run(). A program that has no
    // form loaded once it returns has ended.
    // Count the whole step, including document/file awaits, so a verb cannot
    // overtake it and an intermediate empty desktop cannot end the run.
    busy++;
    guard(async () => {
      try {
        if (state !== "running") return;
        // A block that failed during the step (the form's Load handler) has
        // shown its own error; the step then fails with the show's "Load
        // failed", the same failure again: an Output line, not a second sheet.
        const failuresBefore = blockFailures;
        const stepError = async (runtime: ErrorReport, where: string): Promise<void> => {
          if (blockFailures > failuresBefore) report(runtime, where);
          else await runtimeError(runtime, where);
        };
        // A document app starts on its files (its document form is the
        // startup object): the ones it was launched with, else its drafts.
        if (docForm && startup === docForm.id) {
          const started = await interpret(prepared, true);
          if (started.rc !== 0) {
            const runtime = stoppedBy(started.reports);
            if (runtime) await stepError(runtime, ` opening ${docForm.doc.form.name}'s documents`);
          }
          return;
        }
        dtrace("startup interpret begins", startup, "stepInto", stepPending);
        const { rc, reports, failedBlock } = await interpret(prepared, true);
        dtrace("startup interpret returned rc", rc);
        if (rc === 0) return;
        const runtime = stoppedBy(reports);
        if (runtime)
          await stepError(
            runtime,
            failedBlock !== null
              ? ` in ${labelOf(failedBlock, runtime)}`
              : startup === STARTUP_MAIN
                ? " in Main.run()"
                : ` in ${designs.get(startup)?.doc.form.name ?? ""}'s Load`,
          );
      } finally {
        busy--;
        startedUp = true;
        startupDone();
        if (currentState() === "running" && !vmBusy()) {
          cb.settled?.();
          maybeEnd();
          void applyWhenIdle();
        }
      }
    });
  }
  start().catch((error: unknown) => {
    if (over()) return;
    cb.output({ kind: "error", text: `The run could not start: ${String(error)}` });
    end();
  });

  return {
    state: () => state,
    windows: runWindows,
    end,
    evaluate,
    watch,
    ended,
    applyCode,
    appliedCode: () => live,
    debug,
    deliver: (intent) => {
      if (over()) return;
      // The URL the program was launched with (before its startup step), of
      // any kind: Program.launchUrl, kept once — even when a shared
      // document's invite opens a peer window (its document kind claims it)
      // instead of reaching the program's onUrl. A form's tray Share joins
      // it when it is an invite (F16 § 7.5).
      if (intent.kind === "url" && !startedUp) noteLaunchUrl(program, intent.url);
      // An invite that arrives once the form has loaded is reported: the
      // tray Share was made at its Load.
      if (intent.kind === "url" && intent.rest.startsWith("join?")) {
        const taker = startedUp && !docSpec?.share ? trayInviteTaker() : null;
        if (taker)
          cb.output({
            kind: "error",
            text: `An invite arrived after the form loaded: ${taker.name} hosts; put the invite in its ${taker.row} row and run again to join.`,
          });
      }
      if (state === "starting") early.push(intent);
      else deliverIntent(program, intent);
    },
    begin,
    raise,
    newWindow,
    callVerb,
  };
}
