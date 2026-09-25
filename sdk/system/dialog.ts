// System alert / confirm / custom dialogs. Drop-in replacements for
// window.alert and window.confirm with the same return contract (alert
// resolves to void; confirm resolves to boolean), styled to match the
// rest of the chrome. Enter accepts, Escape cancels (or accepts for
// alert), click on the backdrop cancels.
//
//   await alertDialog('Disk full', { title: 'Error' });
//   const ok = await confirmDialog('Discard changes?');
//   const ok = await customDialog({ title: 'Pick one', body: someWidget });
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
 * @wren-service Dialog
 */

import { Color } from "../std/color.ts";
import { pushHandler } from "./keyboard.ts";
import type { KeySample } from "../platform/input.ts";
import type { WindowHandle } from "../platform/window.ts";
import type { ColorChange, Window } from "../gui/toolkit.ts";
import { frameStateFor, nativeWindowHandle } from "./windows/internal/semantic-window.ts";
import { isMobile } from "./environment/internal/mobile.ts";
import type { WidgetNode } from "../gui/widget-kernel.ts";
import { Font } from "../std/font.ts";

// The file pickers are part of the dialog service (tree-reorg plan § 2.3):
// Dialog.openFile / Dialog.saveFile in Wren once file-picker.ts is internal.
export { openFileDialog, pickPath, saveFileDialog } from "./dialog/internal/file-picker.ts";
export type {
  FileKind,
  OpenFileOptions,
  PickPathOpts,
  SaveFileOptions,
} from "./dialog/internal/file-picker.ts";

/**
 * A user-resizable dialog: the frame's resize grip, opening at `width` ×
 * `height` and floored at the min sizes. The initial size is REQUIRED — a
 * resizable window that mounts with no width/height gets mountWindow's
 * 600×420 fallback stamped inline a microtask later, which would override
 * whatever the dialog's CSS asked for (shrink-to-fit only skips that
 * fallback for `noResize` windows).
 */
export type DialogResize = {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
};

// Dialogs are now mountWindow windows: a parentless dialog is `modal: true`
// (hosted in a fixed-position toolkit div by the platform renderer),
// a parented one is `sheet: parentWin`. The frame/chrome comes from the
// renderer-owned window-frame rules (`.yore-dialog`/
// `.yore-run-dialog` selectors, epic #420 dialogs PR4); the teardown (host
// removal, dim removal, inert restore) is owned by the platform renderer.
// and lands in the frame handle's modal/sheet policy state. This module only adds
// button/Esc/Enter resolution.
//
// Body construction: the message body, button row, prompt/date fields, and
// textFieldDialog's layout are all built with the sdk/gui toolkit's widgets
// (Box/Button/Input/Select — see sdk/gui/toolkit.ts) rather than
// createElement + hand-written `.yore-dialog-*` styling; every visual property
// is a fluent call, so this module has no CSS dependency at all for its own
// body rendering (the deleted css/yore-dialog.css's `.yore-dialog-body`/
// `.yore-dialog-buttons`/`.yore-dialog-btn` rules were the last thing standing in
// its way, epic #420 dialogs PR4). Those class names are still stamped on the
// built elements purely as a compatibility hook — base-sheet.js's
// global `user-select:none` reset opts `.yore-dialog-body` back into text
// selection. `customDialog`'s `body` option accepts a toolkit Widget (the file
// picker's body is one, shell-migration epic #420 picker-family PR-A4). A Widget body
// that wants to fill a resizable window rather than shrink-to-fit passes
// `growBody: true` (a fluent flex on this module's OWN bodyBox — see
// `openDialog` — not a stylesheet rule, since a `.yore-dialog-body:has(...)`
// selector can't reach a caller's content that lives in a DIFFERENT shadow
// root than where it'd need to be adopted).
//
// The toolkit import is memoized and resolved only when a dialog is opened.
let toolkitPromise = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../gui/toolkit.ts"));
}

function firstSemanticField(root: WidgetNode): WidgetNode | null {
  if (root.kind === "text-field" || root.kind === "text-area" || root.kind === "select") {
    return root;
  }
  for (const child of root.childNodes) {
    const field = firstSemanticField(child);
    if (field) return field;
  }
  return null;
}

function focusFirstDialogField(semanticBody: WidgetNode | null): boolean {
  const field = semanticBody ? firstSemanticField(semanticBody) : null;
  if (field) {
    field.focus();
    if (field.kind === "text-field" || field.kind === "text-area") {
      const value = field.state.control.value ?? "";
      field.setTextSelection({ start: 0, end: value.length });
    }
    return true;
  }
  return false;
}

/**
 * What a dialog may be parented to. Programs pass the semantic `Window` they
 * own; system policy modules (document-window, window-actions) hold the
 * renderer-side `WindowHandle` for the same window and may pass that instead.
 * `null`/omitted means a centered screen modal.
 */
export type DialogParent = Window | WindowHandle | null;

/** A button beside Cancel/OK that resolves the dialog with `value`. */
export interface DialogExtraButton {
  readonly label: string;
  readonly value: unknown;
  /** Sit at the start of the button row (Help) rather than beside OK. */
  readonly leading?: boolean;
}

// Both spellings resolve to the frame handle the sheet mechanism attaches to;
// an unmounted window resolves to null, which degrades to a screen modal.
function sheetIsReachableOn(win: WindowHandle): boolean {
  return (
    win.isConnected() &&
    win.flag("visible") &&
    !win.flag("minimized") &&
    !win.flag("closed") &&
    !win.flag("offDesktop")
  );
}

function resolveParentHandle(parent: Window | WindowHandle): WindowHandle | null {
  try {
    return nativeWindowHandle(parent);
  } catch {
    return null;
  }
}

// Concurrency: one full-screen modal at a time (this slot); one sheet per
// parent window. Keep the slot keyed by the semantic handle so dialogs do not
// stamp renderer-private state onto a native frame.
let screenDialog: { reject: () => void } | null = null;
const sheetDialogs = new WeakMap<WindowHandle, { reject: () => void }>();

/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, extraButtons?: { label: string, value: any }[],
 *           mode?: any, parent?: any,
 *           cancel?: boolean, windowClass?: string,
 *           growBody?: boolean, primaryEnabled?: boolean }} opts
 */
function openDialog({
  title,
  message,
  body: bodyContent,
  okLabel,
  cancelLabel,
  extraButtons,
  mode,
  parent,
  cancel: showCancel = true,
  windowClass,
  growBody = false,
  primaryEnabled = true,
  resize = null,
  initialFocus = null,
  signal = null,
}: {
  title?: string;
  message?: string;
  body?: WidgetNode;
  okLabel?: string;
  cancelLabel?: string;
  extraButtons?: DialogExtraButton[];
  mode?: string;
  parent?: DialogParent;
  cancel?: boolean;
  windowClass?: string;
  growBody?: boolean;
  primaryEnabled?: boolean;
  resize?: DialogResize | null;
  initialFocus?: WidgetNode | null;
  signal?: AbortSignal | null;
}) {
  // The primary-button control handle (Risk #1 fix, shell-migration epic
  // #420 picker-family PR-A4): a caller that needs to enable/disable the OK
  // button or programmatically accept — the file picker's OK-enable-on-
  // selection + double-click-to-confirm behavior — used to reach for
  // `document.querySelector(".yore-dialog .yore-dialog-btn.primary")`, a GLOBAL
  // selector that matches nothing (or the WRONG dialog) once the body is a
  // widget tree mounted asynchronously, and breaks outright when a second
  // dialog is stacked on top. Instead, `openDialog`/`customDialog` return the
  // usual `Promise<boolean>` (so every existing `await customDialog(...)`
  // call site is unaffected) with a `.primary` handle attached to that SAME
  // promise object — `{ setEnabled(bool), accept() }` — populated
  // SYNCHRONOUSLY (the Promise executor below runs synchronously during
  // `new Promise()` construction, before this function returns), so a caller
  // can wire it up immediately with no RAF/timing dance. `accept()` gates on
  // the current enabled state, same as a real disabled button swallowing a
  // click. Stub methods here are overwritten in place once the executor
  // runs — the object identity (`primaryControl`) never changes, so a
  // caller holding the handle sees the real implementation transparently.
  const primaryControl = {
    setEnabled(_enabled: boolean) {},
    accept() {},
  };
  // Closes the dialog as if cancelled, for a caller whose question has
  // answered itself (a "not responding" script that finished on its own).
  let dismiss = () => {};
  const promise = new Promise((resolve) => {
    // The owner is already gone: nothing opens and nothing answers.
    if (signal?.aborted) return;
    const cancelValue = mode === "confirm" || mode === "custom" ? false : undefined;
    const okValue = mode === "confirm" || mode === "custom" ? true : undefined;

    // Resolve the parent window. A dialog is a sheet ONLY when the caller
    // passes an explicit `parent` window — no parent (omitted or null) means
    // a standalone centered modal. There is deliberately NO fallback to the
    // most-recently-focused window: attaching a sheet to whatever happens to
    // be active makes the dialog look like it belongs to an unrelated window.
    // Programs pass a semantic Window; only this internal host integration
    // resolves its renderer-owned frame for the existing sheet mechanism.
    let parentWin = parent ? resolveParentHandle(parent) : null;
    // Mobile has no window metaphor — always full-screen, never a sheet.
    const mobile = isMobile();
    if (mobile) parentWin = null;
    const resizable = mobile ? null : resize;
    // A sheet follows its parent and never activates or restores it, so it is
    // only reachable while that parent is on screen. Prompts raised without a
    // user gesture on the parent (quitApp/killApp on a minimized window, a
    // Wine "not responding" watchdog) can target a minimized, hidden, closed,
    // or other-desktop window, where a sheet would be an invisible prompt the
    // caller waits on forever; those fall back to the centered screen modal.
    if (parentWin && !sheetIsReachableOn(parentWin)) {
      parentWin = null;
    }
    // Concurrency: replace any existing dialog on the same target.
    if (parentWin) {
      sheetDialogs.get(parentWin)?.reject();
    } else if (screenDialog) screenDialog.reject();

    // Untitled: the window it is a sheet on names it (a Wrench form's text,
    // an app's window), as a classic message box takes its program's title;
    // on the screen, what kind of box it is.
    const defaultTitle =
      parentWin?.label() || (mode === "confirm" ? "Confirm" : mode === "custom" ? "" : "Alert");

    // Single settle path: clears the concurrency slot, drops the key handler,
    // and tears down the host/sheet (via the hooks set by mountWindow), whose
    // The semantic Window owns and disposes the mounted widget tree.
    let settled = false;
    let offKeys: (() => void) | null = null;
    let win: WindowHandle | null = null;
    const slot = { reject: () => resolveWith(cancelValue) };
    // Closes the window and frees the slot and keys. Returns the teardown's
    // completion (a sheet's genie runs before the promise it resolves).
    function close(): Promise<unknown> {
      settled = true;
      signal?.removeEventListener("abort", withdraw);
      offKeys?.();
      if (parentWin) {
        if (sheetDialogs.get(parentWin) === slot) sheetDialogs.delete(parentWin);
      } else if (screenDialog === slot) screenDialog = null;
      // The sheet/modal teardown owns the window widget tree. It must run
      // before resolution so a sheet's genie animation can capture live content.
      const sheetTd = win?.takeSheetTeardown();
      const modalTd = win?.takeModalTeardown();
      try {
        return Promise.resolve(sheetTd?.() ?? modalTd?.());
      } catch (error) {
        return Promise.reject(error);
      }
    }
    function resolveWith(value: unknown) {
      if (settled) return;
      const finish = () => resolve(value);
      close().then(finish, finish);
    }
    // The owner's lifetime ended (its app was killed or quit, a script
    // finished): the dialog goes WITHOUT answering. An answer would resume the
    // dead owner's code — a Cancel at Wrench's startup opens a blank project,
    // which after a kill mounts a window for an app that is no longer running.
    function withdraw() {
      if (settled) return;
      close().catch(() => {});
    }
    signal?.addEventListener("abort", withdraw, { once: true });
    if (parentWin) sheetDialogs.set(parentWin, slot);
    else screenDialog = slot;

    // Wire the primary-button handle. `primaryEnabled` seeds the state a
    // caller wants at open (e.g. the file picker opens with nothing
    // selected → primaryEnabled: false); setEnabled()/accept() are then
    // live for as long as the dialog is open, no matter when the caller
    // invokes them relative to the async mount below.
    let primaryOn = !!primaryEnabled;
    let okBtnRef: { disabled: (disabled: boolean) => void } | null = null;
    function applyPrimaryEnabled() {
      okBtnRef?.disabled(!primaryOn);
    }
    primaryControl.setEnabled = (v: boolean) => {
      primaryOn = !!v;
      applyPrimaryEnabled();
    };
    primaryControl.accept = () => {
      if (primaryOn) resolveWith(okValue);
    };
    dismiss = () => resolveWith(cancelValue);

    // Dynamic imports break the static cycle dialog → app-mount → window-actions
    // → dialog (mountWindow) and the boot-graph hazard above (toolkit.ts).
    // Both are only needed at call time.
    Promise.all([import("./windows/mount.ts"), loadToolkit()]).then(([{ mountWindow }, tk]) => {
      const { Box, Button } = tk;

      // Content — body + optional action row. The window wraps these in its
      // isolated WindowBody; the chrome (titlebar + close) is the window's own.
      const bodyBox = new Box()
        .selectable()
        .padX(16)
        .padT(16)
        .padB(18)
        .size(17)
        .lineHeight(1.3)
        .preWrap();
      if (mobile) bodyBox.flex("1 1 auto").padX(20).padY(20).scrollY();
      // growBody: the caller's content wants to fill a resizable dialog
      // window (the file picker) rather than shrink-to-fit its own padding —
      // flex the body box itself instead of a `.yore-dialog-body:has(...)`
      // stylesheet rule (which can't reach across shadow boundaries anyway;
      // this is a plain fluent call on a widget dialog.js already owns).
      if (growBody) bodyBox.flexCol().grow().minH(0);
      if (bodyContent) bodyBox.child(bodyContent);
      else bodyBox.text(message || "");

      // Action row. Every dialog has at least the primary button; Cancel
      // renders for confirm/custom unless the caller opts out (`cancel:
      // false`) — e.g. an auto-apply dialog with a single "Done" button (the
      // changes already committed live, so there's nothing to cancel).
      const btnsBox = new Box().flexRow().justify("end").flexNone().gap(8).padX(12).padB(12);
      if (mobile) {
        btnsBox.padT(12).padX(16).padB("calc(12px + env(safe-area-inset-bottom))").gap(10);
      }
      if ((mode === "confirm" || mode === "custom") && showCancel) {
        const cancelBtn = new Button(cancelLabel || "Cancel").dialog({ mobile });
        cancelBtn.onClick(() => resolveWith(false));
        btnsBox.child(cancelBtn);
      }
      for (const extra of extraButtons || []) {
        const btn = new Button(extra.label).dialog({ mobile });
        btn.onClick(() => resolveWith(extra.value));
        if (extra.leading) btnsBox.insert(btn, 0);
        else btnsBox.child(btn);
      }
      // Leading buttons (Help) sit at the start of the row, apart from the
      // decision buttons at the end.
      const leadingCount = (extraButtons || []).filter((extra) => extra.leading).length;
      if (leadingCount) btnsBox.insert(new Box().grow(), leadingCount);
      const okBtn = new Button(okLabel || "OK").dialog({
        primary: true,
        mobile,
      });
      okBtn.onClick(() => resolveWith(okValue));
      btnsBox.child(okBtn);
      okBtnRef = okBtn;
      applyPrimaryEnabled();

      return mountWindow({
        app: "dialog",
        title: title || defaultTitle,
        // windowClass tags the yore-window itself (light DOM) so app/picker CSS
        // can size/resize it — :has() on shadow body content can't reach the
        // window across the shadow boundary.
        classNames: windowClass ? `yore-dialog ${windowClass}` : "yore-dialog",
        noMinimize: true,
        noMaximize: true,
        // Dialogs are fixed-size unless the caller opts into the frame's own
        // resize grip (the file picker). Never CSS `resize: both`: under
        // html-in-canvas hosts the browser's native resizer grows the window
        // ELEMENT but not its host canvas, so the window is clipped at its
        // original size — the grip goes through setFrame and keeps both in
        // step, and it is the OS chrome rather than browser-native chrome.
        // Mobile dialogs are full-screen (html.mobile .yore-dialog), so a
        // grip is meaningless there and an inline width/height would beat
        // that rule's `width: auto` — leave the size to the mobile layout.
        noResize: !resizable,
        ...(resizable
          ? {
              width: resizable.width,
              height: resizable.height,
              minWidth: resizable.minWidth,
              minHeight: resizable.minHeight,
            }
          : {}),
        noTaskButton: true,
        noActivate: true,
        // The DOM renderer supplies the universal layered base for this toolkit body.
        // The default (non-primary) `.dialog()` face is invisible to this —
        // its values are deliberately identical to base.css's own — but the
        // PRIMARY face (accent .18/.28) genuinely differs, and previously
        // rendered correctly only because the deleted css/yore-dialog.css's
        // `.yore-dialog-btn.primary` rule (also unlayered, but more specific
        // than base.css's bare `button{}`) coincidentally won that fight.
        // Deleting that file exposed the gap (epic #420 dialogs PR4).
        ...(parentWin ? { sheet: parentWin } : { modal: true }),
        body: [bodyBox, btnsBox],
      }).then((w) => {
        win = w;
        if (settled) {
          // Open was cancelled before mount finished — tear down chrome, then
          // drop widgets (same dispose-after-teardown order as resolveWith).
          const sheetTd = win.takeSheetTeardown();
          const modalTd = win.takeModalTeardown();
          void Promise.resolve(sheetTd?.() ?? modalTd?.());
          return;
        }
        // Esc / backdrop-click (modal) and parent-gone (sheet) → cancel.
        win.setDialogDismissAction(() => resolveWith(cancelValue));
        // Titlebar × → closeWindow → this action.
        win.setCloseAction(() => resolveWith(cancelValue));
        // Enter accepts; Escape cancels. A sheet only responds while its parent
        // is the active window (so a background sheet doesn't eat the keystroke)
        // — EXCEPT when the parent is a transient no-activate overlay (e.g. Run),
        // which is never `.active` but IS the focus while its sheet is open. The
        // sheet must consume Esc here, or it would fall through to the parent's
        // own Escape handler and close the parent out from under the sheet.
        offKeys = pushHandler("yore-dialog", (e: KeySample) => {
          if (parentWin && !frameStateFor(parentWin).active && parentWin.canActivate())
            return false;
          if (e.key === "Escape") {
            resolveWith(cancelValue);
            return true;
          }
          // A disabled primary button swallows Enter the way it swallows a
          // click; the key goes on to the focused control instead. So does a
          // plain Enter in a multi-line field (a textarea, a code editor),
          // where it types a new line; Ctrl/Cmd+Enter still accepts.
          if (e.key === "Enter") {
            if (!primaryOn) return false;
            if (e.inMultilineText && !e.ctrl && !e.meta) return false;
            resolveWith(okValue);
            return true;
          }
          return false;
        });
        requestAnimationFrame(() => {
          if (initialFocus) initialFocus.focus();
          else if (!focusFirstDialogField(bodyContent ?? null)) okBtn.focus();
        });
      });
    });
  });
  // Attach the (already-live — see the comment above) primary-button handle
  // to the promise itself, so `customDialog(...)` stays a drop-in
  // `Promise<boolean>` for every existing `await customDialog(...)` call
  // site while a caller that needs it can read `.primary` off the very
  // value it's about to await: `const dlg = customDialog({...});
  // dlg.primary.setEnabled(false); const ok = await dlg;`.
  const dialogPromise = promise as Promise<unknown> & {
    primary: typeof primaryControl;
    dismiss(): void;
  };
  dialogPromise.primary = primaryControl;
  dialogPromise.dismiss = () => dismiss();
  return dialogPromise;
}

/** How `alertDialog` and `confirmDialog` look. */
export interface MessageDialogOptions {
  /** The dialog's title. None: its parent window's title, or "Alert" /
   *  "Confirm" on the screen. */
  title?: string;
  /** The OK button's label. */
  okLabel?: string;
  /** The Cancel button's label (confirmDialog). */
  cancelLabel?: string;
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
 * @wren-name alert
 */
export function alertDialog(message: string, opts: MessageDialogOptions = {}): Promise<void> {
  const p = openDialog({ ...opts, message, mode: "alert" });
  // Talking Alerts (Speech control panel): announce the alert through the
  // system voice. The module reads its own prefs and no-ops when disabled;
  // dynamic import keeps the tts service out of the dialog path until an
  // alert actually fires. Passing `p` cancels the announcement on dismiss.
  import("./speech/internal/alerts.ts")
    .then((m) => m.announceAlert(message, p, opts.signal))
    .catch(() => {});
  return p.then(() => undefined);
}

/**
 * Asks message with OK and Cancel: true for OK, false otherwise.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * if (Dialog.confirm("Delete the draft?")) System.print("gone")
 * ```
 *
 * @wren-name confirm
 */
export function confirmDialog(message: string, opts: MessageDialogOptions = {}): Promise<boolean> {
  return openConfirm(message, opts);
}

/** A confirm dialog whose answer the caller may withdraw (`dismiss`). */
function openConfirm(
  message: string,
  opts: MessageDialogOptions,
): Promise<boolean> & { dismiss(): void } {
  const open = openDialog({ ...opts, message, mode: "confirm" });
  return Object.assign(
    open.then((ok) => ok === true),
    { dismiss: () => open.dismiss() },
  );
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
  /** The glyph beside the message. */
  icon?: MessageIcon;
  /** The window the dialog is a sheet on; none: a centered screen modal. */
  parent?: DialogParent;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  signal?: AbortSignal;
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
 * @wren-name show
 */
export async function messageDialog(
  message: string,
  opts: MessageBoxOptions = {},
): Promise<string | null> {
  const { Box, Label, Icon } = await loadToolkit();
  const buttons = opts.buttons?.length ? opts.buttons : ["OK"];
  const text = new Label(message).preWrap().maxW(420);
  const body = new Box().flexRow().items("start").gap(12);
  if (opts.icon) body.child(new Icon(MESSAGE_ICONS[opts.icon]).size(32).flexNone());
  body.child(text);
  const answer = await customDialog({
    ...(opts.title ? { title: opts.title } : {}),
    body,
    okLabel: buttons[0],
    cancel: false,
    extraButtons: buttons.slice(1).map((label) => ({ label, value: label })),
    parent: opts.parent ?? null,
    signal: opts.signal,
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
  opts: PickerDialogOptions = {},
): Promise<Color | null> {
  const [{ Box, ColorPickerPanel }, { desktopEnvironment }] = await Promise.all([
    loadToolkit(),
    import("./environment/internal/ui-environment.ts"),
  ]);
  const start = color ?? Color.hex("#000000");
  const parent = opts.parent;
  const environment =
    parent && "requireEnvironment" in parent ? parent.requireEnvironment() : desktopEnvironment();
  let current = start;
  const panel = new ColorPickerPanel({ value: start, environment }).onChange(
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
  });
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
  });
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

// customDialog — like confirmDialog but accepts a toolkit Widget as the body
// instead of plain text. Returns true on OK, false on
// Cancel/Escape/backdrop. Use for pickers, forms, anything that needs richer
// markup than a text message. Pass `cancel: false` for a single-button
// dialog (e.g. an auto-apply form: one "Done" button, no Cancel) — set
// okLabel to taste.
// `body` is a `Widget` from sdk/gui/toolkit.ts; its whole tree is disposed when
// the dialog settles, same as a toolkit view's own teardown.
// `windowClass` adds a class to the yore-window itself (light DOM) for sizing /
// making it resizable — the file picker uses it to be a 600×460 resizable
// window instead of a shrink-to-fit dialog.
// `extraButtons` adds buttons between Cancel and OK; each `{ label, value }`
// resolves the dialog with its value (e.g. the script-permission prompt's
// three-way Always / Once / Never). `leading: true` puts one at the START of
// the row instead (Help), apart from the decision buttons.
// `growBody: true` flexes the body box to fill the (resizable) dialog window
// instead of shrink-to-fit — pair with a `windowClass` that gives the window
// real height (the file picker).
// `primaryEnabled` (default `true`) seeds the OK button's initial enabled
// state. The RETURNED PROMISE also carries a `.primary` handle —
// `{ setEnabled(enabled), accept() }` — live from the moment `customDialog`
// returns (see `openDialog`'s comment): a caller that gates OK on a
// selection (the file picker) drives it directly instead of reaching for
// `document.querySelector(".yore-dialog .yore-dialog-btn.primary")`, which
// breaks once the body is a widget tree and matches the WRONG dialog when
// one is stacked over another.
//   const dlg = customDialog({ body, primaryEnabled: false });
//   onSelectionChange(() => dlg.primary.setEnabled(hasSelection()));
//   onDoubleClick(() => dlg.primary.accept()); // no-ops while disabled
//   const ok = await dlg;
//
// `parent` defaults to a CENTERED MODAL (null). Silently sheeting a dialog
// onto whatever window happens to be focused is a footgun — callers that
// want a sheet attached to a specific window opt in explicitly with
// `parent: someWin`. (This is now the rule for ALL dialogs, alert/confirm/
// prompt included — see `openDialog`'s parent resolution.)
/** A dialog around a toolkit body.
 *  @wren-hidden its body is a widget tree; a script builds that as a Wrench form */
export function customDialog({
  title,
  body,
  okLabel,
  cancelLabel,
  extraButtons,
  parent = null,
  cancel,
  windowClass,
  growBody,
  primaryEnabled,
  resize,
  initialFocus,
  signal,
}: {
  title?: string;
  body?: WidgetNode;
  okLabel?: string;
  cancelLabel?: string;
  extraButtons?: DialogExtraButton[];
  parent?: DialogParent;
  cancel?: boolean;
  windowClass?: string;
  growBody?: boolean;
  primaryEnabled?: boolean;
  /** Opt into the frame's resize grip with these px floors (default: fixed size). */
  resize?: DialogResize | null;
  /** Focus this body widget on open instead of the first text field / OK
   *  (a grid or list the arrow keys should drive straight away). */
  initialFocus?: WidgetNode | null;
  /** The owner's lifetime: when it aborts the dialog closes and the promise
   *  never settles. A parentless dialog opened by an app passes its
   *  `getProc(id).signal`, so killing or quitting the app takes the dialog. */
  signal?: AbortSignal | null;
} = {}) {
  return openDialog({
    title,
    body,
    okLabel,
    cancelLabel,
    extraButtons,
    parent,
    cancel,
    windowClass,
    growBody,
    primaryEnabled,
    resize,
    initialFocus,
    signal,
    mode: "custom",
  });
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

/** What `Dialog.progress` shows. */
export interface ProgressDialogOptions {
  /** The window's title. */
  title?: string;
  /** The text over the bar. */
  message?: string;
  /** The cancel button's label (default "Cancel"). */
  cancelLabel?: string;
  /** The owner's lifetime: when it aborts the window closes without calling
   *  onCancel (the work it tracked went with its owner). */
  signal?: AbortSignal;
}

/**
 * Opens a "please wait" window with a progress bar, which stays until closed.
 *
 * It does not block the desktop. The Cancel button (or the window's close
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
 * @wren-name progress
 * @wren-callback onCancel once
 */
export function progressDialog(
  { title, message = "", cancelLabel, signal }: ProgressDialogOptions = {},
  onCancel?: () => void,
): ProgressDialog {
  let settled = false;
  let win: WindowHandle | null = null;
  let labelRef: { text: (s: string) => void } | null = null;
  let barRef: { value: (v: number | null) => unknown } | null = null;
  // Buffer a setProgress() call that lands before the async mount resolves,
  // so an early tick isn't lost (small archives finish fast).
  let pendingFrac: number | null | undefined;
  // Captured from the dynamic window-actions import (static import would cycle:
  // window-actions.js imports confirmDialog from here). destroyWindowGroup
  // removes the floating window WITHOUT re-entering its close-action policy.
  let destroyFn: ((w: WindowHandle) => void) | null = null;

  function teardown() {
    if (settled) return;
    settled = true;
    if (win && destroyFn) destroyFn(win);
  }
  function doCancel() {
    if (settled) return;
    teardown();
    onCancel?.();
  }
  if (signal?.aborted) teardown();
  else signal?.addEventListener("abort", teardown, { once: true });

  Promise.all([import("./windows/mount.ts"), import("./windows.ts"), loadToolkit()]).then(
    ([{ mountWindow }, { destroyWindowGroup }, tk]) => {
      destroyFn = (frame) => destroyWindowGroup(frame);
      const { Box, Label, Button, Progress } = tk;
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
      const label = new Label().text(message);
      labelRef = label;
      // A fresh <progress> carries no `value` → the base sheet's indeterminate
      // marching hatch (js/base-sheet.js `progress:not([value])`). Callers that
      // know a fraction switch it determinate via setProgress().
      const bar = new Progress().w("100%");
      barRef = bar;
      if (pendingFrac !== undefined) bar.value(pendingFrac == null ? null : pendingFrac * 100);
      bodyBox.child(label).child(bar);

      const btnsBox = new Box().flexRow().justify("end").flexNone().gap(8).padX(12).padB(12);
      if (mobile) {
        btnsBox.padT(12).padX(16).padB("calc(12px + env(safe-area-inset-bottom))").gap(10);
      }
      const cancelBtn = new Button(cancelLabel || "Cancel").dialog({ mobile });
      cancelBtn.onClick(() => doCancel());
      btnsBox.child(cancelBtn);

      return mountWindow({
        app: "dialog",
        title: title || "",
        // .yore-dialog gives the dialog frame; `center` lands it centered
        // (shrink-to-fit). NOT modal/sheet — an ordinary floating window, so
        // nothing dims and the desktop stays interactive.
        classNames: "yore-dialog",
        center: true,
        noMinimize: true,
        noMaximize: true,
        noResize: true,
        noTaskButton: true,
        body: [bodyBox, btnsBox],
      }).then((w) => {
        win = w;
        if (settled) {
          // Cancelled/closed before the mount resolved — tear the window down.
          destroyFn?.(win);
          return;
        }
        // Titlebar-× → cancel (destroyWindowGroup in teardown avoids the
        // closeWindow recursion). No global Esc handler: this
        // is a non-modal floating window, so it must not swallow Escape from
        // the rest of the (still-usable) desktop — Cancel / × are the outs.
        win.setCloseAction(() => doCancel());
      });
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
    () => teardown(),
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
/**
 * Asks for a line of text; returns what the user typed, or null on Cancel.
 *
 * The answer is trimmed unless `trim` is false.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var name = Dialog.prompt("Name the file:", {"defaultValue": "Untitled", "okLabel": "Save"})
 * if (name != null) System.print(name.count > 0) //> true
 * ```
 *
 * @wren-name prompt
 */
export async function promptDialog(
  message: string,
  opts: {
    title?: string;
    defaultValue?: string;
    placeholder?: string;
    okLabel?: string;
    cancelLabel?: string;
    trim?: boolean;
    parent?: DialogParent;
    /** The owner's lifetime: when it aborts the dialog closes unanswered. */
    signal?: AbortSignal;
  } = {},
): Promise<string | null> {
  const { Box, Label, Input } = await loadToolkit();
  const body = new Box();
  if (message) body.child(new Label().text(message));
  // Shared flat-until-focused text-field recipe.
  const input = new Input({ bare: true }).flat().w("100%").boxBorder();
  if (opts.placeholder) input.placeholder(opts.placeholder);
  if (opts.defaultValue != null) input.value(String(opts.defaultValue));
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
  });
  if (!ok) return null;
  const value = opts.trim === false ? input.getValue() : input.getValue().trim();
  return value;
}

// promptDate — single native <input type="date"> in a system dialog.
// Resolves to the picked 'YYYY-MM-DD' string on OK (empty string if the
// field was cleared), or null on Cancel/Escape. The native date control is
// a documented primitive gap (CLAUDE.md); keeping its DOM here lets toolkit
// apps request a date without touching the DOM themselves.
//
//   const due = await promptDate({ title: 'Due Date', defaultValue: '2003-06-30' });
//   if (due == null) return; // cancelled
//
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
export async function promptDate(
  opts: {
    title?: string;
    defaultValue?: string;
    okLabel?: string;
    cancelLabel?: string;
    parent?: DialogParent;
    /** The owner's lifetime: when it aborts the dialog closes unanswered. */
    signal?: AbortSignal;
  } = {},
): Promise<string | null> {
  const { Box, Input, fg, accent } = await loadToolkit();
  const body = new Box().flexRow().justify("center").padY(4);
  const input = new Input({ bare: true })
    .font("'VT323', monospace")
    .size(16)
    .padX(8)
    .padY(4)
    .bg("var(--bg-input)")
    .color(fg(1))
    .border(accent(0.5));
  input.type("date");
  if (opts.defaultValue != null) input.value(String(opts.defaultValue));
  body.child(input);
  // openDialog focuses the first input field once the dialog is mounted.
  const ok = await customDialog({
    title: opts.title,
    body,
    okLabel: opts.okLabel,
    cancelLabel: opts.cancelLabel,
    parent: opts.parent,
    signal: opts.signal,
  });
  if (!ok) return null;
  return input.getValue();
}

// textFieldDialog — like promptDialog, but for the richer text-input shapes
// promptDialog can't cover: a labeled primary text field PLUS one optional
// secondary field (the toolkit's `Select`). Spin's "New Page" title+format
// dialog hand-rolls near-identical markup today. Resolves `{ value, extra }`
// on OK (`extra` is the secondary field's value, or undefined when
// `extraField` wasn't passed) or `null` on Cancel/Escape/backdrop — same
// dismiss contract as promptDialog.
/** A prompt with a Select beside it (Spin's New Page).
 *  @wren-hidden a promptDialog plus a Select; a script builds that as a Wrench form */
export async function textFieldDialog(
  opts: {
    title?: string;
    label?: string;
    defaultValue?: string;
    placeholder?: string;
    okLabel?: string;
    cancelLabel?: string;
    trim?: boolean;
    parent?: DialogParent;
    /** The owner's lifetime: when it aborts the dialog closes unanswered. */
    signal?: AbortSignal;
    extraField?: {
      label: string;
      defaultValue?: string;
      options: { value: string; label: string }[];
    };
  } = {},
): Promise<{ value: string; extra?: string } | null> {
  const { Box, Label, Span, Input, Select } = await loadToolkit();
  const body = new Box();
  if (opts.label) body.child(new Label().text(opts.label));
  const input = new Input({ bare: true }).flat().w("100%").boxBorder();
  if (opts.placeholder) input.placeholder(opts.placeholder);
  if (opts.defaultValue != null) input.value(String(opts.defaultValue));
  body.child(input);

  let select: { getValue: () => string } | null = null;
  if (opts.extraField) {
    const row = new Box().flexRow().gap(8).mT(10);
    row.child(new Span(opts.extraField.label));
    const sel = new Select(opts.extraField.options);
    if (opts.extraField.defaultValue != null) sel.value(opts.extraField.defaultValue);
    row.child(sel);
    select = sel;
    body.child(row);
  }
  // openDialog focuses + selects the first input field (the text field, which
  // precedes the Select in DOM order) once the dialog is mounted.

  const ok = await customDialog({
    title: opts.title,
    body,
    okLabel: opts.okLabel,
    cancelLabel: opts.cancelLabel,
    parent: opts.parent,
    signal: opts.signal,
  });
  if (!ok) return null;
  const value = opts.trim === false ? input.getValue() : input.getValue().trim();
  return { value, extra: select ? select.getValue() : undefined };
}

// dialogsFor — window-bound dialog helpers. Every dialog a window raises about
// its OWN content should be a SHEET attached to that window (dimmed parent
// body, follows its geometry) rather than a centered screen modal that blocks
// the whole desktop for a question only one window is asking. `openDialog`
// already supports that — it just needs `parent` — but writing `parent:
// cx.window` at every call site is the per-app version of a cross-cutting
// behavior: the next `confirmDialog(...)` someone writes silently defaults
// back to a screen modal. Binding the parent ONCE per view makes the correct
// thing the shortest thing:
//
//   const dlg = dialogsFor(cx.window);
//   if (await dlg.confirm(`Move "${name}" to the Trash?`)) …
//   const next = await dlg.prompt("New name", { defaultValue: name });
//
// This is NOT the "attach to whatever window is focused" fallback `openDialog`
// deliberately refuses — the parent is named explicitly by the view that owns
// it. A caller that genuinely wants a screen modal (a question with no owning
// window, or one arriving unbidden from the network while its window may be
// minimized) keeps calling the bare `alertDialog`/`confirmDialog`/… exports.
//
// Non-view code (a store, a driver, a service) gets the same helpers by
// threading its window in — `dialogsFor(win)` where `win` is the semantic
// Window the operation belongs to — rather than reaching for a global.
export interface WindowDialogs {
  alert(
    message: string,
    opts?: Omit<MessageDialogOptions, "parent">,
  ): ReturnType<typeof alertDialog>;
  /** `dismiss()` closes it as if cancelled, when the question answered itself. */
  confirm(
    message: string,
    opts?: Omit<MessageDialogOptions, "parent">,
  ): Promise<boolean> & { dismiss(): void };
  prompt(
    message: string,
    opts?: Omit<Parameters<typeof promptDialog>[1], "parent">,
  ): Promise<string | null>;
  date(opts?: Omit<Parameters<typeof promptDate>[0], "parent">): Promise<string | null>;
  custom(opts: Omit<Parameters<typeof customDialog>[0], "parent">): ReturnType<typeof customDialog>;
  textField(
    opts?: Omit<Parameters<typeof textFieldDialog>[0], "parent">,
  ): ReturnType<typeof textFieldDialog>;
}

/** Dialog helpers bound to one window.
 *  @wren-hidden a TypeScript convenience; scripts' dialogs are bound to their window already */
export function dialogsFor(parent: DialogParent): WindowDialogs {
  return {
    alert: (message, opts = {}) => alertDialog(message, { ...opts, parent }),
    confirm: (message, opts = {}) => openConfirm(message, { ...opts, parent }),
    prompt: (message, opts = {}) => promptDialog(message, { ...opts, parent }),
    date: (opts = {}) => promptDate({ ...opts, parent }),
    custom: (opts) => customDialog({ ...opts, parent }),
    textField: (opts = {}) => textFieldDialog({ ...opts, parent }),
  };
}
