// A project run headless: its forms booted on the real Wren VM (a
// main-thread VM, or a worker one with a watchdog) with their controls built
// as runtime.ts builds them and answered by the same generated dispatch and
// the same control host (control-host.ts) — the same prelude, boot, start
// and event sources, the same form lifecycle (load / show / hide / unload)
// and one parked call for each dialog. The windows are flags; what stands in for them here is only what a
// window owns: which forms are loaded and shown, a form's own properties,
// focus and stacking (nothing to model). The desktop services are the shared
// fakes (fakes.ts). The test runner drives a program through it, and
// test-run.ts's `startTestRun` (the runtime's own tests) wraps it. Not
// imported by app code.

import { createVM } from "../../index.ts";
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
import { breakpointLines, runPauseOf, stepsOn, type ProgramLines } from "../debug-lines.ts";
import { ProgramFailure } from "./program-failure.ts";
import { wrenLiteral } from "../../bindings/dispatch.ts";
import { createEnteredForms } from "../current-form.ts";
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
import {
  attachDocument,
  makeDocument,
  type WindowDocument,
} from "../../../gui/internal/document.ts";
import { decodeDocument, encodeDocument } from "../document-runtime.ts";
import type { PrintOptions } from "../../../gui/toolkit.ts";
import { Form } from "../../../gui/form.ts";
import { type AnyControlInstance, type PropValue } from "../controls/registry.ts";
import { libraryControlsOf, projectControls, runControls } from "../controls/project-controls.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import {
  PLACED_MEMBERS,
  placedMember,
  codeValues,
  placedSurface,
  slotControl,
  tagValue,
  type UserControlUnit,
} from "../controls/user-control.ts";
import { findClass, outline } from "../code-model.ts";
import {
  deliverIntent,
  makeProgram,
  type ProgramIntent,
  type ProgramTerminal,
} from "../../../system/program/internal/program.ts";
import { resolveLibraries } from "../libraries.ts";
import { copyDoc, copyFormId, copyObjectId, docFormId, isDefaultCopy } from "../form-copies.ts";
import {
  bootSource,
  programErrorText,
  runnableFormCode,
  exportCallSource,
  verbCallSource,
  verbMethods,
  verbsSource,
  formObjects,
  preludeForms,
  preludeSource,
  runnableUserControlCode,
  startSource,
  type BootForm,
  type ObjectRef,
} from "../prelude.ts";
import {
  REPEATER_GHOST_ROWS,
  rowDoc,
  rowSuffix,
  templateExtent,
  withoutTemplates,
} from "../repeater-model.ts";
import {
  STARTUP_MAIN,
  projectSource,
  projectResource,
  selfPlacingUserControl,
  type ProjectDoc,
} from "../project-model.ts";
import {
  controlById,
  flowOfControl,
  outlineTree,
  slotOf,
  stateLooksOf,
  type ControlSpec,
  type FormDoc,
  type OutlineEntry,
} from "../form-model.ts";
import { Box, Canvas, type Widget } from "../../../gui/toolkit.ts";
import { canvasPainting } from "../../../gui/internal/widgets/canvas.ts";
import {
  registerSurface,
  unregisterSurface,
  replayPicture,
  type PictureCommand,
} from "../../../platform/drawing/surfaces.ts";
import {
  RecordingSurface,
  replayCommands,
  type PainterCommand,
} from "../../../platform/drawing/recording-surface.ts";
import { Drawn, drawnPicture } from "../../../gui/internal/widgets/drawn.ts";
import type { DrawingSurfaceSize } from "../../../platform/drawing/thread.ts";
import { fixedBacking } from "../../../gui/internal/widgets/canvas-painting.ts";
import { makePainter } from "../../../gui/internal/painters.ts";
import { RecordingRenderer, type WidgetNode } from "../../../gui/widget-kernel.ts";
import type { HostBindings } from "../../bindings/dispatch.ts";
import { wrapMenu, wrapWidget } from "../../generated/gui/toolkit/host.ts";
import { wrapForm } from "../../generated/gui/form/host.ts";
import { designTypeOf } from "../controls/widget-control.ts";
import {
  appendTitleCommands,
  buildFormCommands,
  formTray,
  type FormCommands,
  type FormTray,
} from "../run-commands.ts";
import type { HistoryTimeline } from "../../../gui/internal/history-timeline.ts";
import type { Menu } from "../../../gui/internal/menu-tree.ts";
import { wrapCommand } from "../../generated/gui/commands/host.ts";
import type { WindowShowRequest } from "../../../gui/internal/window-presenter.ts";
import { endSandbox, runSandbox } from "./sandbox.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { answeringMeasures } from "../../../gui/internal/sandbox-environment.ts";
import type { Window } from "../../../gui/internal/widgets/window.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import type { WidgetEvent } from "../../../platform/renderer/types.ts";
import type { RefuseUnfaked } from "../../types.ts";
import type { RichTextEmbedClick } from "../../../platform/renderer/rich-text-contract.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";

/** Recording surfaces' ids (`TestRun.paint`): far from any real surface's,
 *  and never reused while the process runs, since the registry is the
 *  thread's. */
let nextRecordingSurface = 1_000_000;

/** Each host's program is an app of its own (`droplet:test-<n>`), so the
 *  windows it shows are told from other programs'. */
let nextHost = 0;

/** How long a settle waits for blocks answered early into the program's
 *  waiting Terminal.readLine to return (`inputWaitSettled`). */
const INPUT_WAIT_LIMIT_MS = 10_000;

export interface TestRunOptions {
  /** Keep showDialog parked for tests that deliver its events in separate turns. */
  readonly holdDialogs?: boolean;
  /** Input and arguments for a terminal project under the in-memory runner. */
  readonly terminal?: { readonly args?: readonly string[]; readonly lines?: readonly string[] };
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
  /** A document app (G7): the file its document form's window shows, in
   *  `files` (default: a draft, `/Home/Library/<label>/Drafts/Draft.<type>`). */
  readonly documentPath?: string;
}

export type { PrintedDocument };

export interface TestRun {
  readonly vm: TestVM;
  /** The document the document form's window shows (a document app), once
   *  the form is made; its saves land in `files`. */
  document(): WindowDocument | null;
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
  /** A tray Store's history as its window's History panel last heard it
   *  (F16 § 10.5): null until the Store posted one. */
  storeHistory(formId: string, trayId: string): unknown;
  /** A tray Share's session as the VM last posted it (`wrench.share`):
   *  invite, role, state, hostName, members. */
  share(formId: string, trayId: string): unknown;
  /** A control's retained picture as it last committed it (the
   *  PictureCommand[] a Shape's canvas shows), by control name: a picture is
   *  committed a moment after it changes, so this waits for it. */
  picture(name: string): Promise<readonly PictureCommand[]>;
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
  readonly windows: readonly { readonly window: Window; readonly request: WindowShowRequest }[];
  /** Send toolkit input into a shown window (the widget `event.id` is in),
   *  as its renderer would, then run the blocks it fired. */
  emit(event: WidgetEvent): Promise<number>;
  /** A mouse click on a widget in a shown window, or on a loaded form's
   *  control (by name or id) — a checkbox's through the shared check
   *  executor, as a real click — then the blocks and handlers it fired. */
  click(widget: WidgetNode | string): Promise<number>;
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
  /** The toolkit Form `form` (the first form when none is named) runs in:
   *  its window, with the form's commands, toolbar and title list. */
  formWindow(form?: string): Window;
  /** Every popupMenu code asked for: [form id, the menu, x, y]. */
  readonly popups: [string, Menu, number | null, number | null][];
  /** Names of the forms whose windows are showing. */
  shown(): string[];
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
  /** The copies of forms their classes made (`Note.new(path)`), in order. */
  copies(): {
    readonly id: string;
    readonly name: string;
    readonly key: string | null;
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
  /** End the program, as runtime.ts does, once a step leaves it with no
   *  form loaded and no window open (`hasEnded`): its timers stop then, so a
   *  closed program does nothing further. Off by default: a test of a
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
  /** Wait for every interpret the program's events and blocks queued; the
   *  first failure's result code. */
  settled(): Promise<number>;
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
  /** Close the window code showed at `index` (in `windows`): it is hidden
   *  and stays closed (the program's own close request does not run); then
   *  settle what is queued. */
  closeWindow(index: number): Promise<number>;
  /** Whether the program has ended (runtime.ts's rule): no form left
   *  loaded and no window code showed still open. A hidden form that is
   *  still loaded keeps it running. */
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
}

/** A settle or interpret refused because an attached Main.run() is still
 *  running (`attachTerminal`): what it waits for could only run after. */
class WaitingForInputError extends Error {}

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
  if (opts.startup) formOf(opts.startup.form);
  // runtime.ts's start refuses the same project.
  const circular = selfPlacingUserControl(p);
  if (circular)
    throw new Error(
      `${circular.doc.form.name} is placed inside itself, so it could never be built.`,
    );
  // Its libraries, read as runtime.ts reads them; one that cannot be used
  // fails the start, as the run refuses it. Their UserControls (F15.5) are
  // control types of its forms.
  const resolved = await resolveLibraries(
    p,
    opts.file ?? "",
    async (path) => opts.libraries?.get(path) ?? null,
  );
  if (resolved.problems.length)
    throw new Error(`libraries: ${resolved.problems.map((x) => x.message).join("; ")}`);
  const signal = opts.signal;
  const stoppedError = () => new Error("the program was ended before it started");
  // Ended before anything is in place: nothing to undo.
  if (signal?.aborted) throw stoppedError();
  const libraryUnits = libraryControlsOf(resolved);
  const types = projectControls(p, libraryUnits);
  const all = new Map<string, TestControl>();
  const byWidget = new WeakMap<Widget, TestControl>();
  const byName = new Map<string, ControlSpec>();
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
    /** Closed by the user (`closeWindow`): it stays closed. */
    closed: boolean;
  }[] = [];
  const sandbox = runSandbox(fakes.files, (shown) =>
    windows.push({ ...shown, closed: false }),
  ).environment;
  // Each form's controls live on a recording renderer (a window with no
  // screen), placed in their containers, so focus and the rest work. Like
  // the sandbox's own renderers, it answers a measurement nothing was queued
  // for with an empty box at the origin: a control's getWidth() and a
  // code-built window's read 0 alike, never an error.
  const renderer = answeringMeasures(new RecordingRenderer<string>());
  const trees = new Map<string, (typeof renderer.mounts)[number]>();
  const formRoots = new Map<string, Box>();
  /** One run form's controls (a designer form, or a copy its class made:
   *  the copy's own ids, form-copies.ts). */
  function buildForm(f: { readonly id: string; readonly doc: FormDoc }, mount = true): void {
    const root = new Box().relative().w(f.doc.form.width).h(f.doc.form.height);
    if (!f.doc.form.userControl)
      root.onKeyStroke((sample) => windowSystem(hostForm(f.id)).deliverKey(sample));
    formRoots.set(f.id, root);
    // A Repeater's template controls are built per row (repeaterRows).
    const doc = withoutTemplates(f.doc);
    buildControls(f.id, doc, root);
    if (!mount) return;
    sandbox.ownMount(root, widgetKernel(root).mount(renderer, `form:${f.id}`, sandbox));
    const tree = renderer.mounts.at(-1)!;
    trees.set(f.id, tree);
    // A part's controls are in its host's window.
    for (const part of partsOf(f.id)) trees.set(part, tree);
  }
  /** Build `doc`'s controls into `root` as form `formId`'s (a form's own,
   *  or one Repeater row's). */
  function buildControls(formId: string, doc: FormDoc, root: Box): void {
    const built = new Map<string, Widget>();
    const instances = new Map<string, AnyControlInstance>();
    // Its UserControls are parts of it (runtime.ts's formControls).
    const kinds = runControls(
      p,
      (unit, props, context) => embedPart(formId, unit, props, context),
      libraryUnits,
    );
    for (const c of doc.controls) {
      const kind = kinds.type(c.type);
      const instance = kind.build("run", c.props, { group: c.parent ?? "form", controlId: c.id });
      instance.setStates(stateLooksOf(c));
      instance.widget.absolute().move(c.x, c.y, c.width, c.height);
      built.set(c.id, instance.widget);
      instances.set(c.id, instance);
      keep({ spec: c, instance, formId });
      // Names belong to their form (M2): `Form2.button1` names that form's;
      // a bare name, the first form's that has one. A copy's are reached
      // through `copies()`. A row's controls have no form-wide name.
      if (!isDefaultCopy(formId) || rowOfControl.has(c.id)) continue;
      byName.set(`${doc.form.name}.${c.name}`, c);
      if (!byName.has(c.name)) byName.set(c.name, c);
    }
    // A control goes in its container's slot (a SplitView's pane, a
    // UserControl's slot, F15.6), else its container, else the form.
    const frameOf = (c: ControlSpec): Widget => {
      if (!c.parent) return root;
      const slot = slotOf(controlById(doc, c.parent) ?? undefined, c.slot);
      return (slot === null ? null : instances.get(c.parent)?.slot?.(slot)) ?? built.get(c.parent)!;
    };
    for (const c of doc.controls) frameOf(c).child(built.get(c.id)!);
  }
  // ── Repeater rows (F16 § 6): runtime.ts's repeaterRows, over the maps ──
  interface TestRow {
    readonly key: number;
    readonly host: Box;
    readonly controls: readonly ControlSpec[];
  }
  interface TestRepeater {
    readonly formId: string;
    readonly designed: string;
    readonly id: string;
    readonly rows: Map<number, TestRow>;
    order: readonly number[];
  }
  const repeaters = new Map<string, TestRepeater>();
  const rowOfControl = new Map<string, { readonly state: TestRepeater; readonly key: number }>();
  function repeaterRows(
    formId: string,
    designed: string,
    allKeys: readonly number[],
  ): [number, Record<string, ObjectRef>][] {
    // A design-time preview reads bound rows and paints nothing of a
    // Repeater's: building a widget row per item would cost main-thread time
    // growing with the data (140 ms at 1,000 items), so only the rows the
    // designer itself shows (its ghost rows) are built. The VM still counts
    // every item; it simply has no row for the rest.
    const keys = opts.stopBeforeLoad ? allKeys.slice(0, REPEATER_GHOST_ROWS) : allKeys;
    const id = copyObjectId(formId, designed);
    const repeater = all.get(id);
    const doc = forms.get(formId)?.doc;
    if (!repeater || !doc) throw new Error("That Repeater is not on a loaded form.");
    const stateKey = `${formId}/${id}`;
    let state = repeaters.get(stateKey);
    if (!state) {
      state = { formId, designed, id, rows: new Map(), order: [] };
      repeaters.set(stateKey, state);
    }
    const wanted = new Set(keys);
    for (const [key, row] of state.rows)
      if (!wanted.has(key)) {
        for (const c of row.controls) {
          all.delete(c.id);
          rowOfControl.delete(c.id);
        }
        row.host.dispose();
        state.rows.delete(key);
      }
    const extent = templateExtent(doc.controls, repeater.spec);
    const across = repeater.instance.get("direction") === "row";
    const size = across
      ? { width: extent.width, height: repeater.spec.height }
      : { width: repeater.spec.width, height: extent.height };
    const made: [number, Record<string, ObjectRef>][] = [];
    for (const key of keys) {
      if (state.rows.has(key)) continue;
      const row = rowDoc(doc, id, rowSuffix(key), size);
      // Each row control is known as a row's before it is built, so it
      // takes no form-wide name.
      for (const c of row.controls) rowOfControl.set(c.id, { state, key });
      const host = new Box().relative().flexNone().w(size.width).h(size.height).clip();
      buildControls(formId, row, host);
      const refs: Record<string, ObjectRef> = {};
      for (const c of row.controls) {
        if (c.name) refs[c.name] = widgetRef(all.get(c.id)!);
      }
      state.rows.set(key, { key, host, controls: row.controls });
      made.push([key, refs]);
    }
    state.order = [...keys];
    repeater.instance.widget.replaceChildren(keys.map((k) => state!.rows.get(k)!.host));
    return made;
  }
  const forms = new Map<string, { readonly id: string; readonly doc: FormDoc }>(
    p.forms.map((f) => [f.id, f]),
  );
  // ── UserControls (F15): runtime.ts's parts, over the maps ───────────────
  /** Each run form's parts, by id. */
  const partsOn = new Map<string, string[]>();
  /** A placed UserControl's run id, by the id of the control placing it. */
  const partOfControl = new Map<string, string>();
  /** Each part's host form and placing control (runtime.ts's hostOfPart). */
  const hostOfPart = new Map<string, { hostId: string; controlId: string }>();
  /** Each part's code properties' stored values. */
  const partValues = new Map<string, Record<string, JsonValue>>();
  /** Every part on a form, nested ones after their host (the Unload order). */
  const partsOf = (id: string): string[] =>
    (partsOn.get(id) ?? []).flatMap((part) => [part, ...partsOf(part)]);
  /** The same, nested ones first (the Load order: runtime.ts's madeParts). */
  const partsInnerFirst = (id: string): string[] =>
    (partsOn.get(id) ?? []).flatMap((part) => [...partsInnerFirst(part), part]);
  function embedPart(
    hostId: string,
    unit: UserControlUnit,
    props: Readonly<Record<string, PropValue>>,
    context: { readonly controlId?: string },
  ) {
    const controlId = context.controlId!;
    const id = `${unit.id}~${controlId}`;
    const part = { id, doc: copyDoc(unit.doc, id) };
    forms.set(id, part);
    handlers.set(id, handlers.get(unit.id)!);
    partsOn.set(hostId, [...(partsOn.get(hostId) ?? []), id]);
    partOfControl.set(controlId, id);
    hostOfPart.set(id, { hostId, controlId });
    buildForm(part, false);
    // runtime.ts's embedPart: forwarded values to its controls, code ones
    // to its object before any Load.
    for (const e of unit.doc.form.exposed ?? [])
      if (props[e.name] !== undefined)
        all.get(copyObjectId(id, e.control))?.instance.set(e.prop, props[e.name]!);
    partValues.set(id, codeValues(unit.doc, props));
    return placedSurface(
      formRoots.get(id)!,
      props,
      () => {},
      (name) => {
        const control = slotControl(unit.doc, name);
        return control === null
          ? null
          : (all.get(copyObjectId(id, control))?.instance.widget ?? null);
      },
    );
  }
  /** Each run form's key (`this.key`). */
  const keys = new Map<string, string | null>();
  const copyCount = new Map<string, number>();
  /** Each verb call's answer, by serial (runtime.ts's verbWaits). */
  const verbAnswers = new Map<number, unknown>();
  let verbSerial = 0;
  const verbs = verbMethods([...p.forms.map((f) => f.doc), ...p.modules]);
  const exportMethods = new Map(
    [...verbMethods([...p.forms.map((f) => f.doc), ...p.modules], "Exports")].filter(
      ([, m]) => m.takesArgs,
    ),
  );
  /** A copy of designer form `docId` its class made (runtime.ts's newCopy). */
  function newCopy(docId: string): string {
    const designed = forms.get(docId)!;
    const n = (copyCount.get(docId) ?? 0) + 1;
    copyCount.set(docId, n);
    const id = copyFormId(docId, n);
    const copy = { id, doc: copyDoc(designed.doc, id) };
    forms.set(id, copy);
    handlers.set(id, handlers.get(docId)!);
    buildForm(copy);
    return id;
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
  try {
    for (const f of p.forms) buildForm(f);
  } catch (e) {
    endSandbox(sandbox);
    throw e;
  }
  let madeSerial = 0;
  let bindings: HostBindings | null = null;
  /** The prelude's dispatcher block (WrenchHost_.listen_). */
  let dispatcher: number | null = null;
  const hostAction = (event: JsonValue[]): void => {
    if (dispatcher !== null) bindings?.fire(dispatcher, [event]);
  };
  /** A dialog's one parked call settles when its form unloads. */
  const dialogEnds = new Map<string, (value: string) => void>();
  function widgetRef(c: TestControl): ObjectRef {
    return bindings!.ref(wrapWidget.wrap(c.instance.widget)) as ObjectRef;
  }
  /** The control a ref Wren sent back names (runtime.ts's controlOfRef). */
  function controlOfRef(ref: unknown): TestControl {
    const instance = bindings!.resolve(ref);
    if (!instance) throw new Error("That control no longer exists.");
    const widget = wrapWidget.unwrap(instance);
    const known = byWidget.get(widget);
    if (known) return known;
    const type = designTypeOf(widget);
    if (!type) throw new Error("Only the Toolbox's controls can be put on a form.");
    const kind = types.type(type);
    const id = `rt_${++madeSerial}`;
    const c: TestControl = {
      spec: {
        id,
        type,
        name: "",
        x: widget.getLeft(),
        y: widget.getTop(),
        width: widget.getWidth() || kind.defaultSize.width,
        height: widget.getHeight() || kind.defaultSize.height,
        tabIndex: 100000 + madeSerial,
        props: {},
      },
      instance: kind.adopt(widget),
      formId: null,
    };
    keep(c);
    return c;
  }
  const idOf = (nameOrId: string) => byName.get(nameOrId)?.id ?? nameOrId;
  // Each loaded form's commands on its toolkit Form (runtime.ts's
  // f.commands), built when it loads.
  const formCommands = new Map<string, FormCommands>();
  const commandsOf = (formId: string): FormCommands => {
    let made = formCommands.get(formId);
    if (made) return made;
    // A UserControl (a part) has no window of its own.
    const win = hostOfPart.has(formId) ? null : hostForm(formId);
    made = buildFormCommands(forms.get(formId)!.doc, win);
    formCommands.set(formId, made);
    if (win) appendTitleCommands(win, trayOf(formId).install(win));
    return made;
  };
  /** Each form's tray commands (runtime.ts's RunForm.tray). */
  const trays = new Map<string, FormTray>();
  const trayOf = (formId: string): FormTray => {
    let tray = trays.get(formId);
    if (tray) return tray;
    const kinds = (forms.get(formId)!.doc.tray ?? []).map((t) => t.kind);
    tray = formTray(
      { store: kinds.includes("Store"), share: kinds.includes("Share") },
      {
        step: (trayId, op, arg) => hostAction([formId, "history", trayId, op, arg]),
        showShare: () => {},
      },
    );
    trays.set(formId, tray);
    return tray;
  };
  const popups: [string, Menu, number | null, number | null][] = [];
  const loaded = new Set<string>();
  const visible = new Set<string>();
  const messages = fakes.dialogs.shown();
  const clipboard = fakes.clipboard;
  const files = fakes.files.map;
  /** Tray Stores' history timelines, by `<form id>/<tray id>` (the posts). */
  const storeHistories = new Map<string, unknown>();
  /** Tray Shares' sessions, by `<form id>/<tray id>` (the posts). */
  const shares = new Map<string, unknown>();
  const pending: (() => void)[] = [];
  const calls: unknown[][] = [];
  const printed = fakes.printer.pages();
  /** The startup form is entered by the prelude before it starts its Load. */
  const startFormId: string | null = opts.startup
    ? formOf(opts.startup.form)
    : p.project.startup === STARTUP_MAIN
      ? null
      : p.project.startup;
  const entered = createEnteredForms();
  const blockOwners = new Map<number, string | null>();
  const activeForm = (): string | null =>
    entered.current(bindings?.runningBlocks() ?? [], (id) => blockOwners.get(id) ?? null);
  type Wiring = { fid: string; object: string; event: string; method: string };
  let pendingWiring: Wiring | null = null;
  const wirings = new Map<number, Wiring>();
  const formLives = new Map<string, AbortController>();
  const formLife = (fid: string): AbortSignal => {
    let life = formLives.get(fid);
    if (!life) formLives.set(fid, (life = new AbortController()));
    return life.signal;
  };
  // ── An attached terminal (`attachTerminal`) ──────────────────────────────
  const attached = !!opts.attachTerminal && startFormId === null;
  /** Main.run() is still running (an attached terminal program only). */
  let mainRunning = false;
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
  };
  fakes.timers.attach(timerHost);

  function formOf(name: string): string {
    const f = p.forms.find((x) => x.doc.form.name === name);
    if (!f) throw new Error(`no form ${name}`);
    return f.id;
  }

  /** Each form's toolkit Form (runtime.ts's hostForm): a fresh one after
   *  every unload. */
  const formHosts = new Map<string, Form>();
  // A form's window never shows here: its print() records what it would
  // print — the window's title and page setup under the print's options.
  const formPrints: [string, PrintOptions][] = [];
  class PrintedForm extends Form {
    constructor(readonly formId: string) {
      super();
    }
    // Its window never shows: a popup is recorded.
    override popupMenu(menu: Menu, x?: number, y?: number): this {
      popups.push([this.formId, menu, x ?? null, y ?? null]);
      return this;
    }
    override print(options: PrintOptions = {}): this {
      formPrints.push([
        this.formId,
        { title: this.getTitle(), ...this.getPageSetup(), ...options },
      ]);
      return this;
    }
  }
  // A document app's window shows one file (runtime.ts opens it through
  // document-runtime.ts): here the file is in `files`, saved at once.
  const docSpec = p.project.app.document;
  let testDocument: WindowDocument | null = null;
  let docEdited = false;
  function documentFor(): WindowDocument {
    if (testDocument) return testDocument;
    const spec = docSpec!;
    const path = opts.documentPath ?? `/Home/Library/${spec.label}/Drafts/Draft.${spec.type}`;
    testDocument = makeDocument(
      {
        path: () => path,
        isDraft: () => path.includes("/Drafts/"),
        edited: () => docEdited,
        changed: (value) => {
          docEdited = true;
          files.set(path, encodeDocument(spec.content, value));
        },
        markEdited: () => {
          docEdited = true;
        },
        save: async () => {},
        // Not shared here: document-runtime.test.ts shares over a hub.
        shareState: () => ({
          sharing: false,
          role: "",
          state: "",
          editable: true,
          hostName: "",
          memberCount: 0,
        }),
        share: async () => {},
        stopSharing: async () => {},
        showShareInfo: () => {},
      },
      decodeDocument(spec.content, files.get(path) ?? ""),
    );
    return testDocument;
  }
  function hostForm(formId: string): Form {
    const had = formHosts.get(formId);
    if (had && !had.isClosed()) return had;
    const f = forms.get(formId)!;
    const host = new PrintedForm(formId)
      .title(f.doc.form.text)
      .setBodySize(f.doc.form.width, f.doc.form.height);
    host.formSurface(formRoots.get(formId)!);
    if (docSpec && formId === docSpec.form) attachDocument(host, documentFor());
    formHosts.set(formId, host);
    return host;
  }

  const widgetOf = (id: string) => wrapWidget.wrap(all.get(id)!.instance.widget);

  const json =
    (fn: (...args: never[]) => unknown) =>
    (arg: string): string => {
      const parsed: unknown = JSON.parse(arg);
      return JSON.stringify(
        (fn as (...a: unknown[]) => unknown)(...(Array.isArray(parsed) ? parsed : [parsed])) ??
          null,
      );
    };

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
  const programApp = `droplet:test-${++nextHost}`;
  const program = makeProgram({
    title: p.project.name || (p.forms[0]?.doc.form.name ?? ""),
    path: "",
    app: programApp,
    end() {},
    ...(docSpec
      ? {
          openFile: (path: string) => {
            calls.push(["program", "openFile", [path]]);
          },
        }
      : {}),
    ...(opts.resources || p.resources?.length
      ? {
          async resource(name: string) {
            const embedded = projectResource(p, name);
            if (embedded) return embedded;
            const bytes = opts.resources?.get(name);
            if (!bytes) throw new YoreError(`There is no ${name} beside the project.`, "NOT_FOUND");
            return bytes;
          },
        }
      : {}),
    // Its Terminal (system/terminal), as a run attaches a terminal app's
    // streams: attached, the fakes' terminal a test types into; otherwise
    // `terminal`'s arguments and lines, the input ending after them.
    ...(attached || opts.terminal || p.project.app.kind === "terminal"
      ? { terminal: attached ? attachedTerminal() : seededTerminal() }
      : {}),
  });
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
      readLine: async () => lines.shift() ?? null,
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
  const engine = await createVM({
    thread: opts.thread ?? (stepInto || debugging || opts.watchdog ? "worker" : "main"),
    modules: resolved.modules,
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
                debug!.resume("stepInto");
              else stepInto(pause, debug!);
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
                  ...(raw.message !== undefined ? { message: programErrorText(raw.message) } : {}),
                });
                if (stepsOn(lines, raw, pause)) debug!.resume("stepInto");
                else {
                  if (pause.reason === "error") unrecordedErrorStop = pause;
                  debugging.onPause(pause, programDebug!);
                }
              },
            },
          }
        : {}),
    stdlib: true,
    program: { title: () => p.forms[0]?.doc.form.name ?? "" },
    library: preludeSource(preludeForms(p.forms), preludeForms(p.userControls), p.records),
    methods: {
      "wrench.actionEnter": json(() => null),
      "wrench.actionLeave": json(() => null),
      "wrench.enter": json((fid: string) => {
        entered.enter(fid, bindings?.runningBlocks().at(-1) ?? null);
        return null;
      }),
      "wrench.leave": json((fid: string) => {
        entered.leave(fid);
        return null;
      }),
      "wrench.wiring": json((fid: string, object: string, event: string, method: string) => {
        pendingWiring = { fid, object, event, method };
        return null;
      }),
      "wrench.wiringDone": json(() => {
        pendingWiring = null;
        return null;
      }),
      // runtime.ts's control / placeControl / listen, over the maps.
      "wrench.control": json((formId: string, designed: string) => {
        const id = copyObjectId(formId, designed);
        const made = formCommands.get(formId);
        const command = made?.byId.get(id);
        if (command) return bindings!.ref(wrapCommand.wrap(command));
        const popup = made?.popups.get(id);
        if (popup) return bindings!.ref(wrapMenu.wrap(popup));
        const part = partOfControl.get(id);
        if (part) return { part_: part };
        return widgetRef(all.get(id)!);
      }),
      "wrench.newInstance": json((docId: string) => newCopy(docId)),
      "wrench.rows": json((fid: string, designed: string, keys: number[]) =>
        repeaterRows(fid, designed, keys),
      ),
      // runtime.ts's forwardPart / raiseFromPart.
      "wrench.forward": json((fid: string, name: string, value?: PropValue) => {
        const part = forms.get(fid)!;
        if (PLACED_MEMBERS.includes(name)) {
          const c = all.get(hostOfPart.get(fid)!.controlId)!;
          return placedMember(c.instance, name, value as JsonValue | undefined);
        }
        const e = (part.doc.form.exposed ?? []).find((x) => x.name === name);
        const c = e && all.get(copyObjectId(fid, e.control));
        if (!e || !c) throw new Error(`${part.doc.form.name} has no property ${name}.`);
        if (value !== undefined) c.instance.set(e.prop, value);
        const kind = types.type(c.spec.type).props.find((p) => p.key === e.prop)?.kind ?? "";
        return tagValue(kind, c.instance.get(e.prop));
      }),
      "wrench.verbResult": json((serial: number, value: unknown) => {
        verbAnswers.set(serial, value);
        return null;
      }),
      "wrench.place": json(
        (ref: unknown, formId: string | null, parent: unknown, slot?: string | null) => {
          const c = controlOfRef(ref);
          c.formId = formId;
          const widget = c.instance.widget;
          widget.parent?.remove(widget);
          if (formId !== null) {
            const container = parent === null ? null : controlOfRef(parent).instance;
            const into =
              container === null
                ? formRoots.get(formId)!
                : ((slot ? container.slot?.(slot) : null) ?? container.widget);
            into.child(widget.absolute());
          }
          return null;
        },
      ),
      "wrench.formRef": json((id: string) => bindings!.ref(wrapForm.wrap(hostForm(id)))),
      "wrench.group": json((id: string, name: string | null) =>
        controlsOn(id, name).map((c) => bindings!.ref(widgetOf(c))),
      ),
      // A bound row's formula failed (F16 § 8.1): the run turns it into the
      // amber cord; here it is told to `onBindingFailed` (a preview names the
      // binding in its error). Unanswered, it surfaced as the VM's first error
      // ("no host method answers this call"), hiding the formula's own.
      "wrench.bindingFailed": json((fid: string, label: string, message?: string) => {
        opts.onBindingFailed?.(docFormId(fid), label, message);
        return null;
      }),
      // A tray Store's history timeline (F16 § 10.5): kept per form and tray
      // item, for a test to read (storeHistory).
      "wrench.storeHistory": json((fid: string, id: string, timeline: unknown) => {
        storeHistories.set(`${fid}/${id}`, timeline);
        trayOf(fid).postHistory(id, timeline as HistoryTimeline);
        return null;
      }),
      // A tray Share's session as the VM posts it (F16 § 7.5): kept per
      // form and tray item, for a test to read (share).
      "wrench.share": json((fid: string, id: string, state: unknown) => {
        shares.set(`${fid}/${id}`, state);
        trayOf(fid).shareReady();
        return null;
      }),
      // A tray Share with no invite of its own: a test run is never opened
      // with one, so it hosts.
      "wrench.invite": json(() => null),
      "wrench.form": json((id: string, what: string, arg?: unknown) => {
        switch (what) {
          case "load": {
            loaded.add(id);
            commandsOf(id);
            // Its parts, for the VM to make their objects (prelude load_).
            const parts = partsInnerFirst(id).map((part) => [
              part,
              docFormId(part),
              partValues.get(part) ?? {},
            ]);
            return parts.length ? parts : null;
          }
          case "parts":
            return partsOf(id);
          case "show":
            visible.add(id);
            return null;
          case "hide":
            visible.delete(id);
            return null;
          case "unload":
            const owners = new Set([id, ...partsOf(id)]);
            const released = [...wirings]
              .filter(([, wiring]) => owners.has(wiring.fid))
              .map(([block]) => block);
            for (const block of released) {
              wirings.delete(block);
              bindings?.releaseCallback(block);
            }
            loaded.delete(id);
            visible.delete(id);
            formLives.get(id)?.abort();
            formLives.delete(id);
            // A dialog may close inside one of the blocks answered early.
            dialogEnds.get(id)?.("null");
            dialogEnds.delete(id);
            formHosts.get(id)?.dispose();
            formHosts.delete(id);
            // Loaded again, its commands are the Commands panel's again.
            formCommands.delete(id);
            trays.get(id)?.unload();
            // Controls code added go with the form.
            for (const c of all.values())
              if (c.formId === id && c.spec.id.startsWith("rt_")) c.formId = null;
            return released.length ? released : null;
          case "visible":
            return visible.has(id);
          case "key":
            keys.set(id, arg === null || arg === undefined ? null : String(arg));
            return null;
          default:
            throw new Error(`form has no ${what}`);
        }
      }),
      // This harness forgives a dialog with no queued driver action by
      // settling it. A real run waits until the form unloads.
      "wrench.dialog": (arg: string) => {
        const id = JSON.parse(arg) as string;
        let settle!: (value: string) => void;
        const finished = new Promise<string>((resolve) => (settle = resolve));
        dialogEnds.set(id, settle);
        visible.add(id);
        return bindings!.park(finished, (answered) => {
          if (!loaded.has(id)) return settle("null");
          while (pending.length) {
            pending.shift()!();
            if (answered()) return;
          }
          if (!opts.holdDialogs) settle("null");
        });
      },
      "wrench.dispatcher": json((id: unknown) => {
        dispatcher = typeof id === "number" ? id : null;
        return null;
      }),
    },
    hosts: {
      bindings: fakes.bindings,
      ...(opts.refuseUnfaked ? { refuseUnfaked: opts.refuseUnfaked } : {}),
      onBindings: (made) => {
        bindings = made;
      },
      // A block runs as the form that handed it over, including a timer made
      // in another form's Load inside a Click handler.
      caller: () => {
        const fid = activeForm();
        return {
          program,
          environment: sandbox,
          ...(fid
            ? {
                window: hostForm(hostOfPart.get(fid)?.hostId ?? fid),
              }
            : {}),
        };
      },
      blockCaller: (id) => {
        const wiring = pendingWiring;
        pendingWiring = null;
        if (wiring) wirings.set(id, wiring);
        const fid = wiring?.fid ?? activeForm();
        blockOwners.set(id, fid);
        if (fid === null) return;
        const owner = hostOfPart.get(fid)?.hostId ?? fid;
        return {
          program,
          environment: sandbox,
          window: hostForm(owner),
          signal: formLife(fid),
        };
      },
      onBlockSettled: ({ kind, id, failed }) => {
        if (kind === "release") {
          blockOwners.delete(id);
          wirings.delete(id);
        }
        if (failed !== null) blockFailed = true;
        for (const wake of blockSettlers) wake();
        blockSettlers.clear();
      },
    },
  }).catch((e: unknown) => {
    fakes.timers.detach(timerHost);
    endSandbox(sandbox);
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
        return await engine.interpret(source, debugOptions(options));
      } finally {
        entered.interpretSettled();
      }
    },
    output: () => chunks.join(""),
    errors: () => errors.slice(),
    reset: () => {
      chunks.length = 0;
      errors.length = 0;
    },
    setRandomSeed: engine.setRandomSeed,
    dispose: engine.dispose,
    ...(engine.debugger ? { debugger: engine.debugger } : {}),
    ...(engine.watchdog ? { watchdog: engine.watchdog } : {}),
  };

  function controlsOn(formId: string, group: string | null): string[] {
    return [...all.values()]
      .filter((c) => c.formId === formId)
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
    return !!shown && !shown.closed && shown.window.isVisible();
  };
  /** No form left loaded and no window code showed still open. */
  const hasEnded = (): boolean =>
    !mainRunning && loaded.size === 0 && !windows.some((_, i) => windowOpen(i));
  /** Started: from here a step that unloads the last form and closes the
   *  last window ends
   *  the program (`endWhenClosed`). */
  let booted = false;
  /** Undo everything the host put in place: its timers, its UI environment,
   *  its VM. Once, however often it is asked (dispose, an abort, a failed
   *  boot). */
  let tearingDown: Promise<void> | null = null;
  /** Each Canvas's recording surface (`paint`), by control id. */
  const recorded = new Map<string, Recorder>();
  const teardown = (): Promise<void> =>
    (tearingDown ??= (async () => {
      fakes.timers.detach(timerHost);
      // An attached Main.run() parked in readLine never comes back by itself.
      endMain("the program was ended");
      try {
        endSandbox(sandbox);
        // The Canvases' recording surfaces leave their registry (the page's
        // outlives the program; a worker's is told before the worker ends).
        for (const rec of recorded.values()) rec.dispose();
        recorded.clear();
      } finally {
        // Whatever else failed, the program's VM (its worker) ends.
        await vm.dispose();
      }
    })());
  // Aborted while booting, a startup interpret parked in a host call never
  // comes back: disposing the VM ends it (its interpret rejects).
  const onAbort = () => void teardown().catch(() => {});
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const contains = (root: WidgetNode, id: number): boolean =>
    root.id === id || root.childNodes.some((c) => contains(c, id));
  const BUTTONS: Record<string, number> = { left: 0, middle: 1, right: 2 };
  const BOUNDS = { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 };
  /** Send what the user would do into a control's widget; false when the
   *  event has no input (a Change the test raises directly). */
  function synthesize(
    w: Widget,
    formId: string,
    event: string,
    data: Record<string, unknown>,
  ): boolean {
    const tree = trees.get(formId);
    if (!tree) return false;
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
            id: w.id,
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
          key: String(data.key ?? ""),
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
        dispose: () => thread.detach(id),
        frame: 0,
      };
    }
    const id = nextRecordingSurface++;
    const surface = new RecordingSurface({ images: "bytes" });
    registerSurface(id, surface);
    return {
      id,
      end: async (frame) => surface.end(frame),
      dispose: () => unregisterSurface(id),
      frame: 0,
    };
  }
  let clockMs = 0;
  const errorText = () =>
    vm
      .errors()
      .map((e) => e.message)
      .join("; ");
  /** The Canvas named (or with id) `nameOrId`, and its name. */
  function canvasControl(nameOrId: string): [TestControl, string] {
    const c = all.get(idOf(nameOrId));
    const name = c?.spec.name ?? nameOrId;
    if (!c || !(c.instance.widget instanceof Canvas)) throw new Error(`${name} is not a Canvas`);
    if (c.formId === null) throw new Error(`${name} is on no form`);
    return [c, name];
  }
  async function paintFrame(
    nameOrId: string,
    size: Partial<DrawingSurfaceSize> = {},
  ): Promise<PaintedFrame> {
    const [c, name] = canvasControl(nameOrId);
    if (!hasWiring(c.formId!, c.spec.id, "Paint")) throw new Error(`${name} has no Paint handler`);
    let rec = recorded.get(c.spec.id);
    if (!rec) recorded.set(c.spec.id, (rec = recorder()));
    const canvas = c.instance.widget as Canvas;
    const fixed = fixedBacking(canvas);
    const width = size.width ?? fixed?.width ?? (canvas.getWidth() || c.spec.width || 0);
    const height = size.height ?? fixed?.height ?? (canvas.getHeight() || c.spec.height || 0);
    const density = size.density ?? 1;
    const frame = ++rec.frame;
    bindings!.deliverEvent(widgetOf(c.spec.id), "Paint", {
      e: { painter: makePainter(rec.id, frame, width, height, density) },
    });
    const rc = await settled();
    // Ended either way: a painter the handler kept draws no more.
    const commands = await rec.end(frame);
    if (rc !== 0) throw new Error(`${name}'s Paint failed: ${errorText()}`);
    return { commands, width, height };
  }
  async function formSnapshot(formName: string): Promise<PaintedFrame> {
    const formId = formOf(formName);
    const doc = forms.get(formId)!.doc;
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
        if (!c || c.formId !== formId || rowOfControl.has(c.spec.id)) continue;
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
    // Only Canvases and Shapes are drawn: a form with neither would be a
    // plain rectangle that matches whatever its other controls show.
    if (
      !placed.some(
        ({ c }) => c.instance.widget instanceof Canvas || c.instance.widget instanceof Drawn,
      )
    )
      throw new Error(
        `${formName} has nothing a snapshot can draw: only its Canvases and Shapes are drawn. Snapshot a Canvas instead: Snapshot.of(form.paint("canvas1")).`,
      );
    // Each Canvas's Paint first (each settles what it ran), then what the
    // others show once that has settled.
    const frames = new Map<Placed, PaintedFrame>();
    for (const at of placed) {
      const w = at.c.instance.widget;
      if (w instanceof Canvas && hasWiring(formId, at.c.spec.id, "Paint"))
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
      const frame = frames.get(at);
      const w = at.c.instance.widget;
      const picture =
        frame === undefined
          ? w instanceof Drawn
            ? drawnPicture(w, at.width, at.height)
            : w instanceof Canvas
              ? canvasPainting(w).shownPicture()
              : null
          : null;
      if (frame === undefined && !picture?.length) continue;
      b.save();
      b.translate(at.x, at.y);
      b.clipRect(0, 0, at.width, at.height, false);
      // A Canvas with a fixed backing is drawn at the backing's size and
      // shown scaled to its box, as the desktop shows it.
      const backing = w instanceof Canvas ? fixedBacking(w) : null;
      if (backing && backing.width > 0 && backing.height > 0)
        b.scale(at.width / backing.width, at.height / backing.height);
      if (frame !== undefined) replayCommands(b, frame.commands);
      else replayPicture(b, picture!);
      b.restore();
    }
    return { commands: surface.end(1), width, height };
  }
  async function settled(): Promise<number> {
    try {
      return await settleRuns();
    } finally {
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
          `what ran inside the program's waiting Terminal.readLine did not return within ${INPUT_WAIT_LIMIT_MS / 1000} s`,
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
      if (!(await fakes.drainNetwork())) break;
      counted();
    }
    if (blockFailed) rc = 2;
    blockFailed = false;
    // What just settled unloaded the last form and closed the last window: the program has
    // ended, and nothing it armed fires again (detach is idempotent).
    if (opts.endWhenClosed && booted && hasEnded()) fakes.timers.detach(timerHost);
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
  // Each form's class on its base class, as runtime.ts compiles it.
  const runnable: ProjectDoc = {
    ...p,
    forms: p.forms.map((f) => ({
      id: f.id,
      doc: { ...f.doc, code: runnableFormCode(f.doc.code, f.doc.form.name) ?? f.doc.code },
    })),
    userControls: p.userControls.map((u) => ({
      id: u.id,
      doc: {
        ...u.doc,
        code: runnableUserControlCode(u.doc.code, u.doc.form.name) ?? u.doc.code,
      },
    })),
  };
  /** A boot step, or the abort: a step parked in a host call need not come
   *  back for an aborted start to end (whatever thread the VM is on). */
  const untilEnded = <T>(step: Promise<T>): Promise<T> =>
    signal
      ? Promise.race([
          step,
          new Promise<never>((_, reject) => {
            if (signal.aborted) reject(stoppedError());
            else signal.addEventListener("abort", () => reject(stoppedError()), { once: true });
          }),
        ])
      : step;
  // A project that fails to compile, boot or start leaves nothing behind.
  let startupName: string | null;
  try {
    const source = projectSource(runnable);
    prefixLines = source.prefixLines;
    lines = { units: source.units, libraries: resolved.libraries };
    // The breakpoints, now that the program's lines are known (nothing of
    // the project's runs before this compile).
    if (debugging) programDebug?.setBreakpoints(debugging.breakpoints());
    const compiled = await untilEnded(vm.interpret(source.source));
    if (compiled !== 0) throw new Error(`project did not compile: ${JSON.stringify(vm.errors())}`);
    const boot: BootForm[] = p.forms.map((f) => {
      const cls = findClass(outline(f.doc.code), f.doc.form.name);
      return {
        id: f.id,
        name: f.doc.form.name,
        objects: formObjects(f.doc),
        userConstructor: !!cls?.members.some(
          (m) => m.kind === "constructor" && m.name === "new" && !m.params.length,
        ),
        handlers: [...handlers.get(f.id)!].map(([method, arity]) => ({ method, arity })),
      };
    });
    if (
      (verbs.size || exportMethods.size) &&
      (await untilEnded(
        vm.interpret(verbsSource(verbs.values(), exportMethods.values()), {
          library: true,
        }),
      )) !== 0
    )
      throw new Error(`verbs failed: ${JSON.stringify(vm.errors())}`);
    const partBoot = p.userControls.map((u) => ({
      id: u.id,
      name: u.doc.form.name,
      userConstructor: !!findClass(outline(u.doc.code), u.doc.form.name)?.members.some(
        (m) => m.kind === "constructor" && m.name === "new" && !m.params.length,
      ),
    }));
    if ((await untilEnded(vm.interpret(bootSource(boot, partBoot), { library: true }))) !== 0)
      throw new ProgramFailure(
        `boot failed: ${JSON.stringify(vm.errors())}`,
        shownStop(vm.errors()),
      );
    // Running before its first host call can come back.
    if (attached) mainRunning = true;
    const before = vm.errors().length;
    const startRun = engine
      .interpret(
        startSource(
          startFormId === null ? "main" : { form: startFormId },
          opts.stopBeforeLoad === true,
        ),
        {
          ...debugOptions({ library: true }),
          ...(stepInto ? { debug: true, stepInto: true } : {}),
        },
      )
      .finally(() => entered.interpretSettled());
    if (attached) {
      // Main.run() runs on: the start is over once it waits for input or
      // ends. Its failure is its exit code, not the start's.
      void startRun.then(
        (rc) => endMain(rc === 0 ? null : runtimeErrorsSince(before)),
        (e: unknown) => endMain(e instanceof Error ? e.message : String(e)),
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
    // The form it started with, before anything else is shown or closed
    // (none: a program with no forms).
    const startId = startFormId ?? p.forms.find((f) => visible.has(f.id))?.id ?? p.forms[0]?.id;
    startupName = startId === undefined ? null : forms.get(startId)!.doc.form.name;
    booted = true;
    if (signal?.aborted) throw stoppedError();
  } catch (e) {
    await teardown();
    throw signal?.aborted ? stoppedError() : e;
  }

  // `Form` with no form named is the startup form (a one-form sample's).
  const target = (object: string, form?: string) =>
    form !== undefined
      ? formOf(form)
      : object === "Form"
        ? p.forms[0]!.id
        : all.get(idOf(object))!.formId!;
  const senderOf = (object: string) => (object === "Form" ? null : idOf(object));
  const hasWiring = (formId: string, controlId: string, event: string): boolean =>
    !!all.get(controlId)?.spec.handlers?.[event] &&
    handlers.get(formId)?.has(all.get(controlId)!.spec.handlers![event]!) === true;
  /** Real renderer input when one exists, or the generated event hook's
   *  host arguments for a value event without a renderer input. */
  const dispatchEvent = (
    object: string,
    event: string,
    data: Record<string, unknown>,
    form?: string,
  ): void => {
    const formId = target(object, form);
    const sender = senderOf(object);
    const control = sender === null ? undefined : all.get(sender);
    const sample = { ...data };
    for (const key of ["dragSource", "target"])
      if (sample[key] && typeof sample[key] === "object")
        sample[key] = bindings!.resolve(sample[key]) ?? sample[key];
    touch(control);
    if (
      control &&
      control.formId &&
      synthesize(control.instance.widget, control.formId, event, data)
    )
      return;
    if (sender === null) {
      const surface = formRoots.get(formId)!;
      const tree = trees.get(formId);
      if (event === "KeyDown" || event === "KeyUp") {
        windowSystem(hostForm(formId)).deliverKey({
          kind: event === "KeyDown" ? "down" : "up",
          key: String(data.key ?? ""),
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
      bindings!.deliverEvent(wrapForm.wrap(hostForm(formId)), event, { e: sample });
      return;
    }
    if (control) {
      if (event === "Change" && control.spec.type === "Select")
        sample.value = (control.instance.widget as Widget & { getValue(): string }).getValue();
      if (event === "Change" && control.spec.type === "ListView")
        sample.id = (
          control.instance.widget as Widget & { getValue(): string | number | null }
        ).getValue();
      if (event === "ItemDoubleClick" && control.spec.type === "ListView")
        sample.id = (
          control.instance.widget as Widget & { getValue(): string | number | null }
        ).getValue();
      if (event === "VectorPointer") {
        sample.pointerId ??= 1;
        sample.pointerType ??= "mouse";
        sample.pressure ??= 0.5;
        sample.modifiers ??= { shift: false, ctrl: false, alt: false, meta: false };
      }
      bindings!.deliverEvent(widgetOf(sender), event, { e: sample });
    }
  };
  /** The control a driver last touched, by name (a code-made one's id). */
  let focused: string | null = null;
  const touch = (c: TestControl | undefined) => {
    if (c) focused = c.spec.name || c.spec.id;
  };
  return {
    document: () => testDocument,
    vm,
    debug: programDebug,
    shownStop,
    fakes,
    focusedControl: () => focused,
    parked: () => bindings?.parked() ?? false,
    formId: formOf,
    controlId(name, formId) {
      const exact = all.get(name);
      if (exact && !rowOfControl.has(exact.spec.id)) {
        let owner = exact.formId;
        while (owner !== null && hostOfPart.has(owner)) owner = hostOfPart.get(owner)!.hostId;
        if (owner === formId) return exact.spec.id;
      }
      for (const c of all.values())
        if (c.formId === formId && c.spec.name === name && !rowOfControl.has(c.spec.id))
          return c.spec.id;
      return null;
    },
    parentOf(id) {
      const parent = all.get(idOf(id))?.spec.parent;
      const c = parent ? all.get(parent) : undefined;
      return c ? { id: c.spec.id, name: c.spec.name || c.spec.id } : null;
    },
    widget(id) {
      const c = all.get(idOf(id));
      if (!c) throw new Error(`no control ${id}`);
      return c.instance.widget;
    },
    async showForm(name) {
      const rc = await vm.interpret(startSource({ form: formOf(name) }), { library: true });
      const queued = await settled();
      return rc || queued;
    },
    settled,
    startupForm() {
      if (startupName === null) throw new Error("the program has no forms");
      return startupName;
    },
    async close(form) {
      const id = form !== undefined ? formOf(form) : p.forms[0]!.id;
      const rc = await vm.interpret(`WrenchHost_.dispatch_([${wrenLiteral(id)}, "close"])`, {
        library: true,
      });
      const queued = await settled();
      return rc || queued;
    },
    windowOpen: (index) => windowOpen(index),
    async closeWindow(index) {
      const shown = windows[index];
      if (!shown) throw new Error(`no window ${index}`);
      shown.closed = true;
      shown.window.setVisibility(false);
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
    share(formId, trayId) {
      return shares.get(`${formId}/${trayId}`) ?? null;
    },
    storeHistory(formId, trayId) {
      return storeHistories.get(`${formId}/${trayId}`) ?? null;
    },
    printed,
    tones: fakes.audio.played(),
    audio: fakes.audio,
    printedForms: () => formPrints.slice(),
    async picture(name) {
      const widget = all.get(idOf(name))!.instance.widget;
      const find = (node: WidgetNode): readonly PictureCommand[] | null => {
        if (node instanceof Canvas) {
          const picture = canvasPainting(node).shownPicture();
          if (picture) return picture;
        }
        for (const child of node.childNodes) {
          const found = find(child);
          if (found) return found;
        }
        return null;
      };
      // The box commits its drawing a moment after the last draw call (and
      // within 100 ms of the first): wait until what it shows stops changing.
      let last: readonly PictureCommand[] | null = null;
      for (let waited = 0; waited < 3000; waited += 25) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        const now = find(widget);
        if (now !== null && now === last) return now;
        last = now;
      }
      return last ?? [];
    },
    paint: async (name, size) => (await paintFrame(name, size)).commands,
    paintSized: (name) => paintFrame(name),
    formSnapshot,
    async frame(nameOrId, elapsed, size) {
      const [c, name] = canvasControl(nameOrId);
      clockMs += elapsed * 1000;
      if (!hasWiring(c.formId!, c.spec.id, "Update"))
        throw new Error(`${name} has no Update handler`);
      bindings!.deliverEvent(widgetOf(c.spec.id), "Update", { e: { elapsed, now: clockMs } });
      const rc = await settled();
      if (rc !== 0) throw new Error(`${name}'s Update failed: ${errorText()}`);
      return (await paintFrame(nameOrId, size)).commands;
    },
    windows,
    environment: sandbox,
    async emit(event) {
      const shown = windows.find((w) => contains(w.window, event.id));
      if (!shown) throw new Error(`no shown window holds widget ${event.id}`);
      shown.renderer.emit(event);
      return settled();
    },
    async click(target) {
      const widget = typeof target === "string" ? all.get(idOf(target))!.instance.widget : target;
      touch(byWidget.get(widget as Widget));
      const shown = windows.find((w) => contains(w.window, widget.id));
      // A form's control: its form's tree (a row's control is in its
      // Repeater's form).
      const onForm = shown
        ? null
        : [...formRoots].find(([id, root]) => trees.has(id) && contains(root, widget.id));
      if (!shown && !onForm) throw new Error(`no shown window or form holds widget ${widget.id}`);
      const emit = (event: WidgetEvent) =>
        shown ? shown.renderer.emit(event) : renderer.emit(event, trees.get(onForm![0])!);
      const bounds = { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 };
      const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
      if (widget.kind === "checkbox" || widget.kind === "radio") {
        const inputs = shown ? shown.renderer.mounts.at(-1)!.inputs : trees.get(onForm![0])!.inputs;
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
      } else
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
      pending.push(() => dispatchEvent(object, event, data as Record<string, unknown>, form));
    },
    modalClose(form) {
      pending.push(() => hostAction([formOf(form), "close"]));
    },
    modalDo(action) {
      pending.push(action);
    },
    rows(repeater) {
      const id = idOf(repeater);
      const state = [...repeaters.values()].find((r) => r.id === id);
      if (!state) return [];
      return state.order.map((key) =>
        Object.fromEntries(
          state.rows
            .get(key)!
            .controls.filter((c) => c.name)
            .map((c) => [c.name, c.id]),
        ),
      );
    },
    get(name, key) {
      const c = all.get(idOf(name))!;
      const w = c.instance.widget;
      if (key === "left") return w.getLeft();
      if (key === "top") return w.getTop();
      if (key === "width") return w.getWidth();
      if (key === "height") return w.getHeight();
      return c.instance.get(key);
    },
    ref: (name) => widgetRef(all.get(idOf(name))!),
    type(name, key, value) {
      const c = all.get(idOf(name))!;
      touch(c);
      c.instance.set(key, value);
    },
    async input(name, text) {
      const control = all.get(idOf(name))!;
      touch(control);
      control.instance.set("value", text);
      const widget = control.instance.widget;
      const shown = windows.find((w) => contains(w.window, widget.id));
      const onForm = shown
        ? null
        : [...formRoots].find(([id, root]) => trees.has(id) && contains(root, widget.id));
      if (!shown && !onForm) throw new Error(`no shown window or form holds widget ${widget.id}`);
      const event = { type: "input" as const, id: widget.id, value: text };
      if (shown) shown.renderer.emit(event);
      else renderer.emit(event, trees.get(onForm![0])!);
      return settled();
    },
    popups,
    async command(name) {
      const hit = p.forms.flatMap((f) => f.doc.commands.map((m) => ({ f, m })));
      const found = hit.find(({ m }) => m.name === name);
      if (!found) throw new Error(`no command ${name}`);
      const command = commandsOf(found.f.id).byId.get(found.m.id)!;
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
      return hostForm(form !== undefined ? formOf(form) : p.forms[0]!.id);
    },
    shown: () => p.forms.filter((f) => visible.has(f.id)).map((f) => f.doc.form.name),
    loaded: () => p.forms.filter((f) => loaded.has(f.id)).map((f) => f.doc.form.name),
    async deliver(intent) {
      deliverIntent(program, intent);
      return settled();
    },
    async tell(verb, args) {
      if (!verbs.has(verb)) throw new Error(`VERB_NOT_IMPLEMENTED: no Verbs.${verb}`);
      const serial = ++verbSerial;
      const rc = await vm.interpret(verbCallSource(serial, verb, args), { library: true });
      await settled();
      if (rc !== 0 || !verbAnswers.has(serial))
        throw new Error(`Verbs.${verb} failed: ${JSON.stringify(vm.errors())}`);
      return verbAnswers.get(serial);
    },
    async exportAs(format, value) {
      if (!exportMethods.has(format)) throw new Error(`no Exports.${format}(value)`);
      const serial = ++verbSerial;
      const rc = await vm.interpret(exportCallSource(serial, format, value), { library: true });
      await settled();
      if (rc !== 0 || !verbAnswers.has(serial))
        throw new Error(`Exports.${format} failed: ${JSON.stringify(vm.errors())}`);
      return verbAnswers.get(serial);
    },
    copies: () =>
      [...forms.values()]
        .filter((f) => !isDefaultCopy(f.id))
        .map((f) => ({
          id: f.id,
          name: f.doc.form.name,
          key: keys.get(f.id) ?? null,
          loaded: loaded.has(f.id),
          shown: visible.has(f.id),
        })),
    controlOf(formId, name, key = "text") {
      const spec = forms.get(formId)?.doc.controls.find((c) => c.name === name);
      if (!spec) throw new Error(`no control ${name} on ${formId}`);
      return all.get(spec.id)!.instance.get(key);
    },
  };
}
