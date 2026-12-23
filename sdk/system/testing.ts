// What a Wren test file uses to boot the project under test, drive its windows
// and arrange the fake desktop around it. The classes only forward to the
// running test (`currentTest()`, sdk/system/testing/internal/host.ts), which
// the test runner supplies to its own test VM only: sdk/system may not import
// the runner, so the contract is all this module knows. Every member reads
// `currentTest()` before its first `await` (see `runInTest`). Wren's TestRun, TestWindow, TestApp, Fake
// and the Fake* classes are generated from it (sdk/wren/generated/system/testing/).

/**
 * Boots the project under test, drives its windows, and arranges the fake
 * desktop around it — only inside a running test.
 *
 * `TestRun.start()` starts the project at its startup window and answers a
 * `TestWindow`: read a control with `win["name"]` and drive it with `click`,
 * `type`, `press` and the rest; each driver waits until everything the
 * event started has finished. A terminal project shows no window:
 * `TestRun.terminal()` starts it and answers its `FakeTerminal`, which types
 * lines into it and reads what it wrote. `Fake` is the desktop the program
 * talks to in a test: its files, dialogs, web, clock, clipboard, speakers,
 * printer, mailbox, packages, synced folders and archives, what it shares, and the
 * terminal, which a test arranges before and reads after. Outside a running
 * test every member aborts with `NO_TEST`.
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun, Fake
 * if (false) {
 *   Fake.dialogs.answer("Save changes?", true)
 *   var win = TestRun.start()
 *   win.type("entry", "milk")
 *   win.click("add")
 *   System.print(win["list"].visible)
 * }
 * ```
 *
 * @wren-service
 */

import { promiseFrom } from "../std/promise.ts";
import type { Widget } from "../gui/toolkit.ts";
import type { Command } from "../gui/commands.ts";
import type { JsonValue } from "../std/json-value.ts";
import { YoreError } from "../std/errors.ts";
import {
  currentTest,
  type FakeSet,
  type FormDriver,
  type FrameData,
  type SnapshotComparison,
  type TestingContext,
} from "./testing/internal/host.ts";
import { frameQueries, type FrameQueries } from "./testing/internal/frame.ts";
import type { MailFolder, MailItem } from "./mail.ts";
import type { PackageInfo } from "./packages.ts";
import type { SyncShare } from "./sync.ts";
import type { AddressBookCard, ContactUpdate } from "./contacts.ts";
import type { ContactCard } from "./identity.ts";

/** The modifier keys held down for a key press `TestWindow.press` sends. */
export interface DriverModifiers {
  /** Shift is held. */
  readonly shift?: boolean;
  /** Ctrl is held. */
  readonly ctrl?: boolean;
  /** Alt (Option) is held. */
  readonly alt?: boolean;
  /** Meta (Command or the Windows key) is held. */
  readonly meta?: boolean;
}

let makeTestWindow: (driver: FormDriver) => TestWindow;
let makeTestFrame: (frame: FrameData) => TestFrame;
let makeTestApp: (driver: FormDriver) => TestApp;
let makeTestDialog: (driver: FormDriver, windowName: string) => TestDialog;
let makeSnapshotMatch: (cx: TestingContext, picture: () => Promise<FrameData>) => SnapshotMatch;

/** Each TestWindow's driver and each TestFrame's frame, for `Snapshot.of`. */
const driverOfWindow = new WeakMap<TestWindow, FormDriver>();
const frameOfTestFrame = new WeakMap<TestFrame, FrameData>();

/**
 * Starts the project under test and opens its windows.
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun
 * if (false) {
 *   var win = TestRun.start()
 *   System.print(win.name)
 * }
 * ```
 */
export class TestRun {
  private constructor() {}

  /**
   * Starts the project at its startup window and answers that window; in one test, the same window again.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var win = TestRun.start()
   *   System.print(win.shown)
   * }
   * ```
   */
  static async start(): Promise<TestWindow> {
    return makeTestWindow(await currentTest().start());
  }

  /**
   * Starts the project with the window named `name` as its startup window and answers it.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var settings = TestRun.open("Settings")
   *   System.print(settings.name)
   * }
   * ```
   */
  static async open(name: string): Promise<TestWindow> {
    return makeTestWindow(await currentTest().open(name));
  }

  /**
   * Starts a terminal project's Main.run(), waits until it asks for input or ends, and answers its terminal; in one test, the same running program again.
   *
   * A terminal project shows no form, so `TestRun.start()` refuses it. Set
   * its arguments with `Fake.terminal.setArgs` before; a program that has
   * ended is started again, with its output starting empty.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var terminal = TestRun.terminal()
   *   terminal.type("Ada")
   *   System.print(terminal.output)
   * }
   * ```
   *
   * @example
   * ```ts
   * import { TestRun } from "../../sdk/system/testing.ts";
   * const terminal = await TestRun.terminal();
   * await terminal.type("Ada");
   * console.log(terminal.output, terminal.exitCode);
   * ```
   */
  static async terminal(): Promise<FakeTerminal> {
    const cx = currentTest();
    await cx.terminal();
    return terminalFor(cx);
  }

  /**
   * Tells the project `verb` with `args`, as another program's `Apps.tell` would, and answers what its `Verbs` class answered; starts the project first when it is not running.
   *
   * The verb runs in the running program, so it reaches its windows
   * (`Windows.X`); a test that calls `Verbs.x(args)` itself runs it in the
   * test's own VM, where no window has loaded.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.tell("pending", {}))
   * ```
   */
  static async tell(verb: string, args: JsonValue): Promise<JsonValue> {
    return currentTest().tell(verb, args);
  }
}

/** Every driver's one TestWindow, so one window is one Wren object. */
const windowOf = new WeakMap<FormDriver, TestWindow>();
/** Every driver's one TestApp. */
const appOf = new WeakMap<FormDriver, TestApp>();

/**
 * One window of the running program, as a test reads and drives it.
 *
 * `win["name"]` is the named control's live widget. The drivers act as a
 * user would and wait until everything the event started has finished.
 * Clicking, typing into or otherwise driving a hidden or disabled control,
 * or a control or key of a window that is not shown or of a program that has
 * ended, fails the test, naming it.
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun
 * if (false) {
 *   var win = TestRun.start()
 *   win.type("entry", "milk")
 *   win.click("add")
 *   System.print(win["entry"].text)
 * }
 * ```
 *
 * @wren-handle
 */
export class TestWindow {
  static {
    makeTestWindow = (driver) => {
      let win = windowOf.get(driver);
      if (!win) {
        windowOf.set(driver, (win = new TestWindow(driver)));
        driverOfWindow.set(win, driver);
      }
      return win;
    };
  }

  private readonly driver: FormDriver;

  private constructor(driver: FormDriver) {
    this.driver = driver;
  }

  /**
   * The form's name.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().name)
   * ```
   */
  get name(): string {
    return this.driver.name;
  }

  /**
   * The running program, to open its other forms.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var about = TestRun.start().app.open("About")
   *   System.print(about.shown)
   * }
   * ```
   */
  get app(): TestApp {
    return makeTestApp(this.driver);
  }

  /**
   * Whether the form is on screen.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.start()
   *   form.close()
   *   System.print(form.shown)
   * }
   * ```
   */
  get shown(): boolean {
    return this.driver.isShown();
  }

  /** Reads a named control as its live widget; aborts when absent.
   *
   * A control in a list's row template is named by the list and the row
   * (from 0): `form["taskList[1].doneBox"]`. One inside a user control is
   * named after it: `form["card.title"]`, or `form["cards[0].card.title"]`
   * in a list. Every method that takes a control's name (`click`, `type`, …)
   * takes these too.
   *
   * @wren-operator []
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.start()
   *   System.print(form["entry"].visible)
   *   form.click("list[0].doneBox")
   * }
   * ```
   */
  lookup(name: string): Widget {
    return this.driver.lookup(name);
  }

  /**
   * The form's command `name`: whether it is enabled or checked, and its label and icon, as the form has them now.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.start()
   *   System.print(form.command("save").isEnabled())
   * }
   * ```
   */
  command(name: string): Command {
    return this.driver.command(name);
  }

  /**
   * Runs the form's command `name` as the palette, its key or a toolbar button does, and waits until its handler has run; aborts when it is disabled.
   *
   * A dialog the handler shows is answered by a `nextDialog` given before.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().run("addCard")
   * ```
   */
  run(name: string): Promise<void> {
    return this.driver.run(name);
  }

  /**
   * Clicks the named control.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().click("add")
   * ```
   */
  click(name: string): Promise<void> {
    return this.driver.click(name);
  }

  /**
   * Double-clicks the named control.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().doubleClick("list")
   * ```
   */
  doubleClick(name: string): Promise<void> {
    return this.driver.doubleClick(name);
  }

  /**
   * Sets the named control's text to text and raises its input event once, as pasting it would.
   *
   * It replaces what the control held (two calls leave the second text), and
   * no key handlers run: drive those with `press`.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().type("entry", "milk")
   * ```
   */
  type(name: string, text: string): Promise<void> {
    return this.driver.type(name, text);
  }

  /**
   * Presses a key on the form, with the modifier keys given held down.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.start()
   *   form.press("Enter")
   *   form.press("z", {"ctrl": true})
   * }
   * ```
   */
  press(key: string, modifiers?: DriverModifiers): Promise<void> {
    return this.driver.press(key, modifiers);
  }

  /**
   * Picks the item `value` in the named list (pressing the row that shows
   * that text, as its user would) or drop-down.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().select("size", "Large")
   * ```
   */
  select(name: string, value: string): Promise<void> {
    return this.driver.select(name, value);
  }

  /**
   * Drags the control named `from` onto the control named `to`.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().drag("card", "pile")
   * ```
   */
  drag(from: string, to: string): Promise<void> {
    return this.driver.drag(from, to);
  }

  /**
   * What the user will do in the dialog form `form` the program shows next, while its `showDialog()` waits.
   *
   * Give the steps (`type`, `click`, `press`), then do what opens the
   * dialog: the steps run, in order, while the dialog waits, and the action
   * that opened it waits until it has closed and everything after it has
   * run. A dialog with no step left closes with no answer (null).
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.start()
   *   form.nextDialog("Rename").type("nameInput", "Milk").click("okButton")
   *   form.click("renameButton")
   * }
   * ```
   */
  nextDialog(form: string): TestDialog {
    return makeTestDialog(this.driver, form);
  }

  /**
   * Sends one pointer event ("down", "move" or "up") at x, y inside the named control.
   *
   * `button` is the mouse button, "left" when left out. The form holds
   * buttons down as a mouse does: a "down" holds its button and an "up"
   * releases it. An "up" that names no button releases every held button
   * and reports the last one pressed; one that names a button releases only
   * that one. A "move"
   * reports the buttons held (the handler's `e.buttons`), none for a hover.
   * A right press runs the control's mouse handlers only; it opens no
   * context menu.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.start()
   *   form.pointer("canvas", "down", 10, 10)
   *   form.pointer("canvas", "move", 40, 30)
   *   form.pointer("canvas", "up", 40, 30)
   *   form.pointer("canvas", "down", 10, 10, "right")
   *   form.pointer("canvas", "up", 10, 10)
   * }
   * ```
   */
  pointer(
    name: string,
    phase: "down" | "move" | "up",
    x: number,
    y: number,
    button?: "left" | "right" | "middle",
  ): Promise<void> {
    return this.driver.pointer(name, phase, x, y, button);
  }

  /**
   * Runs the named Canvas's Paint handler once, at the canvas's size, and answers what it drew.
   *
   * The handler gets a Painter that records instead of drawing; the frame
   * answers what was drawn, and its pixels as the light theme paints them.
   * The form need not be shown: a loaded form's Canvas paints as well.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var frame = TestRun.start().paint("canvas1")
   *   System.print(frame.rects.count)
   * }
   * ```
   */
  async paint(name: string): Promise<TestFrame> {
    return makeTestFrame(await this.driver.paint(name));
  }

  /** The document app's current content, or null when it has no document. */
  get documentValue(): JsonValue | null {
    return this.driver.documentValue();
  }

  /** Exports the current document with its `Exports` handler. */
  exportAs(format: string): Promise<string> {
    return this.driver.exportAs(format);
  }

  /** Commits one Sheet cell at its one-based column and row. */
  cellCommit(name: string, col: number, row: number, text: string): Promise<void> {
    return this.driver.cellCommit(name, col, row, text);
  }

  /**
   * Runs one Update and Paint frame of an animated canvas, advancing the program clock by elapsed seconds.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().frame("board", 0.016)
   * ```
   */
  frame(name: string, elapsed: number): Promise<void> {
    return this.driver.frame(name, elapsed);
  }

  /**
   * Moves the program's clock on by ms milliseconds; the timers due by then fire, in order.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().advance(1000)
   * ```
   */
  advance(ms: number): Promise<void> {
    return this.driver.advance(ms);
  }

  /**
   * Closes the form, as its close button would.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().close()
   * ```
   */
  close(): Promise<void> {
    return this.driver.close();
  }
}

/** A rectangle a frame drew (`drawRect` or `drawRoundRect`), as its Paint handler gave it. */
export interface FrameRect {
  /** Its left edge. */
  readonly x: number;
  /** Its top edge. */
  readonly y: number;
  /** Its width. */
  readonly width: number;
  /** Its height. */
  readonly height: number;
  /** Its paint's colour, as text (`accent`, `#336699`). */
  readonly color: string;
  /** Whether it was stroked (an outline) rather than filled. */
  readonly stroke: boolean;
}

/** A circle a frame drew, as its Paint handler gave it. */
export interface FrameCircle {
  /** Its centre's x. */
  readonly x: number;
  /** Its centre's y. */
  readonly y: number;
  /** Its radius. */
  readonly radius: number;
  /** Its paint's colour, as text. */
  readonly color: string;
}

/** A piece of text a frame drew, as its Paint handler gave it. */
export interface FrameText {
  /** The text. */
  readonly text: string;
  /** Where its baseline starts: x. */
  readonly x: number;
  /** Where its baseline starts: y. */
  readonly y: number;
  /** Its font's size (16 when it was drawn with no font). */
  readonly size: number;
  /** Its paint's colour, as text. */
  readonly color: string;
}

/** A line a frame drew, as its Paint handler gave it. */
export interface FrameLine {
  /** Where it starts: x. */
  readonly x0: number;
  /** Where it starts: y. */
  readonly y0: number;
  /** Where it ends: x. */
  readonly x1: number;
  /** Where it ends: y. */
  readonly y1: number;
  /** Its paint's colour, as text. */
  readonly color: string;
}

/** The size of a frame: its painter's, in pixels. */
export interface FrameSize {
  /** How wide. */
  readonly width: number;
  /** How tall. */
  readonly height: number;
}

/**
 * One frame of a Canvas: what its Paint handler drew in a test.
 *
 * Coordinates are as the handler passed them to its Painter: a translate,
 * scale or clip around a call is not applied. `pixel` reads the frame as
 * drawn, in the light theme. Text is placed by a test metric (half its size
 * wide per character, four fifths of its size tall above its baseline), so
 * `textAt` is deterministic, not faithful to the font.
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun
 * if (false) {
 *   var frame = TestRun.start().paint("canvas1")
 *   System.print(frame.textAt(10, 20))
 * }
 * ```
 *
 * @wren-handle
 */
export class TestFrame {
  static {
    makeTestFrame = (frame) => {
      const made = new TestFrame(frame);
      frameOfTestFrame.set(made, frame);
      return made;
    };
  }

  private readonly frame: FrameData;
  private readonly queries: FrameQueries;

  private constructor(frame: FrameData) {
    this.frame = frame;
    this.queries = frameQueries(frame.commands);
  }

  /**
   * Every Painter call the frame made, in order, as a map of its op and arguments.
   *
   * An image's map carries its size in `bytes`, not the bytes.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().paint("canvas1").commands[0]["op"])
   * ```
   *
   * @wren-type List(of Map)
   */
  get commands(): Record<string, JsonValue>[] {
    const plain = this.frame.commands.map((c) => {
      if (c.op !== "drawImage") return c;
      const { encoded: _encoded, ...rest } = c;
      return rest;
    });
    return JSON.parse(JSON.stringify(plain)) as Record<string, JsonValue>[];
  }

  /**
   * The rectangles the frame drew (`drawRect` and `drawRoundRect`), in order.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var r = TestRun.start().paint("canvas1").rects[0]
   *   System.print([r.x, r.y, r.width, r.height, r.color])
   * }
   * ```
   */
  get rects(): FrameRect[] {
    return this.queries.rects.map((r) => ({ ...r }));
  }

  /**
   * The circles the frame drew, in order.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().paint("canvas1").circles.count)
   * ```
   */
  get circles(): FrameCircle[] {
    return this.queries.circles.map((c) => ({ ...c }));
  }

  /**
   * The text the frame drew, in order.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().paint("canvas1").texts.map {|t| t.text }.toList)
   * ```
   */
  get texts(): FrameText[] {
    return this.queries.texts.map((t) => ({ ...t }));
  }

  /**
   * The lines the frame drew, in order.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().paint("canvas1").lines.count)
   * ```
   */
  get lines(): FrameLine[] {
    return this.queries.lines.map((l) => ({ ...l }));
  }

  /**
   * How many paths the frame drew.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().paint("canvas1").paths)
   * ```
   *
   * @wren-int
   */
  get paths(): number {
    return this.queries.paths;
  }

  /**
   * The text drawn last over the point x, y, or null when none covers it.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().paint("canvas1").textAt(5, 88))
   * ```
   */
  textAt(x: number, y: number): string | null {
    return this.queries.textAt(x, y);
  }

  /**
   * The colour of the pixel at x, y as the frame is drawn in the light theme: [r, g, b, a], each 0 to 255.
   *
   * Aborts when x, y is outside the frame.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.start().paint("canvas1").pixel(0, 0))
   * ```
   *
   * @wren-int x
   * @wren-int y
   */
  async pixel(x: number, y: number): Promise<number[]> {
    return [...(await this.frame.pixel(x, y))];
  }

  /**
   * The frame's size: its painter's width and height, in pixels.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var size = TestRun.start().paint("canvas1").size
   *   System.print("%(size.width)x%(size.height)")
   * }
   * ```
   */
  get size(): FrameSize {
    return { width: this.frame.width, height: this.frame.height };
  }
}

/**
 * Picture snapshots: what a Canvas draws, or a form's Canvases and Shapes, compared with a picture the project keeps.
 *
 * `Snapshot.of(frame).matches("name")` draws the frame at 1× in the light
 * theme and compares it with the project's resource `snapshots/name.png`.
 * When there is none yet it is written and the test is marked new; when the
 * pictures differ the test fails and the Tests panel shows both for review
 * (Accept keeps the new one).
 *
 * `Snapshot.of(form)` is not a screenshot of the form. It draws the form's
 * background colour (its BackColor, or the window colour), then each shown
 * Canvas's Paint and each Shape at its place, in the designed order, and
 * nothing else. Not drawn: buttons, labels, text and input fields,
 * checkboxes, lists and every other ordinary control; controls a Row or
 * Column lays out or a container holds in a pane (a SplitView's, a
 * TabbedPane's); the parts inside a UserControl; and controls the program
 * creates while it runs. A form with no Canvas or Shape to draw is refused,
 * so a snapshot never passes on a blank picture: snapshot a Canvas with
 * `TestForm.paint` instead, and check other controls by reading them
 * (`form["label1"].text`). A Canvas with a fixed backing is drawn scaled to
 * its box, as the desktop shows it.
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun, Snapshot
 * if (false) {
 *   var form = TestRun.start()
 *   Snapshot.of(form.paint("board")).matches("empty board")
 *   Snapshot.of(form).matches("start screen")
 * }
 * ```
 */
export class Snapshot {
  private constructor() {}

  /**
   * A snapshot of a Canvas's frame (`TestWindow.paint`) or of a window's background, Canvases and Shapes, to compare with `matches`.
   *
   * A window with no Canvas or Shape is refused when `matches` runs: its
   * other controls are not drawn (see the class's description).
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun, Snapshot
   * if (false) Snapshot.of(TestRun.start()).matches("start screen")
   * ```
   */
  static of(target: TestFrame | TestWindow): SnapshotMatch {
    // Read now, while the call is the test's (`runInTest`): `matches` runs
    // later, outside it.
    const cx = currentTest();
    if (target instanceof TestFrame) {
      const frame = frameOfTestFrame.get(target);
      if (!frame) throw new Error("TestFrame snapshot is not registered");
      return makeSnapshotMatch(cx, () => promiseFrom(() => frame));
    }
    const driver = driverOfWindow.get(target);
    if (!driver) throw new Error("TestWindow driver is not registered");
    return makeSnapshotMatch(cx, () => driver.snapshot());
  }
}

/**
 * A picture a test compares with a stored snapshot (`Snapshot.of`).
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun, Snapshot
 * if (false) Snapshot.of(TestRun.start()).matches("start screen")
 * ```
 *
 * @wren-handle
 */
export class SnapshotMatch {
  static {
    makeSnapshotMatch = (cx, picture) => new SnapshotMatch(cx, picture);
  }

  private readonly cx: TestingContext;
  private readonly picture: () => Promise<FrameData>;

  private constructor(cx: TestingContext, picture: () => Promise<FrameData>) {
    this.cx = cx;
    this.picture = picture;
  }

  /**
   * Compares the picture with the project's snapshot `name`: none yet → it is stored and the test is marked new; different → the test fails, for review.
   *
   * `name` is a file name: no slash. The snapshot is the project's resource
   * `snapshots/name.png`.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun, Snapshot
   * if (false) Snapshot.of(TestRun.start().paint("board")).matches("empty board")
   * ```
   */
  async matches(name: string): Promise<void> {
    const found = await this.cx.snapshot(await this.picture(), name);
    if (found.status !== "different") return;
    throw new Error(snapshotDifference(name, found));
  }
}

/** Why a snapshot differs, as the failing test says it. */
function snapshotDifference(name: string, found: SnapshotComparison): string {
  const quoted = JSON.stringify(name);
  const { expected } = found;
  if (expected && (expected.width !== found.width || expected.height !== found.height))
    return `Snapshot ${quoted} is ${String(found.width)}×${String(found.height)}, expected ${String(expected.width)}×${String(expected.height)} — review it in the Tests panel.`;
  const pixels = `${String(found.differing)} ${found.differing === 1 ? "pixel" : "pixels"}`;
  return `Snapshot ${quoted} differs (${pixels}) — review it in the Tests panel.`;
}

/**
 * The running program a form belongs to.
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun
 * if (false) System.print(TestRun.start().app.open("About").name)
 * ```
 *
 * @wren-handle
 */
export class TestApp {
  static {
    makeTestApp = (driver) => {
      let app = appOf.get(driver);
      if (!app) appOf.set(driver, (app = new TestApp(driver)));
      return app;
    };
  }

  private readonly driver: FormDriver;

  private constructor(driver: FormDriver) {
    this.driver = driver;
  }

  /**
   * Shows the window named `window` in the running program and answers it.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var about = TestRun.start().app.open("About")
   *   System.print(about.shown)
   * }
   * ```
   */
  async open(name: string): Promise<TestWindow> {
    return makeTestWindow(await this.driver.open(name));
  }

  /**
   * Answers the window named `name` that the program is showing, without showing it: one its own code opened, the last when it opened several.
   *
   * Aborts when the program shows no such window.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.start()
   *   form.click("newButton")
   *   form.app.window("Compose").type("noteBox", "Hello")
   * }
   * ```
   */
  window(name: string): TestWindow {
    return makeTestWindow(this.driver.showing(name));
  }

  /**
   * Hands the running program `url`, as a link opened elsewhere does: its `Program.onUrl` runs, then what that queued.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var form = TestRun.open("BeaconWindow")
   *   form.app.openUrl("beacon:post?id=abc")
   * }
   * ```
   */
  openUrl(url: string): Promise<void> {
    return this.driver.openUrl(url);
  }
}

/**
 * The steps a test gives for a dialog window the program will show (`TestWindow.nextDialog`).
 *
 * Each step is queued when it is given and runs while the dialog's
 * `showDialog()` waits, in the order given; a control is named as on the
 * dialog's own form.
 *
 * @example
 * ```wren
 * import "system/testing" for TestRun
 * if (false) {
 *   var form = TestRun.start()
 *   form.nextDialog("Rename").type("nameInput", "Milk").press("Enter")
 *   form.click("renameButton")
 * }
 * ```
 *
 * @wren-handle
 */
export class TestDialog {
  static {
    makeTestDialog = (driver, form) => new TestDialog(driver, form);
  }

  private readonly driver: FormDriver;
  private readonly form: string;

  private constructor(driver: FormDriver, form: string) {
    this.driver = driver;
    this.form = form;
  }

  /**
   * Types text into the dialog's named control, replacing what it held, as pasting it would.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().nextDialog("Rename").type("nameInput", "Milk")
   * ```
   */
  type(name: string, text: string): this {
    this.driver.dialogStep(this.form, { kind: "type", name, text });
    return this;
  }

  /**
   * Clicks the dialog's named control.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().nextDialog("Rename").click("okButton")
   * ```
   */
  click(name: string): this {
    this.driver.dialogStep(this.form, { kind: "click", name });
    return this;
  }

  /**
   * Presses a key on the dialog (on the control a step last touched there).
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) TestRun.start().nextDialog("Rename").press("Escape")
   * ```
   */
  press(key: string): this {
    this.driver.dialogStep(this.form, { kind: "press", key });
    return this;
  }
}

/** One object per running test for each fake, so `Fake.files` is `Fake.files`. */
function oneEach<T>(made: WeakMap<TestingContext, T>, make: (fakes: FakeSet) => T): T {
  return oneEachIn(currentTest(), made, make);
}

/** `oneEach` for a test read before an `await` (TestRun.terminal). */
function oneEachIn<T>(
  cx: TestingContext,
  made: WeakMap<TestingContext, T>,
  make: (fakes: FakeSet) => T,
): T {
  let found = made.get(cx);
  if (!found) made.set(cx, (found = make(cx.fakes)));
  return found;
}

let makeFakeFiles: (files: FakeSet["files"]) => FakeFiles;
let makeFakeHttp: (http: FakeSet["http"]) => FakeHttp;
let makeFakeDialogs: (dialogs: FakeSet["dialogs"]) => FakeDialogs;
let makeFakeClock: (clock: FakeSet["clock"]) => FakeClock;
let makeFakeClipboard: (clipboard: FakeSet["clipboard"]) => FakeClipboard;
let makeFakeAudio: (audio: FakeSet["audio"]) => FakeAudio;
let makeFakePrinter: (printer: FakeSet["printer"]) => FakePrinter;
let makeFakeMail: (mail: FakeSet["mail"]) => FakeMail;
let makeFakeShelf: (shelf: FakeSet["shelf"]) => FakeShelf;
let makeFakeSharing: (sharing: FakeSet["sharing"]) => FakeSharing;
let makeFakeContacts: (contacts: FakeSet["contacts"]) => FakeContacts;
let makeFakeArchives: (archives: FakeSet["archives"]) => FakeArchives;
let makeFakeTerminal: (terminal: FakeSet["terminal"]) => FakeTerminal;
let makeFakeRandom: (random: FakeSet["random"]) => FakeRandom;

const filesOf = new WeakMap<TestingContext, FakeFiles>();
const httpOf = new WeakMap<TestingContext, FakeHttp>();
const dialogsOf = new WeakMap<TestingContext, FakeDialogs>();
const clockOf = new WeakMap<TestingContext, FakeClock>();
const clipboardOf = new WeakMap<TestingContext, FakeClipboard>();
const audioOf = new WeakMap<TestingContext, FakeAudio>();
const printerOf = new WeakMap<TestingContext, FakePrinter>();
const mailOf = new WeakMap<TestingContext, FakeMail>();
const shelfOf = new WeakMap<TestingContext, FakeShelf>();
const sharingOf = new WeakMap<TestingContext, FakeSharing>();
const contactsOf = new WeakMap<TestingContext, FakeContacts>();
const archivesOf = new WeakMap<TestingContext, FakeArchives>();
const terminalOf = new WeakMap<TestingContext, FakeTerminal>();

/** The test's one FakeTerminal (Fake.terminal, TestRun.terminal). */
function terminalFor(cx: TestingContext): FakeTerminal {
  return oneEachIn(cx, terminalOf, (fakes) => makeFakeTerminal(fakes.terminal));
}
const randomOf = new WeakMap<TestingContext, FakeRandom>();

/**
 * The fake desktop the program under test talks to: arrange it before, read it after.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * import "system/files" for Files
 * var home = Files.folder("home")
 * Fake.files.write("%(home)/notes.txt", "hello")
 * System.print(Fake.files.read("%(home)/notes.txt")) //> hello
 * ```
 */
export class Fake {
  private constructor() {}

  /**
   * The test's files: what the program's Files calls read and write.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * Fake.files.write("%(home)/a.txt", "milk")
   * System.print(Fake.files.exists("%(home)/a.txt")) //> true
   * ```
   */
  static get files(): FakeFiles {
    return oneEach(filesOf, (fakes) => makeFakeFiles(fakes.files));
  }

  /**
   * The test's web: what the program's Http calls fetch.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.http.respond("https://example.com/", "hello")
   * System.print(Fake.http.requests) //> []
   * ```
   */
  static get http(): FakeHttp {
    return oneEach(httpOf, (fakes) => makeFakeHttp(fakes.http));
  }

  /**
   * The test's dialogs: the answers they give and the messages they showed.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.dialogs.answer("Save changes?", true)
   * System.print(Fake.dialogs.shown) //> []
   * ```
   */
  static get dialogs(): FakeDialogs {
    return oneEach(dialogsOf, (fakes) => makeFakeDialogs(fakes.dialogs));
  }

  /**
   * The test's clock: what the program's Date and timers run on.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.clock.set(0)
   * System.print(Fake.clock.now) //> 0
   * ```
   */
  static get clock(): FakeClock {
    return oneEach(clockOf, (fakes) => makeFakeClock(fakes.clock));
  }

  /**
   * The test's clipboard.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.clipboard.write("copied")
   * System.print(Fake.clipboard.read()) //> copied
   * ```
   */
  static get clipboard(): FakeClipboard {
    return oneEach(clipboardOf, (fakes) => makeFakeClipboard(fakes.clipboard));
  }

  /**
   * The test's speakers: the tones the program played.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.audio.played) //> []
   * ```
   */
  static get audio(): FakeAudio {
    return oneEach(audioOf, (fakes) => makeFakeAudio(fakes.audio));
  }

  /**
   * The test's printer: what the program printed.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.printer.pages) //> 0
   * ```
   */
  static get printer(): FakePrinter {
    return oneEach(printerOf, (fakes) => makeFakePrinter(fakes.printer));
  }

  /**
   * The test's mailbox: letters to deliver to the program, and what it sent.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.mail.receive({"fromName": "Grace", "subject": "Lunch?"})
   * System.print(Fake.mail.list("Inbox").count) //> 1
   * ```
   */
  static get mail(): FakeMail {
    return oneEach(mailOf, (fakes) => makeFakeMail(fakes.mail));
  }

  /**
   * The test's packages and synced folders: what the program's Packages and Sync see.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.shelf.setPackageState("omnia", "current")
   * System.print(Fake.shelf.packages[0].state) //> current
   * ```
   */
  static get shelf(): FakeShelf {
    return oneEach(shelfOf, (fakes) => makeFakeShelf(fakes.shelf));
  }

  /**
   * What the test's desktop shares with its neighbors: what the program's Sharing reads and changes.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.sharing.computerName) //> Ada's Desk
   * System.print(Fake.sharing.sharedFolders) //> [/Shared]
   * ```
   */
  static get sharing(): FakeSharing {
    return oneEach(sharingOf, (fakes) => makeFakeSharing(fakes.sharing));
  }

  /**
   * The test's address book: what the program's Contacts reads and changes.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.contacts.cards.count) //> 0
   * ```
   */
  static get contacts(): FakeContacts {
    return oneEach(contactsOf, (fakes) => makeFakeContacts(fakes.contacts));
  }

  /**
   * The test's archives: what the program's Archive opens.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var path = Files.folder("home") + "/Downloads/notes.zip"
   * Fake.archives.add(path, {"notes/a.txt": "first note"})
   * System.print(Fake.files.exists(path)) //> true
   * ```
   */
  static get archives(): FakeArchives {
    return oneEach(archivesOf, (fakes) => makeFakeArchives(fakes.archives));
  }

  /**
   * The test's terminal: the arguments a terminal program starts with, the lines typed into it, and what it wrote.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.terminal.setArgs(["--loud"])
   * System.print(Fake.terminal.args) //> [--loud]
   * ```
   */
  static get terminal(): FakeTerminal {
    return terminalFor(currentTest());
  }

  /**
   * The test's random numbers: the seed `Random.new()` follows.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.random.seed(7)
   * System.print(Fake.random.current) //> 7
   * ```
   */
  static get random(): FakeRandom {
    return oneEach(randomOf, (fakes) => makeFakeRandom(fakes.random));
  }
}

/**
 * The files of a test: put files there before the program runs, read what it wrote after.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * import "system/files" for Files
 * var home = Files.folder("home")
 * Fake.files.write("%(home)/list.txt", "eggs")
 * System.print(Fake.files.list(home)) //> [/Home/list.txt]
 * ```
 *
 * @wren-handle
 */
export class FakeFiles {
  static {
    makeFakeFiles = (files) => new FakeFiles(files);
  }

  private readonly files: FakeSet["files"];

  private constructor(files: FakeSet["files"]) {
    this.files = files;
  }

  /**
   * Puts a file with this text at path.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * Fake.files.write("%(home)/a.txt", "milk")
   * System.print(Fake.files.read("%(home)/a.txt")) //> milk
   * ```
   */
  write(path: string, text: string): void {
    this.files.write(path, text);
  }

  /**
   * The text of the file at path; aborts with NOT_FOUND when there is none.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * Fake.files.write("%(home)/a.txt", "milk")
   * System.print(Fake.files.read("%(home)/a.txt")) //> milk
   * ```
   */
  read(path: string): string {
    const text = this.files.read(path);
    if (text === null) throw new YoreError(`There is no file at ${path}.`, "NOT_FOUND");
    return text;
  }

  /**
   * Whether there is a file or folder at path.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * System.print(Fake.files.exists("%(home)/missing.txt")) //> false
   * ```
   */
  exists(path: string): boolean {
    return this.files.exists(path);
  }

  /**
   * The paths directly inside folder, sorted.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * Fake.files.write("%(home)/b.txt", "b")
   * Fake.files.write("%(home)/a.txt", "a")
   * System.print(Fake.files.list(home)) //> [/Home/a.txt, /Home/b.txt]
   * ```
   */
  list(folder: string): string[] {
    return [...this.files.list(folder)];
  }

  /**
   * Takes the file at path away, as another program deleting it would (no watch hears it).
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * Fake.files.write("%(home)/a.txt", "milk")
   * Fake.files.remove("%(home)/a.txt")
   * System.print(Fake.files.exists("%(home)/a.txt")) //> false
   * ```
   */
  remove(path: string): void {
    this.files.remove(path);
  }

  /**
   * Runs `fn` while the program's next file call of this kind is in flight: what another program does meanwhile.
   *
   * The kinds are "read" (readText), "write" (write, writeText, writeById),
   * "remove" (remove, removeById), "uniqueName" and "list". The block runs
   * before that call answers, so it tests what the program does when
   * something changes during a file wait. Each `onNext` is used once.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * if (false) {
   *   Fake.files.write("%(home)/a.txt", "milk")
   *   Fake.files.onNext("read") { Fake.files.write("%(home)/a.txt", "eggs") }
   *   System.print(Files.readText("%(home)/a.txt")) // eggs: the block ran first
   * }
   * ```
   * @wren-callback fn once
   */
  onNext(operation: FakeFileOperation, fn: () => void): void {
    this.files.onNext(operation, fn);
  }

  /**
   * Makes the program's next file call of this kind fail with `message`, as a full disk or a vanished file would.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * if (false) {
   *   Fake.files.write("%(home)/a.txt", "milk")
   *   Fake.files.failNext("read", "disk on fire")
   *   System.print(Fiber.new { Files.readText("%(home)/a.txt") }.try()) // disk on fire
   * }
   * ```
   */
  failNext(operation: FakeFileOperation, message: string): void {
    this.files.failNext(operation, message);
  }
}

/** A kind of file call (`Fake.files.onNext`): "read", "write", "remove", "uniqueName" or "list". */
export type FakeFileOperation = "read" | "write" | "remove" | "uniqueName" | "list";

/**
 * The web of a test: what each URL answers, and which URLs the program asked for.
 *
 * In a test an unstubbed URL fails the test.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * Fake.http.respond("https://example.com/missing", 404, "Not found")
 * System.print(Fake.http.requests.count) //> 0
 * ```
 *
 * @wren-handle
 */
export class FakeHttp {
  static {
    makeFakeHttp = (http) => new FakeHttp(http);
  }

  private readonly http: FakeSet["http"];

  private constructor(http: FakeSet["http"]) {
    this.http = http;
  }

  /**
   * Makes url answer with body: `respond(url, body)` for a 200, `respond(url, status, body)` for another status.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.http.respond("https://example.com/", "hello")
   * Fake.http.respond("https://example.com/gone", 404, "Not found")
   * System.print(Fake.http.requests) //> []
   * ```
   */
  respond(url: string, bodyOrStatus: string | number, body?: string): void {
    if (typeof bodyOrStatus === "string") {
      if (body !== undefined)
        throw new YoreError(
          "Fake.http.respond takes (url, body) or (url, status, body): the status comes before the body.",
          "EINVAL",
        );
      this.http.respond(url, bodyOrStatus);
      return;
    }
    if (body === undefined)
      throw new YoreError(
        "Fake.http.respond(url, status, body) needs the body after the status.",
        "EINVAL",
      );
    this.http.respond(url, body, bodyOrStatus);
  }

  /**
   * Every URL the program asked for, in order.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.http.requests) //> []
   * ```
   */
  get requests(): string[] {
    return [...this.http.requests()];
  }
}

/**
 * The dialogs of a test: queue the answers they give, and read the messages they showed.
 *
 * Answers are taken in order by the dialogs that return a choice (confirm,
 * prompt, show, the colour, font and file pickers): the next one takes the
 * head of the queue when its message contains the answer's `match` ("" matches
 * any), and a head that does not match the dialog shown fails the test. An
 * alert returns nothing, so it only shows its message and never takes an
 * answer. A dialog with no answer queued fails the test.
 *
 * The colour, font and file pickers show no message, so only an answer
 * queued with match "" reaches them: queue `answer("", …)` for each one.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * Fake.dialogs.answer("Delete", false)
 * Fake.dialogs.answer("Your name?", "Ada")
 * System.print(Fake.dialogs.shown.count) //> 0
 * ```
 *
 * @wren-handle
 */
export class FakeDialogs {
  static {
    makeFakeDialogs = (dialogs) => new FakeDialogs(dialogs);
  }

  private readonly dialogs: FakeSet["dialogs"];

  private constructor(dialogs: FakeSet["dialogs"]) {
    this.dialogs = dialogs;
  }

  /**
   * Queues choice as the answer to the next dialog whose message contains match.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.dialogs.answer("Save changes?", true)
   * Fake.dialogs.answer("", "Ada")
   * ```
   */
  answer(match: string, choice: string | boolean | null): void {
    this.dialogs.answer(match, choice);
  }

  /**
   * Every message a dialog showed, in order ("? message" for a prompt).
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.dialogs.shown) //> []
   * ```
   */
  get shown(): string[] {
    return [...this.dialogs.shown()];
  }
}

/**
 * The clock of a test: the program's Date reads it and its timers run on it.
 *
 * It does not move by itself; `advance` moves it and fires the timers due.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * Fake.clock.set(1000)
 * Fake.clock.advance(500)
 * System.print(Fake.clock.now) //> 1500
 * ```
 *
 * @wren-handle
 */
export class FakeClock {
  static {
    makeFakeClock = (clock) => new FakeClock(clock);
  }

  private readonly clock: FakeSet["clock"];

  private constructor(clock: FakeSet["clock"]) {
    this.clock = clock;
  }

  /**
   * Sets the clock to an instant, in milliseconds since 1970 (a Date's `epoch`, as `Date.now().epoch`).
   *
   * The program's timers count their intervals from the new instant, so
   * setting the date a year on does not fire a repeating timer for every
   * interval of that year.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.clock.set(60000)
   * System.print(Fake.clock.now) //> 60000
   * ```
   */
  set(epochMs: number): void {
    this.clock.set(epochMs);
  }

  /**
   * Moves the clock on by ms milliseconds; the timers due by then fire, in order.
   *
   * A timer's block that fails fails the test with its error, as
   * `form.advance` does.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.clock.set(0)
   * Fake.clock.advance(250)
   * System.print(Fake.clock.now) //> 250
   * ```
   */
  advance(ms: number): Promise<void> {
    return this.clock.advance(ms);
  }

  /**
   * The instant the clock reads, in milliseconds since 1970.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.clock.set(42)
   * System.print(Fake.clock.now) //> 42
   * ```
   */
  get now(): number {
    return this.clock.now();
  }
}

/**
 * The clipboard of a test.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * Fake.clipboard.write("copied")
 * System.print(Fake.clipboard.read()) //> copied
 * ```
 *
 * @wren-handle
 */
export class FakeClipboard {
  static {
    makeFakeClipboard = (clipboard) => new FakeClipboard(clipboard);
  }

  private readonly clipboard: FakeSet["clipboard"];

  private constructor(clipboard: FakeSet["clipboard"]) {
    this.clipboard = clipboard;
  }

  /**
   * The text on the clipboard.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.clipboard.read().count) //> 0
   * ```
   */
  read(): string {
    return this.clipboard.text;
  }

  /**
   * Puts text on the clipboard.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.clipboard.write("milk")
   * System.print(Fake.clipboard.read()) //> milk
   * ```
   */
  write(text: string): void {
    this.clipboard.text = text;
  }
}

/**
 * The speakers of a test: the tones the program played.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * System.print(Fake.audio.played.count) //> 0
 * ```
 *
 * @wren-handle
 */
export class FakeAudio {
  static {
    makeFakeAudio = (audio) => new FakeAudio(audio);
  }

  private readonly audio: FakeSet["audio"];

  private constructor(audio: FakeSet["audio"]) {
    this.audio = audio;
  }

  /**
   * Every tone the program played, in order, as the options Audio.tone was given.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.audio.played) //> []
   * ```
   *
   * @wren-type List(of Map)
   */
  get played(): Record<string, JsonValue>[] {
    // A copy, as plain data: tone options are numbers, strings and a filter's.
    return JSON.parse(JSON.stringify(this.audio.played())) as Record<string, JsonValue>[];
  }
}

/**
 * The printer of a test: what the program printed.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * System.print(Fake.printer.pages) //> 0
 * ```
 *
 * @wren-handle
 */
export class FakePrinter {
  static {
    makeFakePrinter = (printer) => new FakePrinter(printer);
  }

  private readonly printer: FakeSet["printer"];

  private constructor(printer: FakeSet["printer"]) {
    this.printer = printer;
  }

  /**
   * How many pages the program printed, every document's together.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.printer.pages) //> 0
   * ```
   *
   * @wren-int
   */
  get pages(): number {
    return this.printer.pages().reduce((n, doc) => n + doc.pages.length, 0);
  }

  /**
   * Every line the program printed, in order, one per line.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.printer.text.count) //> 0
   * ```
   */
  get text(): string {
    return this.printer
      .pages()
      .flatMap((doc) => doc.pages.flatMap((page) => page.map((line) => line.text)))
      .join("\n");
  }
}

/** A letter that arrives in a test's mailbox (`Fake.mail.receive`); a field left out is empty. */
export interface IncomingLetter {
  /** The sender's public key. */
  readonly from?: string;
  /** The sender's name. */
  readonly fromName?: string;
  /** The subject line. */
  readonly subject?: string;
  /** The body text. */
  readonly body?: string;
  /** What it is, for the program that will read it (Calendar's "calendar-invite"). */
  readonly kind?: string;
}

/**
 * The mailbox of a test: deliver letters to the program, and read every folder.
 *
 * It starts empty each test. A letter the program sends to its own
 * address arrives in its Inbox, as on a desktop.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * var letter = Fake.mail.receive({"subject": "Hello"})
 * System.print(letter.envelope.subject) //> Hello
 * System.print(Fake.mail.sent.count) //> 0
 * ```
 *
 * @wren-handle
 */
export class FakeMail {
  static {
    makeFakeMail = (mail) => new FakeMail(mail);
  }

  private readonly mail: FakeSet["mail"];

  private constructor(mail: FakeSet["mail"]) {
    this.mail = mail;
  }

  /**
   * Delivers a letter to the Inbox, tells every Mail.watch, waits until the program has handled it, and answers it.
   *
   * A watch block that fails fails the test with its error, as
   * `form.advance` does.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * var letter = Fake.mail.receive({"fromName": "Grace", "subject": "Lunch?", "body": "Noon?"})
   * System.print(letter.envelope.fromName) //> Grace
   * ```
   *
   * @example
   * ```ts
   * import { Fake } from "../../sdk/system/testing.ts";
   * const letter = await Fake.mail.receive({ fromName: "Grace", subject: "Lunch?" });
   * console.log(letter.envelope.subject); // Lunch?
   * ```
   */
  receive(letter: IncomingLetter): Promise<MailItem> {
    return this.mail.receive(letter);
  }

  /**
   * The letters in the folder, newest first.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.mail.receive({"subject": "One"})
   * Fake.mail.receive({"subject": "Two"})
   * System.print(Fake.mail.list("Inbox").map {|m| m.envelope.subject }.toList) //> [Two, One]
   * ```
   */
  list(folder: MailFolder): MailItem[] {
    return [...this.mail.list(folder)];
  }

  /**
   * The letters the program sent, newest first (its Sent folder).
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.mail.sent) //> []
   * ```
   */
  get sent(): MailItem[] {
    return [...this.mail.list("Sent")];
  }
}

/**
 * The packages and synced folders of a test: arrange what the program's Packages and Sync see, and read what it changed.
 *
 * Each test starts with one package, "omnia" (Omnia Reference, not
 * installed), and one synced folder, "share-1" (Recipes, at
 * Recipes in the sync folder). The program's installs, removals and pauses change
 * them at once; nothing is downloaded.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * import "system/files" for Files
 * var home = Files.folder("home")
 * Fake.shelf.createShare("Photos", "%(home)/Photos")
 * System.print(Fake.shelf.shares.map {|s| s.name }.toList) //> [Recipes, Photos]
 * ```
 *
 * @wren-handle
 */
export class FakeShelf {
  static {
    makeFakeShelf = (shelf) => new FakeShelf(shelf);
  }

  private readonly shelf: FakeSet["shelf"];

  private constructor(shelf: FakeSet["shelf"]) {
    this.shelf = shelf;
  }

  /**
   * Every package the catalog offers, with whether it is installed.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.shelf.packages[0].state) //> missing
   * ```
   */
  get packages(): PackageInfo[] {
    return this.shelf.packages().map((p) => ({ ...p }));
  }

  /**
   * Every synced folder.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.shelf.shares[0].localRoot) //> /Home/Sync/Recipes
   * ```
   */
  get shares(): SyncShare[] {
    return this.shelf.shares().map((x) => ({ ...x }));
  }

  /**
   * Adds a package to the catalog, not installed, at version "1"; aborts when the id is offered already.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.shelf.addPackage("atlas", "Atlas Maps")
   * System.print(Fake.shelf.packages.count) //> 2
   * ```
   */
  addPackage(id: string, title: string): void {
    this.shelf.addPackage(id, title);
  }

  /**
   * Sets whether the package is installed: "current" (its version), "stale" (an older one; an update is available) or "missing".
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.shelf.setPackageState("omnia", "stale")
   * System.print(Fake.shelf.packages[0].state) //> stale
   * ```
   */
  setPackageState(id: string, state: "missing" | "current" | "stale"): void {
    this.shelf.setPackageState(id, state);
  }

  /**
   * Adds a folder this desktop syncs, not paused, and answers it.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * System.print(Fake.shelf.createShare("Photos", "%(home)/Photos").id) //> share-2
   * ```
   */
  createShare(name: string, folder: string): SyncShare {
    return this.shelf.createShare(name, folder);
  }

  /**
   * Pauses or resumes syncing the folder `id`.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.shelf.setSharePaused("share-1", true)
   * System.print(Fake.shelf.shares[0].paused) //> true
   * ```
   */
  setSharePaused(id: string, paused: boolean): void {
    this.shelf.setSharePaused(id, paused);
  }
}

/**
 * What a test's desktop shares with its neighbors: arrange it, and read what the program changed.
 *
 * Each test starts as "Ada's Desk", with file sharing on and /Shared
 * shared. Changing file sharing or the folders tells the program's
 * `Sharing.onFileSharingChange` / `onSharedFoldersChange` blocks and waits
 * until they have run. The desktop's real sharing is never touched.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * import "system/files" for Files
 * var home = Files.folder("home")
 * Fake.sharing.shareFolder("%(home)/Photos")
 * System.print(Fake.sharing.sharedFolders) //> [/Shared, /Home/Photos]
 * ```
 *
 * @wren-handle
 */
export class FakeSharing {
  static {
    makeFakeSharing = (sharing) => new FakeSharing(sharing);
  }

  private readonly sharing: FakeSet["sharing"];

  private constructor(sharing: FakeSet["sharing"]) {
    this.sharing = sharing;
  }

  /**
   * The name neighbors see this desktop by.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.sharing.computerName) //> Ada's Desk
   * ```
   */
  get computerName(): string {
    return this.sharing.computerName();
  }

  /**
   * Renames the desktop (trimmed); aborts when the name is empty.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.sharing.setComputerName("Porch")
   * System.print(Fake.sharing.computerName) //> Porch
   * ```
   */
  setComputerName(name: string): void {
    this.sharing.setComputerName(name);
  }

  /**
   * Whether neighbors see the shared folders.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.sharing.fileSharing) //> true
   * ```
   */
  get fileSharing(): boolean {
    return this.sharing.fileSharing();
  }

  /**
   * Turns file sharing on or off, and waits until the program has heard it.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.sharing.setFileSharing(false)
   * System.print(Fake.sharing.fileSharing) //> false
   * ```
   */
  setFileSharing(on: boolean): Promise<void> {
    return this.sharing.setFileSharing(on);
  }

  /**
   * The folders the desktop shares, in the order they were shared.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.sharing.sharedFolders) //> [/Shared]
   * ```
   */
  get sharedFolders(): string[] {
    return [...this.sharing.sharedFolders()];
  }

  /**
   * Shares the folder at path (sharing it again changes nothing), and waits until the program has heard it; aborts for a folder that cannot be shared (the Trash, the Desktop, the programs' data folders).
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * var home = Files.folder("home")
   * Fake.sharing.shareFolder("%(home)/Photos")
   * System.print(Fake.sharing.sharedFolders.count) //> 2
   * ```
   */
  shareFolder(path: string): Promise<void> {
    return this.sharing.shareFolder(path);
  }

  /**
   * Stops sharing the folder at path, and waits until the program has heard it.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.sharing.unshareFolder("/Shared")
   * System.print(Fake.sharing.sharedFolders) //> []
   * ```
   */
  unshareFolder(path: string): Promise<void> {
    return this.sharing.unshareFolder(path);
  }
}

/**
 * A test's address book: arrange its cards, play the people they are linked to, and read what the program changed.
 *
 * Each test starts with no cards. `add` files a card before the program
 * runs; `publish` plays the person a card is linked to changing their My
 * Card: the card follows (its title too, while it is still their name), the
 * program's `Contacts.onCardsChange` blocks hear it, and `publish` waits
 * until they have run. The desktop's real address book is never touched.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * var key = "c" * 64
 * Fake.contacts.add({"title": "grace", "pubkey": key})
 * Fake.contacts.publish(key, {"name": "Grace Hopper", "phone": "555-0144", "email": "", "address": "", "website": "", "note": ""}, "grace")
 * System.print(Fake.contacts.cards[0].title) //> Grace Hopper
 * ```
 *
 * @wren-handle
 */
export class FakeContacts {
  static {
    makeFakeContacts = (contacts) => new FakeContacts(contacts);
  }

  private readonly contacts: FakeSet["contacts"];

  private constructor(contacts: FakeSet["contacts"]) {
    this.contacts = contacts;
  }

  /**
   * Every card in the address book, in the order they were filed.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.contacts.add({"title": "Ada"})
   * System.print(Fake.contacts.cards[0].title) //> Ada
   * ```
   */
  get cards(): AddressBookCard[] {
    return [...this.contacts.cards()];
  }

  /**
   * Files a card (or changes the one `update.id` names) and answers it; aborts when the key is not a YoreNet key.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * var card = Fake.contacts.add({"title": "Ada", "body": "Engines"})
   * System.print(card.body) //> Engines
   * ```
   */
  add(update: ContactUpdate): AddressBookCard {
    return this.contacts.add(update);
  }

  /**
   * The person behind `pubkey` publishes `card` (their My Card; all empty for none) under `screenName`, and waits until the program has heard it; false when no card is linked to them or nothing changed.
   *
   * The card's name is their card's name, else their screen name; its
   * title follows while it is still their name.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * var key = "d" * 64
   * var none = {"name": "", "phone": "", "email": "", "address": "", "website": "", "note": ""}
   * Fake.contacts.add({"title": "", "pubkey": key})
   * System.print(Fake.contacts.publish(key, none, "hedy")) //> true
   * System.print(Fake.contacts.cards[0].title) //> hedy
   * ```
   */
  publish(pubkey: string, card: ContactCard, screenName: string): Promise<boolean> {
    return this.contacts.publish(pubkey, card, screenName);
  }
}

/**
 * The archives of a test: put one at a path, and the program's Archive opens it.
 *
 * An archive is a file of the test too, so the program's Files and dialogs
 * see it and it can be moved or renamed. Any other file opens, and then fails
 * with `UNSUPPORTED` when its files are asked for, as one that is no archive
 * does. What the program extracts is in `Fake.files`. A picture, sound or
 * video in an archive has the URL "fake-archive:", the path given to `add`, "/"
 * and its path inside, which shows nothing. Each test starts with no archives.
 *
 * `Fake.files.onNext` and `failNext` work here: "read" is the archive being
 * opened, "write" each file extracted, and "uniqueName" the name
 * `extractBeside` picks.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * import "system/files" for Files
 * import "lib/archive" for Archive
 * var path = Files.folder("home") + "/Downloads/trip.zip"
 * Fake.archives.add(path, {"map.txt": "north", "list.txt": "tent"})
 * var zip = Archive.openFile(path)
 * var done = zip.extractBeside(path)
 * System.print(done.folder) //> /Home/Downloads/trip
 * System.print(Fake.files.read(done.folder + "/map.txt")) //> north
 * zip.close()
 * ```
 *
 * @wren-handle
 */
export class FakeArchives {
  static {
    makeFakeArchives = (archives) => new FakeArchives(archives);
  }

  private readonly archives: FakeSet["archives"];

  private constructor(archives: FakeSet["archives"]) {
    this.archives = archives;
  }

  /**
   * Puts an archive at `path` holding `files`: each one's path inside the archive, and its text.
   *
   * The program lists them in the order of their paths. An archive already
   * at `path` is replaced.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * import "lib/archive" for Archive
   * var path = Files.folder("home") + "/Downloads/trip.zip"
   * Fake.archives.add(path, {"plans/map.txt": "north", "list.txt": "tent"})
   * var zip = Archive.openFile(path)
   * for (e in zip.entries()) System.print("%(e.path) %(e.size)")
   * //> list.txt 4
   * //> plans/map.txt 5
   * zip.close()
   * ```
   */
  add(path: string, files: Readonly<Record<string, string>>): void {
    this.archives.add(path, files);
  }

  /**
   * Encrypts every file in the archive at `path`; aborts with NOT_FOUND when there is none.
   *
   * Its files can be listed but not read or extracted until the program
   * gives `unlock` this password.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * import "lib/archive" for Archive
   * var path = Files.folder("home") + "/Downloads/diary.zip"
   * Fake.archives.add(path, {"monday.txt": "rain"})
   * Fake.archives.lock(path, "secret")
   * var zip = Archive.openFile(path)
   * System.print(Fiber.new { zip.read("monday.txt") }.try())
   * //> ENCRYPTED: The archive needs its password.
   * zip.unlock("secret")
   * System.print(zip.read("monday.txt")) //> rain
   * zip.close()
   * ```
   */
  lock(path: string, password: string): void {
    this.archives.lock(path, password);
  }

  /**
   * Gives the file at `inside`, in the archive at `path`, an icon of its own.
   *
   * It is what the program's `icon` answers for that file; for one given no
   * icon it is null. Aborts with NOT_FOUND when there is no such archive or file.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * import "system/files" for Files
   * import "lib/archive" for Archive
   * var path = Files.folder("home") + "/Downloads/games.zip"
   * Fake.archives.add(path, {"chess.exe": "", "readme.txt": "Play"})
   * Fake.archives.icon(path, "chess.exe", "data:image/png;base64,AAAA")
   * var zip = Archive.openFile(path)
   * System.print(zip.icon("chess.exe")) //> data:image/png;base64,AAAA
   * System.print(zip.icon("readme.txt")) //> null
   * zip.close()
   * ```
   */
  icon(path: string, inside: string, url: string): void {
    this.archives.icon(path, inside, url);
  }
}

/**
 * The terminal of a test: the arguments a terminal program starts with, the lines typed into it, and everything it wrote.
 *
 * `TestRun.terminal()` starts the program and answers this terminal once
 * the program waits for input (`Terminal.readLine`) or has ended. `type`
 * answers its waiting `readLine` with a line and waits again; `close` ends
 * the input, so `readLine` answers null. `output` is all the program wrote,
 * `Terminal.write` and `System.print` alike, in order. A program that fails
 * ends with `exitCode` 1 and its message in `error`: the test does not fail
 * by itself, so check `exitCode`. A timer, a letter or a network message
 * that comes due while `readLine` waits runs inside the wait, and the call
 * that delivered it returns once it has. What Main.run() set off before it
 * began waiting runs once Main.run() ends, so a call that would wait for it
 * fails, saying the program is waiting for input. It starts fresh each
 * test.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * System.print(Fake.terminal.output == "") //> true
 * System.print(Fake.terminal.ended) //> false
 * ```
 *
 * @wren-handle
 */
export class FakeTerminal {
  static {
    makeFakeTerminal = (terminal) => new FakeTerminal(terminal);
  }

  private readonly terminal: FakeSet["terminal"];

  private constructor(terminal: FakeSet["terminal"]) {
    this.terminal = terminal;
  }

  /**
   * The command-line arguments the program reads with `Terminal.args()`.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.terminal.args) //> []
   * ```
   */
  get args(): string[] {
    return [...this.terminal.args()];
  }

  /**
   * Sets the arguments the program starts with; aborts once it has started and until it has ended.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.terminal.setArgs(["report.txt", "--count"])
   * System.print(Fake.terminal.args.count) //> 2
   * ```
   */
  setArgs(args: string[]): void {
    this.terminal.setArgs(args);
  }

  /**
   * Everything the program wrote, with `Terminal.write` and `System.print`, in order.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var terminal = TestRun.terminal()
   *   System.print(terminal.output.startsWith("Your name? "))
   * }
   * ```
   */
  get output(): string {
    return this.terminal.output();
  }

  /**
   * Types a line into the program's waiting `Terminal.readLine`, and waits until it asks for input again or has ended.
   *
   * Aborts when the program has not started, has ended, or the line has a
   * line break in it.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var terminal = TestRun.terminal()
   *   terminal.type("Ada")
   *   System.print(terminal.output.endsWith("Hello, Ada!\n"))
   * }
   * ```
   */
  type(line: string): Promise<void> {
    return this.terminal.type(line);
  }

  /**
   * Ends the input: the waiting `Terminal.readLine` answers null, as every later one does; then waits until the program reads again (null) or ends.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) {
   *   var terminal = TestRun.terminal()
   *   terminal.close()
   *   System.print(terminal.ended)
   * }
   * ```
   */
  close(): Promise<void> {
    return this.terminal.close();
  }

  /**
   * Whether the program is waiting in `Terminal.readLine` for a line.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.terminal.waiting) //> false
   * ```
   */
  get waiting(): boolean {
    return this.terminal.waiting();
  }

  /**
   * Whether the program's Main.run() has returned or failed.
   *
   * @example
   * ```wren
   * import "system/testing" for TestRun
   * if (false) System.print(TestRun.terminal().ended)
   * ```
   */
  get ended(): boolean {
    return this.terminal.ended();
  }

  /**
   * How the program ended: 0 when Main.run() returned, 1 when it failed; null while it runs.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.terminal.exitCode) //> null
   * ```
   *
   * @wren-int
   */
  get exitCode(): number | null {
    return this.terminal.exitCode();
  }

  /**
   * The program's error when it failed (exit code 1), else null.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.terminal.error) //> null
   * ```
   */
  get error(): string | null {
    return this.terminal.error();
  }
}

/**
 * The random numbers of a test: every `Random.new()` with no seed follows the test's seed.
 *
 * A test starts at seed 1, so a program that draws random numbers draws
 * the same ones every run, with nothing to arrange. Each `Random.new()`
 * gets a stream of its own: the first one the stream of `Random.new(seed)`,
 * the next another, and so on. A `Random.new(n)` the code seeds itself is
 * unaffected.
 *
 * The program under test is seeded when it starts, so call `seed(n)` before
 * `TestRun.start()` or `TestRun.open(…)`; a program already running keeps
 * the seed it started with. The test file's own `Random.new()`s are seeded
 * at the start of each test with the seed it starts at (1), whatever
 * `seed(n)` says.
 *
 * @example
 * ```wren
 * import "system/testing" for Fake
 * System.print(Fake.random.current) //> 1
 * ```
 *
 * @wren-handle
 */
export class FakeRandom {
  static {
    makeFakeRandom = (random) => new FakeRandom(random);
  }

  private readonly random: FakeSet["random"];

  private constructor(random: FakeSet["random"]) {
    this.random = random;
  }

  /**
   * Sets the seed the program's `Random.new()`s follow: a whole number from 0 to 4294967295.
   *
   * Seeds the program that `TestRun.start()` or `TestRun.open(…)` starts
   * next, so call it first.
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * Fake.random.seed(42)
   * System.print(Fake.random.current) //> 42
   * ```
   *
   * @wren-int seed
   */
  seed(seed: number): void {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      throw new YoreError(
        `Fake.random.seed takes a whole number from 0 to 4294967295, not ${String(seed)}.`,
        "EINVAL",
      );
    this.random.set(seed);
  }

  /**
   * The seed the program's `Random.new()`s follow (1 until `seed` changes it).
   *
   * @example
   * ```wren
   * import "system/testing" for Fake
   * System.print(Fake.random.current) //> 1
   * ```
   *
   * @wren-int
   */
  get current(): number {
    return this.random.seed();
  }
}
