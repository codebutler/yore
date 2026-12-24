// System alert / confirm / custom dialogs. Drop-in replacements for
// window.alert and window.confirm with the same return contract (alert
// resolves to void; confirm resolves to boolean), styled to match the
// rest of the chrome. Enter accepts, Escape cancels (or accepts for
// alert), click on the backdrop cancels.
//
//   await alertDialog('Disk full', { title: 'Error' });
//   const ok = await confirmDialog('Discard changes?');
//   const ok = await customDialog({ title: 'Pick one', body: someWidget }).result();
//
// Per-window concurrency: each window can host one sheet (tracked on
// handle-keyed sheet state) and there's one full-screen slot (screenDialog). Opening
// a dialog cancels the prior one on the SAME target (same window, or the
// full-screen slot).

/**
 * Asks the user something in a dialog box and returns the answer.
 *
 * Every call pauses the script until the user answers. From a droplet or
 * Scribe the dialog opens in the middle of the screen, above every window;
 * from a Wrench program it comes up as a sheet on the form whose code asked.
 * Cancel (or Escape, or the close box) answers null or false.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var name = Dialog.prompt("What's your name?", {"defaultValue": "Ada"})
 * if (name != null) Dialog.alert("Hello, %(name)!", {"title": "Greetings"})
 * ```
 *
 * @example
 * ```ts
 * import { alertDialog, promptDialog } from "../../sdk/system/dialog.ts";
 * // `parent: window` makes it a sheet on your window, not a screen modal.
 * const name = await promptDialog("What's your name?", {
 *   defaultValue: "Ada",
 *   parent: window,
 * });
 * if (name !== null) await alertDialog(`Hello, ${name}!`, { parent: window });
 * ```
 *
 * @wren-service
 */

import { announceAlert, reportAnnouncementFailure } from "./dialog/internal/alert-announcer.ts";
import { dialogWorkerTransport } from "./dialog/internal/transport.ts";
import { Color } from "../std/color.ts";
import type { ColorChange, Window as AppWindow } from "../gui/toolkit.ts";
import { isMobile } from "./environment/internal/mobile.ts";
import { Font } from "../std/font.ts";

// The file pickers are part of the dialog service (tree-reorg plan § 2.3):
// Dialog.openFile / Dialog.openFolder / Dialog.saveFile in Wren. The general
// pickPath engine under them stays internal.
import { dateTimeDialog } from "./dialog/internal/date-picker.ts";
export { dateTimeDialog, type DateTimeDialogOptions } from "./dialog/internal/date-picker.ts";
export {
  openFileDialog,
  openFilesDialog,
  openFolderDialog,
  saveFileDialog,
} from "./dialog/internal/file-picker.ts";
export type {
  FileFilter,
  FileKind,
  OpenFileOptions,
  OpenFolderOptions,
  SaveFileOptions,
} from "./dialog/internal/file-picker.ts";
// The dialog machinery lives in dialog/internal/open-dialog.ts; its
// customDialog (a dialog around a widget tree) is Dialog.custom in Wren.
import {
  customDialog,
  loadToolkit,
  openDialog,
  type DialogParent,
} from "./dialog/internal/open-dialog.ts";
import { widgetKernel } from "../gui/internal/widget-kernel-access.ts";
export { CustomDialog, customDialog } from "./dialog/internal/open-dialog.ts";
export type {
  DialogExtraButton,
  DialogParent,
  DialogResize,
} from "./dialog/internal/open-dialog.ts";

/** How `alertDialog` and `confirmDialog` look. */
export interface MessageDialogOptions {
  /** The dialog's title. None: its parent window's title, or "Alert" /
   *  "Confirm" on the screen. */
  title?: string;
  /** The OK button's label. */
  okLabel?: string;
  /** The Cancel button's label (confirmDialog). */
  cancelLabel?: string;
  /** The button Enter presses (confirmDialog): "ok", the default, or "cancel" for a question nobody here asked for, such as one a link raised. */
  defaultButton?: "ok" | "cancel";
  /** Whether OK destroys something that cannot be brought back (confirmDialog): Enter and the first focus are then Cancel's. */
  destructive?: boolean;
  /** The window the dialog is a sheet on; none: a centered screen modal. */
  parent?: DialogParent;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  signal?: AbortSignal;
}

/**
 * Shows message with an OK button, and waits until the user closes it.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * Dialog.alert("Saved.")
 * Dialog.alert("Disk full.", {"title": "Error"})
 * ```
 *
 * @example
 * ```ts
 * import { alertDialog } from "../../sdk/system/dialog.ts";
 * await alertDialog("Disk full.", { title: "Error", parent: window });
 * ```
 *
 * @wren-name alert
 */
export function alertDialog(message: string, opts: MessageDialogOptions = {}): Promise<void> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.alert(message, opts);
  const p = openDialog({ ...opts, message, mode: "alert" });
  // Talking Alerts (Speech control panel): announce the alert through the
  // host's announcer (YoreOS's speaks it; a standalone app has none) while
  // they are on. Passing `p` cancels the announcement on dismiss. A missing
  // announcer is reported once per session, never the alert's failure.
  try {
    announceAlert(message, p, opts.signal);
  } catch (error) {
    reportAnnouncementFailure(error);
  }
  return p.then(() => undefined);
}

/**
 * Asks message with OK and Cancel: true for OK, false otherwise.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * if (Dialog.confirm("Delete the draft?", {"okLabel": "Delete", "destructive": true})) System.print("gone")
 * ```
 *
 * @example
 * ```ts
 * import { confirmDialog } from "../../sdk/system/dialog.ts";
 * const sure = await confirmDialog("Delete the draft?", { okLabel: "Delete", destructive: true });
 * if (sure) console.log("gone");
 * ```
 *
 * @wren-name confirm
 */
export function confirmDialog(message: string, opts: MessageDialogOptions = {}): Promise<boolean> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.confirm(message, opts);
  return openDialog({ ...opts, message, mode: "confirm" }).then((ok) => ok === true);
}

/** The glyph beside a message box's text. */
export type MessageIcon = "info" | "warning" | "error" | "question";

const MESSAGE_ICONS: Readonly<Record<MessageIcon, string>> = {
  info: "info-box",
  warning: "warning-diamond",
  error: "square-alert",
  question: "wrench-question",
};

/** How `messageDialog` looks. */
export interface MessageBoxOptions {
  /** The dialog's title. */
  title?: string;
  /** The buttons, left to right; the first is the default (Enter). ["OK"] when none. */
  buttons?: readonly string[];
  /** The labels of the buttons that destroy something that cannot be brought
   *  back: the first of the others is then the default. */
  destructive?: readonly string[];
  /** The glyph beside the message. */
  icon?: MessageIcon;
  /** The window the dialog is a sheet on; none: a centered screen modal. */
  parent?: DialogParent;
  /** It lies on the sheet that is open on `parent`, instead of closing that
   *  one and taking its place. */
  over?: boolean;
  /** An ordinary floating dialog follows this window’s stacking and visibility. */
  owner?: DialogParent;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  signal?: AbortSignal;
  /** False: with no parent, an ordinary floating window that leaves the
   *  desktop usable (a request that arrived unasked) instead of a screen
   *  modal. It takes no keys: answer it with its buttons or its close box. */
  modal?: boolean;
  /** For a question that something else than the user's own act opened (a page,
   *  a script, another computer): the labels of the buttons that agree. They
   *  are greyed until the dialog has been in front for a second, and again each
   *  time it comes back to the front, so no click or key meant for something
   *  else agrees. It lies over every window, so that none covers what it
   *  says; of several, one at a time can be agreed to. */
  agree?: readonly string[];
}

/**
 * Shows message with buttons of your own; returns the label of the one chosen, or null (Escape).
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var answer = Dialog.show("Save changes?", {"buttons": ["Save", "Don't Save", "Cancel"], "icon": "question"})
 * if (answer == "Save") System.print("saving")
 * ```
 *
 * @example
 * ```ts
 * import { messageDialog } from "../../sdk/system/dialog.ts";
 * const answer = await messageDialog("Save changes?", {
 *   buttons: ["Save", "Don't Save", "Cancel"],
 *   icon: "question",
 *   parent: window,
 * });
 * if (answer === "Save") console.log("saving");
 * ```
 *
 * @wren-name show
 */
export async function messageDialog(
  message: string,
  opts: MessageBoxOptions = {},
): Promise<string | null> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.message(message, opts);
  const { Box, Text, Icon } = await loadToolkit();
  const buttons = opts.buttons?.length ? opts.buttons : ["OK"];
  const text = new Text(message).preWrap().wrapAnywhere().maxW(420);
  const body = new Box().flexRow().items("start").gap(12);
  if (opts.icon) body.child(new Icon(MESSAGE_ICONS[opts.icon]).size(32).flexNone());
  body.child(text);
  const safe = buttons.find((label) => !opts.destructive?.includes(label));
  const answer = await openDialog({
    ...(opts.title ? { title: opts.title } : {}),
    body,
    mode: "custom",
    okLabel: buttons[0],
    cancel: false,
    defaultButton: safe === buttons[0] ? "ok" : "none",
    defaultExtra: safe === buttons[0] ? undefined : safe,
    extraButtons: buttons.slice(1).map((label) => ({ label, value: label })),
    parent: opts.parent ?? null,
    ...(opts.over ? { over: true } : {}),
    owner: opts.owner,
    signal: opts.signal,
    ...(opts.modal === false ? { modal: false } : {}),
    ...(opts.agree ? { agree: opts.agree } : {}),
  });
  if (answer === true) return buttons[0] ?? null;
  return typeof answer === "string" && buttons.includes(answer) ? answer : null;
}

/** How a picker dialog looks. */
export interface PickerDialogOptions {
  /** The dialog's title. */
  title?: string;
  /** The window the dialog is a sheet on; none: a centered screen modal. */
  parent?: DialogParent;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  signal?: AbortSignal;
}

/** Color chooser options, including formats which can only store fixed RGB. */
export interface ColorDialogOptions extends PickerDialogOptions {
  /** Return a fixed RGB color; hide controls for different light/dark colors. */
  fixed?: boolean;
}

/**
 * A colour picker starting at color; returns the Color chosen, or null.
 *
 * A theme colour comes back as the theme colour (`Color.accent`), so it keeps
 * following the desktop's accent and light/dark mode; a colour that differs
 * in dark mode comes back as the pair.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * import "std/color" for Color
 * var c = Dialog.pickColor(Color.hex("#4a90d9"))
 * if (c != null) System.print(c) //> #4a90d9
 * ```
 *
 * @wren-name pickColor
 */
export async function colorDialog(
  color?: Color | null,
  opts: ColorDialogOptions = {},
): Promise<Color | null> {
  const [{ Box, ColorPickerPanel, resolveColorHex }, { desktopEnvironment }] = await Promise.all([
    loadToolkit(),
    import("./environment/internal/ui-environment.ts"),
  ]);
  const start = color ?? Color.hex("#000000");
  const parent = opts.parent;
  const environment =
    parent && "requireEnvironment" in parent
      ? widgetKernel(parent).requireEnvironment()
      : desktopEnvironment();
  let current = opts.fixed ? Color.hex(resolveColorHex(start, environment)) : start;
  const panel = new ColorPickerPanel({ value: current, environment, fixed: opts.fixed }).onChange(
    (change: ColorChange) => {
      if (change.phase !== "cancel") current = change.value;
    },
  );
  const ok = await customDialog({
    title: opts.title || "Color",
    body: new Box().child(panel),
    okLabel: "OK",
    cancelLabel: "Cancel",
    parent: parent ?? null,
    signal: opts.signal,
  }).result();
  return ok === true ? current : null;
}

/**
 * A font picker starting at font; returns the Font chosen, or null.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * import "std/font" for Font
 * var f = Dialog.pickFont(Font.new("serif", 18))
 * if (f != null) System.print(f.size > 0) //> true
 * ```
 *
 * @wren-name pickFont
 */
export async function fontDialog(
  font?: Font | null,
  opts: PickerDialogOptions = {},
): Promise<Font | null> {
  const [{ Box, Checkbox, FormRow, Input, Select }, { FONT_FAMILIES }] = await Promise.all([
    loadToolkit(),
    import("../std/font/families.ts"),
  ]);
  const initial = font ?? Font.default();
  const face = new Select(FONT_FAMILIES.map((f) => ({ value: f.value, label: f.label })))
    .value(initial.name)
    .w(200);
  const size = new Input().value(String(initial.size)).w(70);
  const bold = new Checkbox("Bold", initial.bold);
  const italic = new Checkbox("Italic", initial.italic);
  const underline = new Checkbox("Underline", initial.underline);
  const body = new Box()
    .flexCol()
    .gap(8)
    .children([
      new FormRow("Font:", face, { labelWidth: 60 }),
      new FormRow("Size:", size, { labelWidth: 60 }),
      new Box().flexRow().gap(12).children([bold, italic, underline]),
    ]);
  const ok = await customDialog({
    title: opts.title || "Font",
    body,
    okLabel: "OK",
    cancelLabel: "Cancel",
    parent: opts.parent ?? null,
    signal: opts.signal,
  }).result();
  if (ok !== true) return null;
  const px = Number(size.getValue());
  return new Font(
    face.getValue(),
    Number.isFinite(px) ? px : initial.size,
    bold.isChecked(),
    italic.isChecked(),
    underline.isChecked(),
  );
}

// progressDialog — a standard "please wait" surface: a status line, an
// indeterminate progress bar, and a Cancel button. Unlike every dialog above
// (which resolves when the user picks a button), this one stays open until the
// CALLER dismisses it — the work it's tracking finished — or the user cancels.
// It's the standard chrome for a background step (compiling, loading,
// connecting) the user can back out of.
//
//   const p = progressDialog({ title: 'Notepad', message: 'Starting…' },
//                            () => abort());
//   p.setMessage('Loading…');
//   ...
//   p.close();               // work done — dismiss it
//
// Deliberately NOT modal: it mounts as an ordinary centered floating window
// (no backdrop dim, no inert), so the rest of the desktop stays fully usable
// while the work runs. Cancel / titlebar-× invoke `onCancel` once and close it;
// close() is idempotent and does NOT invoke onCancel (it's the success path).
// The bar starts indeterminate (a fresh <progress> with no value → the base
// sheet's marching hatch); call setProgress(frac) to make it a determinate
// 0..1 bar (setProgress(null) reverts to indeterminate).

/** Makes a ProgressDialog: assigned by its static block (the constructor is private). */
let progressHandle: (
  setMessage: (m: string) => void,
  setProgress: (frac: number | null) => void,
  close: () => void,
) => ProgressDialog;

/** A "please wait" window `Dialog.progress` opened: update it, then close it. */
export class ProgressDialog {
  readonly #setMessage: (m: string) => void;
  readonly #setProgress: (frac: number | null) => void;
  readonly #close: () => void;

  static {
    progressHandle = (setMessage, setProgress, close) =>
      new ProgressDialog(setMessage, setProgress, close);
  }

  private constructor(
    setMessage: (m: string) => void,
    setProgress: (frac: number | null) => void,
    close: () => void,
  ) {
    this.#setMessage = setMessage;
    this.#setProgress = setProgress;
    this.#close = close;
  }

  /** Changes the text over the bar. */
  setMessage(message: string): void {
    this.#setMessage(message);
  }

  /** Moves the bar to fraction (0 to 1), or null for a bar that just moves. */
  setProgress(fraction: number | null): void {
    this.#setProgress(fraction);
  }

  /** Takes the window away (the work is done); its cancel is not called. */
  close(): void {
    this.#close();
  }
}

/** How wide the window of a progress dialog with a changing text is. */
const ONE_LINE_WIDTH = 340;

/** What `Dialog.progress` shows. */
export interface ProgressDialogOptions {
  /** The window's title. */
  title?: string;
  /** The text over the bar. */
  message?: string;
  /** Keeps the text on one line and the window at one size, for a text that
   *  changes (a file's name). What does not fit is cut. */
  oneLine?: boolean;
  /** For a window that opens by itself, some time after what the user did: it
   *  comes in front, and the keyboard stays where it is until the user goes to
   *  it. */
  opensInactive?: boolean;
  /** The cancel button's label (default "Cancel"). */
  cancelLabel?: string;
  /** For a cancel that loses something: only its button does it. Escape does
   *  not, and the window has no close box. */
  onlyButton?: boolean;
  /** The owner's lifetime: when it aborts the window closes without calling
   *  onCancel (the work it tracked went with its owner). */
  signal?: AbortSignal;
}

/** A prompt's title, starting text, labels and owner. */
export interface PromptOptions {
  title?: string;
  defaultValue?: string;
  placeholder?: string;
  okLabel?: string;
  cancelLabel?: string;
  trim?: boolean;
  /** Hides what is typed. The answer is then never trimmed. */
  password?: boolean;
  parent?: DialogParent;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  signal?: AbortSignal;
}

/**
 * Opens a "please wait" window with a progress bar, which stays until closed.
 *
 * It does not block the desktop. The Cancel button (or Escape, or the close
 * box) calls onCancel once and closes the window; `close()` is the
 * success path and does not call it.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var p = Dialog.progress({"title": "Copy", "message": "Copying…"}) { System.print("cancelled") }
 * p.setProgress(0.5)
 * p.close()
 * ```
 *
 * @example
 * ```ts
 * import { progressDialog } from "../../sdk/system/dialog.ts";
 * const lifetime = new AbortController();
 * const progress = progressDialog({ title: "Copy", message: "Copying…" }, () =>
 *   lifetime.abort(),
 * );
 * progress.setProgress(0.5);
 * progress.close();
 * ```
 *
 * @wren-name progress
 * @wren-callback onCancel once
 */
export function progressDialog(
  {
    title,
    message = "",
    oneLine,
    opensInactive,
    cancelLabel,
    onlyButton = false,
    signal,
  }: ProgressDialogOptions = {},
  onCancel?: () => void,
): ProgressDialog {
  let settled = false;
  let win: AppWindow | null = null;
  let labelRef: { text: (s: string) => void } | null = null;
  let barRef: { value: (v: number | null) => unknown } | null = null;
  // Buffer a setProgress() call that lands before the async mount resolves,
  // so an early tick isn't lost (small archives finish fast).
  let pendingFrac: number | null | undefined;

  function teardown() {
    if (settled) return;
    settled = true;
    if (win) void win.close();
  }
  function doCancel() {
    if (settled) return;
    teardown();
    onCancel?.();
  }
  if (signal?.aborted) teardown();
  else signal?.addEventListener("abort", teardown, { once: true });

  void Promise.all([import("./environment/internal/ui-environment.ts"), loadToolkit()]).then(
    ([{ desktopEnvironment }, tk]) => {
      if (settled) return;
      const { Box, Text, Button, Progress, Window: ToolkitWindow } = tk;
      const mobile = isMobile();

      const bodyBox = new Box()
        .selectable()
        .flexCol()
        .gap(12)
        .padX(16)
        .padT(16)
        .padB(18)
        .size(17)
        .lineHeight(1.3);
      if (mobile) bodyBox.padX(20).padY(20);
      const label = new Text().text(message);
      labelRef = label;
      if (oneLine) {
        label.ellipsis();
        if (!mobile) bodyBox.w(ONE_LINE_WIDTH);
      }
      const bar = new Progress().chunky().w("100%");
      barRef = bar;
      if (pendingFrac !== undefined) bar.value(pendingFrac == null ? null : pendingFrac * 100);
      bodyBox.child(label).child(bar);

      const btnsBox = new Box().flexRow().justify("end").flexNone().gap(8).padX(12).padB(12);
      if (mobile) {
        btnsBox.padT(12).padX(16).padBSafeArea(12).gap(10);
      }
      const cancelBtn = new Button(cancelLabel || "Cancel")
        .cancelButton(!onlyButton)
        .dialog({ mobile });
      cancelBtn.onClick(() => {
        doCancel();
      });
      btnsBox.child(cancelBtn);

      const w = new ToolkitWindow({
        frame: {
          name: title || "progress",
          label: title || "",
          dialog: "alert",
          noMinimize: true,
          noMaximize: true,
          noCollapse: true,
          noResize: true,
          noTaskButton: true,
          ...(opensInactive ? { opensInactive } : {}),
          ...(onlyButton ? { noClose: true } : {}),
          mobile,
        },
      })
        .startPosition("center")
        .child(bodyBox)
        .child(btnsBox)
        .onCloseRequest(() => {
          if (!onlyButton) doCancel();
        });
      win = w;
      return w.show(null, signal, undefined, undefined, desktopEnvironment());
    },
  );

  return progressHandle(
    (m) => {
      message = m;
      labelRef?.text(m);
    },
    // Set the bar to a fraction 0..1 (determinate), or null for the
    // indeterminate marching hatch. Buffered until the async mount resolves.
    (frac) => {
      pendingFrac = frac;
      barRef?.value(frac == null ? null : frac * 100);
    },
    () => {
      teardown();
    },
  );
}

// promptDialog — single-line text input. Drop-in replacement for
// window.prompt. Resolves to the entered string (trimmed by default)
// on OK, or null on Cancel/Escape/backdrop — matching prompt()'s
// contract.
//
//   const name = await promptDialog('New name:', { defaultValue: current });
//   if (name == null) return; // cancelled
//
/** A date prompt's title, starting date, labels and owner. */
export interface DatePromptOptions {
  title?: string;
  defaultValue?: string;
  okLabel?: string;
  cancelLabel?: string;
  parent?: DialogParent;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  signal?: AbortSignal;
}

/**
 * Asks for a line of text; returns what the user typed, or null on Cancel.
 *
 * The answer is trimmed unless `trim` is false. With `password` the typed text
 * is hidden and never trimmed: ask for passwords, keys and tokens that way.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var name = Dialog.prompt("Name the file:", {"defaultValue": "Untitled", "okLabel": "Save"})
 * if (name != null) System.print(name.count > 0) //> true
 * ```
 *
 * @example
 * ```ts
 * import { promptDialog } from "../../sdk/system/dialog.ts";
 * const name = await promptDialog("Name the file:", {
 *   defaultValue: "Untitled",
 *   okLabel: "Save",
 * });
 * if (name === null) console.log("cancelled");
 * ```
 *
 * @wren-name prompt
 */
export async function promptDialog(
  message: string,
  opts: PromptOptions = {},
): Promise<string | null> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.prompt(message, opts);
  const { Box, Text, Input } = await loadToolkit();
  const body = new Box();
  if (message) body.child(new Text().text(message));
  const input = new Input({ bare: true }).flat().w("100%").boxBorder();
  if (opts.password) input.password();
  if (opts.placeholder) input.placeholder(opts.placeholder);
  if (opts.defaultValue != null) input.value(opts.defaultValue);
  body.child(input);
  // openDialog focuses + selects the first input field once the dialog is
  // mounted, so no focus handling is needed here.
  const ok = await customDialog({
    title: opts.title,
    body,
    okLabel: opts.okLabel,
    cancelLabel: opts.cancelLabel,
    parent: opts.parent,
    signal: opts.signal,
  }).result();
  if (!ok) return null;
  const value = input.getValue();
  return opts.password || opts.trim === false ? value : value.trim();
}

/**
 * Asks for a date; returns it as "YYYY-MM-DD" ("" if the field was cleared), or null on Cancel.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var due = Dialog.promptDate({"title": "Due Date", "defaultValue": "2003-06-30"})
 * if (due != null && due != "") System.print(due.count) //> 10
 * ```
 */
export async function promptDate(opts: DatePromptOptions = {}): Promise<string | null> {
  return dateTimeDialog({ ...opts, type: "date", value: opts.defaultValue });
}
