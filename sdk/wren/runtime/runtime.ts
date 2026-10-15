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
//           (the host builds its controls; the form's Load runs in place) and mounts
//           a window sized by contentWidth/contentHeight = the form's client
//           size, where StartUpPosition puts it; hide() drops the window and
//           keeps the controls; close() runs the form's Unload, then unloads. When
//           no form is left loaded after a step, the program has ended.
//   events  every control and form event goes through `fire`, with the
//           value its widget or window reports (a KeySample, a MouseSample,
//           a PressSample…), on the form it belongs to. No handler → nothing touches the VM. Otherwise
//           the one-line dispatch joins a promise chain, so a handler parked
//           in a Dialog is never re-entered and later events wait their
//           turn. MouseMove, Paint and Resize COALESCE: while one is queued,
//           a newer one only updates it (and a Timer's tick waits once). Setting a property from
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
//   debug   Every event, the form's Load/Unload, the boot and the startup object run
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
//   menus   A form's Menu Editor items are toolkit Menus (run-menus.ts),
//           built each time it loads. A form with items gets a titlebar menu
//           (the chevron the designer drew), read from them each time it
//           opens. A pick, or an item's shortcut while its form is focused,
//           clicks the Menu: a designed item's named handler runs on its
//           form as an event (its MenuClickEvent, e.source the item), and
//           blocks code gave onClick run through the
//           bindings, after it. `menu.popup()` is the toolkit's.
//   end     End / Restart / the designer closing / Program.end(): dispose the
//           VM immediately (never waiting on a handler that may never
//           return), close every window. Closing a form's window itself runs
//           its Unload first when the VM is idle.
//
// Per-form state (handlers, controls, window) lives in one RunForm
// each, so a hot swap of one form class can replace just that form's
// handler table (`RunForm.handlers`).
//
// Every timer the run uses (Time.sleep, Timers.every/after) goes through
// getProc(info.app), and the run registers a teardown there, so
// killApp/maybeQuit sweep it even if End never runs. The generated services
// get the run as their caller (createVM `hosts.caller`): a Dialog sheets onto
// the form whose code asked, and Printer.print prints from it on the project's
// Print Setup; a timer belongs to the form that made it, stops when it
// unloads, and ticks through the dispatch queue (or a dialog's loop) like an
// event; Program answers for the project.

import type { JsonValue } from "../../std/json-value.ts";
import { setWindowDrawing } from "../../gui/internal/window-drawing.ts";
import {
  mountDesktopLayer,
  type DesktopLayer,
  type DesktopLayerKind,
} from "../../system/wallpaper/internal/desktop-layer.ts";
import type { KeyStrokeSample, Widget, Window } from "../../gui/toolkit.ts";
import { createHeldKeys, type HeldKeys } from "./held-keys.ts";
import { onWindowBlur } from "../../platform/input.ts";
import { Box, Text } from "../../gui/toolkit.ts";
import { appWindows, getProc } from "../../system/apps.ts";
import { presentToolkitWindow } from "../../system/windows/toolkit-app.ts";
import { onKeptWindowClosed, windowsKeptOpen } from "../../gui/internal/window-presenter.ts";
import { loadGeom, saveGeom } from "../../system/windows/internal/window-geom-store.ts";
import {
  closeDocumentWindow,
  createDraft,
  installAuxiliaryTitleMenu,
  isDraftPath,
  showDocumentHistory,
  markDocumentEdited,
  noteDocumentParticipants,
  restoreDrafts,
  type DocumentCfg,
} from "../../system/documents.ts";
import {
  isWindowDocumentEdited,
  setWindowHistory,
  setWindowRevert,
  type WindowHistory,
} from "../../system/windows/internal/window-policy-state.ts";
import type { HistoryTimeline } from "../../gui/internal/history-timeline.ts";
import { standardShortcut } from "../../gui/shortcuts.ts";
import { historyKeydown } from "../../lib/history.ts";
import { followById } from "../../system/files/follow.ts";
import * as browserVfs from "../../system/files.ts";
import { YoreError } from "../../std/errors.ts";
import { attachDocument } from "../../gui/internal/document.ts";
import {
  buildDocumentExport,
  documentCfgFor,
  openDocumentFile,
  openSharedDocument,
  type DocumentShareHooks,
  type OpenDocument,
} from "./document-runtime.ts";
import { host as hostSession, join as joinSession } from "../../net/yorelink.ts";
import { makeShareInfo } from "../../net/yorelink/share.ts";
import { buildFormMenus, menuMethod, type FormMenus } from "./run-menus.ts";
import { menuForShortcut, Menu } from "../../gui/internal/menu-tree.ts";
import { wrapMenu } from "../generated/gui/toolkit/host.ts";
import { storage } from "../../system/prefs/app-state.ts";
import { formFrameFlags } from "./form-chrome.ts";
import { outputLine } from "./terminal-io.ts";
import { destroyWindowGroup, hideWindowGroup, showWindowGroup } from "../../system/windows.ts";
import { customDialog } from "../../system/dialog.ts";
import { buildInterpretSource } from "../repl.ts";
import type {
  WrenDebugAction,
  WrenDebugFrame,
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
import { controlShape, type PropValue } from "./controls/registry.ts";
import {
  libraryControlsOf,
  projectControls,
  runControls,
  type LibraryControls,
} from "./controls/project-controls.ts";
import {
  PLACED_MEMBERS,
  placedMember,
  codeValues,
  placedSurface,
  slotControl,
  tagValue,
  userControlEventClass,
  type UserControlUnit,
} from "./controls/user-control.ts";
import { ROUTED_EVENTS, designTypeOf } from "./controls/widget-control.ts";
import { wrapWidget } from "../generated/gui/toolkit/host.ts";
import { wrapForm } from "../generated/gui/form/host.ts";
import type { HostBindings } from "../bindings/dispatch.ts";
import { pointLabels } from "./label-targets.ts";
import { FORM_OBJECT, findClass, outline } from "./code-model.ts";
import { copyDoc, copyFormId, copyObjectId, docFormId, isDefaultCopy } from "./form-copies.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { rowDoc, rowSuffix, templateExtent, withoutTemplates } from "./repeater-model.ts";
import {
  FORM_EVENTS,
  bootSource,
  formBaseName,
  formBaseSource,
  newCopySource,
  runnableFormCode,
  runnableUserControlCode,
  exportCallSource,
  verbCallSource,
  verbMethods,
  verbsSource,
  formObjects,
  bootFormParts,
  eventSource,
  eventTuple,
  type EventData,
  type EventRoute,
  closeFormSource,
  storeHistorySource,
  type ObjectRef,
  preludeForms,
  preludeSource,
  startSource,
  type BootForm,
} from "./prelude.ts";
import {
  accessKeyOf,
  canActivateControl,
  errorReports,
  uncompiledLibrary,
  genericKeyDefault,
  holdKey,
  mouseData,
  windowKey,
  type ErrorReport,
} from "./run-bridge.ts";
import { DEFAULT_PAGE_SETUP, type PageSetup } from "./print-model.ts";
import {
  deliverIntent,
  makeProgram,
  type ProgramIntent,
} from "../../system/program/internal/program.ts";
import type { Caller } from "../bindings/define.ts";
import { Form } from "../../gui/form.ts";
import { wrenLiteral } from "../bindings/dispatch.ts";
import {
  isLibraryModule,
  locateLibraryLine,
  resolveLibraries,
  type LibraryReader,
  type ResolvedLibraries,
} from "./libraries.ts";
import {
  isWritablePath,
  pathFor,
  readById,
  readText,
  stat as vfsStat,
  writeById,
} from "../../system/files.ts";
import { buildRunView, type RunControl, type RunInput, type RunView } from "./run-view.ts";
import { planSwap, restartReason } from "./edit-continue.ts";
import { dragging, swallowsClick } from "../../gui/internal/drag-drop.ts";
import {
  withMobileOverrides,
  type ControlSpec,
  type FormDoc,
  type FormSpec,
  type MenuItemSpec,
} from "./form-model.ts";
import { isMobile } from "../../system/environment.ts";
import {
  STARTUP_MAIN,
  hasMainRun,
  selfPlacingUserControl,
  locateLine,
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
}

/** An editor mark: a line of one form's or module's code. */
export interface RunDiagnostic {
  readonly unit: string;
  readonly line: number;
  readonly message: string;
}

/** What a tray Share's session is now, as the VM posts it (`wrench.share`). */
export interface TrayShareInfo {
  readonly invite: string;
  readonly role: string;
  readonly state: string;
  readonly hostName: string;
  readonly members: readonly {
    readonly name: string;
    readonly role: string;
    readonly isSelf: boolean;
  }[];
}
interface TrayShareState extends TrayShareInfo {
  /** The tray item's id. */
  readonly id: string;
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
  /** A terminal app's attached process streams. */
  readonly terminal?: {
    readonly args: readonly string[];
    readLine(): Promise<string | null>;
    write(text: string): void;
  };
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
  /** Watches: each expression's value (or error) after the queue settles —
   *  or, in break mode, evaluated in stack frame `frame` at once. */
  watch(expressions: readonly string[], frame?: number): Promise<readonly WatchValue[]>;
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
  /** A launch from the desktop (a made app's file, URL or relaunch): the
   *  program hears it through Program.onOpen / onUrl / onLaunch, or when it
   *  first listens. Ignored once the run has ended. */
  deliver(intent: ProgramIntent): void;
  /** A relaunch: show every loaded form's window, the hidden ones too. */
  raise(): void;
  /** A relaunch with Launch "new window": a new copy of the startup form. */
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
  const choice = await customDialog({
    title: `${opts.title} — Run-time error`,
    body: new Text(`${opts.message}\n\n${opts.where}`).preWrap().maxW(420),
    okLabel: "End",
    cancel: false,
    extraButtons: [
      { label: "Debug", value: "debug" },
      { label: "Continue", value: "continue" },
    ],
    parent: opts.parent,
    ...(opts.signal ? { signal: opts.signal } : {}),
  }).result();
  return choice === true ? "end" : choice === "debug" ? "debug" : "continue";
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

let runSerial = 0;
let replSerial = 0;

/** The form's Unload may not hold a closing window's VM forever. */
const UNLOAD_LIMIT_MS = 2000;
/** Events that coalesce while queued: only the newest arguments run. */
const COALESCE = new Set(["MouseMove", "Paint", "Resize"]);

/** One form of the running project. */
interface RunForm {
  readonly id: string;
  /** The form as it was when Run began (a copy's with its own ids). */
  readonly doc: FormDoc;
  /** Which copy it is, as the program names it (`this.key`): Remember
   *  Position keeps its place per key. */
  key: string | null;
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
  /** The full-desktop layer it shows in instead (a made visual, G5). */
  layer: DesktopLayer | null;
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
  /** Keys it heard go down and not yet up: released (KeyUp) when its window
   *  stops being the active one or the page loses focus. */
  readonly heldKeys: HeldKeys<RunControl | null, KeyStrokeSample>;
  /** Where the pointer last was over the form, in form coordinates (a
   *  click on the form itself is reported there). */
  pointer: { x: number; y: number } | null;
  /** Its Menu Editor items as Menus, while it is loaded. */
  menus: FormMenus | null;
  /** The file it shows, when it is a document window (G7): a copy of the
   *  app's document form, made for one file. */
  document: OpenDocument | null;
  /** That file's inode (the window's instance key). */
  inode: string | null;
  /** The user closed its window: its draft goes as the chrome decided. */
  userClose: boolean;
  /** The UserControls on it, while it is loaded (F15): each a run form of
   *  its own, embedded in one of this form's containers (or itself). */
  parts: RunForm[];
  /** Its first tray Store's history, mirrored from the VM for the window's
   *  History panel and Ctrl+Z (F16 § 10.5); null until the Store posts. */
  storeHistory: StoreHistoryMirror | null;
  /** Its tray Share's session, as the VM last posted it (F16 § 7.5): what
   *  the titlebar's Share… sheet shows. */
  share: TrayShareState | null;
}

/** A tray Store's history as the page holds it (F16 § 10.5): the VM posts
 *  the timeline after every change (wrench.storeHistory); undo, redo and
 *  jumpTo go back into the VM, which answers with the next timeline. */
interface StoreHistoryMirror {
  readonly trayId: string;
  timeline: HistoryTimeline;
  readonly listeners: Set<() => void>;
  readonly history: WindowHistory;
  /** setWindowHistory has been given it (the window existed). */
  installed: boolean;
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
 *  parameters it declares. Every instance method: a handler is any method
 *  the project wires an event to. The first declared of an overloaded name
 *  wins. */
function handlerTable(doc: FormDoc, code: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of findClass(outline(code), doc.form.name)?.members ?? [])
    if (m.kind === "method" && !out.has(m.name)) out.set(m.name, m.params.length);
  return out;
}

export function startRun(project: ProjectDoc, cb: RunCallbacks, info: RunInfo): RunHandle {
  const proc = getProc(info.app);
  /** The UserControls the project's libraries export (F15.5): known once
   *  they are read, at start. */
  let libraryUnits: LibraryControls = [];
  /** The control types the project can use (F15), its libraries' included
   *  once they are read. */
  let types = projectControls(project);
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
  /** A run form: a designer form, or a copy of one its class made. */
  function addRunForm(id: string, designed: FormDoc): RunForm {
    const copy = copyDoc(designed, id);
    const doc = isMobile() ? withMobileOverrides(copy) : copy;
    const f: RunForm = {
      id,
      doc,
      key: null,
      form: { ...doc.form },
      handlers: handlerTable(doc, live.get(docFormId(id)) ?? doc.code),
      view: null,
      host: null,
      win: null,
      hidden: false,
      dropping: false,
      lastFrame: null,
      layer: null,
      modal: false,
      focusedId: null,
      keyFrom: null,
      heldKeys: createHeldKeys<RunControl | null, KeyStrokeSample>(),
      pointer: null,
      menus: null,
      document: null,
      inode: null,
      userClose: false,
      parts: [],
      storeHistory: null,
      share: null,
    };
    forms.set(id, f);
    for (const c of doc.controls) formOfControl.set(c.id, f);
    return f;
  }
  /** A tray Store posted its history (F16 § 10.5): the first Store of a form
   *  is the window's history; a second one's posts are not shown (one panel
   *  per window). */
  function storeHistoryPost(f: RunForm, trayId: string, timeline: HistoryTimeline): void {
    let m = f.storeHistory;
    if (m && m.trayId !== trayId) return;
    if (!m) {
      const step = (op: "undo" | "redo" | "jumpTo", arg: number | null = null) => {
        if (state !== "running") return;
        void interpret(storeHistorySource(f.id, trayId, op, arg), true);
      };
      const mirror: StoreHistoryMirror = {
        trayId,
        timeline,
        listeners: new Set(),
        installed: false,
        history: {
          canUndo: () => mirror.timeline.position > 0,
          canRedo: () => mirror.timeline.position < mirror.timeline.steps.length,
          undo: () => step("undo"),
          redo: () => step("redo"),
          timeline: () => mirror.timeline,
          jumpTo: (position) => step("jumpTo", position),
          subscribe: (listener) => {
            mirror.listeners.add(listener);
            return () => void mirror.listeners.delete(listener);
          },
        },
      };
      m = f.storeHistory = mirror;
    } else {
      m.timeline = timeline;
    }
    installStoreHistory(f);
    for (const listener of Array.from(m.listeners)) listener();
  }
  function installStoreHistory(f: RunForm): void {
    const m = f.storeHistory;
    if (!m || m.installed || !f.win || f.document) return;
    m.installed = true;
    setWindowHistory(f.win, m.history);
  }
  function hasTrayStore(f: RunForm): boolean {
    return (f.doc.tray ?? []).some((t) => t.kind === "Store");
  }
  function hasTrayShare(f: RunForm): boolean {
    return (f.doc.tray ?? []).some((t) => t.kind === "Share");
  }
  /** The invite sheet of each form with a tray Share (makeShareInfo). */
  const trayShareSheets = new Map<RunForm, ReturnType<typeof makeShareInfo>>();
  /** The titlebar menu's Share… row for a form with a tray Share: the
   *  invite sheet (who is here, Copy link, Stop — which leaves the session). */
  function trayShareRows(f: RunForm): { rows: Menu[]; refresh: () => void } {
    const row = new Menu("Share…").onClick(() => {
      const share = f.share;
      if (!share || !f.win) return;
      let sheet = trayShareSheets.get(f);
      if (!sheet) {
        sheet = makeShareInfo({
          app: info.app,
          role: share.role === "host" ? "host" : "peer",
          link: share.invite,
          parentWin: f.win,
          onStop: () => {
            trayShareSheets.get(f)?.close();
            trayShareSheets.delete(f);
            void interpret(trayShareLeaveSource(f.id, share.id), true);
          },
        });
        trayShareSheets.set(f, sheet);
      }
      updateTrayShareSheet(f);
      void sheet.toggle();
    });
    const refresh = () => row.enabled(!!f.share);
    refresh();
    return { rows: [row], refresh };
  }
  function updateTrayShareSheet(f: RunForm): void {
    const sheet = trayShareSheets.get(f);
    const share = f.share;
    if (!sheet || !share) return;
    sheet.update({
      participants: share.members.map((m) => ({
        name: m.name,
        role: m.role,
        isSelf: m.isSelf,
        pubkey: null,
      })),
      state: share.state,
      hostName: share.hostName,
    });
  }
  /** An invite the launch asked to open, for a form's tray Share to join
   *  (a made app opened with its invite); null once taken, or when the
   *  program was not launched by one. */
  let pendingTrayInvite: string | null = null;
  function hasAnyTrayShare(): boolean {
    return project.forms.some((f) => (f.doc.tray ?? []).some((t) => t.kind === "Share"));
  }
  /** Stop in the Share… sheet: the tray Share leaves its session. */
  function trayShareLeaveSource(fid: string, id: string): string {
    return `WrenchTray_.own_(WrenchForms_.byId_(${JSON.stringify(fid)}), ${JSON.stringify(id)}).leave()`;
  }
  /** The titlebar menu's Undo / Redo / History rows for a form with a tray
   *  Store (what a document window's menu carries); `refresh` reads their
   *  enabled state, for the menu's onOpen. */
  function storeHistoryRows(f: RunForm): { rows: Menu[]; refresh: () => void } {
    const h = () => f.storeHistory?.history ?? null;
    const undo = new Menu("Undo").shortcutHint(standardShortcut("undo")).onClick(() => h()?.undo());
    const redo = new Menu("Redo").shortcutHint(standardShortcut("redo")).onClick(() => h()?.redo());
    const history = new Menu("History").onClick(() => {
      if (f.win) showDocumentHistory(f.win);
    });
    const refresh = () => {
      undo.enabled(h()?.canUndo() ?? false);
      redo.enabled(h()?.canRedo() ?? false);
      history.enabled(!!h());
    };
    refresh();
    return { rows: [undo, redo, history], refresh };
  }
  /** Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y on a form with a tray Store, outside a
   *  text field (its own undo wins there). */
  function storeHistoryKey(f: RunForm, sample: KeyStrokeSample): boolean {
    const h = f.storeHistory?.history;
    if (!h || sample.inText || !(sample.ctrl || sample.meta)) return false;
    const k = (sample.key || "").toLowerCase();
    if (k !== "z" && k !== "y") return false;
    if (k === "y" || sample.shift) h.redo();
    else h.undo();
    return true;
  }
  /** How many copies each designer form's class has made (`Note.new()`). */
  const copies = new Map<string, number>();
  /** A new copy of designer form `docId`, for an object its class made. */
  function newCopy(docId: string): string {
    const designed = project.forms.find((f) => f.id === docId);
    if (!designed) throw new Error("That form is not in the running project.");
    const n = (copies.get(docId) ?? 0) + 1;
    copies.set(docId, n);
    const id = copyFormId(docId, n);
    const f = addRunForm(id, designed.doc);
    // The copy the runtime is making for a file (openDocumentNow).
    if (pendingDocument && docId === docForm?.id) {
      f.document = pendingDocument.open;
      f.inode = pendingDocument.inode;
      f.key = pendingDocument.open.document.path;
      pendingDocument = null;
    }
    dbg("copy", designed.doc.form.name, id);
    return id;
  }
  // ── Documents (G7): a document app opens one copy of its document form
  // per file, mounted with the file's inode and the shared document chrome
  // (document-runtime.ts). The program reads the file as `this.document`.
  const docSpec = project.project.app.document;
  const docForm = docSpec ? project.forms.find((f) => f.id === docSpec.form) : undefined;
  /** The file the next copy of the document form is made for. */
  let pendingDocument: { inode: string | null; open: OpenDocument } | null = null;
  /** Files the launch asked to open (a double-clicked file), until the
   *  startup step opens them instead of the drafts; null once it has run. */
  let launchPaths: string[] | null = [];
  /** Invites the launch asked to open (`<scheme>:join?…`), the same way. */
  let launchJoins: string[] = [];
  /** True while the startup step runs: an open then runs inside it. */
  let inStartup = false;
  const docCfg: DocumentCfg | null = docSpec
    ? documentCfgFor(docSpec, info.app, {
        open: (path) => (inStartup ? openDocumentNow(path) : openDocumentPath(path)),
        menuItems: (win) => {
          const f = [...forms.values()].find((g) => g.win === win);
          const own = f?.menus ? f.menus.root.items() : [];
          const open = f?.document;
          if (!docSpec?.share || !open) return own;
          // YoreLink… / Stop YoreLink (G7.3), then the form's own menus.
          const shared = !!open.session();
          return [
            new Menu().separator(),
            new Menu(shared ? "Stop YoreLink" : "YoreLink…").onClick(() => {
              void (shared ? shareHooks.stopSharing(open) : shareHooks.share(open)).catch(
                (error: unknown) =>
                  cb.output({ kind: "error", text: `YoreLink: ${errorText(error)}` }),
              );
            }),
            ...own,
          ];
        },
        export: (win, format) => {
          const doc = [...forms.values()].find((g) => g.win === win)?.document;
          if (!doc || !docSpec) return Promise.reject(new Error("The window has no document."));
          return buildDocumentExport(docSpec.content, doc.document.value, format, {
            answered: new Set(exportMethods.keys()),
            call: (name, value) => callExport(name, value),
            pdf: async (text) =>
              (await import("../../platform/vendors/pdf-export.ts")).pdfFromText(text),
          });
        },
      })
    : null;
  const documentFiles = {
    readById: async (id: string) => (await readById(id)) as { body?: unknown },
    writeById: (id: string, record: Record<string, unknown>, opts: { window?: Window }) =>
      writeById(id, record as Parameters<typeof writeById>[1], opts),
    pathFor: (id: string) => pathFor(id),
    follow: (id: string, on: { onPath(path: string): void; onGone(): void }) =>
      followById(browserVfs, id, {
        onPath: (path) => {
          if (path) on.onPath(path);
        },
        onGone: on.onGone,
      }),
    isDraftPath: (path: string) => (docCfg ? isDraftPath(docCfg, path) : false),
    isWritable: (path: string) => isWritablePath(path),
    markEdited: (win: Window) => markDocumentEdited(win),
    isEdited: (win: Window) => isWindowDocumentEdited(win),
    setTimeout: (fn: () => void, ms: number) => later(ms, fn),
    clearTimeout: (handle: unknown) => {
      timers.delete(handle as number);
      proc.clearTimeout(handle as number);
    },
  };

  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
  // ── Sharing (G7.3): a document in a YoreLink session. The host's window
  // keeps its file; everyone who opens the invite gets a peer window, a copy
  // of the document form with no file, read only until the host is there.
  /** The invite sheet of each shared document (makeShareInfo). */
  const shareSheets = new Map<OpenDocument, ReturnType<typeof makeShareInfo>>();
  /** The invite's scheme: the app's own, so opening it opens the app. */
  const shareScheme = project.project.app.scheme || undefined;
  const windowOfDocument = (open: OpenDocument) =>
    [...forms.values()].find((f) => f.document === open)?.win ?? null;
  const shareHooks: DocumentShareHooks = {
    async share(open) {
      if (!docSpec?.share) throw new Error("This app's documents are not shared.");
      if (open.session()) return shareHooks.showShareInfo(open);
      const session = await hostSession({
        name: open.document.name,
        ...(shareScheme ? { scheme: shareScheme } : {}),
        signal: runLifetime.signal,
        program,
      });
      if (over()) return void session.leave();
      open.attachSession(session);
      // The file's history names everyone who took part.
      session.onMembersChange(() => {
        const win = windowOfDocument(open);
        if (win && open.session() === session)
          noteDocumentParticipants(
            win,
            session.members().map((m) => ({ name: m.name, pubkey: m.pubkey ?? undefined })),
          );
      });
      sheetFor(open, "host", session.invite).open();
    },
    async stopSharing(open) {
      shareSheets.get(open)?.close();
      shareSheets.delete(open);
      await open.detachSession();
    },
    showShareInfo(open) {
      const session = open.session();
      if (!session) return;
      void sheetFor(open, session.role === "host" ? "host" : "peer", session.invite).toggle();
    },
  };
  /** The share sheet for a document: who is here, Copy link, Stop. */
  function sheetFor(open: OpenDocument, role: "host" | "peer", invite: string) {
    let sheet = shareSheets.get(open);
    if (sheet) return sheet;
    const win = windowOfDocument(open);
    sheet = makeShareInfo({
      app: info.app,
      role,
      link: invite,
      ...(win ? { parentWin: win } : {}),
      onStop: () => void shareHooks.stopSharing(open),
    });
    shareSheets.set(open, sheet);
    const made = sheet;
    const update = () => {
      const session = open.session();
      if (!session) return;
      made.update({
        participants: session.members(),
        state: session.state,
        hostName: session.hostName,
      });
    };
    open.document.onShareChange(update);
    update();
    return sheet;
  }

  /** Open an invite someone sent (`<scheme>:join?…`) in a peer window.
   *  Runs inside a queued step. */
  async function joinDocumentNow(invite: string): Promise<boolean> {
    if (!docSpec?.share || !docForm || state !== "running") return false;
    let session;
    try {
      session = await joinSession(invite, {
        ...(shareScheme ? { scheme: shareScheme } : {}),
        signal: runLifetime.signal,
        program,
      });
    } catch (error) {
      cb.output({ kind: "error", text: `The invite could not be opened: ${errorText(error)}` });
      return false;
    }
    const open = openSharedDocument(docSpec, session, { share: shareHooks });
    pendingDocument = { inode: null, open };
    const { rc, reports } = await interpret(newCopySource(docForm.doc.form.name), true);
    pendingDocument = null;
    const made = [...forms.values()].find((f) => f.document === open);
    if (rc !== 0) {
      const runtime = reports.find((r) => r.kind === "runtime");
      if (runtime) await runtimeError(runtime, " opening a shared document");
    }
    if (!made?.win) {
      void open.close();
      return false;
    }
    // Its title is the host's document, once the host has said it.
    const retitle = () => made.win?.title(documentTitle(open.document.path) || "Connecting…");
    open.document.onShareChange(retitle);
    retitle();
    return true;
  }

  /** Show `path` in a document window, raising the one that shows it
   *  already. Runs inside a queued step. False when it could not. */
  async function openDocumentNow(path: string): Promise<boolean> {
    if (!docSpec || !docForm || state !== "running") return false;
    const entry = await vfsStat(path).catch(() => null);
    if (!entry?.id) return false;
    const inode = String(entry.id);
    const showing = [...forms.values()].find((f) => f.inode === inode && f.view);
    if (showing) {
      if (showing.win) {
        showing.hidden = false;
        showWindowGroup(showing.win);
      }
      return true;
    }
    let made: RunForm | undefined;
    let open: OpenDocument;
    try {
      open = await openDocumentFile(
        documentFiles,
        docSpec,
        info.app,
        inode,
        () => made?.win ?? null,
        {
          onGone: () => {
            if (made) closeDocumentForm(made);
          },
          onPath: (next) => {
            const win = made?.win;
            if (win) win.title(documentTitle(next));
          },
          share: shareHooks,
        },
      );
    } catch (error) {
      cb.output({ kind: "error", text: `${path} could not be opened: ${String(error)}` });
      return false;
    }
    pendingDocument = { inode, open };
    const { rc, reports } = await interpret(newCopySource(docForm.doc.form.name), true);
    pendingDocument = null;
    made = [...forms.values()].find((f) => f.document === open);
    if (rc !== 0) {
      const runtime = reports.find((r) => r.kind === "runtime");
      if (runtime) await runtimeError(runtime, ` opening ${documentTitle(path)}`);
    }
    return !!made?.win;
  }

  /** The same from outside a step (an open request, the document menu). */
  function openDocumentPath(path: string): Promise<boolean> {
    return new Promise((resolve) => enqueue(async () => resolve(await openDocumentNow(path))));
  }

  /** The startup of a document app whose startup form is its document
   *  form: the files it was launched with, else the drafts it left, else a
   *  new draft. */
  async function startDocuments(): Promise<void> {
    if (!docCfg) return;
    if (await openLaunched()) return;
    inStartup = true;
    try {
      if ((await restoreDrafts(docCfg)) > 0) return;
      await openDocumentNow(await createDraft(docCfg));
    } finally {
      inStartup = false;
    }
  }

  /** Open the files the launch asked for, in the startup step (so the
   *  program is not over before a window shows); whether there were any. */
  async function openLaunched(): Promise<boolean> {
    const launched = launchPaths ?? [];
    const joins = launchJoins;
    launchPaths = null;
    launchJoins = [];
    for (const path of launched) await openDocumentNow(path);
    for (const invite of joins) await joinDocumentNow(invite);
    return launched.length + joins.length > 0;
  }

  /** A document window's title: its file's name, without the extension. */
  function documentTitle(path: string): string {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(0, dot) : name;
  }

  /** Close a document form as its close box would (its file is gone). */
  function closeDocumentForm(f: RunForm): void {
    if (f.win && !f.win.isClosed()) onRunWindowClose(f);
  }

  const modals: ModalLoop[] = [];
  /** The coalescing key of a queued modal entry. */
  const modalKeys = new WeakMap<ModalEvent, string>();
  /** DragStarts whose handler may call e.preventDefault(): serial → the
   *  control whose drag it would cancel. */
  const dragStarts = new Map<number, RunControl>();
  /** Bumped on every DragOver enter/leave, so "over" moves coalesce only
   *  among themselves. */
  let overSerial = 0;
  /** The form whose event is being dispatched (a runtime error's sheet). */
  let current: RunForm | null = null;
  // Edit and Continue: the code each form and module runs (moves forward
  // with each applied edit), the handler the chain is running, and an apply
  // in flight.
  const live = new Map<string, string>([
    ...project.forms.map((f) => [f.id, f.doc.code] as const),
    ...project.modules.map((m) => [m.id, m.code] as const),
    ...project.userControls.map((u) => [u.id, u.doc.code] as const),
  ]);
  for (const { id, doc } of project.forms) addRunForm(id, doc);
  // Print Setup's page: every form window's page setup (this.print() and
  // Printer.print start from it).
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
    for (const waiting of verbWaits.values()) waiting.reject(new Error("The app has ended."));
    startupDone();
    verbWaits.clear();
    dragStarts.clear();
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

  // ── UserControls (F15): each placed one is a run form of its own ─────────
  /** The parts the load in progress made: [run id, UserControl id, its code
   *  properties' stored values], for the VM to make their objects (and set
   *  those values) before the form's Load (prelude load_). */
  let madeParts: [string, string, Record<string, JsonValue>][] = [];
  /** Each part's host form and the control there that places it (F15.3:
   *  its raised events go to that control's wiring). */
  const hostOfPart = new Map<string, { host: RunForm; controlId: string }>();
  /** A placed UserControl's run form, by the id of the control placing it. */
  const partOfControl = new Map<string, RunForm>();
  /** The registry a form's controls are built with: its UserControls are
   *  embedded as parts of it. */
  function formControls(f: RunForm) {
    return runControls(
      project,
      (unit, props, context) => embedPart(f, unit, props, context),
      libraryUnits,
    );
  }
  /** Build the UserControl `unit` placed on `host` as control
   *  `context.controlId`: its run form (id `<unit>~<control>`, its controls'
   *  ids suffixed the same way), loaded, its surface the control's widget. */
  function embedPart(
    host: RunForm,
    unit: UserControlUnit,
    props: Readonly<Record<string, PropValue>>,
    context: { readonly controlId?: string },
  ) {
    const controlId = context.controlId;
    if (!controlId) throw new Error(`A ${unit.doc.form.name} needs the control that places it.`);
    const id = `${unit.id}~${controlId}`;
    const part = forms.get(id) ?? addRunForm(id, unit.doc);
    host.parts.push(part);
    partOfControl.set(controlId, part);
    hostOfPart.set(part.id, { host, controlId });
    loadForm(part);
    // Its forwarded properties are its controls' (F15.3): the form's stored
    // values go straight to them.
    for (const e of unit.doc.form.exposed ?? [])
      if (props[e.name] !== undefined)
        part.view?.controls
          .get(copyObjectId(part.id, e.control))
          ?.instance.set(e.prop, props[e.name]!);
    // Its code properties' values are set on its object, before any Load.
    // After its own parts: a nested UserControl's Load runs before its host's.
    madeParts.push([part.id, unit.id, codeValues(unit.doc, props)]);
    const view = part.view!;
    return placedSurface(
      view.form,
      props,
      () => {
        if (part.view === view) unloadForm(part);
      },
      // Each slot is one of its containers: the form's controls placed in
      // it go there (F15.6).
      (name) => {
        const control = slotControl(unit.doc, name);
        return control === null
          ? null
          : (view.controls.get(copyObjectId(part.id, control))?.instance.widget ?? null);
      },
    );
  }
  /** A forwarded property of part `fid` (F15.3): its control's value, or set
   *  it (`value` given). */
  function forwardPart(fid: string, name: string, value?: PropValue): JsonValue {
    const part = formById(fid);
    // The placing control's own (Visible, Enabled, Width, Height, Tag).
    if (PLACED_MEMBERS.includes(name)) {
      const placed = hostOfPart.get(fid);
      const c = placed && placed.host.view?.controls.get(placed.controlId);
      if (!c) throw new Error(`${part.form.name} is not on a loaded form.`);
      return placedMember(c.instance, name, value as JsonValue | undefined);
    }
    const e = (part.doc.form.exposed ?? []).find((x) => x.name === name);
    const c = e && part.view?.controls.get(copyObjectId(fid, e.control));
    if (!e || !c) throw new Error(`${part.form.name} has no property ${name}.`);
    if (value !== undefined) c.instance.set(e.prop, value);
    const kind = types.type(c.spec.type).props.find((p) => p.key === e.prop)?.kind ?? "";
    return tagValue(kind, c.instance.get(e.prop));
  }
  /** An event part `fid` raised (F15.3): to the method the placing control's
   *  Events row wires, as a `<UserControl><Event>Event`. */
  function raiseFromPart(fid: string, event: string, fields: Record<string, JsonValue>): void {
    const part = formById(fid);
    const declared = (part.doc.form.raises ?? []).find((e) => e.name === event);
    if (!declared)
      throw new Error(`${part.form.name} does not raise ${event}: add it to its Raises list.`);
    for (const key of Object.keys(fields))
      if (!declared.params.some((p) => p.name === key))
        throw new Error(`${part.form.name}'s ${event} carries no ${key}.`);
    const placed = hostOfPart.get(fid);
    const from = placed && placed.host.view?.controls.get(placed.controlId);
    if (!placed || !from) return;
    fire(placed.host, from, event, {
      type: event,
      sample_: userControlEventClass(part.form.name, event),
      fields_: { ...fields, source: { part_: fid } },
    });
  }
  /** Every part on `f`, nested ones after their host (the Unload order:
   *  a host's before its parts', as a form's runs before its parts'). */
  function partsOf(f: RunForm): RunForm[] {
    return f.parts.flatMap((p) => [p, ...partsOf(p)]);
  }

  // ── Repeater rows (F16 § 6, § 10.2) ──────────────────────────────────────
  // The VM owns the items and keys them by identity (the prelude's
  // WrenchRepeat_); the host owns the row widgets. Each flush of a
  // Repeater's Items brings the keys in order: a new key gets a template
  // copy (a run view over rowDoc, attached into a row box of the Repeater's),
  // a gone key's row is dropped, kept rows are reordered, and the new rows'
  // controls go back by name for rowBindings_. A row control's event fires on
  // the form with the row's key and index (RowEventData).
  interface RepeaterRow {
    readonly key: number;
    readonly view: RunView;
    readonly host: Box;
    readonly controls: readonly string[];
  }
  interface RepeaterState {
    readonly form: RunForm;
    /** The Repeater's id as designed (what the VM names it by) and on this form. */
    readonly designed: string;
    readonly id: string;
    readonly rows: Map<number, RepeaterRow>;
    order: readonly number[];
  }
  /** Each loaded Repeater's rows, by `<form>/<control>`. */
  const repeaters = new Map<string, RepeaterState>();
  /** `localStorage["yore.wrench.rowsDebug"]="1"`: time each rows reconcile
   *  (`[wrench-rows]`: build, wire, children, the frame after). */
  const rowsDbg = storage.get("yore.wrench.rowsDebug") === "1";
  /** Which row a row control belongs to, by the control's id. */
  const rowOfControl = new Map<string, { state: RepeaterState; key: number }>();
  function dropRow(row: RepeaterRow): void {
    for (const id of row.controls) {
      formOfControl.delete(id);
      rowOfControl.delete(id);
      wiredRows.delete(id);
    }
    row.view.dispose();
    row.host.dispose();
  }
  const wiredRows = new Set<string>();
  /** The rows of Repeater `designed` on form `f` now hold `keys` in that
   *  order: build, drop and reorder, answering the new rows' controls. */
  function repeaterRows(
    f: RunForm,
    designed: string,
    keys: readonly number[],
  ): [number, Record<string, ObjectRef>][] {
    const id = copyObjectId(f.id, designed);
    const repeater = f.view?.controls.get(id);
    if (!f.view || !repeater) throw new Error("That Repeater is not on a loaded form.");
    const stateKey = `${f.id}/${id}`;
    let state = repeaters.get(stateKey);
    if (!state) {
      state = { form: f, designed, id, rows: new Map(), order: [] };
      repeaters.set(stateKey, state);
    }
    const wanted = new Set(keys);
    for (const [key, row] of state.rows)
      if (!wanted.has(key)) {
        dropRow(row);
        state.rows.delete(key);
      }
    const extent = templateExtent(f.doc.controls, repeater.spec);
    const across = repeater.instance.get("direction") === "row";
    const size = across
      ? { width: extent.width, height: repeater.rect.height }
      : { width: repeater.rect.width, height: extent.height };
    const made: [number, Record<string, ObjectRef>][] = [];
    const t0 = rowsDbg ? performance.now() : 0;
    let building = 0;
    let wiring = 0;
    const kinds = formControls(f);
    for (const key of keys) {
      if (state.rows.has(key)) continue;
      const b0 = rowsDbg ? performance.now() : 0;
      const view = buildRunView(kinds, rowDoc(f.doc, id, rowSuffix(key), size));
      if (rowsDbg) building += performance.now() - b0;
      // The row's box: the view fills it with the form's own paint; it keeps
      // the row's size in the Repeater's flow.
      const host = new Box();
      view.attach(host);
      host.flexNone().w(size.width).h(size.height).minW(0).minH(0).clip();
      const refs: Record<string, ObjectRef> = {};
      const controls: string[] = [];
      const w0 = rowsDbg ? performance.now() : 0;
      for (const c of view.controls.values()) {
        controls.push(c.spec.id);
        formOfControl.set(c.spec.id, f);
        byWidget.set(c.instance.widget, c);
        rowOfControl.set(c.spec.id, { state, key });
        wireRowControl(f, c);
        if (c.spec.name) refs[c.spec.name] = widgetRef(c);
      }
      if (rowsDbg) wiring += performance.now() - w0;
      state.rows.set(key, { key, view, host, controls });
      made.push([key, refs]);
    }
    state.order = [...keys];
    const r0 = rowsDbg ? performance.now() : 0;
    repeater.instance.widget.replaceChildren(keys.map((k) => state!.rows.get(k)!.host));
    if (rowsDbg) {
      console.log(
        `[wrench-rows] ${f.form.name}.${repeater.spec.name}: ${keys.length} keys, ${made.length} new; build ${building.toFixed(1)} ms, wire ${wiring.toFixed(1)} ms, children ${(performance.now() - r0).toFixed(1)} ms, total ${(performance.now() - t0).toFixed(1)} ms`,
      );
      // What follows on the page: the VM's rowBindings_ posts and the
      // renderer's realization of the new rows, up to the next frame.
      const done = performance.now();
      requestAnimationFrame(() =>
        console.log(`[wrench-rows] next frame ${(performance.now() - done).toFixed(0)} ms after`),
      );
    }
    return made;
  }
  /** A row control's events reach the form's handlers like a form control's
   *  (wireControl), carrying which row they came from. */
  function wireRowControl(f: RunForm, c: RunControl): void {
    if (wiredRows.has(c.spec.id)) return;
    wiredRows.add(c.spec.id);
    const kind = types.type(c.spec.type);
    for (const { name } of kind.events) {
      if (ROUTED_EVENTS.has(name) || !kind.sampleOf(name)) continue;
      c.instance.on(
        name,
        (args) => {
          const row = rowOfControl.get(c.spec.id);
          if (!row || !f.view || state !== "running") return;
          if (name.startsWith("Drag") || name === "Drop") return;
          const press =
            name === "Click" || name === "DoubleClick" ? presses.get(c.spec.id) : undefined;
          fire(f, c, name, {
            ...sampleData(c, name, args, press === undefined ? {} : { press }),
            row_: {
              repeater: row.state.designed,
              key: row.key,
              index: row.state.order.indexOf(row.key),
            },
          });
        },
        { drawing: vm?.drawing ?? null },
      );
    }
  }

  function loadForm(f: RunForm): void {
    if (f.view) return;
    dbg("load", f.form.name);
    // A Repeater's template controls are built per row (repeaterRows).
    f.view = buildRunView(formControls(f), withoutTemplates(f.doc));
    f.menus = buildFormMenus(f.doc);
    for (const [item, spec] of f.menus.specOf)
      if (!spec.separator) item.onClick(() => clickMenu(f, item, spec));
    wireEvents(f);
  }

  /** The toolkit Form form `f` is now: the one its Wren object adopted, or
   *  a fresh one (its first, or the next after an unload closed the last).
   *  Its frame is the designer's (form-chrome.ts), fixed when it is made. */
  function hostForm(f: RunForm): Form {
    if (f.host && !f.host.isClosed()) return f.host;
    const doc = f.document;
    const host = new Form({
      frame: {
        name: `wrench-run:${serial}:${f.id}`,
        label: doc ? documentTitle(doc.document.path) || "Connecting…" : f.doc.form.text,
        ...formFrameFlags(f.doc.form),
        // Its menu is the titlebar menu (pc has no menubars); a document
        // window's is the document menu, with the form's menus in it.
        ...(doc && f.inode
          ? { document: true, ...(docSpec?.icon ? { documentIcon: `px-${docSpec.icon}` } : {}) }
          : f.doc.menus.length || hasTrayStore(f) || hasTrayShare(f)
            ? { titleMenu: true }
            : {}),
        // Mounted hidden, so a placed form never flashes at the cascade.
        minimized: true,
      },
    })
      .setBodySize(f.doc.form.width, f.doc.form.height)
      .pageSetup(page)
      .allowDrop(f.form.allowDrop)
      // The form's own drop events are its window's. They come from the
      // toolkit, not a generated host, so the dragged widget is wrapped as
      // its handle here, as a control's event has it.
      .onDragOver((e) => dragEvent(f, null, "DragOver", { e: withHandle(e) }))
      .onDrop((e) => dragEvent(f, null, "Drop", { e: withHandle(e) }));
    // Its canvases and picture boxes draw in the program's own thread.
    setWindowDrawing(host, vm?.drawing ?? null);
    if (doc) {
      attachDocument(host, doc.document);
      host.title(documentTitle(doc.document.path));
    }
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
    if (info.desktop && !f.win && (f.layer || ![...forms.values()].some((g) => g.layer))) {
      showOnDesktop(f, info.desktop);
      return;
    }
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
    const placeKey = `wrench-run:${info.placeKey}:${docFormId(f.id)}${f.key !== null ? `#${f.key}` : ""}`;
    const remembered = f.form.startPosition === "remember" ? loadGeom(placeKey) : null;
    // A copy of a form already showing would open exactly on top of it: it
    // steps down and right from the last one shown (a cascade).
    const placed = f.lastFrame ?? remembered ?? (sheet ? null : cascadeFrom(f));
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
      // The runtime already reuses documents by inode in openDocumentNow.
      // Built Forms own their identity and cannot use the mount cache.
      ...(f.document && f.inode && docCfg ? { document: docCfg } : {}),
      onClose: () => onRunWindowClose(f),
    });
    if (over() || f.view !== view) {
      view.detach();
      destroyWindowGroup(win);
      return;
    }
    f.win = win;
    // A key held when another window is clicked is released there: the form
    // hears its KeyUp now, not never.
    win.onActiveChange((active) => {
      if (!active) releaseHeldKeys(f);
    });
    // A document window's Undo/Redo, History and Revert to ▸ (G7.2): the
    // document's own history, over its value.
    if (f.document && f.inode) {
      setWindowHistory(win, f.document.history);
      setWindowRevert(win, f.document.revert);
    }
    // A tray Store's history (F16 § 10.5): the window's history, so the
    // titlebar menu's Undo / Redo / History and Ctrl+Z reach it.
    installStoreHistory(f);
    // What code titled it before it showed (the form's Load's this.title = …): the
    // frame was made with the designer's text.
    if (win.getTitle() !== f.doc.form.text) win.title(win.getTitle());
    if (!f.document && (hasTrayStore(f) || hasTrayShare(f) || (f.doc.menus.length && f.menus))) {
      // The form's own menus, with a tray Store's Undo / Redo / History
      // rows and a tray Share's Share… in front of them (a document
      // window's menu has the same).
      let root = f.menus?.root ?? new Menu();
      const lead: Menu[] = [];
      const refreshes: (() => void)[] = [];
      if (hasTrayStore(f)) {
        const { rows, refresh } = storeHistoryRows(f);
        lead.push(...rows);
        refreshes.push(refresh);
      }
      if (hasTrayShare(f)) {
        const { rows, refresh } = trayShareRows(f);
        if (lead.length) lead.push(new Menu().separator());
        lead.push(...rows);
        refreshes.push(refresh);
      }
      if (lead.length) {
        if (f.menus) {
          lead.forEach((row, i) => root.add(row, i));
          root.add(new Menu().separator(), lead.length);
        } else {
          root = new Menu().replaceItems(lead);
        }
        root.onOpen(() => refreshes.forEach((fn) => fn()));
      }
      installAuxiliaryTitleMenu(win, root, {
        // A modal form elsewhere blocks this one's menu too.
        blocked: () => activeModalBlocks(f) || (!f.menus && !f.storeHistory && !f.share),
      });
    }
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

  /** Put form `f` full-desktop as a made visual's layer (G5): no window,
   *  the desktop's size, its controls anchored as in a resized window. */
  function showOnDesktop(f: RunForm, desktop: NonNullable<RunInfo["desktop"]>): void {
    if (f.layer) {
      f.hidden = false;
      f.layer.root.hidden(false);
      return;
    }
    const view = f.view!;
    const host = new Box().widthSizing("fill").heightSizing("fill");
    // Its canvases and picture boxes draw in the program's own thread.
    setWindowDrawing(host, vm?.drawing ?? null);
    // Desktop visuals let their background show where they draw nothing.
    view.attach(host, { seeThrough: true });
    f.layer = mountDesktopLayer(host, {
      kind: desktop.kind,
      // A wallpaper only takes keys when its form explicitly handles them.
      ...(routeOf(f, null, "KeyDown") || routeOf(f, null, "KeyUp")
        ? { onKey: (sample: KeyStrokeSample) => onWindowKey(f, sample) }
        : {}),
    });
    f.hidden = false;
    host.onResize(({ id, width, height }) => {
      if (id === host.id && width > 0 && height > 0) view.setFormSize(width, height);
    });
    dbg("show on desktop", f.form.name, desktop.kind);
  }

  /** Where a copy cascades to: 24px down and right of the last shown
   *  window of its design (the default copy included), or null. */
  function cascadeFrom(f: RunForm): { left: number; top: number } | null {
    const doc = docFormId(f.id);
    const showing = [...forms.values()].filter(
      (g) => g !== f && g.win && !g.hidden && docFormId(g.id) === doc,
    );
    const last = showing.at(-1)?.win;
    if (!last) return null;
    const frame = last.frame();
    return { left: frame.left + 24, top: frame.top + 24 };
  }

  function dropWindow(f: RunForm): void {
    if (f.layer) {
      f.view?.detach();
      f.layer.dispose();
      f.layer = null;
    }
    const win = f.win;
    if (!win) return;
    f.win = null;
    if (!win.isClosed()) {
      const frame = win.frame();
      f.lastFrame = { left: frame.left, top: frame.top };
      f.view?.detach();
      f.dropping = true;
      // A document window the user closed: its draft goes as the document
      // chrome's prompt decided (deleted, or to the Trash), then the window.
      if (f.document && f.userClose) void closeDocumentWindow(win);
      else destroyWindowGroup(win);
      f.dropping = false;
    }
  }

  function closesToTray(f: RunForm): boolean {
    // Closing a document window closes the document, tray or not.
    return project.project.app.closeToTray && !f.modal && !f.document && proc.record.tray.size > 0;
  }

  // ── Verbs (G3.4): Apps.tell(app, verb, args) on a made app ────────────
  const codeUnits = [...project.forms.map((f) => f.doc), ...project.modules];
  const verbs = verbMethods(codeUnits);
  // A document app's Export ▸ rows (G7.2): its Exports class's statics.
  const exportMethods = new Map(
    [...verbMethods(codeUnits, "Exports")].filter(([, m]) => m.takesArgs),
  );
  let verbSerial = 0;
  /** Settles once the startup object is queued (or the run could not
   *  start): verb calls queue behind it. */
  let startupDone: () => void = () => {};
  const startupQueued = new Promise<void>((resolve) => (startupDone = resolve));
  const verbWaits = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  /** Run `Verbs.<verb>(args)` in the program, between events, and answer
   *  what it returned. */
  function callVerb(verb: string, args: unknown): Promise<unknown> {
    if (over()) return Promise.reject(new Error("The app has ended."));
    if (!verbs.has(verb))
      return Promise.reject(
        Object.assign(new Error(`its Verbs class has no static ${verb}(args)`), {
          code: "VERB_NOT_IMPLEMENTED",
        }),
      );
    return callProgram(`Verbs.${verb}`, (serial) => verbCallSource(serial, verb, args));
  }

  /** Run `Exports.<format>(value)` in the program; its answer. */
  function callExport(format: string, value: unknown): Promise<unknown> {
    if (over()) return Promise.reject(new Error("The app has ended."));
    return callProgram(`Exports.${format}`, (serial) => exportCallSource(serial, format, value));
  }

  /** Run a static method through the dispatcher (WrenchVerbs_), between
   *  events, and answer what it returned (`wrench.verbResult`). */
  function callProgram(what: string, source: (serial: number) => string): Promise<unknown> {
    const serial = ++verbSerial;
    return new Promise((resolve, reject) => {
      verbWaits.set(serial, { resolve, reject });
      // A call that starts the app runs after its startup object (the
      // startup form's Load), as the first event would.
      void startupQueued.then(() =>
        enqueue(async () => {
          if (state !== "running") {
            verbWaits.delete(serial);
            reject(new Error("The app has ended."));
            return;
          }
          current = null;
          runningHandler = what;
          try {
            const { reports } = await interpret(source(serial), true);
            const waiting = verbWaits.get(serial);
            if (!waiting) return;
            verbWaits.delete(serial);
            const runtime = reports.find((r) => r.kind === "runtime");
            waiting.reject(new Error(runtime?.message ?? `${what} did not answer.`));
            if (runtime) await runtimeError(runtime, ` in ${what}`);
          } finally {
            runningHandler = null;
          }
        }),
      );
    });
  }

  /** A relaunch with Launch set to "new window": a new copy of the startup
   *  form, shown (Main.run() has no form to copy: its forms show again). */
  function newWindow(): void {
    if (over()) return;
    const startup = project.project.startup;
    const f = startup === STARTUP_MAIN ? undefined : forms.get(startup);
    if (!f) return raise();
    enqueue(async () => {
      if (state !== "running") return;
      const { rc, reports } = await interpret(newCopySource(f.form.name), true);
      const runtime = rc === 0 ? undefined : reports.find((r) => r.kind === "runtime");
      if (runtime) await runtimeError(runtime, ` in a new ${f.form.name}`);
    });
  }

  /** A relaunch: every loaded form's window shows again, hidden ones too. */
  function raise(): void {
    if (over()) return;
    for (const f of forms.values()) {
      if (f.layer) f.layer.root.hidden(false);
      if (!f.win) continue;
      f.hidden = false;
      showWindowGroup(f.win);
    }
    // Windows built by code (Window.new / Form.new) have no designer form.
    // They still belong to this program's app and must reappear on launch.
    const formWindows = new Set([...forms.values()].map((f) => f.win));
    for (const win of appWindows(info.app)) if (!formWindows.has(win)) showWindowGroup(win);
  }

  function hideForm(f: RunForm): void {
    if (f.modal)
      throw new Error(`${f.form.name} is a dialog: it ends with close(result), not hide().`);
    dbg("hide", f.form.name);
    if (f.layer && !f.hidden) {
      f.hidden = true;
      f.layer.root.hidden(true);
      return;
    }
    if (!f.win || f.hidden) return;
    f.hidden = true;
    hideWindowGroup(f.win);
  }

  function unloadForm(f: RunForm): void {
    dbg("unload", f.form.name);
    // Its UserControls go with it.
    for (const part of f.parts) if (part.view) unloadForm(part);
    f.parts = [];
    // Its Repeaters' rows go with it (the VM dropped their bindings).
    for (const [key, state] of repeaters)
      if (state.form === f) {
        for (const row of state.rows.values()) dropRow(row);
        repeaters.delete(key);
      }
    // What its code started stops with it (Timers.every/after, Bus.on).
    formLifetimes.get(f.id)?.abort();
    formLifetimes.delete(f.id);
    dropWindow(f);
    // A document window's file: what is pending is written, then it is let
    // go (after dropWindow, which hands a user-closed draft to the chrome).
    if (f.document) {
      void f.document.close();
      f.document = null;
      f.inode = null;
      f.userClose = false;
    }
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
    f.menus = null;
    f.storeHistory = null;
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
        // showDialog resumes its caller. Subsequent subscriptions belong to
        // that form, not the dialog whose last event closed it.
        current = m.owner;
        dbg("modal resumes", current?.form.name ?? "program");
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
   *  error unwound it). When no form is loaded and no window the program
   *  built in code is open, the program has ended. */
  function afterStep(): void {
    if (over()) return;
    if (modals.length) {
      modals.length = 0;
      for (const f of forms.values()) f.modal = false;
      applyModality();
    }
    if (![...forms.values()].some((f) => f.view) && windowsKeptOpen(runLifetime.signal) === 0)
      end();
  }

  // ── Host bridge (the prelude's WrenchHost_ and the library classes) ──────
  function control(id: string): RunControl {
    const found = formOfControl.get(id)?.view?.controls.get(id) ?? loose.get(id);
    if (!found) throw new Error("That control is not on a loaded form.");
    return found;
  }
  /** How code names a control in a message: its name, or its type's for one
   *  made at run time. */
  const nameOf = (c: RunControl) => c.spec.name || controlShape(c.spec.type).label;

  // ── Events → handlers (F11, M1.1, T3) ────────────────────────────────────
  // An event runs the method the project file wires it to (the control's or
  // the form's `handlers:`, set in Properties ▸ Events) — nothing else: a
  // method's name means nothing. Blocks code gave with on<Event> {…} are the
  // widget's (or the form's window's) own: the bindings deliver them.
  function routeOf(f: RunForm, from: RunControl | null, event: string): EventRoute | null {
    const method = (from ? from.spec.handlers : f.form.handlers)?.[event];
    if (method === undefined || !f.handlers.has(method)) return null;
    return { method, arity: f.handlers.get(method) ?? 0 };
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
    const sample = types.type(c.spec.type).sampleOf(event);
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

  /** A setter's post (`gui/toolkit.Widget.text` — the fluent setter a bound
   *  row's computed calls — or `…text=`, with its `self` ref): the designed
   *  control it landed on, for the designer's cord pulse (F16 § 8.1). A row
   *  control's id carries its row key (`c_1@3`) and a copy's its copy number
   *  (`c_1~2`): both are the designed control's. */
  function bindingPost(member: string, json: string): void {
    // Only a widget's setter lands on a control: a Timer's `enabled`, a
    // Store's posts and the rest name no row (and `wrapWidget.unwrap`
    // throws on a handle that is not a widget — that ended Stopwatch's run).
    if (!bindings || !member.startsWith("gui/")) return;
    let ref: unknown;
    try {
      ref = (JSON.parse(json) as { self?: unknown }).self;
    } catch {
      return;
    }
    if (typeof ref !== "string") return;
    // A post's `self` is the bare handle id; resolve takes the wire ref.
    const instance = bindings.resolve({ __ref: ["", ref] });
    if (!instance) {
      dbg("post: no instance for", member, json);
      return;
    }
    let widget: Widget;
    try {
      widget = wrapWidget.unwrap(instance);
    } catch {
      return;
    }
    const c = byWidget.get(widget);
    const f = c && formOfControl.get(c.spec.id);
    if (!c || !f) {
      dbg("post: no control for", member, !!c, !!f);
      return;
    }
    const name = member.endsWith("=") ? member.slice(0, -1) : member;
    const setter = name.slice(name.lastIndexOf(".") + 1);
    // The row the setter belongs to (its key is what the designer binds by).
    const key =
      DESIGNER_CONTROLS.find((d) => d.widget === c.spec.type)?.rows.find((r) => r.setter === setter)
        ?.key ?? setter;
    const designed = c.spec.id.split(/[@~]/)[0]!;
    cb.bindingPushed?.(docFormId(f.id), designed, key);
  }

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
    const kind = types.type(type);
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

  /** Put a control on form `formId` (inside `parent`, in its slot `slot`:
   *  a SplitView's "b", a TabbedPane's tab), or — formId null — take it off
   *  the form it is on. */
  function placeControl(
    ref: unknown,
    formId: string | null,
    parentRef: unknown,
    slot: string | null = null,
  ): null {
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
      if (
        formOfControl.get(container.spec.id) !== f ||
        !controlShape(container.spec.type).container
      )
        throw new Error(
          "A control goes inside a container on the form (a Frame, Box, SplitView, TabbedPane…).",
        );
      if (container === c) throw new Error(`${nameOf(c)} cannot hold itself.`);
      parent = container.spec.id;
    }
    loose.delete(id);
    f.view!.addControl(c, parent, slot ?? undefined);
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
    if (f.view) pointLabels(types, f.view.controls.values());
  }
  // ── Menus ─────────────────────────────────────────────────────────────────
  /** A menu item, as its generated handle ref (its form's getter for it). */
  function menuRef(item: Menu): ObjectRef {
    if (!bindings) throw new Error("The run's bindings are not ready.");
    return bindings.ref(wrapMenu.wrap(item)) as ObjectRef;
  }

  /** A designed menu item was picked (or its shortcut pressed) on form `f`:
   *  its named handler, if the form's code has one, runs as the item's
   *  event. Blocks code gave the item's onClick run through the bindings. */
  function clickMenu(f: RunForm, item: Menu, spec: MenuItemSpec): void {
    if (state !== "running") return;
    const method = menuMethod(spec, f.handlers);
    dbg("menu", f.form.name, spec.name, method ?? "(no handler)");
    if (!method || !f.view || !bindings) return;
    const [fields] = bindings.eventWire(wrapMenu.wrap(item), "Click", { e: {} });
    const route: EventRoute = {
      method,
      arity: f.handlers.get(method) ?? 0,
    };
    send(f, route, method, { type: "Click", sample_: "MenuClickEvent", fields_: fields ?? null });
  }

  /** A form's lifecycle step, from the prelude's Form class. */
  async function formStep(id: string, what: string, arg: unknown): Promise<JsonValue> {
    const f = formById(id);
    switch (what) {
      case "load": {
        // The parts this load made: the VM makes their objects (prelude).
        madeParts = [];
        loadForm(f);
        const made = madeParts;
        madeParts = [];
        return made.length ? made : null;
      }
      // Its UserControls, nested ones included (their Unload runs first).
      case "parts":
        return partsOf(f).map((p) => p.id);
      // The method wired to the form's own Load or Unload (or null).
      case "route":
        return routeOf(f, null, String(arg))?.method ?? null;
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
        return (f.win !== null || f.layer !== null) && !f.hidden;
      case "key":
        f.key = arg === null || arg === undefined ? null : String(arg);
        return null;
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
  // The page lost the keyboard (another browser tab, another program): every
  // form's held keys are released.
  const stopBlur = onWindowBlur(() => {
    for (const f of forms.values()) releaseHeldKeys(f);
  });
  runLifetime.signal.addEventListener("abort", stopBlur, { once: true });
  // A window code showed outside any form's event (Main.run()'s) keeps the
  // program running; when the last one closes, the next step may end it.
  onKeptWindowClosed(runLifetime.signal, () => {
    if (!over()) enqueue(async () => {});
  });
  const formLifetimes = new Map<string, AbortController>();
  function formLifetime(id: string): AbortSignal {
    let life = formLifetimes.get(id);
    if (!life) formLifetimes.set(id, (life = new AbortController()));
    return life.signal;
  }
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
  // The program Program answers for: the project (a made app's, too).
  const program = makeProgram({
    title: info.title ?? project.forms[0]?.doc.form.name ?? "",
    path: info.path ?? "",
    app: info.app,
    // After the host call that asked returns: ending disposes the VM.
    end: () => void later(0, () => end()),
    ...(docForm
      ? {
          openFile: (path: string) => {
            void openDocumentPath(path);
          },
        }
      : {}),
    ...(readResource ? { resource: readResource } : {}),
  });
  function caller(): Omit<Caller, "environment"> {
    return {
      window: dialogParent(),
      signal: current ? formLifetime(current.id) : runLifetime.signal,
      program,
    };
  }
  /** The form each block handed to the host belongs to (a timer's tick
   *  runs on it): the form whose code handed it over. */
  const blockOwners = new Map<number, string | null>();

  /** Block calls queued and not yet run, by block and arguments: a timer's
   *  tick waits once, while calls that say something different (two files
   *  opened, two bus messages) each run. */
  const blocks = new Set<string>();

  /** The host calls a Wren block back (a timer's tick) or lets it go. It
   *  runs like an event on the form it belongs to: in the dispatch queue,
   *  or — while a dialog waits — in the dialog's loop. */
  function deliverBlock(op: "fire" | "release", id: number, json: string | null): void {
    if (over()) return;
    const owner = blockOwners.get(id);
    if (op === "release") blockOwners.delete(id);
    const f = (owner != null ? forms.get(owner) : null) ?? current;
    dbg("block", op, id, { owner, form: f?.form.name, loaded: !!f?.view });
    const loop = activeModal();
    if (loop) {
      deliverModal(
        loop,
        [f?.id ?? loop.formId, "block", op, id, json],
        op === "fire" ? `block:${id}:${json}` : undefined,
      );
      return;
    }
    const glue = `WrenchHost_.block_(${f ? wrenLiteral(f.id) : "null"}, "${op}", ${id}, ${json === null ? "null" : wrenLiteral(json)})`;
    const queued = `${id}:${json}`;
    if (op === "fire") {
      if (blocks.has(queued)) return;
      blocks.add(queued);
    }
    enqueue(async () => {
      blocks.delete(queued);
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
    "wrench.terminalArgs": json(() => info.terminal?.args ?? []),
    "wrench.terminalReadLine": json(() => info.terminal?.readLine() ?? null),
    "wrench.terminalWrite": json((text: string) => {
      info.terminal?.write(String(text));
      return null;
    }),
    // A held key's KeyDown handler called preventDefault().
    "wrench.prevent": json((serial: unknown) => {
      if (typeof serial !== "number") return null;
      // A DragStart's handler stopped its drag.
      const started = dragStarts.get(serial);
      if (started) started.instance.widget.cancelDrag();
      else prevented.add(serial);
      return null;
    }),
    // A dialog's loop reached host work queued behind its events.
    "wrench.hostStep": json((id: unknown) => {
      const step = typeof id === "number" ? hostSteps.get(id) : undefined;
      hostSteps.delete(id as number);
      step?.();
      return null;
    }),
    "wrench.form": json((id: string, what: string, arg: unknown) => formStep(id, what, arg)),
    // A Repeater's rows now hold these item keys (F16 § 6): the new rows'
    // controls by name, for the form's rowBindings_.
    "wrench.rows": json((fid: string, designed: string, keys: number[]) =>
      repeaterRows(formById(fid), designed, keys),
    ),
    // A tray Store's history changed (F16 § 10.5): its timeline, for the
    // form window's History panel.
    "wrench.storeHistory": json((fid: string, trayId: string, timeline: HistoryTimeline) => {
      storeHistoryPost(formById(fid), trayId, timeline);
      return null;
    }),
    // A bound row's formula failed (F16 § 8.1): the designer's form and the
    // binding's label, for the amber cord.
    "wrench.bindingFailed": json((fid: string, label: string) => {
      cb.bindingFailed?.(docFormId(fid), label);
      return null;
    }),
    // A tray Share was made, or its session changed (F16 § 7.5): what the
    // form window's Share… sheet shows.
    "wrench.share": json((fid: string, id: string, state: TrayShareInfo) => {
      const f = forms.get(fid);
      if (!f) return null;
      f.share = { id, ...state };
      updateTrayShareSheet(f);
      return null;
    }),
    // A tray Share with no invite of its own asks whether the program was
    // opened with one (a made app's invite); the first form's Share takes it.
    "wrench.invite": json(() => {
      const invite = pendingTrayInvite;
      pendingTrayInvite = null;
      return invite;
    }),
    // A designed control's widget, as its handle ref (a form's getter).
    // A designed control's widget, or menu item's Menu, as its handle ref
    // (the form's getter for it).
    "wrench.control": json((formId: string, designed: string) => {
      const id = copyObjectId(formId, designed);
      const item = formById(formId).menus?.byId.get(id);
      if (item) return menuRef(item);
      // A UserControl is its object in the VM (F15), by its run id.
      const part = partOfControl.get(id);
      if (part) return { part_: part.id };
      return widgetRef(control(id));
    }),
    // A copy of a form its class made (`Note.new(path)`): its run form's id.
    "wrench.newInstance": json((docId: string) => newCopy(docId)),
    "wrench.forward": json((fid: string, name: string, value?: PropValue) =>
      forwardPart(fid, name, value),
    ),
    "wrench.raise": json((fid: string, event: string, fields: Record<string, JsonValue>) => {
      raiseFromPart(fid, event, fields);
      return null;
    }),
    // this.add(control, container?) / this.remove(control).
    "wrench.place": json(
      (ref: unknown, formId: string | null, parent: unknown, slot?: string | null) =>
        placeControl(ref, formId, parent, slot ?? null),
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
    // A dialog's showDialog waits, parked, for its events (prelude wait_).
    "wrench.modalWait": (arg: string) => modalWait(String(JSON.parse(arg))),
    // The held block a waiting dialog's entries run through (listen_).
    "wrench.dispatcher": json((id: unknown) => {
      dispatcher = typeof id === "number" ? id : null;
      return null;
    }),
    // A verb's answer (WrenchVerbs_.call_).
    "wrench.verbResult": json((serial: number, value: unknown) => {
      const waiting = verbWaits.get(serial);
      verbWaits.delete(serial);
      waiting?.resolve(value);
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
    if (r.module) {
      // In a library: its name, its module and that module's own line. (Not
      // clickable: the library is another file.)
      const lib = resolved?.libraries.get(r.module);
      const at = lib && r.line !== null ? locateLibraryLine(lib, r.line) : null;
      const label = r.kind === "compile" ? "Compile error" : "Runtime error";
      const loc = at
        ? ` (${lib!.title} › ${at.module}, line ${at.line})`
        : ` (${lib?.title ?? r.module})`;
      cb.output({ kind: "error", text: `${label}${where}${loc}: ${r.message}` });
      return null;
    }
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
      body: new Text(`${r.message}\n\nIn ${where.replace(/^ in /, "") || "the program"}${loc}.`)
        .preWrap()
        .maxW(420),
      okLabel: "End",
      cancel: false,
      extraButtons: [
        { label: "Continue", value: "continue" },
        ...(debugging ? [{ label: "Show Code", value: "show" }] : []),
      ],
      parent: dialogParent(),
      signal: runLifetime.signal,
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
  /** The newest queued event per coalesce key, and how to read it fresh. */
  const coalesced = new Map<string, { data: EventData; refresh?: () => EventData }>();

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
    /** The data as it is when the handler runs (a DragOver's or Drop's). */
    refresh?: () => EventData,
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
    send(
      f,
      route,
      what,
      data,
      coalesceKey !== undefined || COALESCE.has(event) ? key : undefined,
      refresh,
    );
  }

  /** Run `route`'s handler on form `f` with `data`: next in the queue, or in
   *  the waiting dialog's loop. With `coalesce`, a newer event with that key
   *  replaces one still queued. */
  function send(
    f: RunForm,
    route: EventRoute,
    what: string,
    data: EventData,
    coalesceKey?: string,
    refresh?: () => EventData,
  ): void {
    const key = coalesceKey ?? "";
    const coalesce = coalesceKey !== undefined;
    // A dialog's loop is waiting in a handler: the queue is blocked behind
    // it, so the event goes to the loop.
    const loop = activeModal();
    if (loop) {
      deliverModal(loop, eventTuple(f.id, route, data), coalesce ? key : undefined);
      return;
    }
    if (coalesce) {
      const queued = coalesced.has(key);
      coalesced.set(key, refresh ? { data, refresh } : { data });
      if (queued) return;
    }
    enqueue(async () => {
      if (state !== "running" || !f.view) return;
      let now = refresh?.() ?? data;
      if (coalesce) {
        const newest = coalesced.get(key);
        coalesced.delete(key);
        if (newest) now = newest.refresh?.() ?? newest.data;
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
        // A drag's pointer is the drag's, not a Mouse event.
        if (dragging()) return;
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
        if (!swallowsClick()) fire(f, null, "Click", clickData(f, "Click"));
        return;
      case "dblclick":
        if (!swallowsClick()) fire(f, null, "DoubleClick", clickData(f, "DoubleClick"));
        return;
    }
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
    const kind = types.type(c.spec.type);
    return activatable(c) && kind.events.some((e) => e.name === "Focus");
  }

  /** Every key stroke in a run window, after the focused control's host
   *  reported which control it came up through. A KeyDown with a handler may
   *  be HELD (run-bridge's holdKey): consumed now, and its default applied
   *  only after the handlers ran without preventDefault(). */
  /** The form hears KeyUp for every key still held (its window stopped
   *  being the active one, or the page lost focus). */
  function releaseHeldKeys(f: RunForm): void {
    const held = f.heldKeys.release();
    if (state !== "running" || !held.length) return;
    dbg(
      "release held keys",
      f.form.name,
      held.map((h) => h.sample.key),
    );
    for (const { sample, from } of held) raiseKey(f, from, sample);
  }

  function onWindowKey(f: RunForm, sample: KeyStrokeSample): boolean {
    dbg("window key", f.form.name, sample);
    const from = f.keyFrom;
    f.keyFrom = null;
    if (state !== "running") return false;
    f.heldKeys.note(sample, from);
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
      const item = f.menus ? menuForShortcut(f.menus.root, sample) : null;
      if (item) {
        item.click();
        return true;
      }
      // A document's Undo/Redo keys, outside a text field (its own undo
      // wins there, as in every editor).
      if (f.document && !sample.inText)
        if (historyKeydown(f.document.history, { ...sample, preventDefault: () => {} }))
          return true;
      if (!f.document && storeHistoryKey(f, sample)) return true;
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
  /** A drag sample with its dragged widget as the handle a generated
   *  host passes (what eventWire and a Drop's refresh read). */
  function withHandle<E extends { readonly dragSource: Widget | null }>(e: E) {
    return { ...e, dragSource: e.dragSource ? wrapWidget.wrap(e.dragSource) : null };
  }

  /** A drag event on control `c` (null: the form itself): DragStart carries
   *  a serial its preventDefault() cancels the drag by; DragOver's "over"
   *  moves coalesce per enter; a DragOver's or Drop's data is read when it runs. */
  function dragEvent(
    f: RunForm,
    c: RunControl | null,
    name: string,
    args: Record<string, unknown>,
  ): void {
    const data = (now: Record<string, unknown> = args, extra: { serial?: number } = {}) =>
      c ? sampleData(c, name, now, extra) : formSample(f, name, now, extra);
    if (name === "DragStart" && c) {
      const serial = ++eventSerial;
      dragStarts.set(serial, c);
      fire(f, c, name, data(args, { serial }));
      return;
    }
    if (name === "DragEnd" && c)
      for (const [serial, from] of dragStarts) if (from === c) dragStarts.delete(serial);
    // What the drag carries when a DragOver or Drop handler runs: a
    // DragStart handler queued before it has set it by then. (The generated
    // host has already wrapped dragSource as its handle.)
    const e = args["e"] as
      | { state?: string; dragSource?: Parameters<typeof wrapWidget.unwrap>[0] | null }
      | undefined;
    const source = e?.dragSource ? wrapWidget.unwrap(e.dragSource) : null;
    const fresh = () => data(source ? { e: { ...e, data: source.getDragData() } } : args);
    if (name === "DragOver") {
      if (e?.state !== "over") overSerial++;
      const key = `${f.id}:${c ? c.spec.id : FORM_OBJECT}:DragOver:${overSerial}`;
      fire(f, c, name, fresh(), e?.state === "over" ? key : undefined, fresh);
      return;
    }
    if (name === "Drop") {
      fire(f, c, name, fresh(), undefined, fresh);
      return;
    }
    fire(f, c, name, data());
  }

  function wireControl(c: RunControl): void {
    if (wired.has(c)) return;
    wired.add(c);
    const kind = types.type(c.spec.type);
    for (const { name } of kind.events) {
      if (ROUTED_EVENTS.has(name) || !kind.sampleOf(name)) continue;
      c.instance.on(
        name,
        (args) => {
          const f = formOfControl.get(c.spec.id);
          if (!f?.view?.controls.get(c.spec.id)) return;
          const click = name === "Click" || name === "DoubleClick";
          const press = click ? presses.get(c.spec.id) : undefined;
          if (name.startsWith("Drag") || name === "Drop") {
            dragEvent(f, c, name, args);
            return;
          }
          fire(f, c, name, sampleData(c, name, args, press === undefined ? {} : { press }));
        },
        // A Canvas paints in the program's own thread (its Painter).
        { drawing: vm?.drawing ?? null },
      );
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
    // follows its client area, and the form's Resize runs.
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
   *  the form's Unload gets its turn (bounded). Busy (a handler parked in a
   *  dialog, or looping): end at once — waiting could be forever. */
  function onRunWindowClose(f: RunForm): void {
    if (f.dropping) return;
    if (f.document) f.userClose = true;
    // Close to tray (Project Properties ▸ App): while the program has an
    // icon in the tray, a form's close box hides it; the program runs on.
    if (state === "running" && closesToTray(f)) {
      hideForm(f);
      return;
    }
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
                : { value: `<${r.message}>`, type: null },
          );
        }
        return values;
      })();
    }
    return new Promise((resolve) => {
      if (state !== "running" || !expressions.length) {
        resolve(expressions.map(() => ({ value: "", type: null })));
        return;
      }
      const values: WatchValue[] = [];
      enqueue(async () => {
        for (const expr of expressions) {
          if (state !== "running") break;
          captured = [];
          // A Fiber keeps a failing expression from aborting the others. The
          // value's class is a fact about a value that exists (§ 4.5).
          const src = `Fiber.new {\n  var value_ = (${expr})\n  Host.callJSON("wrench.watch", value_.toString)\n  Host.callJSON("wrench.watch", value_.type.name)\n}.try()`;
          const { rc } = await interpret(src, true, false);
          values.push(
            rc === 0 && captured.length
              ? { value: captured[0]!, type: captured[1] ?? null }
              : { value: "<error>", type: null },
          );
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
    // One swap per designer form: its copies are objects of the same class.
    for (const f of [...forms.values()].filter((g) => isDefaultCopy(g.id))) {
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
      const lib = isLibraryModule(f.module) ? resolved?.libraries.get(f.module) : undefined;
      const inLib = lib ? locateLibraryLine(lib, f.line) : null;
      // A line of the project's text that is no unit's — a form's generated
      // base class (projectSource's prefix) — is library code to the user.
      const library = f.library || (!at && !inLib);
      return {
        index,
        function: f.function,
        unit: at?.unit ?? null,
        line: inLib?.line ?? at?.line ?? f.line,
        library,
        ...(lib && inLib
          ? {
              imported: {
                path: lib.path,
                title: lib.title,
                moduleId: inLib.moduleId,
                module: inLib.module,
              },
            }
          : {}),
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

  /** "Contacts › Contacts, line 12" when the innermost frame anyone wrote
   *  is in a library, else null. */
  function libraryFrame(frames: readonly WrenDebugFrame[]): string | null {
    const written = frames.find((f) => f.module === "main" || isLibraryModule(f.module));
    if (!written || !isLibraryModule(written.module)) return null;
    const lib = resolved?.libraries.get(written.module);
    const at = lib ? locateLibraryLine(lib, written.line) : null;
    return at ? `${lib!.title} › ${at.module}, line ${at.line}` : written.module;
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
    if (next.reason === "step" && next.unit === null && !libraryFrame(raw.frames)) {
      vm?.debugger?.resume("stepInto");
      return;
    }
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
      const loc = next.unit ? ` at line ${next.line} of ${unitName(next.unit)}` : "";
      // Raised inside a library: say where there, then the call that got it.
      const lib = libraryFrame(raw.frames);
      const where = lib
        ? `In ${lib}, called from ${whereStopped(next)}${loc}.`
        : `In ${whereStopped(next)}${loc}.`;
      const choice = await askRuntimeError({
        title: titleFor(),
        message: next.message ?? "Error",
        where,
        parent: dialogParent(),
        signal: runLifetime.signal,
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

  /** The libraries the project imports (F12), once they are read. */
  let resolved: ResolvedLibraries | null = null;

  async function start(): Promise<void> {
    setState("starting");
    const runnableCode = new Map<string, string>();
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
      const code = runnableFormCode(doc.code, doc.form.name);
      if (code === null) {
        refuse(
          `Compile error: ${doc.form.name}'s class must be declared \`class ${doc.form.name} is Form\`.`,
          id,
          cls.startLine,
        );
        return;
      }
      runnableCode.set(id, code);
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
    // Each UserControl's class on its base class (F15): its instances are
    // made when a form that places one loads.
    const partBoot: BootForm[] = [];
    const circular = selfPlacingUserControl(project);
    if (circular) {
      refuse(
        `${circular.doc.form.name} is placed inside itself, so it could never be built. Remove it from its own surface.`,
        circular.id,
      );
      return;
    }
    for (const { id, doc } of project.userControls) {
      const name = doc.form.name;
      const cls = findClass(outline(doc.code), name);
      const code = cls ? runnableUserControlCode(doc.code, name) : null;
      if (!cls || code === null) {
        refuse(
          `Compile error: ${name}'s class must be declared \`class ${name} is UserControl\`.`,
          id,
          cls?.startLine,
        );
        return;
      }
      runnableCode.set(id, code);
      const userConstructor = cls.members.some(
        (m) => m.kind === "constructor" && m.name === "new" && m.params.length === 0,
      );
      partBoot.push({ id, name, userConstructor, handlers: [], objects: formObjects(doc) });
    }
    const runnable: ProjectDoc = {
      ...project,
      forms: project.forms.map((f) => ({
        id: f.id,
        doc: { ...f.doc, code: runnableCode.get(f.id) ?? f.doc.code },
      })),
      userControls: project.userControls.map((u) => ({
        id: u.id,
        doc: { ...u.doc, code: runnableCode.get(u.id) ?? u.doc.code },
      })),
    };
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
    // Its libraries, and theirs: read now, since the VM loads an import
    // synchronously. One that cannot be used stops the run at its import.
    resolved = await resolveLibraries(project, info.file ?? "", info.readLibrary ?? readVfsText);
    if (over()) return;
    libraryUnits = libraryControlsOf(resolved);
    types = projectControls(project, libraryUnits);
    const bad = resolved.problems[0];
    if (bad) {
      const lib = bad.from ? resolved.libraries.get(bad.from) : null;
      if (bad.from === null) refuse(`Compile error: ${bad.message}`, bad.unit, bad.line);
      else refuse(`Compile error in the library ${lib?.title ?? bad.from}: ${bad.message}`);
      return;
    }
    try {
      const { createVM } = await import("../index.ts");
      const created = await createVM({
        thread: "worker",
        stdlib: true,
        modules: resolved.modules,
        // The project's run-time type checks: an IDE run only, never a made app.
        ...(debugging && project.project.checkTypes ? { checkAnnotations: true } : {}),
        ...(info.file ? { mainPath: info.file } : {}),
        library: preludeSource(
          preludeForms(project.forms),
          preludeForms(project.userControls),
          project.records,
        ),
        methods,
        hosts: {
          bindings: [],
          caller,
          onBindings: (made) => {
            bindings = made;
          },
          callbacks: {
            fire: (id, json) => deliverBlock("fire", id, json),
            release: (id) => deliverBlock("release", id, null),
            adopt: (id) => {
              blockOwners.set(id, current?.id ?? null);
              dbg("block adopted", id, current?.form.name ?? "program");
            },
          },
        },
        write: (text) => {
          const line = outputLine(text);
          if (line !== null && state !== "ended") cb.print({ kind: "stdout", text: line });
        },
        onError: (type, module, line, message) => {
          records.push({ type, module, line, message });
        },
        ...(cb.bindingPushed ? { onPost: bindingPost } : {}),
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

    // Every module and form, exactly as written, as one text — each form's
    // class on its base class (runnableFormCode; same lines).
    const compiled = await interpret(projectSource(runnable).source, false);
    if (over()) return;
    if (compiled.rc !== 0) {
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

    // The Verbs class's statics, reachable by Apps.tell (G3.4).
    if (verbs.size || exportMethods.size) {
      const declared = await interpret(verbsSource(verbs.values(), exportMethods.values()), true);
      if (over()) return;
      if (declared.rc !== 0) {
        cb.output({ kind: "error", text: "The run could not reach its Verbs class." });
        end();
        return;
      }
    }
    const booted = await interpret(bootSource(boot, partBoot), true);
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
    // the first line of the user's own code it runs stops — the form's Load, or
    // Main.run(). A pause() cannot do it: requested between interprets, the
    // next one discards it, and nothing reads it before the first line.
    stepPending = debugging && info.breakAtFirstLine === true;
    // Verb calls made while the run started wait for this, then queue.
    queueMicrotask(() => startupDone());
    // The startup object runs as the first step: the startup form's show()
    // (the form's Load, then its window), or Main.run(). A program that has no
    // form loaded once it returns has ended.
    enqueue(async () => {
      if (state !== "running") return;
      // A document app starts on its files (its document form is the
      // startup object): the ones it was launched with, else its drafts.
      if (docForm && startup === docForm.id) {
        await startDocuments();
        return;
      }
      current = startup === STARTUP_MAIN ? null : (forms.get(startup) ?? null);
      dtrace("startup interpret begins", startup, "stepInto", stepPending);
      const { rc, reports } = await interpret(
        startSource(startup === STARTUP_MAIN ? "main" : { form: startup }),
        true,
      );
      dtrace("startup interpret returned rc", rc);
      // A document app whose startup form is another (a launcher): the
      // files it was launched with open after it.
      if (docForm) await openLaunched();
      if (rc === 0) return;
      const runtime = reports.find((r) => r.kind === "runtime");
      if (runtime)
        await runtimeError(
          runtime,
          startup === STARTUP_MAIN ? " in Main.run()" : ` in ${current?.form.name ?? ""}'s Load`,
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
    windows: () => appWindows(info.app),
    end,
    evaluate,
    watch,
    ended,
    applyCode,
    appliedCode: () => live,
    debug,
    deliver: (intent) => {
      if (over()) return;
      // A document app opens files itself: each in a document window.
      if (docForm && intent.kind === "open") {
        // Before the startup step, it opens them (a cold launch by a file).
        if (launchPaths) launchPaths.push(...intent.paths);
        else for (const path of intent.paths) void openDocumentPath(path);
        return;
      }
      // An invite to a shared document opens a peer window (G7.3).
      if (docForm && docSpec?.share && intent.kind === "url" && intent.rest.startsWith("join?")) {
        if (launchPaths) launchJoins.push(intent.url);
        else enqueue(async () => void (await joinDocumentNow(intent.url)));
        return;
      }
      // An invite for a form's tray Share (F16 § 7.5): the first Share made
      // after this joins it instead of hosting. One that arrives once the
      // form has loaded is reported, not joined (the Share was made at Load).
      if (intent.kind === "url" && intent.rest.startsWith("join?") && hasAnyTrayShare()) {
        pendingTrayInvite = intent.url;
        if (!launchPaths)
          cb.output({
            kind: "error",
            text: "An invite arrived after the form loaded: its Share hosts; put the invite in its Invite row and run again to join.",
          });
        return;
      }
      deliverIntent(program, intent);
    },
    raise,
    newWindow,
    callVerb,
  };
}
