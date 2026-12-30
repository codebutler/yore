import { defined as checkedInvariant } from "../../invariants.ts";
import { propertyAt } from "../../../std/record.ts";
import { itemAt } from "../../../std/array.ts";
// A FormDriver (sdk/system/testing/internal/host.ts) over a running program:
// what a Wren test's TestWindow does to one window (or one window code built,
// `createWindowDriver`), as its user would. Controls
// are found by name on THIS form (two forms may each have an `ok`); driving
// a hidden or disabled one (or one in a hidden or disabled container), one
// on a form that is not shown, or anything
// once the program has ended fails, naming it. Every action waits for what it
// started to finish (`settled`) and fails with the program's own error when
// a handler it ran aborted.
//
// `paint` answers one frame of a Canvas: what its form's Paint handler drew,
// and its pixels, drawn by the runner's one rasterizer on the first `pixel`
// asked of that frame (once per frame, however many pixels are read).
// `snapshot` answers the whole form as one such frame (`formSnapshot`).
//
// Not simulated: the toolkit's own key activation. `press` delivers KeyDown
// and KeyUp to the focused control's (or the form's) handler route only, so
// Enter or Space on a focused Button or Checkbox does not click it.

import type { DialogStep, FormDriver, FrameData } from "../../../system/testing/internal/host.ts";
import type { DriverModifiers } from "../../../system/testing.ts";
import type { Command } from "../../../gui/commands.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import type { RasterImage, Rasterizer } from "../../../platform/drawing/raster.ts";
import type { PaintedFrame, ProgramHost, ProgramFormTarget } from "./program-host.ts";
import { ProgramFailure } from "./program-failure.ts";
import { promiseFrom } from "../../../std/promise.ts";

/** The rows a list widget shows now, found by its API's shape (a list of
 *  rows answers `getRowWidgets`), or null for any other control. */
function listRows(widget: WidgetNode): readonly WidgetNode[] | null {
  const rows = widget as WidgetNode & { getRowWidgets?(): readonly WidgetNode[] };
  return typeof rows.getRowWidgets === "function" ? rows.getRowWidgets() : null;
}

/** How many keyed rows a list has (0: none, or not a list of keyed rows). */
function rowKeyCount(widget: WidgetNode): number {
  const keyed = widget as WidgetNode & { getRowKeys?(): readonly unknown[] };
  return typeof keyed.getRowKeys === "function" ? keyed.getRowKeys().length : 0;
}

/** Whether a control is filled by entries (values with labels) now. */
function hasEntries(widget: WidgetNode): boolean {
  const filled = widget as WidgetNode & { getEntries?(): readonly unknown[] };
  return typeof filled.getEntries === "function" && filled.getEntries().length > 0;
}

/** The text a row shows: its first piece of text, depth first. */
function rowText(node: WidgetNode): string | null {
  const text = (node as WidgetNode & { getText?(): string }).getText?.();
  if (typeof text === "string" && text !== "") return text;
  for (const child of node.childNodes) {
    const found = rowText(child);
    if (found !== null) return found;
  }
  return null;
}

/** One driver per adopted Form instance. A reused run id cannot retarget
 *  the driver of a closed window to its replacement. */
const driversOf = new WeakMap<ProgramHost, WeakMap<ProgramFormTarget["window"], FormDriver>>();
/** Each running program's drivers of windows code built, by index. */
const windowDriversOf = new WeakMap<ProgramHost, Map<number, FormDriver>>();

/** What a window code built answers for a control by name (spec deviation
 *  11a): its widgets are the program's own objects, not a form's. */
/** A window's command by name, as a test reads it. */
function commandOf(window: Window, form: string, name: string): Command {
  const found = window.command(name);
  if (!found) throw new Error(`${form} has no command "${name}".`);
  return found;
}

const NO_NAMED_CONTROLS = "A window built in code has no named controls; use its widgets' own API.";
/** What a window code built answers for a snapshot of itself: it has no
 *  designed controls to compose; its Canvas has a frame of its own. */
const NO_WINDOW_SNAPSHOT = "A window built in code cannot be snapshotted; snapshot its Canvas.";

/** Drive form `formName` of the running program `host` (the same driver
 *  each time for one host and form). `raster` draws a painted frame's
 *  pixels; the caller owns it. */
export function createFormDriver(
  host: ProgramHost,
  form: string | ProgramFormTarget,
  raster: Rasterizer,
): FormDriver {
  const target = typeof form === "string" ? host.formTarget(form) : form;
  let drivers = driversOf.get(host);
  if (!drivers) driversOf.set(host, (drivers = new WeakMap<Window, FormDriver>()));
  let driver = drivers.get(target.window);
  if (!driver) drivers.set(target.window, (driver = makeDriver(host, target, raster)));
  return driver;
}

/** The driver of the form named `form` the program shows: the last of them
 *  it opened, when it shows several (a compose window per note). */
function shownDriver(host: ProgramHost, form: string, raster: Rasterizer): FormDriver {
  const target = host
    .shownForms()
    .filter((shown) => shown.name === form)
    .at(-1);
  if (!target) throw new Error(`the program shows no window "${form}"`);
  return createFormDriver(host, target, raster);
}

/** Drive the window code built and showed `index`-th (`host.windows`): its
 *  title is its name, keys go to its root widget, and closing it is its
 *  close button. Controls by name refuse (`NO_NAMED_CONTROLS`). */
export function createWindowDriver(
  host: ProgramHost,
  index: number,
  raster: Rasterizer,
): FormDriver {
  let drivers = windowDriversOf.get(host);
  if (!drivers) windowDriversOf.set(host, (drivers = new Map<number, FormDriver>()));
  let driver = drivers.get(index);
  if (!driver) drivers.set(index, (driver = makeWindowDriver(host, index, raster)));
  return driver;
}

/** A painted frame as a test reads it: its pixels drawn (light theme) on
 *  the first `pixel`, and kept for the rest. */
export function frameData(frame: PaintedFrame, raster: Rasterizer): FrameData {
  let image: Promise<RasterImage> | null = null;
  const { commands, width, height } = frame;
  return {
    commands,
    width,
    height,
    async pixel(x, y) {
      // Against the pixels the frame is drawn into: its size rounded, at
      // least 1×1 (a 10.6-wide painter is 11 pixels wide).
      const across = Math.max(1, Math.round(width));
      const down = Math.max(1, Math.round(height));
      if (!(x >= 0 && y >= 0 && x < across && y < down))
        throw new Error(
          `pixel(${String(x)}, ${String(y)}) is outside the ${String(across)}×${String(down)} frame`,
        );
      const img = await (image ??= raster.rasterize(commands, { width, height }, "light"));
      const i = (Math.floor(y) * img.width + Math.floor(x)) * 4;
      return [
        checkedInvariant(img.rgba[i], "required img.rgba[i]"),
        checkedInvariant(img.rgba[i + 1], "required img.rgba[i + 1]"),
        checkedInvariant(img.rgba[i + 2], "required img.rgba[i + 2]"),
        checkedInvariant(img.rgba[i + 3], "required img.rgba[i + 3]"),
      ];
    },
  };
}

/** Run one step of an action and settle what it queued; a nonzero result
 *  is the program's own runtime error, named by what the test did. */
/** A URL handed to the running program (`Program.onUrl`): `<scheme>:<rest>`. */
function openUrlOn(host: ProgramHost, url: string): Promise<void> {
  const colon = url.indexOf(":");
  if (colon <= 0) throw new Error(`${url} is not a URL: it needs a scheme, as in "notes:new"`);
  const intent = {
    kind: "url",
    url,
    scheme: url.slice(0, colon).toLowerCase(),
    rest: url.slice(colon + 1),
  } as const;
  return actOn(host, `open ${url}`, () => host.deliver(intent));
}

async function actOn(host: ProgramHost, what: string, step: () => Promise<number>): Promise<void> {
  const before = host.vm.errors().length;
  // Settled either way: what a failing handler queued lands before the
  // failure reaches the test (and its afterEach).
  const stepped = await step();
  const queued = await host.settled();
  const rc = stepped || queued;
  if (rc === 0) return;
  const added = host.vm.errors().slice(before);
  const runtime = added.filter((e) => e.type === 1);
  const messages = (runtime.length ? runtime : added).map((e) => e.message);
  throw new ProgramFailure(
    `${what} failed: ${messages.join("; ") || `result ${String(rc)}`}`,
    host.shownStop(added),
  );
}

/** Move the program's clock on; a timer's block that aborts fails the
 *  advance with its message (the fake clock's own failure, the same one
 *  Fake.clock.advance raises). */
function advanceOn(host: ProgramHost, ms: number): Promise<void> {
  return actOn(host, `advance ${String(ms)}`, async () => {
    await host.fakes.clock.advance(ms);
    return 0;
  });
}

/** Queue one step for the dialog form `form` shows next: the program host
 *  runs it while that dialog's `showDialog()` waits (`modalDo`), with the
 *  other queued steps in order. The dialog is the live form of that name
 *  then; its controls are found on it. A step's own settle is the waiting
 *  call's: the test's action that opened the dialog settles them all. */
function queueDialogStep(host: ProgramHost, form: string, step: DialogStep): void {
  host.modalDo(() => {
    const target = host.formTarget(form);
    const control = (name: string): string => {
      const id = host.controlId(name, target.id);
      if (id === null) throw new Error(`${form} has no control "${name}"`);
      return id;
    };
    const later = (settle: Promise<number>) => void settle.catch(() => {});
    switch (step.kind) {
      case "type":
        later(host.input(control(step.name), step.text));
        return;
      case "click":
        later(host.click(control(step.name)));
        return;
      case "press": {
        const focused = host.focusedControl();
        const on = (focused !== null && host.controlId(focused, target.id)) || "Window";
        const data = { key: step.key };
        later(host.fire(on, "KeyDown", data, target.id));
        later(host.fire(on, "KeyUp", data, target.id));
        return;
      }
    }
  });
}

function makeDriver(host: ProgramHost, target: ProgramFormTarget, raster: Rasterizer): FormDriver {
  const { id: formId, name: formName } = target;
  const current = () => !host.hasEnded() && host.currentFormTarget(target);
  const requireCurrent = () => {
    if (!current()) throw new Error(`${formName} has closed`);
  };

  const idOf = (name: string): string => {
    requireCurrent();
    const id = host.controlId(name, formId);
    if (id === null) throw new Error(`${formName} has no control "${name}"`);
    return id;
  };
  /** Why the user cannot act on this form now (`what` names the action),
   *  or nothing: the program has ended, or the form is not shown. */
  const unreachable = (what: string): string | null => {
    if (!current()) return `${what}: ${formName} has closed`;
    if (!driver.isShown()) return `${what}: ${formName} is not shown`;
    return null;
  };
  /** A control the user can reach: on this form, the program running and
   *  the form shown, the control and every container it sits in shown and
   *  enabled (the nearest container that is not names it). */
  const reachable = (name: string): string => {
    // A closed form has no controls (the next load builds new ones): what
    // the user cannot reach is said before what the form holds.
    if (!current()) throw new Error(`${name} cannot be reached: ${formName} has closed`);
    if (!driver.isShown()) throw new Error(`${name} is hidden: ${formName} is not shown`);
    const id = idOf(name);
    if (host.get(id, "visible") === false) throw new Error(`${name} is hidden`);
    if (host.get(id, "enabled") === false) throw new Error(`${name} is disabled`);
    for (let p = host.parentOf(id); p !== null; p = host.parentOf(p.id)) {
      if (host.get(p.id, "visible") === false)
        throw new Error(`${name} is hidden: ${p.name} is hidden`);
      if (host.get(p.id, "enabled") === false)
        throw new Error(`${name} is disabled: ${p.name} is disabled`);
    }
    return id;
  };

  const act = (what: string, step: () => Promise<number>) => actOn(host, what, step);

  const pointerEvent = { down: "MouseDown", move: "MouseMove", up: "MouseUp" } as const;
  // Handlers read the button (Reversi's boardMouseDown ignores anything but
  // the left one). `drag` presses the left one.
  const at = (x: number, y: number) => ({ x, y, button: "left" });
  // The DOM's `buttons` bits of each button, and those `pointer` holds down
  // now, as a real mouse would: a down holds its button, an up releases it,
  // and a move reports what is held (nothing: a hover). An up that names no
  // button releases them all and reports the last one pressed, so a test
  // that pressed right and let go without naming it leaves nothing stuck.
  const BUTTON_BITS = { left: 1, right: 2, middle: 4 } as const;
  let held = 0;
  let lastPressed: keyof typeof BUTTON_BITS = "left";

  const driver: FormDriver = {
    name: formName,
    lookup: (name) => host.widget(idOf(name)),
    command: (name) => commandOf(target.window, formName, name),
    async run(name) {
      const command = commandOf(target.window, formName, name);
      if (!command.isEnabled()) throw new Error(`${formName}'s command ${name} is disabled`);
      await act(`run ${name}`, () => {
        command.run();
        return host.settled();
      });
    },
    isShown: () => current() && target.window.isVisible(),
    async click(name) {
      const id = reachable(name);
      await act(`click ${name}`, () => host.click(id));
    },
    async doubleClick(name) {
      const id = reachable(name);
      // A real double-click: on a list it lands on the picked row, which
      // raises the list's own activation event.
      await act(`doubleClick ${name}`, () => host.fire(id, "DoubleClick"));
    },
    async type(name, text) {
      const id = reachable(name);
      await act(`type into ${name}`, () => host.input(id, text));
    },
    async press(key, modifiers = {}) {
      const refused = unreachable(`press ${key}`);
      if (refused) throw new Error(refused);
      // The control a driver last touched, when it is on this form; else
      // the form itself ("Form" is this driver's form, not the first one).
      // (A control code made is recorded by id, which is not looked up by
      // name here: it presses on the form.)
      const focused = host.focusedControl();
      const target = (focused !== null && host.controlId(focused, formId)) || "Window";
      const data = { key, ...modifiers };
      await act(`press ${key}`, () => host.fire(target, "KeyDown", data, formId));
      await act(`press ${key}`, () => host.fire(target, "KeyUp", data, formId));
    },
    async select(name, value) {
      const id = reachable(name);
      // A list of rows (a list filled by its Items): the user clicks the
      // row that shows the text (the button going down, then the press), as
      // a click picks it whether the list picks on press or on release.
      // A drop-down shows its rows once it is open: the user clicks it
      // first (it has keyed rows, and none of them is shown yet).
      const shownRow = () => listRows(host.widget(id))?.find((r) => rowText(r) === value);
      if (listRows(host.widget(id)) && !shownRow() && rowKeyCount(host.widget(id)) > 0)
        await act(`select ${name}`, () => host.click(id));
      const rows = listRows(host.widget(id));
      // A list (even an empty one) is driven by its rows; only a control
      // filled by entries (values with labels) takes the value directly.
      if (rows && !hasEntries(host.widget(id))) {
        const row = shownRow();
        if (!row) throw new Error(`${name} shows no row "${value}"`);
        await act(`select ${name}`, () => host.click(row, true));
        return;
      }
      await act(`select ${name}`, () => {
        host.type(id, "value", value);
        // A value control's Change carries the value picked (a Segmented's,
        // a Select's entries): its handler reads e.value.
        return host.fire(id, "Change", { value });
      });
    },
    async drag(from, to) {
      const a = reachable(from);
      const b = reachable(to);
      await act(`drag ${from}`, () => host.fire(a, "MouseDown", at(1, 1)));
      await act(`drag ${from}`, () => host.fire(b, "MouseMove", at(1, 1)));
      await act(`drag ${from}`, () => host.fire(b, "MouseUp", at(1, 1)));
    },
    async pointer(name, phase, x, y, given) {
      const id = reachable(name);
      const releaseAll = phase === "up" && given === undefined;
      const button = releaseAll ? lastPressed : (given ?? "left");
      const bit = propertyAt(BUTTON_BITS, button);
      if (bit === undefined) throw new Error(`pointer ${name}: no button "${button}"`);
      if (phase === "down") {
        held |= bit;
        lastPressed = button;
      } else if (phase === "up") held = releaseAll ? 0 : held & ~bit;
      const data = { x, y, button, buttons: held };
      await act(`pointer ${name}`, () => host.fire(id, pointerEvent[phase], data));
    },
    async paint(name) {
      const id = idOf(name);
      if (host.hasEnded()) throw new Error(`paint ${name}: ${formName} has closed`);
      return frameData(await host.paintSized(id), raster);
    },
    documentValue() {
      requireCurrent();
      return target.window.document?.value ?? null;
    },
    async exportAs(format) {
      requireCurrent();
      const document = target.window.document;
      if (!document) throw new Error(`${formName} has no document to export`);
      const exported = await host.exportAs(format, document.value);
      if (typeof exported !== "string") throw new Error(`export ${format} did not return text`);
      return exported;
    },
    async cellCommit(name, col, row, text) {
      const id = reachable(name);
      await act(`commit ${name} cell`, () =>
        host.fire(id, "CellCommit", { position: { col, row }, text }),
      );
    },
    async frame(name, elapsed) {
      const id = idOf(name);
      if (host.hasEnded()) throw new Error(`frame ${name}: ${formName} has closed`);
      await host.frame(id, elapsed);
    },
    async snapshot() {
      requireCurrent();
      return frameData(await host.formSnapshot(formId), raster);
    },
    advance: (ms) => advanceOn(host, ms),
    async close() {
      requireCurrent();
      await act(`close ${formName}`, () => host.close(formId));
    },
    async open(form) {
      await act(`open ${form}`, () => host.showForm(form));
      return createFormDriver(host, form, raster);
    },
    showing: (form) => shownDriver(host, form, raster),
    openUrl: (url) => openUrlOn(host, url),
    dialogStep: (form, step) => {
      queueDialogStep(host, form, step);
    },
  };
  return driver;
}

function makeWindowDriver(host: ProgramHost, index: number, raster: Rasterizer): FormDriver {
  const shown = itemAt(host.windows, index);
  if (!shown) throw new Error(`the program showed no window ${String(index)}`);
  const { window } = shown;
  const refuse = (): Promise<void> => {
    return promiseFrom(() => {
      throw new Error(NO_NAMED_CONTROLS);
    });
  };
  const key = (kind: "down" | "up", name: string, modifiers: DriverModifiers) =>
    host.emit({
      type: "key",
      id: window.id,
      kind,
      key: name,
      code: name,
      repeat: false,
      composing: false,
      modifiers: {
        shift: modifiers.shift ?? false,
        alt: modifiers.alt ?? false,
        ctrl: modifiers.ctrl ?? false,
        meta: modifiers.meta ?? false,
      },
    });
  return {
    get name() {
      return window.getTitle();
    },
    lookup() {
      throw new Error(NO_NAMED_CONTROLS);
    },
    command: (name) => commandOf(window, window.getTitle(), name),
    async run(name) {
      const command = commandOf(window, window.getTitle(), name);
      if (!command.isEnabled())
        throw new Error(`${window.getTitle()}'s command ${name} is disabled`);
      await actOn(host, `run ${name}`, () => {
        command.run();
        return host.settled();
      });
    },
    isShown: () => host.windowOpen(index),
    click: refuse,
    doubleClick: refuse,
    type: refuse,
    select: refuse,
    drag: refuse,
    pointer: refuse,
    paint() {
      return promiseFrom(() => {
        throw new Error(NO_NAMED_CONTROLS);
      });
    },
    documentValue() {
      if (!host.windowOpen(index)) throw new Error(`${window.getTitle()} has closed`);
      return window.document?.value ?? null;
    },
    async exportAs(format) {
      if (!host.windowOpen(index)) throw new Error(`${window.getTitle()} has closed`);
      const document = window.document;
      if (!document) throw new Error(`${window.getTitle()} has no document to export`);
      const exported = await host.exportAs(format, document.value);
      if (typeof exported !== "string") throw new Error(`export ${format} did not return text`);
      return exported;
    },
    cellCommit: refuse,
    frame: refuse,
    snapshot() {
      return promiseFrom(() => {
        throw new Error(NO_WINDOW_SNAPSHOT);
      });
    },
    async press(name, modifiers = {}) {
      if (!host.windowOpen(index))
        throw new Error(`press ${name}: ${window.getTitle()} has closed`);
      // At its root: the window's own key handlers hear it (a focused
      // widget inside is the program's to reach through its own API). The
      // physical `code` is the key itself ("Escape", "a"), not a layout
      // code ("KeyA"), and no keyCode is sent.
      await actOn(host, `press ${name}`, () => key("down", name, modifiers));
      await actOn(host, `press ${name}`, () => key("up", name, modifiers));
    },
    advance: (ms) => advanceOn(host, ms),
    async close() {
      await actOn(host, `close ${window.getTitle()}`, () => host.closeWindow(index));
    },
    async open(form) {
      await actOn(host, `open ${form}`, () => host.showForm(form));
      return createFormDriver(host, form, raster);
    },
    showing: (form) => shownDriver(host, form, raster),
    openUrl: (url) => openUrlOn(host, url),
    dialogStep: (form, step) => {
      queueDialogStep(host, form, step);
    },
  };
}
