import type * as Toolkit from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { SheetOwnerRetired } from "../../windows/internal/window-presentation-contract.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import {
  closeWindowPresentation,
  setDialogDismiss,
} from "../../windows/internal/window-presentation-state.ts";
import { setWindowCloseAction } from "../../windows/internal/window-policy-state.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
// The system dialog machinery: one window per dialog (a centered screen
// modal, or a sheet on its parent), buttons, Enter/Escape, the per-target
// concurrency slots, and withdrawal when the owner's signal aborts. The public
// dialogs (sdk/system/dialog.ts) and customDialog (re-exported by sdk/system/dialog.ts)
// are built on it.

import { pushHandler } from "../../keyboard.ts";
import type { KeySample } from "../../../platform/input.ts";
import type { Window } from "../../../gui/toolkit.ts";

import { isMobile } from "../../environment/internal/mobile.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { dialogWorkerTransport, type RemoteCustomDialogHandle } from "./transport.ts";

/**
 * A user-resizable dialog: the frame's resize grip, opening at `width` ×
 * `height` and floored at the min sizes. The initial size is REQUIRED — a
 * resizable window that mounts with no width/height gets mountWindow's
 * 600×420 fallback stamped inline a microtask later, which would override
 * whatever the dialog's CSS asked for (shrink-to-fit only skips that
 * fallback for `noResize` windows).
 */
/** A resizable dialog's starting size and its floors, in pixels. */
export type DialogResize = {
  /** The starting width. */
  width: number;
  /** The starting height. */
  height: number;
  /** The narrowest the user may make it. */
  minWidth: number;
  /** The shortest the user may make it. */
  minHeight: number;
};

// Dialogs are now mountWindow windows: a parentless dialog is `modal: true`
// (hosted in a fixed-position toolkit div by the platform renderer),
// a parented one is `sheet: parentWin`. The frame/chrome comes from the
// shared semantic window-frame options; the teardown (host
// removal, dim removal, inert restore) is owned by the platform renderer.
// It lands in the frame handle's modal/sheet policy state. This module only adds
// button/Esc/Enter resolution.
//
// Body construction: the message body, button row, prompt/date fields, and
// textFieldDialog's layout are all built with the sdk/gui toolkit's widgets
// (Box/Button/Input/Select — see sdk/gui/toolkit.ts) rather than
// createElement + hand-written `.yore-dialog-*` styling; every visual property
// is a fluent call, so this module has no CSS dependency at all for its own
// body rendering (the deleted sdk/platform/renderer/dom/styles/yore-dialog.css's `.yore-dialog-body`/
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
let toolkitPromise: Promise<typeof Toolkit> | null = null;
export function loadToolkit() {
  return (toolkitPromise ??= import("../../../gui/toolkit.ts"));
}

function firstSemanticField(root: WidgetNode): WidgetNode | null {
  if (root.kind === "text-field" || root.kind === "text-area") {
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
      const value = widgetKernel(field).state.control.value ?? "";
      field.setTextSelection({ start: 0, end: value.length });
    }
    return true;
  }
  return false;
}

/**
 * What a dialog may be parented to: the semantic `Window` it is a sheet on.
 * `null`/omitted means a centered screen modal.
 */
export type DialogParent = Window | null;

/** A button beside Cancel/OK that resolves the dialog with `value`. */
export interface DialogExtraButton {
  /** The button's label. */
  readonly label: string;
  /** What the dialog answers when it is pressed. */
  readonly value: JsonValue;
  /** Sit at the start of the button row (Help) rather than beside OK. */
  readonly leading?: boolean;
}

// An unreachable parent (unmounted, hidden, on another desktop) degrades to
// a screen modal.
export function sheetIsReachableOn(win: Window): boolean {
  return (
    win.lifecycle === "mounted" &&
    win.isVisible() &&
    !win.isMinimized() &&
    // On its desktop, not merely not closed: a Form whose Unload is running
    // is closed and still a parent ("Save changes?" in its Unload).
    windowSystem(win).onDesktop() &&
    windowSystem(win).isOnCurrentWorkspace()
  );
}

// Concurrency: one full-screen modal at a time (this slot); one sheet per
// parent window. Keep the slot keyed by the semantic handle so dialogs do not
// stamp renderer-private state onto a native frame.
let screenDialog: { reject: () => void } | null = null;
const sheetDialogs = new WeakMap<Window, { reject: () => void }>();

/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, extraButtons?: { label: string, value: any }[],
 *           mode?: any, parent?: any,
 *           cancel?: boolean,
 *           growBody?: boolean, primaryEnabled?: boolean }} opts
 */
export function openDialog({
  title,
  message,
  body: bodyContent,
  okLabel,
  cancelLabel,
  extraButtons,
  mode,
  parent,
  owner,
  cancel: showCancel = true,
  growBody = false,
  edgeToEdge = false,
  primaryEnabled = true,
  resize = null,
  initialFocus = null,
  signal = null,
  modal = true,
}: {
  title?: string;
  message?: string;
  body?: WidgetNode;
  okLabel?: string;
  cancelLabel?: string;
  extraButtons?: DialogExtraButton[];
  mode?: string;
  parent?: DialogParent;
  owner?: DialogParent;
  cancel?: boolean;
  growBody?: boolean;
  edgeToEdge?: boolean;
  primaryEnabled?: boolean;
  resize?: DialogResize | null;
  initialFocus?: WidgetNode | null;
  signal?: AbortSignal | null;
  modal?: boolean;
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
  let mountedWin: Window | null = null;
  const promise = new Promise((resolve, reject) => {
    // The owner is already gone: nothing opens and nothing answers.
    if (signal?.aborted) return;
    const environment = desktopEnvironment();
    const cancelValue = mode === "confirm" || mode === "custom" ? false : undefined;
    const okValue = mode === "confirm" || mode === "custom" ? true : undefined;

    // Resolve the parent window. A dialog is a sheet ONLY when the caller
    // passes an explicit `parent` window — no parent (omitted or null) means
    // a standalone centered modal. There is deliberately NO fallback to the
    // most-recently-focused window: attaching a sheet to whatever happens to
    // be active makes the dialog look like it belongs to an unrelated window.
    let parentWin = parent ?? null;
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
    // A floating dialog is an ordinary window on the screen: nothing dims,
    // the desktop stays usable, and it holds no slot, so it neither replaces
    // nor is replaced by another dialog. A sheet and mobile are never floating.
    const floating = !modal && !parentWin && !mobile;
    // Concurrency: replace any existing dialog on the same target.
    if (parentWin) {
      sheetDialogs.get(parentWin)?.reject();
    } else if (!floating && screenDialog) screenDialog.reject();

    // Untitled: the window it is a sheet on names it (a Wrench form's text,
    // an app's window), as a classic message box takes its program's title;
    // on the screen, what kind of box it is.
    const defaultTitle =
      parentWin?.getTitle() || (mode === "confirm" ? "Confirm" : mode === "custom" ? "" : "Alert");

    // A floating dialog has no sheet or modal presentation to tear down: it
    // is destroyed like progressDialog's window. (Dynamic: windows.ts imports
    // this module's dialogs.)
    const dismissWindow = (w: Window): Promise<unknown> =>
      floating
        ? import("../../windows.ts").then(({ destroyWindowGroup }) => {
            destroyWindowGroup(w);
          })
        : closeWindowPresentation(w);

    // Single settle path: clears the concurrency slot, drops the key handler,
    // and tears down the host/sheet (via the hooks set by mountWindow), whose
    // The semantic Window owns and disposes the mounted widget tree.
    let settled = false;
    let offKeys: (() => void) | null = null;
    let win: Window | null = null;
    let mounting: Promise<Window>;
    const slot = {
      reject: () => {
        resolveWith(cancelValue);
      },
    };
    // Closes the window and frees the slot and keys. Returns the teardown's
    // completion (a sheet's genie runs before the promise it resolves).
    function close(): Promise<unknown> {
      settled = true;
      signal?.removeEventListener("abort", withdraw);
      offKeys?.();
      if (parentWin) {
        if (sheetDialogs.get(parentWin) === slot) sheetDialogs.delete(parentWin);
      } else if (!floating && screenDialog === slot) screenDialog = null;
      // The sheet/modal teardown owns the window widget tree. It must run
      // before resolution so a sheet's genie animation can capture live content.
      return win ? dismissWindow(win) : mounting.then(dismissWindow);
    }

    function resolveWith(value: unknown) {
      if (readLocalStorage("yore.window.presentationDebug") === "1")
        console.debug("[window-presentation] dialog resolve", {
          title,
          settled,
          mounted: win?.lifecycle,
          value,
        });
      if (settled) return;
      const finish = () => {
        resolve(value);
      };
      close().then(() => {
        if (readLocalStorage("yore.window.presentationDebug") === "1")
          console.debug("[window-presentation] dialog closed", {
            title,
            lifecycle: win?.lifecycle,
          });
        finish();
      }, reject);
    }
    // The owner's lifetime ended (its app was killed or quit, a script
    // finished): the dialog goes WITHOUT answering. An answer would resume the
    // dead owner's code — a Cancel at Wrench's startup opens a blank project,
    // which after a kill mounts a window for an app that is no longer running.
    function withdraw() {
      if (settled) return;
      close().catch((error: unknown) => {
        console.error("[dialog] withdrawal cleanup failed:", error);
      });
    }
    signal?.addEventListener("abort", withdraw, { once: true });
    if (parentWin) sheetDialogs.set(parentWin, slot);
    else if (!floating) screenDialog = slot;

    // Wire the primary-button handle. `primaryEnabled` seeds the state a
    // caller wants at open (e.g. the file picker opens with nothing
    // selected → primaryEnabled: false); setEnabled()/accept() are then
    // live for as long as the dialog is open, no matter when the caller
    // invokes them relative to the async mount below.
    let primaryOn = primaryEnabled;
    let okBtnRef: { enabled: (enabled: boolean) => void; focus(): void } | null = null;
    function applyPrimaryEnabled() {
      okBtnRef?.enabled(primaryOn);
    }
    primaryControl.setEnabled = (v: boolean) => {
      primaryOn = v;
      applyPrimaryEnabled();
    };
    primaryControl.accept = () => {
      if (primaryOn) resolveWith(okValue);
    };
    dismiss = () => {
      resolveWith(cancelValue);
    };

    // Dynamic imports break the static cycle dialog → app-mount → window-actions
    // → dialog (mountWindow) and the boot-graph hazard above (toolkit.ts).
    // Both are only needed at call time.
    mounting = Promise.all([import("../../windows/mount.ts"), loadToolkit()]).then(
      ([{ mountWindow }, tk]) => {
        const { Box, Button, accentColor } = tk;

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
        if (edgeToEdge) bodyBox.padX(0).padT(0).padB(0);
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
        // Inset as far from the frame as the body is, so the buttons line up
        // with what the body holds (a tab control's edge, a field's).
        const btnsBox = new Box().flexRow().justify("end").flexNone().gap(8).padX(16).padB(16);
        if (edgeToEdge) btnsBox.padX(12).padT(12).padB(12).borderTop(accentColor(0.35));
        if (mobile) {
          btnsBox.padT(12).padX(16).padBSafeArea(12).gap(10);
        }
        if ((mode === "confirm" || mode === "custom") && showCancel) {
          const cancelBtn = new Button(cancelLabel || "Cancel").dialog({ mobile });
          cancelBtn.onClick(() => {
            resolveWith(false);
          });
          btnsBox.child(cancelBtn);
        }
        for (const extra of extraButtons || []) {
          const btn = new Button(extra.label).dialog({ mobile });
          btn.onClick(() => {
            resolveWith(extra.value);
          });
          if (extra.leading) btnsBox.insert(btn, 0);
          else btnsBox.child(btn);
        }
        // Leading buttons (Help) sit at the start of the row, apart from the
        // decision buttons at the end.
        const leadingCount = (extraButtons || []).filter((extra) => extra.leading).length;
        if (leadingCount) btnsBox.insert(new Box().grow(), leadingCount);
        // Floating questions must not acquire an Enter action for the desktop
        // the user is still working in. Modal dialogs keep their default.
        const okBtn = new Button(okLabel || "OK")
          .dialog({ primary: true, mobile })
          .defaultButton(!floating);
        okBtn.onClick(() => {
          resolveWith(okValue);
        });
        btnsBox.child(okBtn);
        okBtnRef = okBtn;
        applyPrimaryEnabled();

        return mountWindow({
          app: "dialog",
          title: title || defaultTitle,
          dialog: resizable ? "resizable" : "alert",
          noMinimize: true,
          noMaximize: true,
          // Dialogs are fixed-size unless the caller opts into the frame's own
          // resize grip (the file picker). Never CSS `resize: both`: under
          // html-in-canvas hosts the browser's native resizer grows the window
          // ELEMENT but not its host canvas, so the window is clipped at its
          // original size — the grip goes through setFrame and keeps both in
          // step, and it is the OS chrome rather than browser-native chrome.
          // Mobile dialogs fill the work area through shared modal layout, so a
          // grip is meaningless there and an inline width/height would beat
          // the shared mobile frame geometry — leave size to that layout.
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
          ...(parentWin
            ? { sheet: parentWin }
            : floating
              ? // Above ordinary windows, so working on behind it never buries it.
                { center: true, alwaysOnTop: !owner }
              : { modal: true }),
          body: [bodyBox, btnsBox],
        });
      },
    );
    void mounting
      .then((w) => {
        win = w;
        mountedWin = w;
        if (owner && floating && !settled) w.owner(owner);
        if (readLocalStorage("yore.window.presentationDebug") === "1")
          console.debug("[window-presentation] dialog mounted", {
            title,
            settled,
            window: w.name(),
          });
        if (settled) {
          // Open was cancelled before mount finished — tear down chrome, then
          // drop widgets (same dispose-after-teardown order as resolveWith).
          void dismissWindow(win).catch(reject);
          return;
        }
        // Esc / backdrop-click (modal) and parent-gone (sheet) → cancel.
        setDialogDismiss(win, () => {
          resolveWith(cancelValue);
        });
        // Titlebar × → closeWindow → this action.
        setWindowCloseAction(win, () => {
          resolveWith(cancelValue);
        });
        // Enter accepts; Escape cancels. A sheet only responds while its parent
        // is the active window (so a background sheet doesn't eat the keystroke)
        // — EXCEPT when the parent is a transient no-activate overlay (e.g. Run),
        // which is never `.active` but IS the focus while its sheet is open. The
        // sheet must consume Esc here, or it would fall through to the parent's
        // own Escape handler and close the parent out from under the sheet.
        // A floating dialog takes no keys, like progressDialog: it floats over
        // a desktop that is still in use, and a question that arrived unasked
        // must not be answered by an Enter someone was already typing.
        if (!floating)
          offKeys = pushHandler("yore-dialog", (e: KeySample) => {
            if (
              parentWin &&
              !parentWin.isActive() &&
              !widgetKernel(windowFrameNode(parentWin)).state.content.windowFrame?.noActivate
            )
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
        const stopFocus = environment.services.scheduler.frame(() => {
          if (settled || win?.lifecycle !== "mounted") return;
          if (initialFocus) initialFocus.focus();
          else if (!focusFirstDialogField(bodyContent ?? null)) {
            const primaryButton = okBtnRef;
            if (!primaryButton) throw new Error("Mounted dialog is missing its primary button");
            primaryButton.focus();
          }
        });
        win.own(stopFocus);
        win.own(() => {
          if (!settled) resolveWith(cancelValue);
        });
      })
      .catch((error: unknown) => {
        const cancelled = error instanceof SheetOwnerRetired && error.owner === parentWin;
        void close().then(
          () => {
            if (cancelled) resolve(cancelValue);
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Forward the mount rejection unchanged, including non-Error reasons.
            else reject(error);
          },
          (cleanup: unknown) => {
            if (cancelled && cleanup === error) resolve(cancelValue);
            else {
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve rejection identity when cleanup forwards the same failure.
              reject(
                cleanup === error
                  ? error
                  : new AggregateError([error, cleanup], "Dialog mount failed"),
              );
            }
          },
        );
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
    dialogWindow(): Window | null;
  };
  dialogPromise.primary = primaryControl;
  dialogPromise.dismiss = () => {
    dismiss();
  };
  // The dialog's own window once it is mounted: what a dialog opened from
  // inside this one hangs from as a sheet (only one screen modal shows at a
  // time, so a second parentless one would replace this one).
  dialogPromise.dialogWindow = () => mountedWin;
  return dialogPromise;
}

let makeCustomDialog: (opened: ReturnType<typeof openDialog>) => CustomDialog;
let windowOfDialog: (dialog: CustomDialog) => Window | null;

/** A custom dialog's own window once it is mounted (null before, or for a
 *  dialog that never opened): the parent for a sheet opened from inside it.
 *  System-internal; not part of the Dialog service. */
export function customDialogWindow(dialog: CustomDialog): Window | null {
  return windowOfDialog(dialog);
}

/** A dialog around a widget tree: its title, body, buttons and owner. */
export interface CustomDialogOptions {
  /** The dialog's title. */
  title?: string;
  /** The widget tree inside it. */
  body?: WidgetNode;
  /** The OK button's label. */
  okLabel?: string;
  /** The Cancel button's label. */
  cancelLabel?: string;
  /** More buttons, each answering with its value. */
  extraButtons?: DialogExtraButton[];
  /** The window the dialog is a sheet on; none: a centered screen modal. */
  parent?: DialogParent;
  /** Ordinary floating owner; does not make this dialog a sheet. */
  owner?: DialogParent;
  /** Whether there is a Cancel button (default true). */
  cancel?: boolean;
  /** Whether the body fills a resizable dialog. */
  growBody?: boolean;
  /** Let the body meet the dialog edges and separate its padded button row. */
  edgeToEdge?: boolean;
  /** Whether OK starts enabled (default true). */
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
  /** False: a parentless dialog floats as an ordinary window that leaves the
   *  desktop usable, for a question nobody at the desktop asked (default true). */
  modal?: boolean;
}

let makeRemoteCustomDialog: (remote: RemoteCustomDialogHandle) => CustomDialog;

/**
 * An open dialog around a widget tree: wait for its answer, gate or press
 * its OK button, or close it.
 *
 * `customDialog` returns one the moment the dialog opens, so a caller that
 * gates OK on a choice (the file picker) wires it up straight away.
 */
export class CustomDialog {
  static {
    makeCustomDialog = (opened) => new CustomDialog(opened);
    makeRemoteCustomDialog = (remote) => new CustomDialog(null, remote);
    windowOfDialog = (dialog) => dialog.#opened?.dialogWindow() ?? null;
  }
  readonly #opened: ReturnType<typeof openDialog> | null;
  readonly #remote: RemoteCustomDialogHandle | null;

  private constructor(
    opened: ReturnType<typeof openDialog> | null,
    remote: RemoteCustomDialogHandle | null = null,
  ) {
    this.#opened = opened;
    this.#remote = remote;
  }

  /** Waits until the user answers: true for OK, false for Cancel (or Escape), or the value of the extra button pressed. */
  result(): Promise<JsonValue> {
    if (this.#remote) return this.#remote.result();
    return this.#opened as Promise<JsonValue>;
  }

  /** Enables or disables the OK button (and Enter, which presses it). */
  setPrimaryEnabled(enabled: boolean): void {
    if (this.#remote) {
      this.#remote.setPrimaryEnabled(enabled);
      return;
    }
    this.#opened?.primary.setEnabled(enabled);
  }

  /** Presses OK, as the user would; nothing while it is disabled. */
  accept(): void {
    if (this.#remote) {
      this.#remote.accept();
      return;
    }
    this.#opened?.primary.accept();
  }

  /** Closes the dialog as if cancelled (an answer that came some other way). */
  dismiss(): void {
    if (this.#remote) {
      this.#remote.dismiss();
      return;
    }
    this.#opened?.dismiss();
  }
}

/**
 * Shows a dialog around a widget tree, and returns it open.
 *
 * Wait for the answer with `result()`: true on OK, false on Cancel, Escape
 * or a click outside. `cancel: false` leaves one button (an auto-apply
 * form's Done); `extraButtons` adds more between Cancel and OK, each
 * answering with its value (`leading: true` puts one at the start of the
 * row). `primaryEnabled: false` starts OK disabled until
 * `setPrimaryEnabled(true)`. `growBody` flexes the body to fill a resizable
 * dialog (`resize` gives the size floors); `initialFocus` is the widget the
 * keys drive first. The body's whole tree is disposed when the dialog
 * settles. `resize` supplies shared frame size constraints (the file picker's
 * 600×460).
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * import "gui/toolkit" for Box, Text, Input
 * var name = Input.new().value("Ada")
 * var dialog = Dialog.custom({
 *   "title": "Hello",
 *   "body": Box.new().flow("column").gap(6).children([Text.new("Who are you?"), name])
 * })
 * if (dialog.result() == true) System.print("Hello, %(name.value)!") //> Hello, Ada!
 * ```
 *
 * @wren-name custom
 */
export function customDialog({
  title,
  body,
  okLabel,
  cancelLabel,
  extraButtons,
  parent = null,
  owner,
  cancel,
  growBody,
  edgeToEdge,
  primaryEnabled,
  resize,
  initialFocus,
  signal,
  modal,
}: CustomDialogOptions = {}): CustomDialog {
  const remote = dialogWorkerTransport();
  if (remote?.custom) {
    return makeRemoteCustomDialog(
      remote.custom({
        title,
        body,
        okLabel,
        cancelLabel,
        extraButtons,
        parent,
        owner,
        cancel,
        growBody,
        edgeToEdge,
        primaryEnabled,
        resize,
        initialFocus,
        signal,
        modal,
      }),
    );
  }
  return makeCustomDialog(
    openDialog({
      title,
      body,
      okLabel,
      cancelLabel,
      extraButtons,
      parent,
      owner,
      cancel,
      growBody,
      edgeToEdge,
      primaryEnabled,
      resize,
      initialFocus,
      signal,
      modal,
      mode: "custom",
    }),
  );
}
