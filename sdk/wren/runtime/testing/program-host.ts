import { defined as checkedInvariant } from "../../invariants.ts";
import { promiseFrom } from "../../../std/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// A project run in its own sandbox: its forms booted on the real Wren VM (a
// main-thread VM, or a worker one with a watchdog) with their controls built
// as runtime.ts builds them and answered by the same generated dispatch and
// the same control host (control-host.ts) — the same prelude, boot, start
// and event sources, the same form lifecycle (load / show / hide / unload)
// and one parked call for each dialog. Forms and code-built windows mount
// in the same sandbox, retaining their actual controls and lifecycle. The
// desktop services are the shared fakes (fakes.ts). The test runner drives
// a program through it, and test-run.ts's `startTestRun` (the runtime's own tests) wraps it. Not
// imported by app code.

import type { TestVM, WrenErrorEvent } from "../../test-vm.ts";
import { YoreError } from "../../../std/errors.ts";
import type {
  InterpretOptions,
  WrenDebugPause,
  WrenDebugger,
  WrenWatchdog,
  WrenWatchdogOptions,
} from "../../types.ts";
import type { RunPause } from "../runtime.ts";
import {
  breakpointLines,
  passesThrough,
  runPauseOf,
  stepsOn,
  type ProgramLines,
} from "../debug-lines.ts";
import { ProgramFailure, ProgramStopped } from "./program-failure.ts";
import {
  createFakes,
  notSettled,
  SETTLE_ROUNDS,
  type Fakes,
  type FakeTimerHost,
  type PrintedDocument,
} from "./fakes.ts";
import type { TestRoomHub } from "../test-rooms.ts";
import type { TestMailbox } from "../test-mail.ts";
import type { TestChatHub } from "../test-chat.ts";
import type { TestSessionHub } from "../test-session.ts";
import type { TestShelf } from "../test-shelf.ts";
import type { TestSharing } from "../test-sharing.ts";
import type { TimeReader } from "../../../system/time-format/internal/clock-text.ts";
import type { WindowDocument } from "../../../gui/internal/document.ts";
import type { PrintOptions, Window } from "../../../gui/toolkit.ts";
import { type AnyControlInstance, type PropValue } from "../controls/registry.ts";
import {
  libraryControlsOf,
  projectControls,
  registryUserControls,
} from "../controls/project-controls.ts";
import { builtinControlType, containerControlType } from "../controls/registry.ts";
/** A UserControl's surface is read as the plain container it is. */
const CONTAINER_KIND = containerControlType();
import type { JsonValue } from "../../../std/json-value.ts";
import { findClass, outline } from "../code-model.ts";
import {
  abandonAsks,
  answersAsk,
  deliverIntent,
  type ProgramIntent,
  type ProgramTerminal,
} from "../../../system/program/internal/program.ts";
import { prepareProgram } from "../program-source.ts";
import { ProgramSession, type SessionForm } from "../program-session.ts";
import { copyObjectId, docFormId, isDefaultCopy } from "../form-copies.ts";
import { programErrorText, startSource, type ObjectRef } from "../prelude.ts";
import { STARTUP_MAIN, projectResource, type ProjectDoc } from "../project-model.ts";
import {
  flowOfControl,
  outlineTree,
  slotOf,
  type ControlSpec,
  type WindowDoc,
  type OutlineEntry,
} from "../form-model.ts";
import { Widget } from "../../../gui/toolkit.ts";
import { type PaintSurface, paintSurfaceNames, paintSurfaceOf } from "../paint-surface.ts";
import { eventOf } from "../../bindings/define.ts";
import {
  registerSurface,
  unregisterSurface,
  replayPicture,
} from "../../../platform/drawing/surfaces.ts";
import {
  RecordingSurface,
  replayCommands,
  type PainterCommand,
} from "../../../platform/drawing/recording-surface.ts";
import type { DrawingSurfaceSize } from "../../../platform/drawing/thread.ts";
import { makePainter } from "../../../gui/internal/painters.ts";
import { RecordingRenderer, type WidgetNode } from "../../../gui/widget-kernel.ts";
import type { HostBindings } from "../../bindings/dispatch.ts";
import {
  wrapWidget,
  wrapWindow,
  bindings as toolkitBindings,
} from "../../generated/gui/toolkit/host.ts";
import { Window as WindowDesc } from "../../generated/gui/toolkit/Window.ts";
import { constructorsOf, type ClassConstructorsImpl } from "../../bindings/define.ts";
import { designTypeOf } from "../controls/widget-control.ts";
import { bindProgramHistory } from "../../../system/windows/internal/program-history.ts";
import type { Menu } from "../../../gui/internal/menu-tree.ts";
import {
  onKeptWindowClosed,
  windowsKeptOpen,
  type WindowShowRequest,
} from "../../../gui/internal/window-presenter.ts";
import { endSandbox, runSandbox } from "./sandbox.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { answeringMeasures } from "../../../gui/internal/sandbox-environment.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import type { WidgetEvent } from "../../../platform/renderer/types.ts";
import type { RefuseUnfaked } from "../../types.ts";
import type { RichTextEmbedClick } from "../../../platform/renderer/rich-text-contract.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";

/** Recording surfaces' ids (`TestRun.paint`): far from any real surface's,
 *  and never reused while the process runs, since the registry is the
 *  thread's. */
let nextRecordingSurface = 1_000_000;

/** How long a settle waits for blocks answered early into the program's
 *  waiting Terminal.readLine to return (`inputWaitSettled`). */
const INPUT_WAIT_LIMIT_MS = 10_000;

export interface TestRunOptions {
  /** Keep showDialog parked for tests that deliver its events in separate turns. */
  readonly holdDialogs?: boolean;
  /** Time each Repeater update into the output, as `yore.wrench.rowsDebug`
   *  does in Wrench (`[wrench-rows]`). */
  readonly rowsDebug?: boolean;
  /** Input and arguments for a terminal project under the in-memory runner. */
  readonly terminal?: {
    readonly args?: readonly string[];
    readonly lines?: readonly string[];
  };
  /** What the Dialog calls that ask return, in order: confirm (true once
   *  they run out), prompt / show / openFile / saveFile / pickColor /
   *  pickFont (null once they run out; show's default is its first button).
   *  alert asks nothing and takes none. */
  readonly answers?: unknown[];
  /** The files Files.read/exists/write see, by path. Mutated by Files.write. */
  readonly files?: Map<string, string>;
  /** The YoreNet this run is a peer on, and its peer id: share a hub
   *  between two runs and their rooms meet (default: a network of its own). */
  readonly network?: { readonly hub: TestRoomHub; readonly peer: string };
  /** The screen name Identity.me() reports ("Ada" when none). */
  readonly screenName?: string;
  /** The mailbox Mail reads and sends through (default: an empty one of the user's). */
  readonly mailbox?: TestMailbox;
  /** The chat network (default: one of its own); two runs sharing one chat with each other. */
  readonly chat?: TestChatHub;
  /** The YoreLink network (default: one of its own); two runs sharing one are in each other's sessions. */
  readonly sessions?: TestSessionHub;
  /** The package catalog and synced folders (default: a shelf of its own). */
  readonly shelf?: TestShelf;
  /** What the desktop shares with its neighbors (default: a record of its own). */
  readonly sharing?: TestSharing;
  /** The files beside the project Program.resource reads, by name (absent:
   *  the program has no project folder, NO_RESOURCES). */
  readonly resources?: ReadonlyMap<string, Uint8Array>;
  /** What Http.fetch finds, by URL (any other URL is a 404). */
  readonly web?: ReadonlyMap<string, string>;
  /** Start as Step Into from design does (runtime.ts's breakAtFirstLine):
   *  a worker VM with a debugger, the startup interpret armed as a step.
   *  Each stop calls this; it must resume, or the start never returns. */
  readonly stepInto?: (pause: WrenDebugPause, debug: WrenDebugger) => void;
  /** The project's own file (runtime.ts's RunInfo.file): relative library
   *  imports resolve against it. */
  readonly file?: string;
  /** The library projects its imports may name, by absolute path (F12). */
  readonly libraries?: ReadonlyMap<string, string>;
  /** What `Apps.tell(app, verb, args)` answers (an add-in telling Wrench
   *  what to do); throw to fail the call. Absent: every tell fails. */
  readonly apps?: (app: string, verb: string, args: unknown) => unknown;
  /** Launch a document app with this file from `files`. Without a path,
   *  its generated kind restores or creates a draft, as on the desktop. */
  readonly documentPath?: string;
}

export type { PrintedDocument };

export interface TestRun {
  readonly vm: TestVM;
  /** The document the document form's window shows (a document app), once
   *  the form is made; its saves land in `files`. */
  document(form?: string): WindowDocument | null;
  /** Every Dialog's message ("? message" for a prompt), in order. */
  readonly messages: readonly string[];
  /** What Clipboard.write put on the clipboard (Clipboard.read reads it). */
  readonly clipboard: { text: string };
  /** Form method calls that reached the host ([form id, name, args]). */
  readonly calls: unknown[][];
  /** Documents Printer.print sent (one with nothing on it prints nothing). */
  readonly printed: readonly PrintedDocument[];
  /** Every Audio.tone, in the order played: its options as the script gave them. */
  readonly tones: readonly Record<string, unknown>[];
  /** The audio clock Audio.now reads (seconds); set it to move time on. */
  readonly audio: { now: number };
  /** What `this.print()` printed: [form id, the options the print used]. */
  printedForms(): [string, PrintOptions][];
  /** The live Timers.every/after timers, in the order made (formId: the form
   *  whose code made it). Nothing ticks by itself: see `tick`. */
  timers(): {
    readonly id: number;
    readonly kind: "every" | "after" | "timer";
    readonly ms: number;
    readonly enabled: boolean;
    readonly formId: string | null;
  }[];
  /** One tick of timer `id` (as its timeout firing would): runs its block. */
  tick(id: number): Promise<number>;
  /** Another program writes a file: `files` takes it and every Files.watch
   *  over its folder hears a write at the path. */
  writeFile(path: string, text: string): Promise<void>;
  /** A tray Store's history as its form's window shows it (F16 § 10.5,
   *  its UndoHistory's timeline): null until the form has one. */
  storeHistory(formId: string): unknown;
  /** One frame of a Canvas, by control name: its form's Paint handler runs
   *  with a Painter that records instead of drawing, and what it drew comes
   *  back, one value per Painter call. The painter's size is the canvas's
   *  backing when the program fixed one (density 1), else its laid-out or
   *  placed size, unless `size` says otherwise. Frames come only when a test
   *  asks: `animate` and `refresh()` ask for none here. Only the form's
   *  handler runs (an `onPaint {|e| … }` block of the program's does not).
   *  Rejects with the VM's errors when the handler fails. */
  paint(name: string, size?: Partial<DrawingSurfaceSize>): Promise<readonly PainterCommand[]>;
  /** `paint`, after the canvas's Update handler has run with `elapsed`
   *  seconds (and `now` advanced by as much on the run's own clock), as an
   *  animated canvas's frame is. */
  frame(
    name: string,
    elapsed: number,
    size?: Partial<DrawingSurfaceSize>,
  ): Promise<readonly PainterCommand[]>;
  /** Run one event (on the form a control belongs to, or `Form` of a form
   *  named `form` — the first form when none is named) the way runtime.ts
   *  does: the form's method for it (the designer's pick, else the
   *  default), then a closure. `data` is what the Event carries beyond its
   *  type (`{ key: "Enter", serial: 1 }`). `object` is a control's name, or
   *  the id of one code made. The startup form's Load has already run. */
  fire(object: string, event: string, data?: object, form?: string): Promise<number>;
  /** The serials whose Event had preventDefault() called (held keys). */
  /** The windows code built with `Window.new()` and showed, in order, each
   *  mounted on a RecordingRenderer as the desktop would mount it. */
  readonly windows: readonly {
    readonly window: Window;
    readonly request: WindowShowRequest;
  }[];
  /** Send toolkit input into a shown window (the widget `event.id` is in),
   *  as its renderer would, then run the blocks it fired. */
  emit(event: WidgetEvent): Promise<number>;
  /** A mouse click on a widget in a shown window, or on a loaded form's
   *  control (by name or id) — a checkbox's through the shared check
   *  executor, as a real click — then the blocks and handlers it fired.
   *  `withPointer` sends the primary button's pointer-down first, as a real
   *  mouse does (a list that picks on press picks then). */
  click(widget: WidgetNode | string, withPointer?: boolean): Promise<number>;
  /** The ids of a form's controls in Tab order — its Group `group`, or all
   *  of them (`this.group` / `this.controls`), those code made included. */
  controls(form: string, group?: string): string[];
  /** Queue input for a dialog's next parked wait. A dialog with no queued
   *  driver action settles in this forgiving test host. */
  modal(object: string, event: string, data?: object, form?: string): void;
  /** Queue a click on a form window's close button while a dialog waits. */
  modalClose(form: string): void;
  /** Queue something the user does while a modal form waits (typing into
   *  it): it runs at the next parked wait. */
  modalDo(action: () => void): void;
  /** A control's current value (by name, or by id for one code made). */
  get(name: string, key: string): PropValue;
  /** A control's widget as the Wren side names it (a drag's source or
   *  target), by name or id. */
  ref(name: string): ObjectRef;
  /** The actual Form, holding the controls its Wren built. */
  formBox(form: string): Widget;
  /** What the user typing / picking writes back. */
  type(name: string, key: string, value: PropValue): void;
  /** The user types `text` into a text control (by name or id): its value,
   *  then the input event its widget reports — what a linked cell hears —
   *  then the blocks and handlers it fired. */
  input(name: string, text: string): Promise<number>;
  /** Run a form command (by its name) on its window, the way the palette,
   *  its key or a toolbar button does; then its handler and blocks. */
  command(name: string): Promise<number>;
  /** Pick a row (by its text) in the last popup code asked for; then the
   *  handlers and blocks it ran. */
  menu(text: string): Promise<number>;
  /** The toolkit Form `form` (the startup instance when none is named) runs in:
   *  its window, with the form's commands, toolbar and title list. */
  formWindow(form?: string): Window;
  /** Every popupMenu code asked for: [form id, the menu, x, y]. */
  readonly popups: [string, Menu, number | null, number | null][];
  /** Names of live shown forms, once per name in first-instance adoption order. */
  shown(): string[];
  /** Names of live loaded forms, once per name in first-instance adoption order. */
  loaded(): string[];
  /** A launch from the desktop (a file, a URL, a relaunch), as a made app's
   *  host hands it over; then the blocks it fired. */
  deliver(intent: ProgramIntent): Promise<number>;
  /** `Apps.tell(app, verb, args)` on the program (runtime.ts's callVerb):
   *  its `Verbs.<verb>(args)`'s answer. */
  tell(verb: string, args?: unknown): Promise<unknown>;
  /** A document app's Export (runtime.ts's callExport): its
   *  `Exports.<format>(value)`'s answer. */
  exportAs(format: string, value: unknown): Promise<unknown>;
  /** The copies of forms their classes made (`Note.new(path)`), in order;
   *  a copy closed and made again is a new one. (A copy's key is its
   *  Wren's: `Forms.find(Note, key)`.) */
  copies(): {
    readonly id: string;
    readonly name: string;
    readonly loaded: boolean;
    readonly shown: boolean;
  }[];
  /** Property `key` (its text by default) of control `name` on run form
   *  `formId` (a copy's included). */
  controlOf(formId: string, name: string, key?: string): PropValue;
  /** A Repeater's rows now (by the Repeater's name), in order: each row's
   *  controls' ids by their template names (`fire(rows[0].removeButton,
   *  "Click")`, `get(rows[1].doneBox, "checked")`). */
  rows(repeater: string): Record<string, string>[];
  /** Wait for every interpret the program's events and blocks queued (a
   *  Repeater asks for the rows it shows after its Items change); the
   *  first failure's result code. */
  settled(): Promise<number>;
}

/** Debugging the program a test drives (Debug Test): the stop's controls. */
export interface ProgramDebug {
  /** The program VM's debugger (resume, evaluate, children, pause). */
  readonly debugger: WrenDebugger;
  /** Replace the breakpoints, per form or module id (others are ignored). */
  setBreakpoints(byUnit: ReadonlyMap<string, readonly number[]>): void;
}

/** `ProgramHostOptions.debug`. */
export interface ProgramDebugOptions {
  /** The breakpoints per form or module id (that file's own lines), read
   *  when the project compiles; ids the program has no file for (a test
   *  file's) are ignored. Later edits go through `ProgramDebug`. */
  breakpoints(): ReadonlyMap<string, readonly number[]>;
  /** Asked as each of the program's runs starts (an event, a block, a
   *  timer, its startup — not the project's compile): true starts it as
   *  Step Into, so it stops at the first line of the program's own code it
   *  reaches (Debug Test's Step Into on a driver call). */
  stepInto?(): boolean;
  /** The debugger is in place, before any of the project's code runs:
   *  breakpoint edits from now on go through `debug`. */
  ready?(debug: ProgramDebug): void;
  /** The program stopped — a breakpoint, a step, or an error nothing
   *  catches — in its files' own lines, as a Run's stop reads. It waits
   *  until `debug.debugger.resume(…)`. An error stop is the `stop` of the
   *  `ProgramFailure` the step it fails throws. */
  onPause(pause: RunPause, debug: ProgramDebug): void;
}

export interface ProgramHostOptions extends TestRunOptions {
  /** The desktop services the program sees (default: fakes of its own, made
   *  from this run's seeds — `answers`, `files`, `web`, the hubs — with
   *  unanswered dialogs and unknown URLs given their defaults). When given,
   *  those seeds are ignored: the caller seeded the fakes. */
  readonly fakes?: Fakes;
  /** `FakeOptions.timeReader`, for the fakes made here. */
  readonly timeReader?: TimeReader;
  /** The VM's thread: "worker" by default when `stepInto`, `debug` or a
   *  watchdog is given (they need it), else "main". */
  readonly thread?: "main" | "worker";
  /** Debug the program as a Run is debugged: every interpret runs under
   *  the debugger, so a breakpoint in a form's or module's code stops, and
   *  so does a runtime error nothing catches (before it fails its step).
   *  A step that lands in a form's generated base class steps on. Not with
   *  `stepInto`. */
  readonly debug?: ProgramDebugOptions;
  /** End or wait on a handler that computes without yielding (a worker VM). */
  readonly watchdog?: WrenWatchdogOptions;
  /** Boot this form (by name) instead of the project's startup object. */
  readonly startup?: { readonly form: string };
  /** Boot the `startup` form as far as its bound rows and stop: its
   *  UserControls and tray are made and `bindings_()` has run, but its Load
   *  never does and the form is never shown (design-preview.ts reads the
   *  bound rows from there). Needs `startup` (it throws without). */
  readonly stopBeforeLoad?: boolean;
  /** Fail closed (`VMHosts.refuseUnfaked`): a service the fakes do not
   *  replace answers every member with an error rather than reaching the
   *  real service. `"all"` is the design-time preview's, `"desktop"` the
   *  Tests panel's (`system/` and `net/`; its widgets act on the host's own
   *  UI environment whatever the option). Off by
   *  default, so a caller that runs a program for its own sake (the engine's
   *  own tests, the test-only `startTestRun`) is unchanged. */
  readonly refuseUnfaked?: RefuseUnfaked;
  /** The VM exists and is initialised (its worker spawn and stdlib load are
   *  over), before any of the project's code compiles or runs. */
  readonly onVmReady?: () => void;
  /** A bound row's formula failed: the designer's form id and the binding's
   *  label (`status.Text`), before the formula's error is the run's. A
   *  preview's isolated bindings (`stopBeforeLoad`) also give the error's
   *  text, and the boot goes on. */
  readonly onBindingFailed?: (formId: string, label: string, message?: string) => void;
  /** Attach a `Main.run()` startup to the fakes' terminal (a terminal
   *  project under the test runner): its args are the terminal's, what it
   *  writes is the terminal's output, and `Terminal.readLine` waits for a
   *  line the test types (`fakes.terminal.type`) instead of answering
   *  `terminal.lines`. The start then resolves once the program waits for
   *  input or has ended, and the program has ended when Main.run() has
   *  (not before, though it shows no window). A failing Main.run() ends it
   *  with exit code 1 rather than failing the start. Ignored for a form
   *  startup. */
  readonly attachTerminal?: boolean;
  /** End the session, as runtime.ts does, once idle with no loaded form
   *  or kept window. Its VM and subscriptions end; observations remain.
   *  Off by default: a test of a
   *  program that never shows a window still runs its timers. */
  readonly endWhenClosed?: boolean;
  /** The program's lifetime: aborting it ends the host — one still booting
   *  tears down as soon as it can (a startup parked in a host call at
   *  once) and its start rejects; one already running is disposed. A
   *  main-thread VM parked in a host call keeps the page's main-thread Wren
   *  busy even after it is disposed: give a worker `thread` where a boot may
   *  be abandoned (the test runner does). */
  readonly signal?: AbortSignal;
  /** Hears everything the program's System.print/write writes, as it is
   *  written (the VM's `output()` keeps it too). */
  readonly write?: (text: string) => void;
}

/** The host's VM, its output and errors captured. */
export interface ProgramVM {
  readonly id: number;
  /** Wren result code: 0 ok, 1 compile error, 2 runtime error. */
  interpret: TestVM["interpret"];
  /** WrenVM.evaluateValue: an expression's value at the top level. */
  evaluateValue: TestVM["evaluateValue"];
  /** Everything written so far, concatenated. */
  output(): string;
  errors(): WrenErrorEvent[];
  /** Drop captured output and errors, keeping the VM alive. */
  reset(): void;
  /** Reseed unseeded `Random.new()`s (WrenVM.setRandomSeed). */
  setRandomSeed(seed: number): Promise<void>;
  /** Settles once the VM's thread is gone. */
  dispose(): Promise<void>;
  /** Present when started with `stepInto` or `debug`. */
  readonly debugger?: WrenDebugger;
  /** Present when started with a `watchdog`. */
  readonly watchdog?: WrenWatchdog;
}

/** One adopted Form instance. Its run id may be reused after it closes;
 *  the window identity distinguishes that replacement from this instance. */
export interface ProgramFormTarget {
  readonly id: string;
  readonly name: string;
  readonly window: Window;
}

/** A running program, driven as its user would. */
export interface ProgramHost extends Omit<TestRun, "vm"> {
  readonly vm: ProgramVM;
  /** Started with `debug`: its stop controls (breakpoints included); else null. */
  readonly debug: ProgramDebug | null;
  /** The debugger stop at which one of these error records (from `vm.errors()`)
   *  was already shown, or null: what a `ProgramFailure` carries. */
  shownStop(events: readonly WrenErrorEvent[]): RunPause | null;
  /** The desktop services the program sees. */
  readonly fakes: Fakes;
  /** The program's own UI environment (testing/sandbox.ts): what it shows
   *  and opens is mounted there, never on the page's desktop. */
  readonly environment: UiEnvironment;
  /** The name of the control a driver last touched (`click`, `input`,
   *  `type`, `fire` on a control); null before any. */
  focusedControl(): string | null;
  /** Whether a program host call is parked, for tests that deliver an event into it. */
  parked(): boolean;
  /** The form `name`'s id; throws when the project has none. */
  formId(name: string): string;
  /** Resolve a live form by name or exact run id. */
  formTarget(name: string): ProgramFormTarget;
  /** Whether this exact adopted instance still belongs to the session. */
  currentFormTarget(target: ProgramFormTarget): boolean;
  shownForms(): readonly ProgramFormTarget[];
  startupTarget(): ProgramFormTarget;
  /** The id of the control named `name` on run form `formId`; null when it
   *  has none. */
  controlId(name: string, formId: string): string | null;
  /** The container control `id` was designed in (its ControlSpec.parent),
   *  or null when it sits on the form itself. */
  parentOf(id: string): { readonly id: string; readonly name: string } | null;
  /** A control's widget, by id or name. */
  widget(id: string): Widget;
  /** Show form `name` on the running program (loading it first if need
   *  be), then settle what that started. */
  showForm(name: string): Promise<number>;
  /** The name of the form the program started with (for a `main` startup,
   *  the first form shown, else the project's first); throws when the
   *  project has no forms. */
  startupForm(): string;
  /** Close form `form` (the project's first when none is named) as its
   *  window's close button does, then settle what that started. */
  close(form?: string): Promise<number>;
  /** Whether the window code showed at `index` (in `windows`) is still
   *  open: shown and not closed with `closeWindow`. */
  windowOpen(index: number): boolean;
  /** Press the close box of the window code showed at `index`, including
   *  its close request, cancellation and Form Unload; then settle what ran. */
  closeWindow(index: number): Promise<number>;
  /** Whether the program has ended (runtime.ts's rule): no form left
   *  loaded, no window kept open and no execution pending. A hidden window
   *  still keeps it running until it closes. */
  hasEnded(): boolean;
  /** `paint` (by name or id) at the canvas's own size, with that size:
   *  the frame's commands and the painter's width and height. */
  paintSized(name: string): Promise<PaintedFrame>;
  /** Form `formName` as one frame at its designed size: its window colour,
   *  then each shown control that draws — a Canvas with a Paint handler
   *  (its frame, as `paintSized`) or a Shape (its figure at the control's
   *  size) — clipped to its place, in the designed order (a container
   *  before what it holds). Not drawn: controls a container lays out (a
   *  Row, a Column) or holds in a slot (a SplitView's pane), whose places
   *  are the layout's, the parts inside a UserControl, and controls the
   *  program made at run time (the designed controls are walked; their
   *  places and visibility are live). */
  formSnapshot(formName: string): Promise<PaintedFrame>;
  /** End the program: the VM, its timers, its UI environment. */
  dispose(): Promise<void>;
}

/** One frame of a Canvas (`ProgramHost.paintSized`): what its Paint handler
 *  drew, and the painter's size. */
export interface PaintedFrame {
  readonly commands: readonly PainterCommand[];
  readonly width: number;
  readonly height: number;
}

/** One control of the test run: its instance, built as runtime.ts builds
 *  it (its widget holds where it is), and the form it is on. */
interface TestControl {
  readonly spec: ControlSpec;
  readonly instance: AnyControlInstance;
  /** The form it is on (null: made with new() and not added, or removed). */
  formId: string | null;
  /** Whose class handles its events: its form's, or — a UserControl's
   *  own control — that UserControl's (its id). */
  readonly owner?: string;
}

/** A settle or interpret refused because an attached Main.run() is still
 *  running (`attachTerminal`): what it waits for could only run after. */
class WaitingForInputError extends Error {}

/** One step of a dotted control name: a control, or a list's row. */
const PATH_STEP = /^([^[\]]+)(?:\[(\d+)\])?$/;

/** Compile the project, boot every form, run the startup object (or the
 *  form `opts.startup` names). */
export async function startProgramHost(
  p: ProjectDoc,
  opts: ProgramHostOptions = {},
): Promise<ProgramHost> {
  if (opts.stopBeforeLoad && !opts.startup)
    throw new Error("stopBeforeLoad needs the form to stop at: pass `startup: { form }`.");
  // Refused before anything is in place (the UI environment below included).
  if (opts.stepInto && opts.debug)
    throw new Error("program host: stepInto and debug are exclusive");
  if (opts.startup) designFormOf(opts.startup.form);
  const startFormId: string | null = opts.startup
    ? designFormOf(opts.startup.form)
    : p.project.startup === STARTUP_MAIN
      ? null
      : p.project.startup;
  const preparation = await prepareProgram(p, {
    file: opts.file,
    readLibrary: (path) => promiseFrom(() => opts.libraries?.get(path) ?? null),
    presentation: { rowsDebug: opts.rowsDebug === true },
    start: opts.startup
      ? {
          kind: opts.stopBeforeLoad ? "preview" : "form",
          id: requireFixture(startFormId, "expected startFormId"),
        }
      : { kind: "application" },
  });
  if (!preparation.ok) {
    const problem = preparation.problem;
    throw new Error(
      problem.kind === "library"
        ? `libraries: ${problem.problems.map((p) => p.message).join("; ")}`
        : `project did not compile: ${problem.message}`,
    );
  }
  const prepared = preparation.program;
  const resolved = prepared.resolved;
  const signal = opts.signal;
  const stoppedError = () => new ProgramStopped();
  // Ended before anything is in place: nothing to undo.
  if (signal?.aborted) throw stoppedError();
  const libraryUnits = libraryControlsOf(resolved);
  const types = projectControls(p, libraryUnits);
  // The controls its Wren built, read off the forms when first asked after
  // a build (reindex, below).
  class Live<K, V> extends Map<K, V> {
    override get(key: K): V | undefined {
      reindex();
      return super.get(key);
    }
    override has(key: K): boolean {
      reindex();
      return super.has(key);
    }
    override values(): MapIterator<V> {
      reindex();
      return super.values();
    }
    override entries(): MapIterator<[K, V]> {
      reindex();
      return super.entries();
    }
    override [Symbol.iterator](): MapIterator<[K, V]> {
      return this.entries();
    }
  }
  class LiveWeak<K extends object, V> extends WeakMap<K, V> {
    override get(key: K): V | undefined {
      reindex();
      return super.get(key);
    }
  }
  const all = new Live<string, TestControl>();
  const byWidget = new LiveWeak<Widget, TestControl>();
  const byName = new Live<string, ControlSpec>();
  const keep = (c: TestControl) => {
    all.set(c.spec.id, c);
    byWidget.set(c.instance.widget, c);
  };
  // The desktop services (files, dialogs, clock, timers, Http, audio, …) are
  // the shared fakes; this host owns firing a timer (below).
  const fakes =
    opts.fakes ??
    createFakes({
      answers: opts.answers,
      files: opts.files,
      web: opts.web,
      network: opts.network,
      mailbox: opts.mailbox,
      chat: opts.chat,
      sessions: opts.sessions,
      shelf: opts.shelf,
      sharing: opts.sharing,
      screenName: opts.screenName,
      timeReader: opts.timeReader,
      apps: opts.apps,
      strictDialogs: false,
      strictHttp: false,
    });
  // The program's own UI environment (testing/sandbox.ts): its forms'
  // controls are mounted in it, the windows code builds (`Window.new()…show()`)
  // are shown in it — each on a RecordingRenderer of its own, so a test can
  // read the tree and send it input (`emit`) — and its floating surfaces open
  // on it. Nothing it shows or keeps reaches the page's desktop.
  const windows: {
    window: Window;
    request: WindowShowRequest;
    renderer: RecordingRenderer;
  }[] = [];
  const formRenderers = new Map<string, RecordingRenderer>();
  const trees = new Map<string, RecordingRenderer["mounts"][number]>();
  /** The actual Forms constructed by the program, keyed by their run ids. */
  const formHosts = new Map<string, Window>();
  const formTargets = new WeakMap<Window, ProgramFormTarget>();
  let startupTarget: ProgramFormTarget | null = null;
  const fidOf = new WeakMap<Window, string>();
  const dialogDrivers = new WeakMap<Window, () => void>();
  const sandboxRun = runSandbox(fakes.files, (shown) => {
    const fid = fidOf.get(shown.window);
    if (fid !== undefined) {
      formRenderers.set(fid, shown.renderer);
      trees.set(
        fid,
        requireFixture(shown.renderer.mounts.at(-1), "expected shown.renderer.mounts.at(-1)"),
      );
      queueMicrotask(() => dialogDrivers.get(shown.window)?.());
    } else windows.push(shown);
  });
  const sandbox = sandboxRun.environment;
  /** The sandbox's own renderer, when a floating surface it opened (a
   *  popover, an open drop-down's list) holds the widget: it is on screen
   *  there, outside every window and form. */
  const floatingWith = (widget: WidgetNode): RecordingRenderer["mounts"][number] | null => {
    let top = widget;
    while (top.parent) top = top.parent;
    if (widget.lifecycle !== "mounted") return null;
    return sandboxRun.renderer.mounts.find((tree) => tree.root.id === top.id) ?? null;
  };
  /** Observe the controls where the real Form built them. Never reparent
   *  them into a stand-in: their Window, input routing and disposal are
   *  the same ones a shipped program uses. Only a design preview mounts a
   *  form without showing it (it deliberately stops before Load). */
  function syncBuilt(): void {
    indexed = false;
    for (const [fid, host] of formHosts) {
      if (opts.stopBeforeLoad && host.childNodes.length && !trees.has(fid)) {
        const renderer = answeringMeasures(new RecordingRenderer());
        sandbox.ownMount(host, widgetKernel(host).mount(renderer, `preview:${fid}`, sandbox));
        formRenderers.set(fid, renderer);
        trees.set(fid, requireFixture(renderer.mounts.at(-1), "expected renderer.mounts.at(-1)"));
      }
    }
  }
  /** Forget the closed form's observation state; the Form itself owns and
   *  disposes its controls. */
  function dropBuilt(formId: string): void {
    formRenderers.delete(formId);
    trees.delete(formId);
    for (const [id, c] of Map.prototype.entries.call(all) as MapIterator<[string, TestControl]>)
      if (c.formId === formId && !id.startsWith("rt_")) all.delete(id);
    indexed = false;
  }
  // ── The controls, as each form's Wren built them ─────────────────────────
  // Every designed control carries `controlId("<form>/<id>")`
  // (control-source.ts): a UserControl's controls `<form>/<placing id>/<id>`,
  // a Repeater row's `<id>@<row>`. The index reads them off the mounted
  // forms whenever it is asked after something was built.
  let indexed = false;
  /** Which UserControl a control type is. */
  const unitOf = (type: string) =>
    registryUserControls(p, libraryUnits).find((u) => u.doc.form.name === type) ?? null;
  /** The designed control `local` (a path of ids under a form) is. */
  function specAt(doc: WindowDoc, local: string): ControlSpec | null {
    const [head, ...rest] = local.split("/");
    const spec = doc.controls.find(
      (c) => c.id === checkedInvariant(head, "required head").replace(/@.*$/, ""),
    );
    if (!spec || !rest.length) return spec ?? null;
    const unit = unitOf(spec.type);
    return unit ? specAt(unit.doc, rest.join("/")) : null;
  }
  function reindex(): void {
    if (indexed) return;
    indexed = true;
    try {
      const seen = new Set<string>();
      byName.clear();
      for (const [formId, root] of formHosts) {
        if (!root.childNodes.length) continue;
        const doc = requireFixture(forms.get(formId), "expected forms.get(formId)").doc;
        const walk = (node: WidgetNode) => {
          const elementId = node instanceof Widget ? node.getControlId() : "";
          if (node instanceof Widget && elementId.startsWith(`${formId}/`)) {
            const local = elementId.slice(formId.length + 1);
            const id = copyObjectId(formId, local);
            seen.add(id);
            const spec = local.startsWith("rt_") ? madeSpec(node, local) : specAt(doc, local);
            const known = all.get(id);
            if (known && known.instance.widget === node) known.formId = formId;
            else if (spec) {
              const kind = types.has(spec.type) ? types.type(spec.type) : null;
              const instance = (
                kind?.observe ??
                requireFixture(
                  CONTAINER_KIND.observe,
                  "program-host.ts: expected CONTAINER_KIND.observe",
                )
              )(node, spec.props);
              keep({ spec: { ...spec, id }, instance, formId, owner: ownerAt(formId, doc, local) });
              if (local.includes("@")) rowControls.add(id);
              if (local.includes("/")) partControls.add(id);
            }
            // Rebuild aliases even for controls observed before startup chose
            // its document copy. Every alias names that copy's actual id.
            const observed = all.get(id)?.spec;
            if (
              (isDefaultCopy(formId) || startupTarget?.window === root) &&
              observed?.name &&
              !/[@/]/.test(local)
            ) {
              const qualified = `${doc.form.name}.${observed.name}`;
              if (isDefaultCopy(formId) || !byName.has(qualified)) byName.set(qualified, observed);
              if (startupTarget?.window === root || !byName.has(observed.name))
                byName.set(observed.name, observed);
            }
          }
          for (const child of childrenOf(node)) walk(child);
        };
        walk(root);
        // A control the form offered to its toolbar is in the window's frame,
        // beside the content, while the toolbar shows it.
        for (const item of root.toolbarItems()) {
          const content = item.getContent();
          if (content?.parent) walk(content);
        }
      }
      // A control code took off its form (this.remove) is on none.
      for (const c of Map.prototype.values.call(all) as MapIterator<TestControl>)
        if (!seen.has(c.spec.id)) c.formId = null;
    } catch (error) {
      indexed = false;
      throw error;
    }
  }
  /** Whose class handles the events of the control `local` names: the
   *  innermost UserControl on its path, else the form. */
  function ownerAt(formId: string, doc: WindowDoc, local: string): string {
    const path = local.split("/");
    let owner = formId;
    let at: WindowDoc = doc;
    for (const step of path.slice(0, -1)) {
      const spec = at.controls.find((c) => c.id === step.replace(/@.*$/, ""));
      const unit = spec ? unitOf(spec.type) : null;
      if (!unit) break;
      owner = unit.id;
      at = unit.doc;
    }
    return owner;
  }
  /** A control code made and added (`Button.new()`, this.add): its type
   *  and where it is now, after every designed control in Tab order. */
  function madeSpec(widget: Widget, local: string): ControlSpec | null {
    const type = designTypeOf(widget);
    if (!type) return null;
    return {
      id: local,
      type,
      name: "",
      x: widget.getLeft(),
      y: widget.getTop(),
      width: widget.getWidth(),
      height: widget.getHeight(),
      tabIndex: 100000 + Number(local.slice(3)),
      props: {},
    };
  }
  /** A widget's children: the mounted tree (a list's rows on request are
   *  in it while they are built, inside the list's own boxes). */
  const childrenOf = (node: WidgetNode): readonly WidgetNode[] => node.childNodes;
  /** Row controls (a Repeater row's) and a UserControl's own controls. */
  const rowControls = new Set<string>();
  const partControls = new Set<string>();
  const forms = new Map<string, { readonly id: string; readonly doc: WindowDoc }>(
    p.forms.map((f) => [f.id, f]),
  );
  /** An ask's answer once the program has settled; one its handler left
   *  unanswered (it failed, or never answered) fails, with the errors. */
  async function answered(what: string, asked: Promise<JsonValue>): Promise<unknown> {
    let result: { value: JsonValue } | { error: unknown } | null = null;
    asked.then(
      (value) => void (result = { value }),
      (error: unknown) => void (result = { error }),
    );
    await settled();
    await Promise.resolve();
    const got = result as { value: JsonValue } | { error: unknown } | null;
    if (got && "value" in got) return got.value;
    if (got) throw got.error;
    abandonAsks(program, () => new Error(`${what} did not answer`));
    throw new Error(`${what} failed: ${JSON.stringify(vm.errors())}`);
  }
  // Every instance method of each form's class (runtime.ts's handlerTable).
  const handlers = new Map(
    [...p.forms, ...p.userControls, ...libraryUnits].map((f) => {
      const table = new Map<string, number>();
      for (const m of findClass(outline(f.doc.code), f.doc.form.name)?.members ?? [])
        if (m.kind === "method" && !table.has(m.name)) table.set(m.name, m.params.length);
      return [f.id, table] as const;
    }),
  );
  let bindings: HostBindings | null = null;
  function widgetRef(c: TestControl): ObjectRef {
    return requireFixture(bindings, "program-host.ts:850: expected bindings").ref(
      wrapWidget.wrap(c.instance.widget),
    ) as ObjectRef;
  }
  const idOf = (nameOrId: string) => byName.get(nameOrId)?.id ?? nameOrId;
  const popups: [string, Menu, number | null, number | null][] = [];
  const messages = fakes.dialogs.shown();
  const clipboard = fakes.clipboard;
  const pending: (() => void)[] = [];
  const calls: unknown[][] = [];
  const printed = fakes.printer.pages();
  const activeForm = (): string | null => session.currentForm()?.id ?? null;
  // ── An attached terminal (`attachTerminal`) ──────────────────────────────
  const attached = !!opts.attachTerminal && startFormId === null;
  /** Main.run() is still running (an attached terminal program only). */
  let mainRunning = false;
  /** Startup is not an idle opportunity until its full sequence returns. */
  let booted = false;
  let exitCode: number | null = null;
  let exitError: string | null = null;
  let markMainEnded: () => void = () => {};
  /** Settles when Main.run() has ended (an attached terminal program). */
  const mainEnded = new Promise<void>((resolve) => (markMainEnded = resolve));
  /** Main.run() ended: how. Idempotent (the first ending is the one). */
  const endMain = (error: string | null): void => {
    if (!mainRunning) return;
    mainRunning = false;
    readWaiting = null;
    exitCode = error === null ? 0 : 1;
    exitError = error;
    markMainEnded();
    // No next read will wake them: the ending already has.
    parkWaiters.length = 0;
    if (opts.endWhenClosed && booted)
      queueMicrotask(() => {
        if (session.signal.aborted) return;
        // Main may finish without an input() driver waiting for it. Use
        // the same drain so queued callbacks and exit status settle before
        // the idle check, rather than retaining its terminal session.
        void finishMain().catch((failure: unknown) => {
          if (exitCode === 0) {
            exitCode = 1;
            exitError = failure instanceof Error ? failure.message : String(failure);
          }
          checkEnd();
        });
      });
  };
  /** The program's waiting Terminal.readLine's answer, while it waits. */
  let readWaiting: ((line: string | null) => void) | null = null;
  /** The input was closed: every readLine answers null. */
  let inputClosed = false;
  /** What waits for the program's next readLine. */
  const parkWaiters: (() => void)[] = [];
  /** The program next waits for input, or Main.run() ends. */
  const nextStop = (): Promise<void> =>
    Promise.race([mainEnded, new Promise<void>((resolve) => parkWaiters.push(resolve))]);
  /** Why nothing else can run while Main.run() does: its VM runs one
   *  interpret at a time, and Main.run() is that one (parked in readLine,
   *  or still computing). What it set off runs once it ends; a settle that
   *  would wait for that fails now, naming why, instead of hanging. */
  const notNow = (): WaitingForInputError =>
    new WaitingForInputError(
      readWaiting !== null
        ? "the program is waiting for input in Terminal.readLine; type a line (or close the input) first"
        : "the program's Main.run() is still running; what it set off runs once it ends",
    );
  /** Main.run()'s ending, settled once: what its end queued runs, and a
   *  failure there fails the program as Main.run() failing would. */
  let finishing: Promise<void> | null = null;
  const finishMain = (): Promise<void> =>
    (finishing ??= (async () => {
      const before = vm.errors().length;
      const rc = await settled();
      if (rc !== 0 && exitCode === 0) {
        exitCode = 1;
        exitError = runtimeErrorsSince(before);
      }
    })());
  /** The program's runtime errors since `before`, as one message. */
  const runtimeErrorsSince = (before: number): string => {
    const added = vm.errors().slice(before);
    const runtime = added.filter((e) => e.type === 1);
    return (runtime.length ? runtime : added).map((e) => e.message).join("; ") || "failed";
  };
  if (attached)
    fakes.terminal.attach({
      waiting: () => readWaiting !== null,
      ended: () => booted && !mainRunning,
      exitCode: () => exitCode,
      error: () => exitError,
      async input(line) {
        const answer = readWaiting;
        if (answer === null) throw new Error("the program is not waiting for input");
        readWaiting = null;
        if (line === null) inputClosed = true;
        const stop = nextStop();
        answer(line);
        await stop;
        if (!mainRunning) await finishMain();
      },
    });
  // This host runs the timers the fakes keep: a due timer's block fires in
  // the form whose code made it, and its interpret is awaited.
  /** How many of the program's errors were there when a settle last ended. */
  let settledErrors = 0;
  /** Settle what was queued, with the program's errors since `before`. */
  const settledFrom = async (before: number) => {
    let result: number;
    try {
      result = await settled();
    } catch (e) {
      // The fake's call fails with why: `<what> failed: the program is …`.
      if (e instanceof WaitingForInputError) return { result: 2, error: e.message };
      throw e;
    }
    if (result === 0) return { result, error: "" };
    const added = vm.errors().slice(before);
    const runtime = added.filter((e) => e.type === 1);
    return {
      result,
      error: (runtime.length ? runtime : added).map((e) => e.message).join("; "),
      stop: shownStop(added),
    };
  };
  const timerHost: FakeTimerHost = {
    currentForm: activeForm,
    async fire(t) {
      const before = vm.errors().length;
      t.fn?.({});
      for (const fire of t.ticks) fire({ e: { source: t.instance } });
      // The bindings deliver its block, including into a parked call.
      return settledFrom(before);
    },
    // A fake's callbacks (a Mail.watch block, a session edit's onChange)
    // were queued the same way before this call; their interprets may have
    // run already, so the errors are those since the last settle ended.
    settled: () => settledFrom(settledErrors),
    parked: () => bindings?.parked() ?? false,
  };
  fakes.timers.attach(timerHost);

  function designFormOf(name: string): string {
    const f = p.forms.find((x) => x.doc.form.name === name);
    if (!f) throw new Error(`no form ${name}`);
    return f.id;
  }

  function formOf(name: string): string {
    if (forms.has(name)) return name;
    const id = designFormOf(name);
    if (formHosts.has(id)) return id;
    if (
      startupTarget &&
      docFormId(startupTarget.id) === id &&
      formHosts.get(startupTarget.id) === startupTarget.window
    )
      return startupTarget.id;
    return (
      [...formHosts].find(([fid, host]) => docFormId(fid) === id && host.isVisible())?.[0] ?? id
    );
  }
  function formTarget(name: string): ProgramFormTarget {
    const id = formOf(name);
    const host = hostForm(id);
    let target = formTargets.get(host);
    if (!target) {
      target = {
        id,
        name: requireFixture(forms.get(id), "expected forms.get(id)").doc.form.name,
        window: host,
      };
      formTargets.set(host, target);
    }
    return target;
  }
  function shownForms(): ProgramFormTarget[] {
    return [...formHosts].filter(([, host]) => host.isVisible()).map(([id]) => formTarget(id));
  }
  function defaultFormId(): string {
    if (startupTarget) return startupTarget.id;
    if (startFormId)
      return formOf(
        requireFixture(forms.get(startFormId), "expected forms.get(startFormId)").doc.form.name,
      );
    throw new Error("the program has no startup form");
  }

  // Record what print() would send to the printer: its window title and
  // page setup under the print's options.
  const formPrints: [string, PrintOptions][] = [];
  /** Each waiting showDialog() call's form (the harness's onWait). */
  const dialogOfCall = new Map<number, Window>();
  // Use generated constructor conversion, including nested Document handles.
  // Only print/popup presentation is recorded; no lifecycle method changes.
  const constructForm = requireFixture(
    (
      requireFixture(
        toolkitBindings.find((b) => b.desc === WindowDesc),
        "expected toolkitBindings.find((b) => b.desc === WindowDesc)",
      ).impl as ClassConstructorsImpl
    ).constructors.new,
    "generated Window constructor",
  );
  const formConstructor = constructorsOf(WindowDesc, {
    new: (a, caller) => {
      const instance = constructForm(a, caller) as Parameters<typeof wrapWindow.unwrap>[0];
      const host = wrapWindow.unwrap(instance);
      host.popupMenu = (menu: Menu, x?: number, y?: number) => {
        popups.push([fidOf.get(host) ?? "", menu, x ?? null, y ?? null]);
        return host;
      };
      host.print = (options: PrintOptions) => {
        formPrints.push([
          fidOf.get(host) ?? "",
          { title: host.getTitle(), ...host.getPageSetup(), ...options },
        ]);
        return host;
      };
      return instance;
    },
  });
  /** Adopt the actual Form (wrench.form). Its sandbox mounts it when it
   *  shows; its lifetime ends after Unload, as in the production runtime. */
  function adoptForm({ id: fid, host }: SessionForm): void {
    const docId = docFormId(fid);
    if (!forms.has(fid)) {
      const designed = requireFixture(
        forms.get(docId),
        "program-host.ts:1097: expected forms.get(docId)",
      );
      forms.set(fid, { id: fid, doc: designed.doc });
      handlers.set(
        fid,
        requireFixture(handlers.get(docId), "program-host.ts:1099: expected handlers.get(docId)"),
      );
    }
    formHosts.set(fid, host);
    indexed = false;
    fidOf.set(host, fid);
    // What the desktop's window system gives every window: its program's
    // UndoHistory is its history (History, Undo, Redo).
    host.own(bindProgramHistory(host));
  }
  function releaseForm({ id: fid, host }: SessionForm): void {
    if (formHosts.get(fid) !== host) return;
    formHosts.delete(fid);
    dropBuilt(fid);
    queueMicrotask(checkEnd);
  }

  /** Form `formId`'s toolkit Form; one its program has not used yet has
   *  none. */
  function hostForm(formId: string): Window {
    const host = formHosts.get(formId);
    if (!host)
      throw new Error(`${forms.get(formId)?.doc.form.name ?? formId} has not been used yet`);
    return host;
  }
  const widgetOf = (id: string) =>
    wrapWidget.wrap(requireFixture(all.get(id), "expected all.get(id)").instance.widget);
  const stepInto = opts.stepInto;
  const debugging = opts.debug;
  /** An interpret's options under Debug Test: every interpret runs under the
   *  debugger (glue stops only in the program's own lines), and a library
   *  interpret steps into the program while the test is stepping into a
   *  driver call. */
  const debugOptions = (o?: InterpretOptions): InterpretOptions | undefined =>
    debugging
      ? {
          ...o,
          debug: true,
          ...(o?.library && debugging.stepInto?.() ? { stepInto: true } : {}),
        }
      : o;
  /** Adapter-owned picture recordings; the session owns their VM. */
  const recorded = new Map<string, Recorder>();
  const onAbort = () => void session.dispose().catch(() => {});
  const session = new ProgramSession({
    environment: sandbox,
    adopted: adoptForm,
    released: releaseForm,
    bindingFailed: opts.onBindingFailed,
    ending: () => {
      fakes.timers.detach(timerHost);
      endMain("the program was ended");
    },
    cleanup: () => {
      signal?.removeEventListener("abort", onAbort);
      endSandbox(sandbox);
      for (const rec of recorded.values()) rec.dispose();
      recorded.clear();
    },
    program: {
      title: p.project.name || (p.forms[0]?.doc.form.name ?? ""),
      path: "",
      // A test run is no registry app, as a run in Wrench is not: its
      // document kinds keep their drafts in the scripting service's Drafts,
      // under their labels (kind.ts), so one host's drafts are the next
      // host's to restore.
      app: "",
      ...(opts.resources || p.resources?.length
        ? {
            resource(name: string) {
              return promiseFrom(() => {
                const embedded = projectResource(p, name);
                if (embedded) return embedded;
                const bytes = opts.resources?.get(name);
                if (!bytes)
                  throw new YoreError(`There is no ${name} beside the project.`, "NOT_FOUND");
                return bytes;
              });
            },
          }
        : {}),
      // Its Terminal (system/terminal), as a run attaches a terminal app's
      // streams: attached, the fakes' terminal a test types into; otherwise
      // `terminal`'s arguments and lines, the input ending after them.
      ...(attached || opts.terminal || p.project.app.kind === "terminal"
        ? { terminal: attached ? attachedTerminal() : seededTerminal() }
        : {}),
    },
  });
  const program = session.program;
  const unwatchWindows = onKeptWindowClosed(session.signal, () => {
    queueMicrotask(checkEnd);
  });
  session.signal.addEventListener("abort", unwatchWindows, { once: true });
  const programEnded = new Promise<void>((resolve) => {
    if (session.signal.aborted) resolve();
    else
      session.signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true },
      );
  });
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  if (opts.documentPath) deliverIntent(program, { kind: "open", paths: [opts.documentPath] });
  /** The fakes' terminal: a read waits for the line the test types. */
  function attachedTerminal(): ProgramTerminal {
    return {
      args: () => fakes.terminal.args(),
      async readLine() {
        if (inputClosed || !mainRunning) {
          // A read at the end of input is a stop too: close() returns
          // even when the program reads on.
          for (const wake of parkWaiters.splice(0)) wake();
          return null;
        }
        return new Promise<string | null>((resolve) => {
          readWaiting = resolve;
          for (const wake of parkWaiters.splice(0)) wake();
        });
      },
      write(text) {
        fakes.terminal.write(text);
        opts.write?.(text);
      },
    };
  }
  /** `terminal`'s arguments and lines; what it writes goes nowhere (the
   *  program's System.print output is the VM's). */
  function seededTerminal(): ProgramTerminal {
    const lines = [...(opts.terminal?.lines ?? [])];
    return {
      args: () => opts.terminal?.args ?? [],
      readLine: () => promiseFrom(() => lines.shift() ?? null),
      write() {},
    };
  }
  let debug: WrenDebugger | undefined;
  /** The generated lines before the project's first unit (the forms' base
   *  classes): a step that lands there steps on, as runtime.ts does. */
  let prefixLines = 0;
  /** The project's files in its compiled text, for `debug` (set at compile). */
  let lines: ProgramLines = { units: [], libraries: resolved.libraries };
  let programDebug: ProgramDebug | null = null;
  /** Debug: the error stop whose runtime error has not been recorded yet,
   *  and each recorded error's stop (`shownStop`). */
  let unrecordedErrorStop: RunPause | null = null;
  /** An error stopped the program since it was last idle (passesThrough). */
  let errorStopped = false;
  const errorStops = new WeakMap<WrenErrorEvent, RunPause>();
  const shownStop = (events: readonly WrenErrorEvent[]): RunPause | null => {
    for (const e of events) {
      const stop = errorStops.get(e);
      if (stop) return stop;
    }
    return null;
  };
  const chunks: string[] = [];
  const errors: WrenErrorEvent[] = [];
  let blockFailed = false;
  const blockSettlers = new Set<() => void>();
  const engine = await session
    .open(prepared, {
      thread: opts.thread ?? (stepInto || debugging || opts.watchdog ? "worker" : "main"),
      ...(opts.file ? { mainPath: opts.file } : {}),
      ...(opts.watchdog ? { watchdog: opts.watchdog } : {}),
      write: (text) => {
        chunks.push(text);
        if (attached) fakes.terminal.write(text);
        opts.write?.(text);
      },
      onError: (type, module, line, message) => {
        const event = {
          type,
          module,
          line,
          message: type === 1 ? programErrorText(message) : message,
        };
        errors.push(event);
        // The error an error stop stopped at, recorded as it unwinds.
        if (type === 1 && unrecordedErrorStop) {
          errorStops.set(event, unrecordedErrorStop);
          unrecordedErrorStop = null;
        }
      },
      // Fake.random: the program's unseeded Random.new()s follow the seed the
      // fakes hold when it starts, so a test that draws repeats.
      randomSeed: fakes.random.seed(),
      ...(stepInto
        ? {
            debug: {
              blocks: { stepInto: () => true },
              onPause: (pause: WrenDebugPause) => {
                if (pause.reason === "step" && pause.line >= 1 && pause.line <= prefixLines)
                  requireFixture(debug, "expected debug").resume("stepInto");
                else stepInto(pause, requireFixture(debug, "expected debug"));
              },
            },
          }
        : debugging
          ? {
              debug: {
                stopOnErrors: true,
                blocks: { stepInto: () => debugging.stepInto?.() ?? false },
                onPause: (raw: WrenDebugPause) => {
                  const pause = runPauseOf(lines, {
                    ...raw,
                    ...(raw.message !== undefined
                      ? { message: programErrorText(raw.message) }
                      : {}),
                  });
                  if (stepsOn(lines, raw, pause))
                    requireFixture(debug, "expected debug").resume("stepInto");
                  // runtime.ts's rule: an error passing through a form's base
                  // class after an error stopped already does not stop again.
                  else if (errorStopped && passesThrough(lines, raw, pause))
                    requireFixture(debug, "expected debug").resume("continue");
                  else {
                    if (pause.reason === "error") {
                      unrecordedErrorStop = pause;
                      errorStopped = true;
                    }
                    debugging.onPause(pause, requireFixture(programDebug, "expected programDebug"));
                  }
                },
              },
            }
          : {}),
      hosts: {
        bindings: [...fakes.bindings, formConstructor],
        // This harness forgives a dialog with no queued driver action by
        // closing it (null). A real run waits until the form closes. Each
        // time a dialog's showDialog() waits, the actions queued for it
        // (`modal`, `modalClose`, `modalDo`) run first.
        onWait: (wire, answered, call) => {
          if (wire !== "gui/toolkit.Window.showDialog") return;
          // Its dialog: the newest one no other waiting call is.
          let dialog = dialogOfCall.get(call);
          if (!dialog) {
            const taken = new Set(dialogOfCall.values());
            dialog = [...formHosts.values()].reverse().find((f) => f.isDialog() && !taken.has(f));
            if (!dialog) return;
            dialogOfCall.set(call, dialog);
            dialog.own(() => dialogOfCall.delete(call));
          }
          const drive = () => {
            // isDialog becomes true before Load. Input must wait for the
            // actual mounted window; the sandbox's onWindow wakes this same
            // driver once presentation has finished.
            if (answered() || dialog.isClosed() || !dialog.isVisible()) return;
            while (pending.length) {
              requireFixture(pending.shift(), "expected pending.shift()")();
              if (answered()) return;
            }
            if (!opts.holdDialogs) void dialog.close().catch(() => {});
          };
          dialogDrivers.set(dialog, drive);
          drive();
        },
        ...(opts.refuseUnfaked ? { refuseUnfaked: opts.refuseUnfaked } : {}),
        ...(opts.refuseUnfaked === "all"
          ? {
              refuseMember: (wire: string) =>
                wire === "gui/toolkit.Window.show" ||
                wire === "gui/toolkit.Window.showDialog" ||
                wire === "gui/toolkit.Window.print" ||
                wire === "gui/toolkit.Window.printContent" ||
                wire === "gui/toolkit.Window.popupMenu"
                  ? "is not available in a design preview"
                  : null,
            }
          : {}),
        onBindings: (made) => {
          bindings = made;
        },
        onBlockSettled: ({ failed, idle }) => {
          if (idle) errorStopped = false;
          if (failed !== null) blockFailed = true;
          for (const wake of blockSettlers) wake();
          blockSettlers.clear();
          if (idle) queueMicrotask(checkEnd);
        },
      },
    })
    .catch(async (e: unknown) => {
      await session.dispose();
      throw e;
    });
  // The VM is up (its worker spawned, its stdlib loaded): what follows is the
  // program's own time.
  opts.onVmReady?.();
  const vm: ProgramVM = {
    id: engine.id,
    // While Main.run() runs, an interpret a driver awaits would queue
    // behind it until the program ends: it is refused at once, naming why
    // (not one of the program's errors). Debugged: every interpret — boot,
    // events, blocks, verbs — runs under the debugger (`debugOptions`).
    interpret: async (source, options) => {
      if (mainRunning) throw notNow();
      try {
        return (await session.execute(source, debugOptions(options))).rc;
      } finally {
        // What it ran may have built controls (a Repeater's rows).
        syncBuilt();
        await maybeEnd();
      }
    },
    evaluateValue: (expression) => engine.evaluateValue(expression),
    output: () => chunks.join(""),
    errors: () => errors.slice(),
    reset: () => {
      chunks.length = 0;
      errors.length = 0;
    },
    setRandomSeed: engine.setRandomSeed,
    dispose: () => session.dispose(),
    ...(engine.debugger ? { debugger: engine.debugger } : {}),
    ...(engine.watchdog ? { watchdog: engine.watchdog } : {}),
  };

  function controlsOn(formId: string, group: string | null): string[] {
    return [...all.values()]
      .filter(
        (c) => c.formId === formId && !rowControls.has(c.spec.id) && !partControls.has(c.spec.id),
      )
      .filter((c) => group === null || c.instance.get("group") === group)
      .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex)
      .map((c) => c.spec.id);
  }

  // ── Control events, as runtime.ts routes them ─────────────────────────────
  // Each control's own events (and, headless, its key/mouse/focus hooks)
  // route to its form's handler with its widget's sample; its on<Event>
  // blocks are the bindings' own subscriptions. `fire` sends real toolkit
  // input into the widget, so both run as they would in a window.
  const runs: Promise<number>[] = [];

  /** A window code showed that its user can still see. */
  const windowOpen = (index: number): boolean => {
    const shown = windows[index];
    return !!shown && shown.window.isVisible();
  };
  /** No form left loaded and no window code showed still open. */
  const hasEnded = (): boolean => {
    syncBuilt();
    return (
      session.signal.aborted ||
      (!mainRunning &&
        !session.busy &&
        ![...formHosts.values()].some((f) => f.isLoaded() && !f.isClosed()) &&
        windowsKeptOpen(session.signal) === 0)
    );
  };
  function maybeEnd(): Promise<void> | undefined {
    if (opts.endWhenClosed && booted && hasEnded()) return session.dispose();
    return undefined;
  }
  /** A release can happen before its execute finishes. Its completion and
   *  the driver's settle check again after session activity is cleared. */
  function checkEnd(): void {
    void maybeEnd()?.catch(() => {});
  }
  /** The session ends the VM and forms; its observers release the sandbox
   *  and recording resources. All disposal paths share that one ending. */
  const teardown = () => session.dispose();
  const contains = (root: WidgetNode, id: number): boolean =>
    root.id === id || root.childNodes.some((c) => contains(c, id));
  /** Whether a window shows the widget: in its content, or in its frame, as
   *  a control on its toolbar is. */
  const shows = (window: Window, id: number): boolean => contains(windowFrameNode(window), id);
  const BUTTONS: Record<string, number> = { left: 0, middle: 1, right: 2 };
  const BOUNDS = { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 };
  /** Send what the user would do into a control's widget; false when the
   *  event has no input (a Change the test raises directly). */
  /** A value event's sample, as the widget would report it: each field the
   *  test did not give (its generated sample's, from the control's event
   *  descriptor) is the widget's own reading of it now (`get<Field>()` or
   *  `is<Field>()`): a Select's or a list's Change carries the value picked. */
  function fillSample(control: TestControl, event: string, sample: Record<string, unknown>): void {
    const kind = builtinControlType(control.spec.type);
    const arg = kind ? Object.values(eventOf(kind.desc, event)?.args ?? {})[0] : undefined;
    const widget = control.instance.widget as unknown as Record<string, unknown>;
    for (const field of Object.keys(arg?.fields ?? {})) {
      if (field === "source" || field in sample) continue;
      const stem =
        requireFixture(field[0], "program-host.ts: expected field[0]").toUpperCase() +
        field.slice(1);
      const read = widget[`get${stem}`] ?? widget[`is${stem}`];
      if (typeof read === "function") sample[field] = (read as () => unknown).call(widget);
    }
  }
  /** The form control (not in a row, not inside a user control) with the
   *  id or name `name` on run form `formId`. */
  function namedControlId(name: string, formId: string): string | null {
    const exact = all.get(name);
    if (exact && !rowControls.has(exact.spec.id) && exact.formId === formId) return exact.spec.id;
    for (const c of all.values())
      if (
        c.formId === formId &&
        c.spec.name === name &&
        !rowControls.has(c.spec.id) &&
        !partControls.has(c.spec.id)
      )
        return c.spec.id;
    return null;
  }
  /** The control a dotted name is: each step after the first is inside the
   *  one before it. `list[1].doneBox` is a control of row 1 (from 0) of the
   *  list, `card.title` one of the UserControl `card`'s own, and
   *  `feed.posts[0].card.title` all of those. Null when a step is not there. */
  function pathControlId(path: string, formId: string): string | null {
    let id: string | null = null;
    // What the next step is looked for in, and how deep in UserControls.
    let within: WidgetNode | null = null;
    let depth = 0;
    let inRow = false;
    for (const step of path.split(".")) {
      const [, name, row] = PATH_STEP.exec(step) ?? [];
      if (name === undefined) return null;
      id = within
        ? controlWithin(within, depth, inRow, name, formId)
        : namedControlId(name, formId);
      const widget: Widget | undefined = id === null ? undefined : all.get(id)?.instance.widget;
      if (id === null || !widget) return null;
      inRow = row !== undefined;
      depth = partDepth(id) + (inRow ? 0 : 1);
      within = row === undefined ? widget : rowWidget(widget, Number(row));
      if (!within) return null;
    }
    return id;
  }
  const partDepth = (id: string): number => id.split("/").length;
  /** The control named (or with the designer id) `name` that `node` holds,
   *  `depth` UserControls in, on its surface or (`inRow`) in a list's row. */
  function controlWithin(
    node: WidgetNode,
    depth: number,
    inRow: boolean,
    name: string,
    formId: string,
  ): string | null {
    for (const c of all.values()) {
      if (c.formId !== formId || partDepth(c.spec.id) !== depth) continue;
      const own = c.spec.id.replace(/^.*\//, "");
      if (own.includes("@") !== inRow) continue;
      if (c.spec.name !== name && own.replace(/@.*$/, "") !== name) continue;
      if (contains(node, c.instance.widget.id)) return c.spec.id;
    }
    return null;
  }
  /** Row `index` (from 0) of a list, if the list has it on screen. */
  function rowWidget(list: Widget, index: number): WidgetNode | null {
    const rows = list as unknown as {
      getRowWidgets?(): readonly WidgetNode[];
      visibleRange?(): { readonly start: number; readonly end: number };
    };
    if (typeof rows.getRowWidgets !== "function") return null;
    return rows.getRowWidgets()[index - (rows.visibleRange?.().start ?? 0)] ?? null;
  }
  /** The widget a double-click lands on: the picked row inside the control
   *  (the first selected widget within it, as a list marks its row), or the
   *  control itself. */
  function doubleClickTarget(w: Widget): Widget {
    const walk = (node: WidgetNode): Widget | null => {
      for (const child of node.childNodes) {
        if (child instanceof Widget && child.isSelected()) return child;
        const inner = walk(child);
        if (inner) return inner;
      }
      return null;
    };
    return walk(w) ?? w;
  }
  function synthesize(
    w: Widget,
    formId: string,
    event: string,
    data: Record<string, unknown>,
  ): boolean {
    const tree = trees.get(formId);
    const renderer = formRenderers.get(formId);
    if (!tree || !renderer) return false;
    const modifiers = {
      shift: data.shift === true,
      ctrl: data.ctrl === true,
      alt: data.alt === true,
      meta: data.meta === true,
    };
    switch (event) {
      case "Click":
      case "DoubleClick":
        renderer.emit(
          {
            type: "press",
            id: event === "Click" ? w.id : doubleClickTarget(w).id,
            button: 0,
            clientX: Number(data.x ?? 0),
            clientY: Number(data.y ?? 0),
            clickCount: event === "Click" ? 1 : 2,
            bounds: BOUNDS,
            modifiers,
          },
          tree,
        );
        return true;
      case "MouseDown":
      case "MouseUp":
      case "MouseMove": {
        // Test-driver payloads follow the existing DOM string conversion.
        // oxlint-disable-next-line typescript/no-base-to-string
        const button = BUTTONS[String(data.button ?? "left")] ?? 0;
        renderer.emit(
          {
            type: "pointer",
            id: w.id,
            phase: event === "MouseDown" ? "down" : event === "MouseUp" ? "up" : "move",
            pointerId: 1,
            pointerType: "mouse",
            primary: true,
            button,
            // The DOM's bits: left 1, right 2, middle 4. A caller that
            // tracks the held buttons (the FormDriver) gives them as
            // `buttons`; otherwise the event's own button is the one held.
            buttons:
              typeof data.buttons === "number"
                ? data.buttons
                : event === "MouseUp"
                  ? 0
                  : ([1, 4, 2][button] ?? 1),
            clientX: Number(data.x ?? 0),
            clientY: Number(data.y ?? 0),
            movementX: 0,
            movementY: 0,
            pressure: 0.5,
            bounds: BOUNDS,
            modifiers,
          },
          tree,
        );
        return true;
      }
      case "DragStart": {
        const x = Number(data.x ?? 5);
        const y = Number(data.y ?? 5);
        const pointer = (phase: "down" | "move", clientX: number) => ({
          type: "pointer" as const,
          id: w.id,
          phase,
          pointerId: 1,
          pointerType: "mouse" as const,
          primary: true,
          button: 0,
          buttons: 1,
          clientX,
          clientY: y,
          movementX: phase === "move" ? clientX - x : 0,
          movementY: 0,
          pressure: 0.5,
          bounds: BOUNDS,
          modifiers,
        });
        renderer.emit(pointer("down", x), tree);
        renderer.emit(pointer("move", x + 20), tree);
        return true;
      }
      case "KeyDown":
      case "KeyUp":
        tree.inputs.observeFocus({ id: w.id, focused: true });
        tree.inputs.key({
          kind: event === "KeyDown" ? "down" : "up",
          // Test-driver payloads follow the existing DOM string conversion.
          // oxlint-disable-next-line typescript/no-base-to-string
          key: String(data.key ?? ""),
          // Test-driver payloads follow the existing DOM string conversion.
          // oxlint-disable-next-line typescript/no-base-to-string
          code: String(data.code ?? ""),
          keyCode: Number(data.keyCode ?? 0),
          location: 0,
          repeat: data.repeat === true,
          ...modifiers,
          inText: false,
          composing: false,
          preventDefault() {},
          consume() {},
        });
        return true;
      case "Focus":
      case "Blur":
        tree.inputs.observeFocus({ id: w.id, focused: event === "Focus" });
        return true;
      case "EmbedClick":
        // A rich-text page's click: on an embed ({ embed }), or on none (null).
        renderer.emit(
          {
            type: "rich-text-embed",
            id: w.id,
            embed: (data.embed ?? null) as RichTextEmbedClick | null,
          },
          tree,
        );
        return true;
      default:
        return false;
    }
  }
  // Canvas frames (`paint` / `frame`): each canvas's recording surface, on
  // the drawing registry of the thread the VM runs on, where its painter's
  // calls look it up — the page's for a main-thread VM, the VM worker's own
  // (DrawingThread.record) for a worker one. Images are kept with their
  // bytes, so a frame replays whole.
  type Recorder = {
    readonly id: number;
    /** End frame `frame`: what it drew. */
    end(frame: number): Promise<readonly PainterCommand[]>;
    /** Take the surface off its thread's registry (the program has ended). */
    dispose(): void;
    frame: number;
  };
  function recorder(): Recorder {
    const thread = engine.drawing;
    if (thread?.record && thread.recorded) {
      const id = thread.record();
      const recordedOn = thread.recorded.bind(thread);
      return {
        id,
        end: (frame) => recordedOn(id, frame),
        dispose: () => {
          thread.detach(id);
        },
        frame: 0,
      };
    }
    const id = nextRecordingSurface++;
    const surface = new RecordingSurface({ images: "bytes" });
    registerSurface(id, surface);
    return {
      id,
      end: (frame) => promiseFrom(() => surface.end(frame)),
      dispose: () => {
        unregisterSurface(id);
      },
      frame: 0,
    };
  }
  let clockMs = 0;
  const errorText = () =>
    vm
      .errors()
      .map((e) => e.message)
      .join("; ");
  /** A control's paint surface (`@wren-paint-surface`): what its class
   *  declares, and its widget's access; null when it is none. */
  const surfaceOf = (c: TestControl): PaintSurface | null =>
    paintSurfaceOf(types.type(c.spec.type).design, c.instance.widget);
  /** The controls a message names: those a program paints, and every one
   *  that shows a picture, in Toolbox order. */
  const surfaceNames = () => paintSurfaceNames(types.all().map((k) => k.design));
  /** The control a program paints named (or with id) `nameOrId`, its name,
   *  and its paint surface. */
  function paintedControl(
    nameOrId: string,
  ): [TestControl, string, PaintSurface & { declared: { event: string; painter: string } }] {
    const c = all.get(idOf(nameOrId));
    const name = c?.spec.name ?? nameOrId;
    const surface = c ? surfaceOf(c) : null;
    const { event, painter } = surface?.declared ?? {};
    if (!c || !surface || event === undefined || painter === undefined)
      throw new Error(`${name} is not a ${surfaceNames().painted.join(" or a ")}`);
    if (c.formId === null) throw new Error(`${name} is on no form`);
    return [c, name, { ...surface, declared: { ...surface.declared, event, painter } }];
  }
  async function paintFrame(
    nameOrId: string,
    size: Partial<DrawingSurfaceSize> = {},
  ): Promise<PaintedFrame> {
    const [c, name, surface] = paintedControl(nameOrId);
    const { event, painter } = surface.declared;
    if (
      !hasWiring(
        requireFixture(c.formId, "program-host: a painted control's form"),
        c.spec.id,
        event,
      )
    )
      throw new Error(`${name} has no ${event} handler`);
    let rec = recorded.get(c.spec.id);
    if (!rec) recorded.set(c.spec.id, (rec = recorder()));
    const widget = c.instance.widget;
    const fixed = surface.access.backing();
    const width = size.width ?? fixed?.width ?? (widget.getWidth() || c.spec.width || 0);
    const height = size.height ?? fixed?.height ?? (widget.getHeight() || c.spec.height || 0);
    const density = size.density ?? 1;
    const frame = ++rec.frame;
    deliverEvent(widgetOf(c.spec.id), event, {
      e: { [painter]: makePainter(rec.id, frame, width, height, density) },
    });
    const rc = await settled();
    // Ended either way: a painter the handler kept draws no more.
    const commands = await rec.end(frame);
    if (rc !== 0) throw new Error(`${name}'s ${event} failed: ${errorText()}`);
    return { commands, width, height };
  }
  async function formSnapshot(formName: string): Promise<PaintedFrame> {
    const formId = formOf(formName);
    const doc = requireFixture(
      forms.get(formId),
      "program-host.ts:1718: expected forms.get(formId)",
    ).doc;
    type Placed = {
      readonly c: TestControl;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
    const placed: Placed[] = [];
    // Offsets accumulate down the containers; a hidden control hides what
    // it holds.
    const walk = (entries: readonly OutlineEntry[], ox: number, oy: number): void => {
      for (const { control: spec, children } of entries) {
        const c = all.get(copyObjectId(formId, spec.id));
        if (!c || c.formId !== formId || rowControls.has(c.spec.id)) continue;
        if (c.instance.get("visible") === false) continue;
        const w = c.instance.widget;
        const x = ox + w.getLeft();
        const y = oy + w.getTop();
        placed.push({
          c,
          x,
          y,
          width: w.getWidth() || spec.width,
          height: w.getHeight() || spec.height,
        });
        if (!flowOfControl(spec) && slotOf(spec, undefined) === null) walk(children, x, y);
      }
    };
    walk(
      outlineTree(doc.controls, (spec) => spec.parent ?? null),
      0,
      0,
    );
    // Only paint surfaces are drawn: a form with none would be a plain
    // rectangle that matches whatever its other controls show.
    const surfaces = new Map<Placed, PaintSurface>();
    for (const at of placed) {
      const surface = surfaceOf(at.c);
      if (surface) surfaces.set(at, surface);
    }
    if (!surfaces.size) {
      const { painted, drawn } = surfaceNames();
      const example = painted[0] ? types.type(painted[0]) : null;
      // Its first control's name, as the designer names a new one.
      const first = example
        ? `${requireFixture(example.namePrefix[0], "program-host.ts: expected example.namePrefix[0]").toLowerCase()}${example.namePrefix.slice(1)}1`
        : "";
      throw new Error(
        `${formName} has nothing a snapshot can draw: only a ${drawn.join(" or a ")} is drawn.` +
          (example
            ? ` Snapshot a ${example.type} instead: Snapshot.of(form.paint("${first}")).`
            : ""),
      );
    }
    // Each painted surface's paint event first (each settles what it ran),
    // then what the others show once that has settled.
    const frames = new Map<Placed, PaintedFrame>();
    for (const [at, surface] of surfaces) {
      const event = surface.declared.event;
      if (event !== undefined && hasWiring(formId, at.c.spec.id, event))
        frames.set(at, await paintFrame(at.c.spec.id));
    }
    const rc = await settled();
    if (rc !== 0) throw new Error(`${formName} could not be drawn: ${errorText()}`);
    const width = doc.form.width;
    const height = doc.form.height;
    const surface = new RecordingSurface({ images: "bytes" });
    const b = surface.begin(1);
    // The form's own colour, as the desktop paints it (a theme colour stays
    // a token, resolved when the frame is drawn).
    b.clear(doc.form.backColor ?? "window");
    for (const at of placed) {
      const shown = surfaces.get(at);
      if (!shown) continue;
      const frame = frames.get(at);
      const picture = frame === undefined ? shown.access.picture(at.width, at.height) : null;
      if (frame === undefined && !picture?.length) continue;
      b.save();
      b.translate(at.x, at.y);
      b.clipRect(0, 0, at.width, at.height, false);
      // A surface with a fixed backing is drawn at the backing's size and
      // shown scaled to its box, as the desktop shows it.
      const backing = shown.access.backing();
      if (backing && backing.width > 0 && backing.height > 0)
        b.scale(at.width / backing.width, at.height / backing.height);
      if (frame !== undefined) replayCommands(b, frame.commands);
      else replayPicture(b, requireFixture(picture, "program-host.ts:1800: expected picture"));
      b.restore();
    }
    return { commands: surface.end(1), width, height };
  }
  /** Keep awaited event failures in the same settlement result as VM runs.
   * The VM records the original error; an event dropped before running is also
   * a failed delivery. Subscribe immediately so rejection cannot escape while
   * a modal driver or another host call is still active. */
  function deliverEvent(instance: object, event: string, args: Record<string, unknown>): void {
    const completion = requireFixture(bindings, "program-host: event bindings").deliverEvent(
      instance,
      event,
      args,
    );
    if (completion)
      runs.push(
        completion.then(
          () => 0,
          () => 2,
        ),
      );
  }
  async function settled(): Promise<number> {
    try {
      return await settleRuns();
    } finally {
      // What ran may have built controls (a Repeater's rows).
      syncBuilt();
      settledErrors = vm.errors().length;
    }
  }
  /** Main.run() waits in Terminal.readLine and the VM is running blocks
   *  answered early into that wait: settles once it waits again (or the
   *  read is answered, or Main.run() has ended). */
  async function inputWaitSettled(): Promise<void> {
    // The bindings announce no event for an early block's return, so this
    // looks again, backing off from 1 ms to 16 ms, for at most
    // INPUT_WAIT_LIMIT_MS (a block waiting in a host call of its own is
    // parked, so only one that computes keeps it here; on a worker VM the
    // watchdog ends that first).
    const baseline = fakes.networkDeliveries();
    const started = performance.now();
    let delay = 1;
    while (mainRunning && readWaiting !== null && bindings && !bindings.parked()) {
      if (fakes.networkDeliveries() - baseline >= SETTLE_ROUNDS) throw notSettled();
      if (performance.now() - started > INPUT_WAIT_LIMIT_MS)
        throw new Error(
          `what ran inside the program's waiting Terminal.readLine did not return within ${String(INPUT_WAIT_LIMIT_MS / 1000)} s`,
        );
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 16);
    }
  }
  async function settleRuns(): Promise<number> {
    let rc = 0;
    // What the program's handlers did may set off deliveries on the fake
    // network (a reply in a room, a line in a chat, a session edit) that
    // run more of its handlers: deliver them too, until it is quiet.
    // A round is a turn in which the hubs delivered something; a program
    // that keeps talking to itself never runs out of them.
    let seen = fakes.networkDeliveries();
    let rounds = 0;
    const counted = () => {
      const now = fakes.networkDeliveries();
      if (now === seen) return;
      seen = now;
      if (++rounds >= SETTLE_ROUNDS) throw notSettled();
    };
    for (;;) {
      // A block that came due while Main.run() waits in Terminal.readLine
      // runs inside that wait (the call is answered early with it, as a
      // Dialog's is): it is done once the VM waits on the read again.
      await inputWaitSettled();
      while (runs.length || bindings?.blocksBusy()) {
        if (mainRunning) throw notNow();
        const done = await Promise.all(runs.splice(0));
        rc ||= done.find((r) => r !== 0) ?? 0;
        if (bindings?.blocksBusy())
          await new Promise<void>((resolve, reject) => {
            const baseline = fakes.networkDeliveries();
            const wake = () => {
              clearInterval(watch);
              blockSettlers.delete(wake);
              resolve();
            };
            // A network handler can answer itself early in one parked turn.
            // Its recursive deliveries may never let that block settle, so
            // count the same bounded rounds while it is still running.
            const watch = setInterval(() => {
              if (fakes.networkDeliveries() - baseline < SETTLE_ROUNDS) return;
              clearInterval(watch);
              blockSettlers.delete(wake);
              reject(notSettled());
            }, 1);
            blockSettlers.add(wake);
            if (!bindings?.blocksBusy()) wake();
          });
        if (blockFailed) rc = 2;
        blockFailed = false;
        counted();
      }
      // A claimed document open can still be reading before it asks Wren
      // for a window. Observe that service work without taking ownership of
      // it; callbacks and modal drivers continue through their normal paths.
      const documents = fakes.documents.pending();
      if (documents.length) {
        await Promise.race([Promise.all(documents), programEnded]);
        if (session.signal.aborted) break;
        if (++rounds >= SETTLE_ROUNDS) throw notSettled();
        continue;
      }
      if (!(await fakes.drainNetwork())) break;
      counted();
    }
    if (blockFailed) rc = 2;
    blockFailed = false;
    await maybeEnd();
    return rc;
  }

  debug = vm.debugger;
  if (debugging && debug) {
    const debuggerApi = debug;
    programDebug = {
      debugger: debuggerApi,
      setBreakpoints(next) {
        debuggerApi.setBreakpoints(breakpointLines(lines, next));
      },
    };
    debugging.ready?.(programDebug);
  }
  /** A boot step, or the abort: a step parked in a host call need not come
   *  back for an aborted start to end (whatever thread the VM is on). */
  const untilEnded = <T>(step: Promise<T>): Promise<T> =>
    signal
      ? Promise.race([
          step,
          new Promise<never>((_, reject) => {
            if (signal.aborted) reject(stoppedError());
            else
              signal.addEventListener(
                "abort",
                () => {
                  reject(stoppedError());
                },
                { once: true },
              );
          }),
        ])
      : step;
  // A project that fails to compile, boot or start leaves nothing behind.
  try {
    const source = prepared.source;
    prefixLines = source.prefixLines;
    lines = { units: source.units, libraries: resolved.libraries };
    // The breakpoints, now that the program's lines are known (nothing of
    // the project's runs before this compile).
    if (debugging) programDebug?.setBreakpoints(debugging.breakpoints());
    const bootstrap = await untilEnded(
      session.bootstrap(prepared, {
        answers: !opts.stopBeforeLoad,
        documents: !opts.startup,
        options: (library) => debugOptions(library ? { library: true } : undefined),
        executed: () => {
          syncBuilt();
        },
      }),
    );
    if (bootstrap.result.rc !== 0) {
      const label =
        bootstrap.stage === "compile"
          ? "project did not compile"
          : bootstrap.stage === "answers"
            ? "verbs failed"
            : "boot failed";
      if (bootstrap.stage === "construction")
        throw new ProgramFailure(
          `${label}: ${JSON.stringify(vm.errors())}`,
          shownStop(vm.errors()),
        );
      throw new Error(`${label}: ${JSON.stringify(vm.errors())}`);
    }
    // Running before its first host call can come back.
    if (attached) mainRunning = true;
    const before = vm.errors().length;
    const startRun = session
      .start(prepared, () => ({
        ...debugOptions({ library: true }),
        ...(stepInto ? { debug: true, stepInto: true } : {}),
      }))
      .then((result) => result.primary.rc);
    if (attached) {
      // Main.run() runs on: the start is over once it waits for input or
      // ends. Its failure is its exit code, not the start's.
      void startRun.then(
        (rc) => {
          endMain(rc === 0 ? null : runtimeErrorsSince(before));
        },
        (e: unknown) => {
          endMain(e instanceof Error ? e.message : String(e));
        },
      );
      await untilEnded(nextStop());
      // Booted before it is finished: `ended` reads true from here.
      booted = true;
      if (!mainRunning) await untilEnded(finishMain());
    } else {
      const started = await untilEnded(startRun);
      if (started !== 0)
        throw new ProgramFailure(
          `start failed: ${JSON.stringify(vm.errors())}`,
          shownStop(vm.errors()),
        );
      // What the startup queued (a UserControl's Changed raised in a Load) runs
      // after it, as runtime.ts's queue delivers it.
      const queued = await untilEnded(settled());
      if (queued !== 0)
        throw new ProgramFailure(
          `a startup event failed: ${JSON.stringify(vm.errors())}`,
          shownStop(vm.errors()),
        );
    }
    // Adoption order is stable. A generated document copy is selected by
    // its design form, while Main uses the first actual window it showed.
    const shown = shownForms();
    startupTarget =
      shown.find((target) => docFormId(target.id) === startFormId) ??
      shown[0] ??
      (startFormId && formHosts.has(startFormId) ? formTarget(startFormId) : null);
    indexed = false;
    booted = true;
    if (signal?.aborted) throw stoppedError();
    await maybeEnd();
  } catch (e) {
    // Whether it was stopped is decided by the failure, not by the teardown:
    // a boot that failed on its own (a compile error) keeps that error even
    // if the signal aborts while the VM is disposed (a deadline running out
    // under a slow worker teardown).
    const stopped = signal?.aborted === true;
    await teardown();
    throw stopped ? stoppedError() : e;
  }

  // `Window` with no window named is the startup window (a one-window sample's).
  const target = (object: string, form?: string) =>
    form !== undefined
      ? formOf(form)
      : object === "Window"
        ? defaultFormId()
        : requireFixture(
            requireFixture(all.get(idOf(object)), "expected all.get(idOf(object))").formId,
            "expected all.get(idOf(object))!.formId",
          );
  const senderOf = (object: string) => (object === "Window" ? null : idOf(object));
  const hasWiring = (formId: string, controlId: string, event: string): boolean => {
    const control = all.get(controlId);
    const handler = control?.spec.handlers?.[event];
    return !!handler && handlers.get(control.owner ?? formId)?.has(handler) === true;
  };
  /** Real renderer input when one exists, or the generated event hook's
   *  host arguments for a value event without a renderer input. */
  const dispatchEvent = (
    object: string,
    event: string,
    data: Record<string, unknown>,
    form?: string,
  ): void => {
    syncBuilt();
    const formId = target(object, form);
    const sender = senderOf(object);
    const control = sender === null ? undefined : all.get(sender);
    const sample = { ...data };
    for (const key of ["dragSource", "target"])
      if (sample[key] && typeof sample[key] === "object")
        sample[key] =
          requireFixture(bindings, "program-host.ts:2070: expected bindings").resolve(
            sample[key],
          ) ?? sample[key];
    touch(control);
    if (
      control &&
      control.formId &&
      synthesize(control.instance.widget, control.formId, event, data)
    )
      return;
    if (sender === null) {
      // The form's own surface: the box its Wren built its controls on
      // (its formSurface), in the form's mounted box.
      const box = requireFixture(formHosts.get(formId), "expected formHosts.get(formId)");
      const surface = box.childNodes[0] instanceof Widget ? box.childNodes[0] : box;
      const tree = trees.get(formId);
      if (event === "KeyDown" || event === "KeyUp") {
        windowSystem(hostForm(formId)).deliverKey({
          kind: event === "KeyDown" ? "down" : "up",
          // Test-driver payloads follow the existing DOM string conversion.
          // oxlint-disable-next-line typescript/no-base-to-string
          key: String(data.key ?? ""),
          // Test-driver payloads follow the existing DOM string conversion.
          // oxlint-disable-next-line typescript/no-base-to-string
          code: String(data.code ?? ""),
          keyCode: Number(data.keyCode ?? 0),
          location: Number(data.location ?? 0),
          repeat: data.repeat === true,
          composing: data.composing === true,
          inText: data.inText === true,
          inLocalControl: data.inLocalControl === true,
          shift: data.shift === true,
          ctrl: data.ctrl === true,
          alt: data.alt === true,
          meta: data.meta === true,
        });
        return;
      }
      if (tree && (event === "Click" || event === "DoubleClick")) {
        synthesize(surface, formId, "MouseDown", data);
        synthesize(surface, formId, event, data);
        return;
      }
      if (tree && ["MouseDown", "MouseUp", "MouseMove"].includes(event)) {
        synthesize(surface, formId, event, data);
        return;
      }
      deliverEvent(wrapWindow.wrap(hostForm(formId)), event === "Resize" ? "OwnResize" : event, {
        e: sample,
      });
      return;
    }
    if (control) {
      fillSample(control, event, sample);
      if (event === "VectorPointer") {
        sample.pointerId ??= 1;
        sample.pointerType ??= "mouse";
        sample.pressure ??= 0.5;
        sample.modifiers ??= { shift: false, ctrl: false, alt: false, meta: false };
      }
      deliverEvent(widgetOf(sender), event, { e: sample });
    }
  };
  /** The control a driver last touched, by name (a code-made one's id). */
  let focused: string | null = null;
  const touch = (c: TestControl | undefined) => {
    if (c) focused = c.spec.name || c.spec.id;
  };
  return {
    document: (form) =>
      form === undefined
        ? (startupTarget?.window.document ?? null)
        : hostForm(formOf(form)).document,
    vm,
    debug: programDebug,
    shownStop,
    fakes,
    focusedControl: () => focused,
    parked: () => bindings?.parked() ?? false,
    formId: formOf,
    formTarget,
    currentFormTarget: (target) =>
      formHosts.get(target.id) === target.window && !target.window.isClosed(),
    shownForms,
    startupTarget() {
      if (!startupTarget) throw new Error("the program showed no form");
      return startupTarget;
    },
    controlId(name, formId) {
      return namedControlId(name, formId) ?? pathControlId(name, formId);
    },
    parentOf(id) {
      const child = all.get(idOf(id));
      // The observed tree includes UserControl placement and Repeater row
      // scopes; a design spec's parent is local to its template only.
      for (let parent = child?.instance.widget.parent; parent; parent = parent.parent) {
        const c = parent instanceof Widget ? byWidget.get(parent) : undefined;
        if (c && c.formId === child?.formId)
          return { id: c.spec.id, name: c.spec.name || c.spec.id };
      }
      return null;
    },
    widget(id) {
      const c = all.get(idOf(id));
      if (!c) throw new Error(`no control ${id}`);
      return c.instance.widget;
    },
    async showForm(name) {
      const rc = await vm.interpret(startSource({ form: designFormOf(name) }), { library: true });
      const queued = await settled();
      return rc || queued;
    },
    settled,
    startupForm() {
      if (!startupTarget) throw new Error("the program has no startup form");
      return startupTarget.name;
    },
    async close(form) {
      const id = form !== undefined ? formOf(form) : defaultFormId();
      // Its close box: the form's own close request handler, as a block.
      await fakes.documents.close(hostForm(id));
      return settled();
    },
    windowOpen: (index) => windowOpen(index),
    async closeWindow(index) {
      const shown = windows[index];
      if (!shown) throw new Error(`no window ${String(index)}`);
      // Document authorization is conditional inside close(); every window
      // otherwise receives its real close request, including cancellation
      // and a code-built Form's asynchronous Unload.
      await fakes.documents.close(shown.window);
      return settled();
    },
    hasEnded,
    dispose: teardown,
    messages,
    clipboard,
    calls,
    async writeFile(path, text) {
      fakes.files.write(path, text);
      await fakes.files.notify(path);
      await settled();
    },
    storeHistory(formId) {
      return hostForm(formId).getUndoHistory()?.getTimeline() ?? null;
    },
    printed,
    tones: fakes.audio.played(),
    audio: fakes.audio,
    printedForms: () => formPrints.slice(),
    paint: async (name, size) => (await paintFrame(name, size)).commands,
    paintSized: (name) => paintFrame(name),
    formSnapshot,
    async frame(nameOrId, elapsed, size) {
      const [c, name, surface] = paintedControl(nameOrId);
      // The event that starts each animated frame (`@wren-paint-surface
      // update=…`).
      const update = surface.declared.update;
      if (update === undefined)
        throw new Error(`${name} has no frame event: its class declares no update=`);
      clockMs += elapsed * 1000;
      if (
        !hasWiring(
          requireFixture(c.formId, "program-host: a painted control's form"),
          c.spec.id,
          update,
        )
      )
        throw new Error(`${name} has no ${update} handler`);
      deliverEvent(widgetOf(c.spec.id), update, { e: { elapsed, now: clockMs } });
      const rc = await settled();
      if (rc !== 0) throw new Error(`${name}'s ${update} failed: ${errorText()}`);
      return (await paintFrame(nameOrId, size)).commands;
    },
    windows,
    environment: sandbox,
    async emit(event) {
      const shown = windows.find((w) => shows(w.window, event.id));
      // Or a form's controls, in its mounted box.
      const onForm = shown
        ? null
        : [...formHosts].find(([id, root]) => trees.has(id) && shows(root, event.id));
      if (!shown && !onForm)
        throw new Error(`no shown window or form holds widget ${String(event.id)}`);
      if (shown) shown.renderer.emit(event);
      else
        requireFixture(
          formRenderers.get(requireFixture(onForm, "expected onForm")[0]),
          "expected formRenderers.get(onForm![0])",
        ).emit(
          event,
          requireFixture(
            trees.get(requireFixture(onForm, "expected onForm")[0]),
            "expected trees.get(onForm![0])",
          ),
        );
      return settled();
    },
    async click(target, withPointer = false) {
      const widget =
        typeof target === "string"
          ? requireFixture(all.get(idOf(target)), "program-host.ts: expected all.get(idOf(target))")
              .instance.widget
          : target;
      touch(byWidget.get(widget as Widget));
      const shown = windows.find((w) => shows(w.window, widget.id));
      // A form's control: its form's tree (a row's control is in its
      // Repeater's form).
      const onForm = shown
        ? null
        : [...formHosts].find(([id, root]) => trees.has(id) && shows(root, widget.id));
      // Or a floating surface the sandbox opened (an open drop-down's row).
      const floating = shown || onForm ? null : floatingWith(widget);
      if (!shown && !onForm && !floating)
        throw new Error(`no shown window or form holds widget ${String(widget.id)}`);
      const emit = (event: WidgetEvent) =>
        shown
          ? shown.renderer.emit(event)
          : floating
            ? sandboxRun.renderer.emit(event, floating)
            : requireFixture(
                formRenderers.get(requireFixture(onForm, "expected onForm")[0]),
                "expected formRenderers.get(onForm![0])",
              ).emit(
                event,
                requireFixture(
                  trees.get(requireFixture(onForm, "expected onForm")[0]),
                  "expected trees.get(onForm![0])",
                ),
              );
      const bounds = { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 };
      const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
      if (widget.kind === "checkbox" || widget.kind === "radio") {
        const inputs = shown
          ? requireFixture(
              shown.renderer.mounts.at(-1),
              "program-host.ts: expected shown.renderer.mounts.at(-1)",
            ).inputs
          : (
              floating ??
              requireFixture(
                trees.get(requireFixture(onForm, "program-host.ts: expected onForm")[0]),
                "program-host.ts: expected trees.get(onForm![0])",
              )
            ).inputs;
        const operation = inputs.beginCheckOperation(widget.id, "pointer");
        const sample = {
          pointerId: 1,
          pointerType: "mouse" as const,
          button: 0,
          buttons: 1,
          clientX: 1,
          clientY: 1,
          pressure: 0.5,
          width: 1,
          height: 1,
          tiltX: 0,
          tiltY: 0,
          twist: 0,
          movementX: 0,
          movementY: 0,
          primary: true,
          bounds,
          modifiers,
        };
        for (const phase of ["down", "up"] as const)
          inputs.check({
            type: "check-pointer",
            id: widget.id,
            operation,
            phase,
            inside: true,
            sample: phase === "up" ? { ...sample, buttons: 0, pressure: 0 } : sample,
          });
      } else {
        if (withPointer)
          emit({
            type: "pointer",
            id: widget.id,
            phase: "down",
            pointerId: 1,
            pointerType: "mouse",
            primary: true,
            button: 0,
            buttons: 1,
            clientX: 1,
            clientY: 1,
            movementX: 0,
            movementY: 0,
            pressure: 0.5,
            bounds,
            modifiers,
          });
        emit({
          type: "press",
          id: widget.id,
          button: 0,
          clientX: 1,
          clientY: 1,
          clickCount: 1,
          bounds,
          modifiers,
        });
      }
      return settled();
    },
    // Live views: enabled and ms follow the program's changes.
    timers: () =>
      fakes.timers.list().map((t) => ({
        id: t.id,
        kind: t.kind,
        get ms() {
          return t.ms;
        },
        get enabled() {
          return t.enabled && t.live;
        },
        formId: t.formId,
      })),
    tick: (id) => fakes.timers.tick(id),
    async fire(object, event, data = {}, form) {
      dispatchEvent(object, event, data as Record<string, unknown>, form);
      return settled();
    },
    controls: (form, group) => controlsOn(formOf(form), group ?? null),
    modal(object, event, data = {}, form) {
      pending.push(() => {
        dispatchEvent(object, event, data as Record<string, unknown>, form);
      });
    },
    modalClose(form) {
      pending.push(() => {
        windowSystem(hostForm(formOf(form))).pressCloseBox();
      });
    },
    modalDo(action) {
      pending.push(action);
    },
    rows(repeater) {
      const widget = all.get(idOf(repeater))?.instance.widget;
      if (!widget) return [];
      // A row's controls carry its build in their ids (`<id>@<row>`): the
      // controls under the list are grouped by it, and the rows ordered by
      // where they sit in the list (a row keeps its build as it moves).
      const rows = new Map<string, { out: Record<string, string>; at: number[] }>();
      const offset = (node: WidgetNode): number[] => {
        let top = 0;
        let left = 0;
        for (let up = node.parent; up && up !== widget; up = up.parent)
          if (up instanceof Widget) {
            top += up.getTop();
            left += up.getLeft();
          }
        return [top, left];
      };
      const walk = (node: WidgetNode) => {
        const c = node instanceof Widget ? byWidget.get(node) : undefined;
        const build = c?.spec.name ? /@(\d+)/.exec(c.spec.id)?.[1] : undefined;
        if (c && build !== undefined) {
          let row = rows.get(build);
          if (!row) rows.set(build, (row = { out: {}, at: offset(node) }));
          row.out[c.spec.name] = c.spec.id;
          const at = offset(node);
          if (
            requireFixture(at[0], "program-host.ts: expected at[0]") <
              requireFixture(row.at[0], "program-host.ts: expected row.at[0]") ||
            (at[0] === row.at[0] &&
              requireFixture(at[1], "program-host.ts: expected at[1]") <
                requireFixture(row.at[1], "program-host.ts: expected row.at[1]"))
          )
            row.at = at;
        }
        for (const child of childrenOf(node)) walk(child);
      };
      walk(widget);
      return [...rows.values()]
        .sort(
          (a, b) =>
            requireFixture(a.at[0], "program-host.ts: expected a.at[0]") -
              requireFixture(b.at[0], "program-host.ts: expected b.at[0]") ||
            requireFixture(a.at[1], "program-host.ts: expected a.at[1]") -
              requireFixture(b.at[1], "program-host.ts: expected b.at[1]"),
        )
        .map((r) => r.out);
    },
    get(name, key) {
      const c = requireFixture(
        all.get(idOf(name)),
        "program-host.ts:2365: expected all.get(idOf(name))",
      );
      const w = c.instance.widget;
      if (key === "left") return w.getLeft();
      if (key === "top") return w.getTop();
      if (key === "width") return w.getWidth();
      if (key === "height") return w.getHeight();
      return c.instance.get(key);
    },
    ref: (name) => widgetRef(requireFixture(all.get(idOf(name)), "expected all.get(idOf(name))")),
    formBox: (form) =>
      requireFixture(formHosts.get(formOf(form)), "expected formHosts.get(formOf(form))"),
    type(name, key, value) {
      const c = requireFixture(
        all.get(idOf(name)),
        "program-host.ts:2376: expected all.get(idOf(name))",
      );
      touch(c);
      c.instance.set(key, value);
    },
    async input(name, text) {
      const control = requireFixture(
        all.get(idOf(name)),
        "program-host.ts:2381: expected all.get(idOf(name))",
      );
      touch(control);
      control.instance.set("value", text);
      const widget = control.instance.widget;
      const shown = windows.find((w) => shows(w.window, widget.id));
      const onForm = shown
        ? null
        : [...formHosts].find(([id, root]) => trees.has(id) && shows(root, widget.id));
      if (!shown && !onForm)
        throw new Error(`no shown window or form holds widget ${String(widget.id)}`);
      const event = { type: "input" as const, id: widget.id, value: text };
      if (shown) shown.renderer.emit(event);
      else
        requireFixture(
          formRenderers.get(requireFixture(onForm, "expected onForm")[0]),
          "expected formRenderers.get(onForm![0])",
        ).emit(
          event,
          requireFixture(
            trees.get(requireFixture(onForm, "expected onForm")[0]),
            "expected trees.get(onForm![0])",
          ),
        );
      return settled();
    },
    popups,
    async command(name) {
      const hit = p.forms.flatMap((f) => f.doc.commands.map((m) => ({ f, m })));
      const found = hit.find(({ m }) => m.name === name);
      if (!found) throw new Error(`no command ${name}`);
      const command = hostForm(found.f.id).command(found.m.name);
      if (!command) throw new Error(`${found.f.doc.form.name} is not loaded: no command ${name}`);
      // As the palette, a key or a toolbar button does: the handler is
      // queued by the form's hook, then the blocks code gave its onRun.
      command.run();
      return settled();
    },
    async menu(text) {
      const last = popups.at(-1);
      if (!last) throw new Error("no popup has been shown");
      const search = (menu: Menu): Menu | undefined =>
        menu.items().find((m) => m.getText() === text) ??
        menu
          .items()
          .map(search)
          .find((m) => m);
      const item = search(last[1]);
      if (!item) throw new Error(`no menu row ${text}`);
      item.click();
      return settled();
    },
    formWindow(form) {
      return hostForm(form !== undefined ? formOf(form) : defaultFormId());
    },
    shown: () => [...new Set(shownForms().map((form) => form.name))],
    loaded: () => {
      syncBuilt();
      return [
        ...new Set(
          [...formHosts]
            .filter(([, host]) => host.isLoaded())
            .map(([id]) => requireFixture(forms.get(id), "expected forms.get(id)").doc.form.name),
        ),
      ];
    },
    async deliver(intent) {
      deliverIntent(program, intent);
      return settled();
    },
    // runtime.ts's callVerb / callExport: the program's Program.onVerb /
    // onExport handler answers; one that finishes without answering fails.
    async tell(verb, args) {
      if (!answersAsk(program, "verb", verb))
        throw new Error(`VERB_NOT_IMPLEMENTED: the program answers no verb ${verb}`);
      return answered(`Verbs.${verb}`, session.ask("verb", verb, (args ?? {}) as JsonValue));
    },
    async exportAs(format, value) {
      if (!answersAsk(program, "export", format))
        throw new Error(`the program answers no export ${format}`);
      return answered(
        `Exports.${format}`,
        session.ask("export", format, (value ?? null) as JsonValue),
      );
    },
    copies: () =>
      (syncBuilt(), [...forms.values()])
        .filter((f) => !isDefaultCopy(f.id))
        .map((f) => ({
          id: f.id,
          name: f.doc.form.name,
          loaded: formHosts.get(f.id)?.isLoaded() === true,
          shown: formHosts.get(f.id)?.isVisible() === true,
        })),
    controlOf(formId, name, key = "text") {
      // A form, or a UserControl on one: `<form>/<placing id>[/…]`.
      const [host, ...path] = formId.split("/");
      const doc = forms.get(checkedInvariant(host, "required host"))?.doc;
      const placed = path.length && doc ? specAt(doc, path.join("/")) : null;
      const unit = placed ? unitOf(placed.type) : null;
      const spec = (path.length ? unit?.doc : doc)?.controls.find((c) => c.name === name);
      if (!spec) throw new Error(`no control ${name} on ${formId}`);
      const local = [...path, spec.id].join("/");
      return requireFixture(
        all.get(copyObjectId(checkedInvariant(host, "required host"), local)),
        "program-host.ts:2469: expected all.get(copyObjectId(host, local))",
      ).instance.get(key);
    },
  };
}
