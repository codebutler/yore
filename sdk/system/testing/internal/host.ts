// The contract between `system/testing` (TestRun, TestForm, Fake.*) and the
// test runner that drives a program's forms. The runner lives in sdk/wren
// (sdk/wren/runtime/testing/runner.ts), which sdk/system may not import, so
// the Wren-facing classes only ever call `currentTest()`, and the runner
// reaches them through `runInTest`: its own bindings of TestRun and Fake,
// bound into the test VM alone (context-bindings.ts), run each member inside
// the test's context. Nothing is installed page-wide, so every other VM on
// the page — a script, a droplet, a running app — gets NO_TEST, also while a
// run is active. `setTestingHost` is for TypeScript tests (and the Help
// examples' harness) that call the classes with no VM in between.

import { YoreError } from "../../../std/errors.ts";
import type { Widget } from "../../../gui/toolkit.ts";
import type { Command } from "../../../gui/commands.ts";
import type { DriverModifiers, IncomingLetter } from "../../testing.ts";
import type { MailFolder, MailItem } from "../../mail.ts";
import type { PackageInfo } from "../../packages.ts";
import type { SyncShare } from "../../sync.ts";
import type { AddressBookCard, ContactUpdate } from "../../contacts.ts";
import type { ContactCard } from "../../identity.ts";
import type { PainterCommand } from "../../../platform/drawing/recording-surface.ts";
import type { JsonValue } from "../../../std/json-value.ts";

/** One frame of a Canvas, as a test reads it (`FormDriver.paint`). */
export interface FrameData {
  /** What the canvas's Paint handler drew, one value per Painter call. */
  readonly commands: readonly PainterCommand[];
  /** The painter's size, in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** The frame's pixel at (x, y), drawn in the light theme: [r, g, b, a],
   *  0–255. Throws outside the frame. */
  pixel(x: number, y: number): Promise<[number, number, number, number]>;
}

/** One thing the user does in a dialog form while its `showDialog()`
 *  waits (`TestForm.nextDialog`): type into a control, click one, or press
 *  a key on the dialog. */
export type DialogStep =
  | { readonly kind: "type"; readonly name: string; readonly text: string }
  | { readonly kind: "click"; readonly name: string }
  | { readonly kind: "press"; readonly key: string };

/** One form of the program under test, as the test drives it. */
export interface FormDriver {
  /** The form's name (Form1). */
  readonly name: string;
  /** The named control's live widget; throws `Form1 has no control "x"`. */
  lookup(name: string): Widget;
  /** The window's command `name` (its Enabled, Checked, label and icon as
   *  the form left them); throws when the window has none. */
  command(name: string): Command;
  /** Run the command `name` as the palette does, then its handler and blocks. */
  run(name: string): Promise<void>;
  /** Whether the form is on screen. */
  isShown(): boolean;
  click(name: string): Promise<void>;
  doubleClick(name: string): Promise<void>;
  type(name: string, text: string): Promise<void>;
  press(key: string, modifiers?: DriverModifiers): Promise<void>;
  select(name: string, value: string): Promise<void>;
  drag(from: string, to: string): Promise<void>;
  pointer(
    name: string,
    phase: "down" | "move" | "up",
    x: number,
    y: number,
    button?: "left" | "right" | "middle",
  ): Promise<void>;
  /** One frame of the named Canvas: its form's Paint handler run with a
   *  painter that records, at the canvas's own size. */
  paint(name: string): Promise<FrameData>;
  /** The current document content, when the project is a document app. */
  documentValue(): JsonValue | null;
  /** Run a document export on the current content. */
  exportAs(format: string): Promise<string>;
  /** Commit one Sheet cell as a user edit. */
  cellCommit(name: string, col: number, row: number, text: string): Promise<void>;
  /** Run one animated canvas Update and Paint frame, advancing its clock by elapsed seconds. */
  frame(name: string, elapsed: number): Promise<void>;
  /** The whole form as one frame, at the form's size: its window colour,
   *  then each shown control's picture (a Canvas's Paint, a Shape's
   *  figure) at its place, in the designed order. */
  snapshot(): Promise<FrameData>;
  /** Move the program's clock on: its timers due by then fire, in order. */
  advance(ms: number): Promise<void>;
  close(): Promise<void>;
  /** Another form of the same running program. */
  open(form: string): Promise<FormDriver>;
  /** The form of that name the program shows now (the last it opened). */
  showing(form: string): FormDriver;
  /** Hand the running program a URL, as a link opened elsewhere does: its
   *  `Program.onUrl` runs, then what that queued. */
  openUrl(url: string): Promise<void>;
  /** Queue a step for the dialog form `form` the program shows next: it
   *  runs, in order with the other queued steps, while that dialog's
   *  `showDialog()` waits. */
  dialogStep(form: string, step: DialogStep): void;
}

/** The fake desktop services a test reads and arranges: the views the
 *  `Fake.*` classes call. The runner's fakes (sdk/wren/runtime/testing/
 *  fakes.ts `createFakes`) satisfy this structurally. */
export interface FakeSet {
  readonly files: {
    read(path: string): string | null;
    write(path: string, text: string): void;
    remove(path: string): void;
    exists(path: string): boolean;
    list(folder: string): readonly string[];
    onNext(operation: "read" | "write" | "remove" | "uniqueName" | "list", run: () => void): void;
    failNext(operation: "read" | "write" | "remove" | "uniqueName" | "list", message: string): void;
  };
  readonly dialogs: {
    answer(match: string, choice: string | boolean | null): void;
    shown(): readonly string[];
  };
  readonly http: {
    respond(url: string, body: string, status?: number): void;
    requests(): readonly string[];
  };
  readonly clock: {
    now(): number;
    set(epochMs: number): void;
    advance(ms: number): Promise<void>;
  };
  readonly clipboard: { text: string };
  /** The seed unseeded `Random.new()`s follow (wrenSetRandomSeed). */
  readonly random: { seed(): number; set(seed: number): void };
  readonly audio: { played(): readonly Record<string, unknown>[] };
  readonly printer: {
    pages(): readonly { readonly pages: readonly (readonly { readonly text: string }[])[] }[];
  };
  /** The mailbox. `receive` tells every Mail.watch and waits until the
   *  program has handled it. */
  readonly mail: {
    receive(letter: IncomingLetter): Promise<MailItem>;
    list(folder: MailFolder): readonly MailItem[];
  };
  /** The package catalog and the synced folders (Packages, Sync). */
  readonly shelf: {
    packages(): readonly PackageInfo[];
    shares(): readonly SyncShare[];
    addPackage(id: string, title: string): void;
    setPackageState(id: string, state: "missing" | "current" | "stale"): void;
    createShare(name: string, folder: string): SyncShare;
    setSharePaused(id: string, paused: boolean): void;
  };
  /** What the desktop shares. The changes tell the program's on…Change
   *  blocks and wait until it has handled them. */
  readonly sharing: {
    computerName(): string;
    setComputerName(name: string): void;
    fileSharing(): boolean;
    setFileSharing(on: boolean): Promise<void>;
    sharedFolders(): readonly string[];
    shareFolder(path: string): Promise<void>;
    unshareFolder(path: string): Promise<void>;
  };
  /** The address book. `publish` plays a linked person publishing their
   *  My Card: it tells the program's onCardsChange blocks and waits until
   *  it has handled them. */
  readonly contacts: {
    cards(): readonly AddressBookCard[];
    add(update: ContactUpdate): AddressBookCard;
    publish(pubkey: string, card: ContactCard, screenName: string): Promise<boolean>;
  };
  /** The archives the program's Archive opens. */
  readonly archives: {
    add(path: string, files: Readonly<Record<string, string>>): void;
    lock(path: string, password: string): void;
    icon(path: string, inside: string, url: string): void;
  };
  /** The terminal a terminal program reads and writes. `type` and `close`
   *  resolve once the program next waits for input or has ended. */
  readonly terminal: {
    args(): readonly string[];
    setArgs(args: readonly string[]): void;
    output(): string;
    type(line: string): Promise<void>;
    close(): Promise<void>;
    waiting(): boolean;
    ended(): boolean;
    exitCode(): number | null;
    error(): string | null;
  };
}

/** The test running now, as the runner sees it. */
export interface TestingContext {
  /** Boot the project (once per test) and drive its startup form. */
  start(): Promise<FormDriver>;
  /** Boot the project with `form` as its startup form and drive it. */
  open(form: string): Promise<FormDriver>;
  /** Boot a terminal project (once per test, until it has ended) with its
   *  Main.run() attached to `fakes.terminal`; resolves once it waits for
   *  input or has ended. */
  terminal(): Promise<void>;
  /** Boot the project if it is not running, tell it `verb` as another
   *  program's Apps.tell would, and answer what its Verbs class answered
   *  once the blocks it set off have run. */
  tell(verb: string, args: JsonValue): Promise<JsonValue>;
  readonly fakes: FakeSet;
  /** Compare `frame` (drawn at 1×, light theme) with the stored snapshot
   *  `name`: none is stored → it is written (`new`). A new or different
   *  snapshot is kept with the test's result for review. Throws when the
   *  name is not a file name or there is nowhere to keep snapshots. */
  snapshot(frame: FrameData, name: string): Promise<SnapshotComparison>;
}

/** What comparing one snapshot found (`TestingContext.snapshot`). */
export interface SnapshotComparison {
  readonly status: "match" | "new" | "different";
  /** How many pixels differ (0 when the sizes differ). */
  readonly differing: number;
  /** The size of the picture drawn. */
  readonly width: number;
  readonly height: number;
  /** The stored picture's size; null when none was stored. */
  readonly expected: { readonly width: number; readonly height: number } | null;
}

let provider: (() => TestingContext | null) | null = null;
/** The context `runInTest` is running a member in, or null. */
let scoped: TestingContext | null = null;

/** A page-wide provider, for TypeScript tests and the Help examples' harness.
 *  The test runner never installs one: it binds `runInTest` into its test VM. */
export function setTestingHost(fn: (() => TestingContext | null) | null): void {
  provider = fn;
}

/** The provider installed now. */
export function testingHost(): (() => TestingContext | null) | null {
  return provider;
}

/** What TestRun and Fake abort with outside a running test. */
export function noTest(): YoreError {
  return new YoreError("TestRun and Fake work only inside a running test.", "NO_TEST");
}

/**
 * Run `fn` (one TestRun or Fake member) with `cx` as the running test.
 *
 * The scope lasts while `fn` runs synchronously: it is restored before `fn`'s
 * promise settles. That is enough because every member of
 * sdk/system/testing.ts calls `currentTest()` before its first `await`
 * (TestRun.start/open read it to call `start`/`open`; each Fake getter reads
 * it in `oneEach`); TestForm and TestApp hold their driver and never read it.
 * A member that awaited before reading it would see no test (NO_TEST).
 */
export function runInTest<T>(cx: TestingContext, fn: () => T): T {
  const previous = scoped;
  scoped = cx;
  try {
    return fn();
  } finally {
    scoped = previous;
  }
}

/** The test running now; throws when none is (TestRun and Fake work only inside a test). */
export function currentTest(): TestingContext {
  const cx = scoped ?? provider?.();
  if (!cx) throw noTest();
  return cx;
}
