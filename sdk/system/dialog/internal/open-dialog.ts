// The system dialog machinery built on Window.showDialog (and Window.show for
// non-modal floating questions). Body framing, button row, default titles,
// primary-button gating, and the CustomDialog handle live here; initial focus,
// Enter/Escape, close box, backdrop press, replacement slots, and owner
// lifetime handling are shared by every Window.

import type * as Toolkit from "../../../gui/toolkit.ts";
import type { Widget, Window } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { noteQuestion } from "../../../gui/internal/open-questions.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { whenReadable } from "./in-front.ts";
import { markPermission } from "./permission-questions.ts";
import { sheetIsReachableOn } from "../../windows/internal/sheet-reachability.ts";
import { topSheet } from "../../windows/internal/window-presentation-state.ts";

/**
 * A user-resizable dialog: the frame's resize grip, opening at `width` ×
 * `height` and floored at the min sizes.
 */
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

// The toolkit import is memoized and resolved only when a dialog is opened.
let toolkitPromise: Promise<typeof Toolkit> | null = null;
export function loadToolkit() {
  return (toolkitPromise ??= import("../../../gui/toolkit.ts"));
}

/** How wide a dialog of its own gets for its buttons, five of them on a line. */
const BUTTONS_WIDTH = 640;
/** How wide what it says gets, for lines that read well. */
const COLUMN = 438;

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
  /** What it does beyond its label, for whoever points at it. */
  readonly tooltip?: string;
}

export function openDialog({
  title,
  message,
  body: bodyContent,
  okLabel,
  cancelLabel,
  extraButtons,
  mode,
  parent,
  over = false,
  owner,
  cancel: showCancel = true,
  growBody = false,
  edgeToEdge = false,
  primaryEnabled = true,
  resize = null,
  initialFocus = null,
  signal = null,
  modal = true,
  agree = [],
  grants = agree.length > 0,
  takenAway,
  destructive = false,
  defaultButton = destructive ? "cancel" : "ok",
  defaultExtra,
}: {
  title?: string;
  message?: string;
  body?: WidgetNode;
  okLabel?: string;
  cancelLabel?: string;
  extraButtons?: DialogExtraButton[];
  mode?: string;
  parent?: DialogParent;
  /** On the sheet that is open there (see CustomDialogOptions). */
  over?: boolean;
  owner?: DialogParent;
  cancel?: boolean;
  growBody?: boolean;
  edgeToEdge?: boolean;
  primaryEnabled?: boolean;
  resize?: DialogResize | null;
  initialFocus?: WidgetNode | null;
  signal?: AbortSignal | null;
  modal?: boolean;
  /** The buttons that agree, by label (see CustomDialogOptions). */
  agree?: readonly string[];
  /** Its answer gives a permission: only whoever is at the computer answers it
   *  (permission-questions.ts). A question with `agree` is one. */
  grants?: boolean;
  /** Such a question is taken away by someone who does not sit here. Its
   *  `signal` closes it then: it has no answer. */
  takenAway?: (() => void) | undefined;
  /** OK destroys something for good: Enter and the first focus are Cancel's. */
  destructive?: boolean;
  /** The button Enter presses, which has the focus and looks chosen when the
   *  dialog opens. "none" for a question whose OK gives something away. */
  defaultButton?: "ok" | "cancel" | "none";
  /** One of the extra buttons as that, by its label (with "none"). */
  defaultExtra?: string | undefined;
}) {
  const primaryControl = {
    setEnabled(_enabled: boolean) {},
    accept() {},
    /** Gives OK the keyboard: Enter presses it, and Escape too where there is
     *  no Cancel. */
    takeKeys() {},
  };
  let dismiss = () => {};
  let mountedWin: Window | null = null;
  let tellShown = (_win: Window) => {};
  const shown = new Promise<Window>((resolve) => {
    tellShown = resolve;
  });

  const promise = new Promise((resolve, reject) => {
    // The owner is already gone: nothing opens and nothing answers.
    if (signal?.aborted) return;
    const environment = desktopEnvironment();
    const cancelValue = mode === "confirm" || mode === "custom" ? false : undefined;
    const okValue = mode === "confirm" || mode === "custom" ? true : undefined;

    const mobile = isMobile();
    const place = parent && over ? topSheet(parent) : parent;
    const parentWin = place && sheetIsReachableOn(place) ? place : null;
    const resizable = mobile ? null : resize;
    const fullScreenDialog = mobile && (growBody || !!resize);
    const floating = !modal && !parentWin && !mobile;
    const defaultTitle =
      parentWin?.getTitle() || (mode === "confirm" ? "Confirm" : mode === "custom" ? "" : "Alert");

    let primaryOn = primaryEnabled;
    const primaryWaits = agree.includes(okLabel || "OK");
    let readable = false;
    let okBtnRef: { enabled: (enabled: boolean) => void } | null = null;
    let win: Window | null = null;
    let explicitResult: { readonly value: unknown } | null = null;
    let earlyClose: { readonly value: unknown } | null = null;
    let floatingSettled = false;

    const closeWith = (value: unknown) => {
      if (signal?.aborted) return;
      if (!explicitResult) explicitResult = { value };
      if (!win) {
        earlyClose = { value };
        return;
      }
      const closing = win.close((value === undefined ? null : value) as JsonValue);
      if (floating) {
        void closing.then(() => {
          if (!floatingSettled && !signal?.aborted) {
            floatingSettled = true;
            resolve(explicitResult ? explicitResult.value : cancelValue);
          }
        }, reject);
      }
    };

    primaryControl.setEnabled = (v: boolean) => {
      primaryOn = v;
      okBtnRef?.enabled(v && (readable || !primaryWaits));
    };
    primaryControl.accept = () => {
      if (primaryOn && (readable || !primaryWaits)) closeWith(okValue);
    };
    dismiss = () => {
      closeWith(cancelValue);
    };

    void loadToolkit()
      .then(async (tk) => {
        if (signal?.aborted) return;
        if (earlyClose) {
          resolve(earlyClose.value);
          return;
        }
        const { Box, Button, Window: ToolkitWindow, accentColor } = tk;

        const bodyBox = new Box()
          .selectable()
          .padX(16)
          .padT(16)
          .padB(18)
          .size(17)
          .lineHeight(1.3)
          .preWrap();
        if (edgeToEdge) bodyBox.padX(0).padT(0).padB(0);
        if (mobile) {
          bodyBox.flex(fullScreenDialog ? "1 1 auto" : "0 1 auto").minH(0);
          if (!growBody) bodyBox.scrollY();
          if (!edgeToEdge) bodyBox.padX(20).padY(fullScreenDialog ? 20 : 16);
        }
        if (growBody) bodyBox.flexCol().grow().minH(0);
        // A row of buttons may make the dialog wider; what it says does not.
        if (!mobile && !resizable && !parentWin) bodyBox.maxW(COLUMN);
        if (bodyContent) bodyBox.child(bodyContent);
        else {
          bodyBox.text(message || "").wrapAnywhere();
          // (As wide as a line that is still read well, not as the screen.)
          if (!mobile && parentWin) bodyBox.maxW(520);
        }

        const hasCancel = (mode === "confirm" || mode === "custom") && showCancel;
        const extras = extraButtons || [];
        const totalButtons = (hasCancel ? 1 : 0) + extras.length + 1;
        const stackedMobile = mobile && totalButtons >= 3;

        const btnsBox = new Box().flexNone().gap(8).padX(16).padB(16);
        if (stackedMobile) {
          btnsBox.flexCol().items("stretch").padT(12).padX(16).padBSafeArea(12).gap(8);
          if (edgeToEdge) btnsBox.borderTop(accentColor(0.35));
        } else {
          // Where they do not fit on one line, they take another.
          btnsBox.flexRow().justify("end").flexWrap("wrap");
          if (edgeToEdge) btnsBox.padX(12).padT(12).padB(12).borderTop(accentColor(0.35));
          if (mobile) {
            btnsBox.padT(12).padX(16).padBSafeArea(12).gap(10);
          }
        }

        const okBtn = new Button(okLabel || "OK")
          .dialog({ primary: defaultButton === "ok", mobile })
          .defaultButton(defaultButton === "ok" && !floating);
        okBtn.onClick(() => {
          closeWith(okValue);
        });
        okBtnRef = okBtn;
        okBtn.enabled(primaryOn && !primaryWaits);

        primaryControl.takeKeys = () => {
          if (hasCancel) okBtn.defaultButton(true);
          else okBtn.cancelButton(true);
          okBtn.focus();
        };

        const cancelBtn = hasCancel
          ? new Button(cancelLabel || "Cancel")
              .cancelButton(true)
              // As the default it leaves Escape to the close box: the same answer.
              .dialog({ mobile, ...(defaultButton === "cancel" ? { primary: true } : {}) })
              .onClick(() => {
                closeWith(false);
              })
          : null;

        const extraPairs = extras.map((extra) => {
          const btn = new Button(extra.label)
            .dialog({ mobile, primary: extra.label === defaultExtra })
            .defaultButton(extra.label === defaultExtra && !floating)
            .enabled(!agree.includes(extra.label));
          if (extra.tooltip) btn.tooltip(extra.tooltip);
          btn.onClick(() => {
            closeWith(extra.value);
          });
          return { extra, btn };
        });

        if (stackedMobile) {
          btnsBox.child(okBtn);
          for (const { extra, btn } of extraPairs) {
            if (!extra.leading) btnsBox.child(btn);
          }
          if (cancelBtn) btnsBox.child(cancelBtn);
          for (const { extra, btn } of extraPairs) {
            if (extra.leading) btnsBox.child(btn);
          }
        } else {
          if (mobile && totalButtons === 2) {
            cancelBtn?.flex("1 1 120px");
            okBtn.flex("1 1 120px");
            for (const { btn } of extraPairs) btn.flex("1 1 120px");
          }
          if (cancelBtn) btnsBox.child(cancelBtn);
          for (const { extra, btn } of extraPairs) {
            if (extra.leading) btnsBox.insert(btn, 0);
            else btnsBox.child(btn);
          }
          const leadingCount = extras.filter((extra) => extra.leading).length;
          if (leadingCount) btnsBox.insert(new Box().grow(), leadingCount);
          btnsBox.child(okBtn);
        }

        const dialogTitle = title || defaultTitle;
        const dialogWin = new ToolkitWindow({
          frame: {
            name: dialogTitle || "dialog",
            label: dialogTitle,
            dialog: resizable || fullScreenDialog ? "resizable" : "alert",
            noMinimize: true,
            noMaximize: true,
            noCollapse: true,
            noResize: !resizable,
            maxWidth: BUTTONS_WIDTH,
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
            ...(floating ? { alwaysOnTop: !owner } : {}),
            mobile,
          },
        })
          .child(bodyBox)
          .child(btnsBox);
        if (initialFocus) dialogWin.initialFocus(initialFocus as Widget);
        // A question that opened by itself, and whose OK agrees to nothing:
        // that is what the keys press, once the user goes to it.
        else if (floating && agree.length && !primaryWaits && !hasCancel) {
          okBtn.cancelButton(true);
          dialogWin.initialFocus(okBtn);
        }
        if (grants) {
          await markPermission(dialogWin, windowSystem(dialogWin).frameId(), takenAway);
          // Called off, or answered, while the desktop was told.
          const early = earlyClose as { readonly value: unknown } | null;
          if (signal?.aborted || early) {
            dialogWin.dispose();
            if (early) resolve(early.value);
            return;
          }
        }
        win = dialogWin;
        mountedWin = dialogWin;
        if (agree.length) {
          // No window may cover what a question about permission says.
          windowSystem(dialogWin).markQuestion();
          whenReadable(dialogWin, { floats: floating }, (now) => {
            readable = now;
            primaryControl.setEnabled(primaryOn);
            for (const { extra, btn } of extraPairs)
              if (agree.includes(extra.label)) btn.enabled(now);
          });
        }

        if (floating) {
          dialogWin.startPosition("center");
          dialogWin.onCloseRequest(() => {
            closeWith(cancelValue);
          });
          dialogWin.own(() => {
            if (!floatingSettled && !signal?.aborted) {
              floatingSettled = true;
              resolve(explicitResult ? explicitResult.value : cancelValue);
            }
          });
          await dialogWin.show(null, signal ?? undefined, undefined, undefined, environment);
          if (owner && !dialogWin.isClosed() && dialogWin.lifecycle === "mounted") {
            dialogWin.owner(owner);
          }
          tellShown(dialogWin);
          return;
        }

        const raw = await dialogWin.showDialog(
          null,
          parentWin,
          environment,
          undefined,
          undefined,
          signal ?? undefined,
        );
        if (signal?.aborted) return;
        resolve(explicitResult ? explicitResult.value : raw === null ? cancelValue : raw);
      })
      .catch((error: unknown) => {
        // One that failed to show is gone, and what it was marked as with it.
        try {
          win?.dispose();
        } finally {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
  });

  const dialogPromise = promise as Promise<unknown> & {
    primary: typeof primaryControl;
    dismiss(): void;
    dialogWindow(): Window | null;
  };
  if (modal || parent) noteQuestion(parent, promise, { signal });
  dialogPromise.primary = primaryControl;
  dialogPromise.dismiss = () => {
    dismiss();
  };
  dialogPromise.dialogWindow = () => mountedWin;
  return Object.assign(dialogPromise, { shown });
}

let makeCustomDialog: (opened: ReturnType<typeof openDialog>) => CustomDialog;
let windowOfDialog: (dialog: CustomDialog) => Window | null;
let shownDialog: (dialog: CustomDialog) => Promise<Window>;
let takeDialogKeys: (dialog: CustomDialog) => void;

/** A custom dialog's own window once it is mounted (null before, or for a
 *  dialog that never opened): the parent for a sheet opened from inside it.
 *  System-internal; not part of the Dialog service. */
export function customDialogWindow(dialog: CustomDialog): Window | null {
  return windowOfDialog(dialog);
}

/** Brings a floating question (`modal: false`) to the user once it is up, and
 *  the keyboard to it: by itself it comes in front and hears no key, for the
 *  user may be typing. For one the user's own request led to. `then` has its
 *  window. */
export function bringDialogForward(dialog: CustomDialog, then?: (win: Window) => void): void {
  void shownDialog(dialog).then((win) => {
    if (win.lifecycle !== "mounted") return;
    win.activate();
    takeDialogKeys(dialog);
    then?.(win);
  });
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
  /** It lies on the sheet that is open on `parent`, instead of closing that
   *  one and taking its place. */
  over?: boolean;
  /** Ordinary floating owner; does not make this dialog a sheet. */
  owner?: DialogParent;
  /** Whether there is a Cancel button (default true). */
  cancel?: boolean;
  /** Whether OK destroys something that cannot be brought back: Enter and the
   *  first focus are then Cancel's. */
  destructive?: boolean;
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
  /** For a question that something else than the user's own act opened (a page,
   *  a script, another computer): the labels of the buttons that agree. They
   *  are greyed until the dialog has been in front for a second, and again each
   *  time it comes back to the front, so no click or key meant for something
   *  else agrees. */
  agree?: readonly string[];
}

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
    windowOfDialog = (dialog) => dialog.#opened.dialogWindow();
    shownDialog = (dialog) => dialog.#opened.shown;
    takeDialogKeys = (dialog) => {
      dialog.#opened.primary.takeKeys();
    };
  }
  readonly #opened: ReturnType<typeof openDialog>;

  private constructor(opened: ReturnType<typeof openDialog>) {
    this.#opened = opened;
  }

  /** Waits until the user answers: true for OK, false for Cancel (or Escape), or the value of the extra button pressed. */
  result(): Promise<JsonValue> {
    return this.#opened as Promise<JsonValue>;
  }

  /** Enables or disables the OK button (and Enter, which presses it). */
  setPrimaryEnabled(enabled: boolean): void {
    this.#opened.primary.setEnabled(enabled);
  }

  /** Presses OK, as the user would; nothing while it is disabled. */
  accept(): void {
    this.#opened.primary.accept();
  }

  /** Closes the dialog as if cancelled (an answer that came some other way). */
  dismiss(): void {
    this.#opened.dismiss();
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
  over,
  owner,
  cancel,
  destructive,
  growBody,
  edgeToEdge,
  primaryEnabled,
  resize,
  initialFocus,
  signal,
  modal,
  agree,
}: CustomDialogOptions = {}): CustomDialog {
  return makeCustomDialog(
    openDialog({
      title,
      body,
      okLabel,
      cancelLabel,
      extraButtons,
      parent,
      over,
      owner,
      cancel,
      destructive,
      growBody,
      edgeToEdge,
      primaryEnabled,
      resize,
      initialFocus,
      signal,
      modal,
      agree,
      mode: "custom",
    }),
  );
}

/** `customDialog` for a question whose answer gives a permission. */
export const permissionDialog = (
  options: CustomDialogOptions & { readonly takenAway?: (() => void) | undefined },
): CustomDialog => makeCustomDialog(openDialog({ ...options, mode: "custom", grants: true }));

/** `confirmDialog` for one. */
export const confirmPermission = (
  message: string,
  options: Pick<
    CustomDialogOptions,
    "title" | "okLabel" | "cancelLabel" | "parent" | "signal"
  > = {},
): Promise<boolean> =>
  openDialog({ ...options, message, mode: "confirm", grants: true }).then((ok) => ok === true);
