// Test-only: boot a Wrench project on the real Wren VM (sdk/wren/test-vm.ts)
// with its controls built as runtime.ts builds them and answered by the same
// generated dispatch and the same control host (control-host.ts) — the same
// prelude, boot, start and event sources, the same routing (the form's
// method, then a closure), the same form lifecycle (load / show / hide /
// unload) and dialog message loop. The windows are flags; what stands in
// for them here is only what a window owns: which forms are loaded and
// shown, a form's own properties, focus and stacking (nothing to model).
// What a test asserts is the Wren the user would run. Not imported by app
// code.

import type { MenuItem } from "../../gui/internal/menu-engine.ts";
import { createTestVM, type TestVM } from "../test-vm.ts";
import { YoreError } from "../../std/errors.ts";
import type { WrenDebugPause, WrenDebugger } from "../types.ts";
import { constructorsOf, implement, instanceOf, stub, type Instance } from "../bindings/define.ts";
import type { WrenCallback } from "../bindings/types.ts";
import { wrenLiteral } from "../bindings/dispatch.ts";
import { Files } from "../generated/system/files/Files.ts";
import { FileWatch } from "../generated/system/files/FileWatch.ts";
import { Clipboard } from "../generated/system/clipboard/Clipboard.ts";
import { Dialog } from "../generated/system/dialog/Dialog.ts";
import { Date as DateDesc } from "../generated/std/time/Date.ts";
import { Timers } from "../generated/std/timers/Timers.ts";
import { Timer } from "../generated/std/timers/Timer.ts";
import { Printer } from "../generated/gui/printer/Printer.ts";
import { Audio } from "../generated/system/audio/Audio.ts";
import { createTestRoomHub, type TestRoomHub } from "./test-rooms.ts";
import { createTestMailbox, type TestMailbox } from "./test-mail.ts";
import { createTestNostr } from "./test-nostr.ts";
import { createTestChatHub, type TestChatHub } from "./test-chat.ts";
import { createTestSessionHub, type TestSessionHub } from "./test-session.ts";
import { createTestShelf, type TestShelf } from "./test-shelf.ts";
import { createTestSharing, type TestSharing } from "./test-sharing.ts";
import { Identity } from "../generated/system/identity/Identity.ts";
import { Apps as AppsDesc } from "../generated/system/scripting/apps/Apps.ts";
import { attachDocument, makeDocument, type WindowDocument } from "../../gui/internal/document.ts";
import { decodeDocument, encodeDocument } from "./document-runtime.ts";
import { Http } from "../generated/net/http/Http.ts";
import { HttpResponse } from "../generated/net/http/HttpResponse.ts";
import type { PrintLine } from "../../gui/printer.ts";
import { wrapPrintDocument } from "../generated/gui/printer/host.ts";
import type { PrintOptions } from "../../gui/toolkit.ts";
import { Form } from "../../gui/form.ts";
import { type AnyControlInstance, type PropValue } from "./controls/registry.ts";
import { libraryControlsOf, projectControls, runControls } from "./controls/project-controls.ts";
import type { JsonValue } from "../../std/json-value.ts";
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
import { findClass, outline } from "./code-model.ts";
import {
  deliverIntent,
  makeProgram,
  type ProgramIntent,
} from "../../system/program/internal/program.ts";
import { resolveLibraries } from "./libraries.ts";
import { copyDoc, copyFormId, copyObjectId, docFormId, isDefaultCopy } from "./form-copies.ts";
import {
  bootSource,
  runnableFormCode,
  exportCallSource,
  verbCallSource,
  verbMethods,
  verbsSource,
  formObjects,
  eventSource,
  eventTuple,
  preludeForms,
  preludeSource,
  runnableUserControlCode,
  startSource,
  FORM_EVENTS,
  type BootForm,
  type EventData,
  type EventRoute,
  type ObjectRef,
} from "./prelude.ts";
import { rowDoc, rowSuffix, templateExtent, withoutTemplates } from "./repeater-model.ts";
import {
  STARTUP_MAIN,
  projectSource,
  projectResource,
  selfPlacingUserControl,
  type ProjectDoc,
} from "./project-model.ts";
import { controlById, slotOf, type ControlSpec, type FormDoc } from "./form-model.ts";
import { Box, Canvas, type Widget } from "../../gui/toolkit.ts";
import { canvasPainting } from "../../gui/internal/widgets/canvas.ts";
import { registerSurface, type PictureCommand } from "../../platform/drawing/surfaces.ts";
import { RecordingSurface, type PainterCommand } from "../../platform/drawing/recording-surface.ts";
import type { DrawingSurfaceSize } from "../../platform/drawing/thread.ts";
import { fixedBacking } from "../../gui/internal/widgets/canvas-painting.ts";
import { makePainter } from "../../gui/internal/painters.ts";
import { RecordingRenderer, type WidgetNode } from "../../gui/widget-kernel.ts";
import type { HostBindings } from "../bindings/dispatch.ts";
import { wrapMenu, wrapWidget } from "../generated/gui/toolkit/host.ts";
import { wrapForm } from "../generated/gui/form/host.ts";
import { designTypeOf } from "./controls/widget-control.ts";
import { buildFormMenus, menuMethod, type FormMenus } from "./run-menus.ts";
import { menuRows, type Menu } from "../../gui/internal/menu-tree.ts";
import { setWindowPresenter, type WindowShowRequest } from "../../gui/internal/window-presenter.ts";
import type { Window } from "../../gui/internal/widgets/window.ts";
import type { WidgetEvent } from "../../platform/renderer/types.ts";
import type { RichTextEmbedClick } from "../../platform/renderer/rich-text-contract.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";

/** Recording surfaces' ids (`TestRun.paint`): far from any real surface's,
 *  and never reused while the process runs, since the registry is the
 *  thread's. */
let nextRecordingSurface = 1_000_000;

/** One moment's local date and time, as the Date value's fields. */
function localFields(ms: number) {
  const d = new Date(ms);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    weekday: d.getDay(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
    millisecond: d.getMilliseconds(),
    epoch: d.getTime(),
  };
}

export interface TestRunOptions {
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

/** A dialog loop entry (runtime.ts's ModalEvent). */
type ModalEvent = [formId: string, kind: string, ...rest: unknown[]];

/** A document Printer.print sent: its pages and the options it gave. */
export interface PrintedDocument {
  readonly pages: readonly (readonly PrintLine[])[];
  readonly orientation?: "portrait" | "landscape";
  readonly margin?: "normal" | "narrow" | "none";
}

export interface TestRun {
  readonly vm: TestVM;
  /** The document the document form's window shows (a document app), once
   *  the form is made; its saves land in `files`. */
  document(): WindowDocument | null;
  /** Every Dialog's message ("? message" for a prompt), in order. */
  readonly messages: string[];
  /** What Clipboard.write put on the clipboard (Clipboard.read reads it). */
  readonly clipboard: { text: string };
  /** Form method calls that reached the host ([form id, name, args]). */
  readonly calls: unknown[][];
  /** Documents Printer.print sent (one with nothing on it prints nothing). */
  readonly printed: PrintedDocument[];
  /** Every Audio.tone, in the order played: its options as the script gave them. */
  readonly tones: Record<string, unknown>[];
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
  readonly prevented: number[];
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
  /** Queue an event for the dialog loop that is (or will be) waiting. */
  modal(object: string, event: string, data?: object, form?: string): void;
  /** Queue a click on a form window's close button for the modal loop. */
  modalClose(form: string): void;
  /** Queue something the user does while a modal form waits (typing into
   *  it): it runs when the loop next asks for an event. */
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
  /** Pick a menu item (by name) on its form, the way a titlebar click or
   *  its shortcut does; returns the interpret's result code. */
  menu(name: string): Promise<number>;
  /** The rows the titlebar menu of `form` (the first form when none is
   *  named) would show now, or the last popup's. */
  menuRows(form?: string): MenuItem[];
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

/** One control of the test run: its instance, built as runtime.ts builds
 *  it (its widget holds where it is), and the form it is on. */
interface TestControl {
  readonly spec: ControlSpec;
  readonly instance: AnyControlInstance;
  /** The form it is on (null: made with new() and not added, or removed). */
  formId: string | null;
}

/** Compile the project, boot every form, run the startup object. */
export async function startTestRun(p: ProjectDoc, opts: TestRunOptions = {}): Promise<TestRun> {
  const terminalLines = [...(opts.terminal?.lines ?? [])];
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
  const libraryUnits = libraryControlsOf(resolved);
  const types = projectControls(p, libraryUnits);
  const all = new Map<string, TestControl>();
  const byWidget = new WeakMap<Widget, TestControl>();
  const byName = new Map<string, ControlSpec>();
  const keep = (c: TestControl) => {
    all.set(c.spec.id, c);
    byWidget.set(c.instance.widget, c);
  };
  // Each form's controls live on a recording renderer (a window with no
  // screen), placed in their containers, so focus and the rest work.
  const renderer = new RecordingRenderer<string>();
  const trees = new Map<string, (typeof renderer.mounts)[number]>();
  const formRoots = new Map<string, Box>();
  /** One run form's controls (a designer form, or a copy its class made:
   *  the copy's own ids, form-copies.ts). */
  function buildForm(f: { readonly id: string; readonly doc: FormDoc }, mount = true): void {
    const root = new Box().relative().w(f.doc.form.width).h(f.doc.form.height);
    formRoots.set(f.id, root);
    // A Repeater's template controls are built per row (repeaterRows).
    const doc = withoutTemplates(f.doc);
    buildControls(f.id, doc, root);
    if (!mount) return;
    widgetKernel(root).mount(renderer, `form:${f.id}`);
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
    keys: readonly number[],
  ): [number, Record<string, ObjectRef>][] {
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
        wireControl(all.get(c.id)!);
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
    for (const c of copy.doc.controls) wireControl(all.get(c.id)!);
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
  for (const f of p.forms) buildForm(f);
  let madeSerial = 0;
  function routeOf(formId: string, controlId: string | null, event: string): EventRoute | null {
    const table = handlers.get(formId)!;
    const wired =
      controlId === null ? forms.get(formId)!.doc.form.handlers : all.get(controlId)!.spec.handlers;
    const method = wired?.[event];
    if (method === undefined || !table.has(method)) return null;
    return { method, arity: table.get(method) ?? 0 };
  }
  let bindings: HostBindings | null = null;
  /** The prelude's dispatcher block (WrenchHost_.listen_). */
  let dispatcher: number | null = null;
  /** Each waiting dialog's settle, by form id. */
  const dialogWaits = new Map<string, (value: string) => void>();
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
  // Each loaded form's Menu Editor items as Menus (runtime.ts's f.menus).
  const formMenus = new Map<string, FormMenus>();
  const menusOf = (formId: string): FormMenus => {
    let made = formMenus.get(formId);
    if (!made) formMenus.set(formId, (made = buildFormMenus(forms.get(formId)!.doc)));
    return made;
  };
  const popups: [string, Menu, number | null, number | null][] = [];
  const loaded = new Set<string>();
  const visible = new Set<string>();
  const messages: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const clipboard = { text: "" };
  const files = opts.files ?? new Map<string, string>();
  /** Files.watch blocks: fired by `writeFile` (an outside write). */
  const watches: {
    prefix: string;
    fn: WrenCallback<{ change: { path: string } }>;
    active: boolean;
  }[] = [];
  /** Tray Stores' history timelines, by `<form id>/<tray id>` (the posts). */
  const storeHistories = new Map<string, unknown>();
  /** Tray Shares' sessions, by `<form id>/<tray id>` (the posts). */
  const shares = new Map<string, unknown>();
  const card = { pubkey: "ab".repeat(32), screenName: opts.screenName ?? "Ada", profile: "" };
  /** Each path's file type (a folder's "folder"): Files.write, mkdir and list. */
  const fileTypes = new Map<string, string>(
    // A seeded file's type is its extension (`Groceries.sticky` is a sticky).
    [...files.keys()].map((p) => [p, /\.([a-z0-9]+)$/i.exec(p)?.[1] ?? "txt"]),
  );
  const tones: Record<string, unknown>[] = [];
  const audio = { now: 0 };
  const web = opts.web ?? new Map<string, string>();
  // A reply from `web`: 200 with its body, or a 404.
  const webReply = (url: string) => {
    const body = web.get(url);
    const text = body ?? "Not found";
    return implement(HttpResponse, {
      props: {
        status: { get: () => (body === undefined ? 404 : 200) },
        statusText: { get: () => (body === undefined ? "Not Found" : "OK") },
        ok: { get: () => body !== undefined },
        url: { get: () => url },
        redirected: { get: () => false },
      },
      methods: {
        header: () => null,
        headerNames: () => [],
        text: () => text,
        json: () => JSON.parse(text),
        bytes: () => new TextEncoder().encode(text),
      },
    });
  };
  const pending: (ModalEvent | (() => void))[] = [];
  const calls: unknown[][] = [];
  const printed: PrintedDocument[] = [];
  const prevented: number[] = [];
  /** The form whose code runs now (runtime.ts's `current`): a timer made
   *  now belongs to it. */
  let currentForm: string | null =
    p.project.startup === STARTUP_MAIN ? null : (p.project.startup ?? null);
  // A Timers double on a clock that never fires by itself: `tick` runs one
  // (sdk/std/timers.ts's semantics: an `after` runs once, a cancelled or paused
  // timer does not tick). Each timer belongs to the form whose code made it.
  // A `Timer.new` (a form's component tray, F16 § 4) is one too — kind
  // "timer" — and its Tick reaches the blocks `onTick` was given.
  interface FakeTimer {
    readonly id: number;
    readonly kind: "every" | "after" | "timer";
    ms: number;
    enabled: boolean;
    live: boolean;
    readonly formId: string | null;
    readonly fn: WrenCallback<Record<string, never>> | null;
    readonly ticks: ((args: Record<string, unknown>) => void)[];
    instance?: Instance<typeof Timer>;
  }
  const userTimers: FakeTimer[] = [];
  let timerSerial = 0;
  let blockForm: string | null = null;
  const makeTimer = (
    kind: FakeTimer["kind"],
    ms: number,
    fn: WrenCallback<Record<string, never>> | null,
    enabled = true,
  ): Instance<typeof Timer> => {
    const t: FakeTimer = {
      id: ++timerSerial,
      kind,
      ms,
      enabled,
      live: true,
      formId: currentForm,
      fn,
      ticks: [],
    };
    userTimers.push(t);
    t.instance = instanceOf(Timer, {
      props: {
        interval: { get: () => t.ms, set: (v: number) => void (t.ms = v) },
        enabled: { get: () => t.enabled && t.live, set: (v: boolean) => void (t.enabled = v) },
      },
      methods: { cancel: () => void (t.live = false) },
      events: {
        Tick: (fire: (args: Record<string, unknown>) => void) => {
          t.ticks.push(fire);
        },
      },
    });
    return t.instance;
  };
  /** The block interprets a tick queued (runtime.ts's deliverBlock). */
  let blockRun: Promise<number> = Promise.resolve(0);
  const nextAnswer = <T>(fallback: T): T => (answers.length ? (answers.shift() as T) : fallback);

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
  const program = makeProgram({
    title: p.project.name || (p.forms[0]?.doc.form.name ?? ""),
    path: "",
    app: "droplet:Test",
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
  });
  let debug: WrenDebugger | undefined;
  /** The generated lines before the project's first unit (the forms' base
   *  classes): a step that lands there steps on, as runtime.ts does. */
  let prefixLines = 0;
  const vm = await createTestVM({
    modules: resolved.modules,
    ...(opts.file ? { mainPath: opts.file } : {}),
    ...(stepInto
      ? {
          thread: "worker" as const,
          debug: {
            onPause: (pause: WrenDebugPause) => {
              if (pause.reason === "step" && pause.line >= 1 && pause.line <= prefixLines)
                debug!.resume("stepInto");
              else stepInto(pause, debug!);
            },
          },
        }
      : {}),
    stdlib: true,
    program: { title: () => p.forms[0]?.doc.form.name ?? "" },
    library: preludeSource(preludeForms(p.forms), preludeForms(p.userControls), p.records),
    methods: {
      "wrench.terminalArgs": json(() => opts.terminal?.args ?? []),
      "wrench.terminalReadLine": json(() => terminalLines.shift() ?? null),
      "wrench.terminalWrite": json(() => null),
      // runtime.ts's control / placeControl / listen, over the maps.
      "wrench.control": json((formId: string, designed: string) => {
        const id = copyObjectId(formId, designed);
        const item = formMenus.get(formId)?.byId.get(id);
        if (item) return bindings!.ref(wrapMenu.wrap(item));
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
      "wrench.raise": json((fid: string, event: string, fields: Record<string, unknown>) => {
        const part = forms.get(fid)!;
        const declared = (part.doc.form.raises ?? []).find((e) => e.name === event);
        if (!declared)
          throw new Error(
            `${part.doc.form.name} does not raise ${event}: add it to its Raises list.`,
          );
        for (const key of Object.keys(fields))
          if (!declared.params.some((p) => p.name === key))
            throw new Error(`${part.doc.form.name}'s ${event} carries no ${key}.`);
        const placed = hostOfPart.get(fid)!;
        const rt = routeOf(placed.hostId, placed.controlId, event);
        if (!rt) return null;
        // Queued, as the runtime's fire queues it: never inside this call.
        runs.push(
          Promise.resolve().then(() =>
            vm.interpret(
              eventSource(placed.hostId, rt, {
                type: event,
                sample_: userControlEventClass(part.doc.form.name, event),
                fields_: { ...fields, source: { part_: fid } },
              } as EventData),
              { library: true },
            ),
          ),
        );
        return null;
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
            wireControl(c);
          }
          return null;
        },
      ),
      "wrench.formRef": json((id: string) => bindings!.ref(wrapForm.wrap(hostForm(id)))),
      "wrench.group": json((id: string, name: string | null) =>
        controlsOn(id, name).map((c) => bindings!.ref(widgetOf(c))),
      ),
      "wrench.prevent": json((serial: number) => {
        prevented.push(serial);
        return null;
      }),
      "wrench.hostStep": json(() => null),
      // A tray Store's history timeline (F16 § 10.5): kept per form and tray
      // item, for a test to read (storeHistory).
      "wrench.storeHistory": json((fid: string, id: string, timeline: unknown) => {
        storeHistories.set(`${fid}/${id}`, timeline);
        return null;
      }),
      // A tray Share's session as the VM posts it (F16 § 7.5): kept per
      // form and tray item, for a test to read (share).
      "wrench.share": json((fid: string, id: string, state: unknown) => {
        shares.set(`${fid}/${id}`, state);
        return null;
      }),
      // A tray Share with no invite of its own: a test run is never opened
      // with one, so it hosts.
      "wrench.invite": json(() => null),
      "wrench.form": json((id: string, what: string, arg?: unknown) => {
        switch (what) {
          case "load": {
            loaded.add(id);
            menusOf(id);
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
          case "route":
            return routeOf(id, null, String(arg))?.method ?? null;
          case "show":
            visible.add(id);
            return null;
          case "hide":
            visible.delete(id);
            return null;
          case "unload":
            loaded.delete(id);
            visible.delete(id);
            // A dialog's parked wait settles when it unloads (runtime.ts's
            // finishModal) — even from inside one of its own entries.
            dialogWaits.get(id)?.("null");
            dialogWaits.delete(id);
            formHosts.get(id)?.dispose();
            formHosts.delete(id);
            // Loaded again, its menus are the Menu Editor's again.
            formMenus.delete(id);
            // Controls code added go with the form.
            for (const c of all.values())
              if (c.formId === id && c.spec.id.startsWith("rt_")) c.formId = null;
            return null;
          case "visible":
            return visible.has(id);
          case "key":
            keys.set(id, arg === null || arg === undefined ? null : String(arg));
            return null;
          default:
            throw new Error(`form has no ${what}`);
        }
      }),
      // A dialog's parked wait (runtime.ts's modalWait): each time it waits
      // it takes the next queued entry through the dispatcher block; it
      // settles once the form is gone, or when nothing is queued (a test
      // that forgets to close its dialog ends the wait instead of hanging).
      "wrench.modalWait": (arg: string) => {
        const id = JSON.parse(arg) as string;
        let settle!: (value: string) => void;
        const finished = new Promise<string>((resolve) => (settle = resolve));
        dialogWaits.set(id, settle);
        return bindings!.park(finished, (run) => {
          if (!loaded.has(id)) return settle("null");
          while (typeof pending[0] === "function") (pending.shift() as () => void)();
          const next = pending.shift() as ModalEvent | undefined;
          if (next && dispatcher !== null) run(dispatcher, JSON.stringify([next]));
          else settle("null");
        });
      },
      "wrench.dispatcher": json((id: unknown) => {
        dispatcher = typeof id === "number" ? id : null;
        return null;
      }),
    },
    hosts: {
      bindings: [
        // The Files members samples use, typed against the descriptor.
        stub(Files, {
          exists: ({ path }) => files.has(path) || fileTypes.has(path),
          readText: ({ path }) => {
            const body = files.get(path);
            if (body === undefined) throw new Error(`ENOENT: ${path}`);
            return body;
          },
          writeText: ({ path, text }) => {
            files.set(path, text);
            fileTypes.set(path, "txt");
            return { path, id: "v_1", type: "txt", body: text };
          },
          // A watch hears what `writeFile` (the test's "another program")
          // writes under its prefix; the run's own writes are not reported.
          watch: ({ prefix, fn }) => {
            const w = { prefix, fn, active: true };
            watches.push(w);
            return instanceOf(FileWatch, {
              props: { active: { get: () => w.active } },
              methods: { cancel: () => void (w.active = false) },
            });
          },
          // A record written whole (a made app's own file type), a folder,
          // and a folder's listing: what Sticky Notes uses.
          write: ({ path, record }) => {
            const type = record.type ?? "file";
            files.set(path, typeof record.body === "string" ? record.body : "");
            fileTypes.set(path, type);
            return { path, id: `v_${path}`, type, name: path.slice(path.lastIndexOf("/") + 1) };
          },
          mkdir: ({ path }) => {
            fileTypes.set(path, "folder");
            return {
              path,
              id: `v_${path}`,
              type: "folder",
              name: path.slice(path.lastIndexOf("/") + 1),
            };
          },
          list: ({ path }) =>
            [...fileTypes.keys()]
              .filter((p) => p.slice(0, p.lastIndexOf("/")) === path)
              .sort()
              .map((p) => ({
                path: p,
                id: `v_${p}`,
                type: fileTypes.get(p)!,
                name: p.slice(p.lastIndexOf("/") + 1),
              })),
        }),
        stub(Clipboard, {
          read: () => clipboard.text,
          write: ({ text }) => void (clipboard.text = text),
        }),
        stub(Dialog, {
          alert: ({ message }) => void messages.push(message),
          confirm: ({ message }) => {
            messages.push(message);
            return nextAnswer(true);
          },
          prompt: ({ message }) => {
            messages.push(`? ${message}`);
            return nextAnswer<string | null>(null);
          },
          show: ({ message, opts }) => {
            messages.push(message);
            return nextAnswer<string | null>(opts?.buttons?.[0] ?? "OK");
          },
          pickColor: () => nextAnswer(null),
          pickFont: () => nextAnswer(null),
          openFile: () => nextAnswer<string | null>(null),
          saveFile: () => nextAnswer<string | null>(null),
        }),
        stub(Timers, {
          every: ({ ms, fn }) => makeTimer("every", ms, fn),
          after: ({ ms, fn }) => makeTimer("after", ms, fn),
        }),
        constructorsOf(Timer, {
          new: ({ spec }) =>
            makeTimer(spec.once ? "after" : "timer", spec.interval, null, spec.enabled ?? true),
        }),
        stub(AppsDesc, {
          tell: ({ id, verb, args }) => {
            if (!opts.apps) throw new Error(`UNKNOWN_APP: no ${id} in this test`);
            return (opts.apps(id, verb, args ?? null) ?? null) as never;
          },
        }),
        // A fixed instant, so a fixture's clock reads 10:08:30 local time.
        stub(DateDesc, {
          statics: {
            now: () => localFields(new Date(2003, 8, 23, 10, 8, 30).getTime()),
            fromEpoch: ({ ms }) => localFields(ms),
          },
        }),
        // No speakers: tones are recorded against a clock the test moves.
        stub(Audio, {
          masterVolume: () => 1,
          isMuted: () => false,
          setMasterVolume: () => {},
          setMuted: () => {},
          beep: () => {},
          now: () => audio.now,
          tone: ({ options }) => void tones.push({ ...options }),
          spectrum: () => Array.from({ length: 64 }, (_, i) => (tones.length ? 255 - i * 4 : 0)),
          waveform: () => Array.from({ length: 2048 }, () => 128),
          play: () => {
            throw new Error("Audio.play: no sound files in a test run");
          },
          stream: () => {
            throw new Error("Audio.stream: no sound in a test run");
          },
          synth: () => {
            throw new Error("Audio.synth: no synthesizer in a test run");
          },
          soundFontUrl: () => "soundfonts/GeneralUser-GS.sf3",
        }),
        (opts.network?.hub ?? createTestRoomHub()).peer(opts.network?.peer ?? "me"),
        (opts.mailbox ?? createTestMailbox(card)).binding,
        createTestNostr(card.pubkey),
        (opts.chat ?? createTestChatHub()).user({
          pubkey: card.pubkey,
          screenName: card.screenName,
        }),
        (opts.sessions ?? createTestSessionHub()).user({
          pubkey: card.pubkey,
          screenName: card.screenName,
        }),
        ...(opts.shelf ?? createTestShelf()).bindings,
        (opts.sharing ?? createTestSharing()).binding,
        // The user, with a fixed key; signing is refused (no key in a test run).
        stub(Identity, {
          me: () => card,
          current: () => card,
          setScreenName: () => {},
          setProfile: () => {},
          sign: () => {
            throw new Error("Identity.sign: no key in a test run");
          },
          verify: () => false,
        }),
        stub(Http, {
          fetch: ({ url }) => webReply(url),
          upload: ({ url }) => webReply(url),
        }),
        stub(Printer, {
          print: ({ doc, options }) => {
            const pages = wrapPrintDocument.unwrap(doc).pages();
            if (!pages.some((page) => page.length)) return;
            printed.push({
              pages,
              ...(options?.orientation ? { orientation: options.orientation } : {}),
              ...(options?.margin ? { margin: options.margin } : {}),
            });
          },
        }),
      ],
      onBindings: (made) => {
        bindings = made;
      },
      // The program Program answers for, so a test can hand it launches.
      caller: () => ({ program }),
      callbacks: {
        fire: (id, json) => {
          const fid = blockForm ?? currentForm;
          blockRun = vm.interpret(
            `WrenchHost_.block_(${fid === null ? "null" : wrenLiteral(fid)}, "fire", ${id}, ${wrenLiteral(json)})`,
            { library: true },
          );
          runs.push(blockRun);
        },
        release: (id) => void vm.interpret(`Callbacks_.release(${id})`, { library: true }),
      },
    },
  });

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

  // Windows code builds (`Window.new()…show()`): the desktop's presenter
  // mounts them; here each goes on a RecordingRenderer of its own, so a test
  // can read the tree and send it input (`emit`).
  const windows: { window: Window; request: WindowShowRequest; renderer: RecordingRenderer }[] = [];
  setWindowPresenter({
    present(window, request) {
      const renderer = new RecordingRenderer();
      widgetKernel(window).mount(renderer, "desktop");
      // Shown on the desktop, as the window system shows it (a hidden
      // window takes no input).
      window.setVisibility(true);
      windows.push({ window, request, renderer });
    },
  });
  const contains = (root: WidgetNode, id: number): boolean =>
    root.id === id || root.childNodes.some((c) => contains(c, id));
  let nextSerial: number | undefined;
  let nextPress: number | undefined;
  const wired = new WeakSet<TestControl>();
  function route(c: TestControl, event: string, args: Record<string, unknown>): void {
    if (c.formId === null) return;
    const formId = c.formId;
    const rt = routeOf(formId, c.spec.id, event);
    if (!rt) return;
    const sample = types.type(c.spec.type).sampleOf(event);
    const [fields] = bindings!.eventWire(wrapWidget.wrap(c.instance.widget), event, args);
    const extra =
      event === "Click" || event === "DoubleClick"
        ? nextPress === undefined
          ? {}
          : { press: nextPress }
        : (event === "KeyDown" || event === "MouseDown") && nextSerial !== undefined
          ? { serial: nextSerial }
          : {};
    currentForm = formId;
    // A Repeater row's event carries its row (F16 § 6.4).
    const row = rowOfControl.get(c.spec.id);
    const row_ = row
      ? {
          row_: {
            repeater: row.state.designed,
            key: row.key,
            index: row.state.order.indexOf(row.key),
          },
        }
      : {};
    runs.push(
      vm.interpret(
        eventSource(formId, rt, {
          type: event,
          sample_: sample ?? "Event",
          fields_: fields ?? null,
          ...extra,
          ...row_,
        } as EventData),
        { library: true },
      ),
    );
  }
  function wireControl(c: TestControl): void {
    if (wired.has(c)) return;
    wired.add(c);
    const kind = types.type(c.spec.type);
    const w = c.instance.widget;
    for (const { name } of kind.events) {
      if (!kind.sampleOf(name)) continue;
      const hear = (e: unknown) => route(c, name, { e });
      if (name === "KeyDown") w.onKeyDown(hear);
      else if (name === "KeyUp") w.onKeyUp(hear);
      else if (name === "MouseDown") w.onMouseDown(hear);
      else if (name === "MouseUp") w.onMouseUp(hear);
      else if (name === "MouseMove") w.onMouseMove(hear);
      else if (name === "Focus") w.onFocus(() => hear({}));
      else if (name === "Blur") w.onBlur(() => hear({}));
      else c.instance.on(name, (args) => route(c, name, args));
    }
  }
  for (const c of all.values()) wireControl(c);

  const BUTTONS: Record<string, number> = { left: 0, middle: 1, right: 2 };
  const BOUNDS = { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 };
  /** Send what the user would do into a control's widget; false when the
   *  event has no input (a Change the test raises directly). */
  function synthesize(c: TestControl, event: string, data: Record<string, unknown>): boolean {
    const tree = c.formId === null ? undefined : trees.get(c.formId);
    if (!tree) return false;
    const w = c.instance.widget;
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
            // The DOM's bits: left 1, right 2, middle 4.
            buttons: event === "MouseUp" ? 0 : ([1, 4, 2][button] ?? 1),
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
  // this thread's drawing registry, which its painter's calls look up.
  const recorded = new Map<string, { id: number; surface: RecordingSurface; frame: number }>();
  let clockMs = 0;
  const errorText = () =>
    vm
      .errors()
      .map((e) => e.message)
      .join("; ");
  function canvasControl(name: string): TestControl {
    const c = all.get(idOf(name));
    if (!c || !(c.instance.widget instanceof Canvas)) throw new Error(`${name} is not a Canvas`);
    if (c.formId === null) throw new Error(`${name} is on no form`);
    return c;
  }
  async function paintFrame(
    name: string,
    size: Partial<DrawingSurfaceSize> = {},
  ): Promise<readonly PainterCommand[]> {
    const c = canvasControl(name);
    if (!routeOf(c.formId!, c.spec.id, "Paint")) throw new Error(`${name} has no Paint handler`);
    let rec = recorded.get(c.spec.id);
    if (!rec) {
      rec = { id: nextRecordingSurface++, surface: new RecordingSurface(), frame: 0 };
      registerSurface(rec.id, rec.surface);
      recorded.set(c.spec.id, rec);
    }
    const canvas = c.instance.widget as Canvas;
    const fixed = fixedBacking(canvas);
    const width = size.width ?? fixed?.width ?? (canvas.getWidth() || c.spec.width || 0);
    const height = size.height ?? fixed?.height ?? (canvas.getHeight() || c.spec.height || 0);
    const density = size.density ?? 1;
    const frame = ++rec.frame;
    route(c, "Paint", { e: { painter: makePainter(rec.id, frame, width, height, density) } });
    const rc = await settled();
    const drawn = rec.surface.end(frame);
    if (rc !== 0) throw new Error(`${name}'s Paint failed: ${errorText()}`);
    return drawn;
  }
  async function settled(): Promise<number> {
    let rc = 0;
    while (runs.length) {
      const done = await Promise.all(runs.splice(0));
      rc ||= done.find((r) => r !== 0) ?? 0;
    }
    return rc;
  }

  debug = vm.debugger;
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
  const source = projectSource(runnable);
  prefixLines = source.prefixLines;
  const compiled = await vm.interpret(source.source);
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
    (await vm.interpret(verbsSource(verbs.values(), exportMethods.values()), {
      library: true,
    })) !== 0
  )
    throw new Error(`verbs failed: ${JSON.stringify(vm.errors())}`);
  const partBoot = p.userControls.map((u) => ({
    id: u.id,
    name: u.doc.form.name,
    userConstructor: !!findClass(outline(u.doc.code), u.doc.form.name)?.members.some(
      (m) => m.kind === "constructor" && m.name === "new" && !m.params.length,
    ),
  }));
  if ((await vm.interpret(bootSource(boot, partBoot), { library: true })) !== 0)
    throw new Error(`boot failed: ${JSON.stringify(vm.errors())}`);
  const started = await vm.interpret(
    startSource(p.project.startup === STARTUP_MAIN ? "main" : { form: p.project.startup }),
    { library: true, ...(stepInto ? { debug: true, stepInto: true } : {}) },
  );
  if (started !== 0) throw new Error(`start failed: ${JSON.stringify(vm.errors())}`);
  // What the startup queued (a UserControl's Changed raised in a Load) runs
  // after it, as runtime.ts's queue delivers it.
  const queued = await settled();
  if (queued !== 0) throw new Error(`a startup event failed: ${JSON.stringify(vm.errors())}`);

  // `Form` with no form named is the startup form (a one-form sample's).
  const target = (object: string, form?: string) =>
    form !== undefined
      ? formOf(form)
      : object === "Form"
        ? p.forms[0]!.id
        : all.get(idOf(object))!.formId!;
  const senderOf = (object: string) => (object === "Form" ? null : idOf(object));
  /** What an event carries as the Wren side makes its value: a control's is
   *  its widget's sample, the form's its window's (the test's fields as
   *  given, `source` the control or form — what the bindings add — plus
   *  `serial`/`press`). */
  const eventData = (
    sender: string | null,
    event: string,
    data: object,
    formId: string,
  ): EventData => {
    const sample =
      sender === null
        ? (FORM_EVENTS.find((e) => e.name === event)?.sample ?? null)
        : types.type(all.get(sender)!.spec.type).sampleOf(event);
    if (!sample) return { ...data, type: event } as EventData;
    const { serial, press, ...fields } = data as { serial?: number; press?: number };
    const source =
      sender === null
        ? bindings!.ref(wrapForm.wrap(hostForm(formId)))
        : widgetRef(all.get(sender)!);
    return {
      type: event,
      sample_: sample,
      fields_: { ...fields, source },
      ...(serial !== undefined ? { serial } : {}),
      ...(press !== undefined ? { press } : {}),
    };
  };
  return {
    document: () => testDocument,
    vm,
    messages,
    clipboard,
    calls,
    async writeFile(path, text) {
      files.set(path, text);
      fileTypes.set(path, /\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "txt");
      const folder = path.slice(0, path.lastIndexOf("/")) || "/";
      for (const w of watches.slice())
        if (w.active && (folder === w.prefix || folder.startsWith(`${w.prefix}/`)))
          await w.fn({ change: { path } });
      await settled();
    },
    share(formId, trayId) {
      return shares.get(`${formId}/${trayId}`) ?? null;
    },
    storeHistory(formId, trayId) {
      return storeHistories.get(`${formId}/${trayId}`) ?? null;
    },
    printed,
    tones,
    audio,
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
    paint: (name, size) => paintFrame(name, size),
    async frame(name, elapsed, size) {
      const c = canvasControl(name);
      clockMs += elapsed * 1000;
      if (!routeOf(c.formId!, c.spec.id, "Update"))
        throw new Error(`${name} has no Update handler`);
      route(c, "Update", { e: { elapsed, now: clockMs } });
      const rc = await settled();
      if (rc !== 0) throw new Error(`${name}'s Update failed: ${errorText()}`);
      return paintFrame(name, size);
    },
    prevented,
    windows,
    async emit(event) {
      const shown = windows.find((w) => contains(w.window, event.id));
      if (!shown) throw new Error(`no shown window holds widget ${event.id}`);
      shown.renderer.emit(event);
      return settled();
    },
    async click(target) {
      const widget = typeof target === "string" ? all.get(idOf(target))!.instance.widget : target;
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
      userTimers
        .filter((t) => t.live)
        .map((t) => ({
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
    async tick(id) {
      const t = userTimers.find((x) => x.id === id);
      if (!t || !t.live || !t.enabled) throw new Error(`timer ${id} is not armed`);
      if (t.kind === "after") t.live = false;
      blockRun = Promise.resolve(0);
      blockForm = t.formId;
      t.fn?.({});
      for (const fire of t.ticks) fire({ e: { source: t.instance } });
      blockForm = null;
      return blockRun;
    },
    async fire(object, event, data = {}, form) {
      const formId = target(object, form);
      currentForm = formId;
      const sender = senderOf(object);
      const control = sender === null ? undefined : all.get(sender);
      if (control) {
        const given = data as Record<string, unknown>;
        nextSerial = typeof given.serial === "number" ? given.serial : undefined;
        nextPress = typeof given.press === "number" ? given.press : undefined;
        const sent = synthesize(control, event, given);
        nextSerial = nextPress = undefined;
        if (sent) return settled();
      }
      const route = routeOf(formId, sender, event);
      if (!route) return 0;
      return vm.interpret(eventSource(formId, route, eventData(sender, event, data, formId)), {
        library: true,
      });
    },
    controls: (form, group) => controlsOn(formOf(form), group ?? null),
    modal(object, event, data = {}, form) {
      const formId = target(object, form);
      const route = routeOf(formId, senderOf(object), event);
      if (route)
        pending.push(eventTuple(formId, route, eventData(senderOf(object), event, data, formId)));
    },
    modalClose(form) {
      pending.push([formOf(form), "close"]);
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
      all.get(idOf(name))!.instance.set(key, value);
    },
    async input(name, text) {
      const control = all.get(idOf(name))!;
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
    async menu(name) {
      // A designed item by its name; a code-made one by its text, in the
      // last popup or a loaded form's menus.
      const found = p.forms.flatMap((f) => f.doc.menus.map((m) => ({ f, m })));
      const hit = found.find(({ m }) => m.name === name);
      const last = popups.at(-1);
      let formId: string;
      let item: Menu | undefined;
      if (hit) {
        formId = hit.f.id;
        item = menusOf(formId).byId.get(hit.m.id);
      } else {
        formId = last?.[0] ?? p.forms[0]!.id;
        const search = (menu: Menu): Menu | undefined =>
          menu.items().find((m) => m.getText() === name) ??
          menu
            .items()
            .map(search)
            .find((m) => m);
        item = last ? search(last[1]) : undefined;
        for (const [id, menus] of formMenus) {
          if (item) break;
          item = search(menus.root);
          if (item) formId = id;
        }
      }
      if (!item) throw new Error(`no menu item ${name}`);
      currentForm = formId;
      // runtime.ts's clickMenu: the named handler as the item's event, then
      // the blocks code gave onClick (the bindings deliver those).
      let rc = 0;
      const method = hit ? menuMethod(hit.m, handlers.get(formId)!) : null;
      if (method && hit) {
        const [fields] = bindings!.eventWire(wrapMenu.wrap(item), "Click", { e: {} });
        const route: EventRoute = {
          method,
          arity: handlers.get(formId)!.get(method) ?? 0,
        };
        rc = await vm.interpret(
          eventSource(formId, route, {
            type: "Click",
            sample_: "MenuClickEvent",
            fields_: fields ?? null,
          }),
          { library: true },
        );
      }
      blockRun = Promise.resolve(0);
      item.click();
      const blocks = await blockRun;
      return rc || blocks;
    },
    menuRows(form) {
      const formId = form !== undefined ? formOf(form) : p.forms[0]!.id;
      return menuRows(menusOf(formId).root);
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
