// System alert / confirm / custom dialogs. Drop-in replacements for
// window.alert and window.confirm with the same return contract (alert
// resolves to void; confirm resolves to boolean), styled to match the
// rest of the chrome. Enter accepts, Escape cancels (or accepts for
// alert), click on the backdrop cancels.
//
//   await alertDialog('Disk full', { title: 'Error' });
//   const ok = await confirmDialog('Discard changes?');
//   const ok = await customDialog({ title: 'Pick one', body: someNode });
//
// Per-window concurrency: each window can host one sheet (tracked on
// win._cbSheet) and there's one full-screen slot (screenDialog). Opening
// a dialog cancels the prior one on the SAME target (same window, or the
// full-screen slot).

import { pushHandler } from "./keyboard.ts";
import { type WindowEl } from "./window-manager/window-el.ts";
import { windowAt } from "../sdk/platform/window.ts";
import { isMobile } from "./mobile.ts";

// Dialogs are now mountWindow windows: a parentless dialog is `modal: true`
// (hosted in a fixed-position toolkit div — see window-manager/dialog-host.js),
// a parented one is `sheet: parentWin`. The frame/chrome comes from the
// window-frame FRAME_CSS rules in sdk/gui/window-surface.ts (`.yore-dialog`/
// `.yore-run-dialog` selectors, epic #420 dialogs PR4); the teardown (host
// removal, dim removal, inert restore) is owned by window-manager/dialog-host.js
// and lands on win._modalTeardown / win._sheetTeardown. This module only adds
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
// built elements (`.cls(...)`) purely as a compatibility hook — base-sheet.js's
// global `user-select:none` reset opts `.yore-dialog-body` back into text
// selection. `customDialog`'s `body` option accepts either a toolkit Widget
// (own construction — the file picker's body is one, shell-migration epic
// #420 picker-family PR-A4) or a raw Node (the sanctioned escape hatch for a
// caller with its own hand-rolled markup — permission prompts, boot-session's
// panels, etc. — that path is unchanged and always will be). A Widget body
// that wants to fill a resizable window rather than shrink-to-fit passes
// `growBody: true` (a fluent flex on this module's OWN bodyBox — see
// `openDialog` — not a stylesheet rule, since a `.yore-dialog-body:has(...)`
// selector can't reach a caller's content that lives in a DIFFERENT shadow
// root than where it'd need to be adopted).
//
// dialog.js sits in main.js's static boot graph (main.js statically imports
// boot-session.js, which statically imports confirmDialog from here), so a
// static top-level `sdk/gui/toolkit.ts` import would break the very first,
// pre-service-worker page load exactly like a static app import would (see
// CLAUDE.md's TypeScript section — raw .ts fails to parse before sw.js has
// claimed the page). Every dialog call happens well after boot (main.js
// awaits `swControlled` before running boot-session.js's own dialog calls;
// every other caller runs later still), so the toolkit is pulled in with a
// memoized dynamic import instead — the same dodge file-picker.js already
// uses for its Tree sidebar.
let toolkitPromise = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../sdk/gui/toolkit.ts"));
}

// Concurrency: one full-screen modal at a time (this slot); one sheet per
// parent window (tracked on parentWin._cbSheet). Each slot holds { reject }.
let screenDialog: { reject: () => void } | null = null;

// A parent window carrying this module's per-window sheet slot. `_cbSheet`
// is required-but-undefinable (not optional) so the field stays in scope on a
// value narrowed back to plain WindowEl.
type DialogParentWin = WindowEl & {
  _cbSheet: { reject: () => void } | null | undefined;
};

/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, extraButtons?: { label: string, value: any }[],
 *           mode?: any, parent?: any,
 *           cancel?: boolean, styles?: any[], windowClass?: string,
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
  styles,
  windowClass,
  growBody = false,
  primaryEnabled = true,
}: {
  title?: string;
  message?: string;
  body?: unknown;
  okLabel?: string;
  cancelLabel?: string;
  extraButtons?: { label: string; value: unknown }[];
  mode?: string;
  parent?: unknown;
  cancel?: boolean;
  styles?: Array<CSSStyleSheet | Promise<CSSStyleSheet>>;
  windowClass?: string;
  growBody?: boolean;
  primaryEnabled?: boolean;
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
  const promise = new Promise((resolve) => {
    const cancelValue = mode === "confirm" || mode === "custom" ? false : undefined;
    const okValue = mode === "confirm" || mode === "custom" ? true : undefined;

    // Resolve the parent window. A dialog is a sheet ONLY when the caller
    // passes an explicit `parent` window — no parent (omitted or null) means
    // a standalone centered modal. There is deliberately NO fallback to the
    // most-recently-focused window: attaching a sheet to whatever happens to
    // be active makes the dialog look like it belongs to an unrelated window.
    // `parent` arrives either as a raw window element (js/ callers) or as the
    // interned `WindowHandle` an app got from `El.closestWindow()`; `windowAt`
    // accepts both and rejects anything that isn't a window frame itself —
    // exactly the old `isWindowEl` guard, handle-aware.
    let parentWin = (windowAt(parent ?? null)?.node().raw ?? null) as DialogParentWin | null;
    // Mobile has no window metaphor — always full-screen, never a sheet.
    const mobile = isMobile();
    if (mobile) parentWin = null;
    if (parentWin && !document.body.contains(parentWin)) {
      parentWin = null;
    }
    // Concurrency: replace any existing dialog on the same target.
    if (parentWin) {
      if (parentWin._cbSheet) parentWin._cbSheet.reject();
    } else if (screenDialog) screenDialog.reject();

    const defaultTitle = mode === "confirm" ? "Confirm" : mode === "custom" ? "" : "Alert";

    // Single settle path: clears the concurrency slot, drops the key handler,
    // disposes the built widget tree, tears down the host/sheet (via the
    // hooks set by mountWindow), resolves. `disposeContent` starts as a
    // no-op — settling can race the async toolkit import/mount below (a
    // second dialog request replaces this one before its widgets exist).
    let settled = false;
    let offKeys: (() => void) | null = null;
    let win: WindowEl | null = null;
    let disposeContent = () => {};
    const slot = { reject: () => resolveWith(cancelValue) };
    function resolveWith(value: unknown) {
      if (settled) return;
      settled = true;
      offKeys?.();
      if (parentWin) {
        if (parentWin._cbSheet === slot) parentWin._cbSheet = null;
      } else if (screenDialog === slot) screenDialog = null;
      // Sheet/modal teardown FIRST, then dispose the widget tree. disposeContent
      // tears down the dialog body — if it runs before the sheet genie captures
      // its texture, the warp animates a blank window (and the open path's
      // sibling race left sheets popping in with no animation). Teardown may
      // return a Promise that resolves when the close animation finishes.
      const sheetTd = win?._sheetTeardown;
      const modalTd = win?._modalTeardown;
      if (win) {
        win._sheetTeardown = undefined;
        win._modalTeardown = undefined;
      }
      const finish = () => {
        disposeContent();
        resolve(value);
      };
      try {
        const tdResult = sheetTd?.() ?? modalTd?.();
        Promise.resolve(tdResult).then(finish, finish);
      } catch {
        finish();
      }
    }
    if (parentWin) parentWin._cbSheet = slot;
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

    // Dynamic imports break the static cycle dialog → app-mount → window-actions
    // → dialog (mountWindow) and the boot-graph hazard above (toolkit.ts).
    // Both are only needed at call time.
    Promise.all([import("./app-mount.ts"), loadToolkit()]).then(([{ mountWindow }, tk]) => {
      const { Box, Button, Widget } = tk;

      // Content — body + optional action row. yore-window wraps these in its
      // <yore-body>; the chrome (titlebar + close) is the window's own.
      const bodyBox = new Box()
        .cls("yore-dialog-body")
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
      if (bodyContent instanceof Widget) bodyBox.child(bodyContent);
      // Boundary (#627): bodyContent is the caller's raw DOM Node — the
      // customDialog "hand-rolled body" escape hatch — so this has to append
      // through the live element, not a Widget API.
      else if (bodyContent) bodyBox.el.appendChild(bodyContent as Node);
      else bodyBox.text(message || "");

      // Action row. Every dialog has at least the primary button; Cancel
      // renders for confirm/custom unless the caller opts out (`cancel:
      // false`) — e.g. an auto-apply dialog with a single "Done" button (the
      // changes already committed live, so there's nothing to cancel).
      const btnsBox = new Box()
        .cls("yore-actions")
        .cls("yore-dialog-buttons")
        .flexRow()
        .justify("end")
        .flexNone()
        .gap(8)
        .padX(12)
        .padB(12);
      if (mobile) {
        btnsBox.padT(12).padX(16).padB("calc(12px + env(safe-area-inset-bottom))").gap(10);
      }
      if ((mode === "confirm" || mode === "custom") && showCancel) {
        const cancelBtn = new Button(cancelLabel || "Cancel")
          .cls("yore-dialog-btn")
          .dialog({ mobile });
        cancelBtn.onClick(() => resolveWith(false));
        btnsBox.child(cancelBtn);
      }
      for (const extra of extraButtons || []) {
        const btn = new Button(extra.label).cls("yore-dialog-btn").dialog({ mobile });
        btn.onClick(() => resolveWith(extra.value));
        btnsBox.child(btn);
      }
      const okBtn = new Button(okLabel || "OK").cls("yore-dialog-btn").cls("primary").dialog({
        primary: true,
        mobile,
      });
      okBtn.onClick(() => resolveWith(okValue));
      btnsBox.child(okBtn);
      okBtnRef = okBtn;
      applyPrimaryEnabled();

      disposeContent = () => {
        bodyBox.dispose();
        btnsBox.dispose();
      };

      return mountWindow({
        app: "dialog",
        title: title || defaultTitle,
        // windowClass tags the yore-window itself (light DOM) so app/picker CSS
        // can size/resize it — :has() on shadow body content can't reach the
        // window across the shadow boundary.
        classNames: windowClass ? `yore-dialog ${windowClass}` : "yore-dialog",
        noMinimize: true,
        noMaximize: true,
        noResize: true,
        noTaskButton: true,
        noActivate: true,
        // This body is built entirely from sdk/gui toolkit widgets (Button
        // etc.), so it needs the SAME base-sheet layering a toolkit window
        // gets from js/gui-app.ts's toolkitApp — without it, base-sheet.js's
        // plain (unlayered) `button`/`button:hover`/`button:active` rules
        // always outrank a toolkit widget's compiled pseudo-state class
        // (ANY unlayered rule beats ANY `@layer`-wrapped one, regardless of
        // specificity — js/app-styles.js's `layeredBaseSheets()` doc comment).
        // The default (non-primary) `.dialog()` face is invisible to this —
        // its values are deliberately identical to base.css's own — but the
        // PRIMARY face (accent .18/.28) genuinely differs, and previously
        // rendered correctly only because the deleted css/yore-dialog.css's
        // `.yore-dialog-btn.primary` rule (also unlayered, but more specific
        // than base.css's bare `button{}`) coincidentally won that fight.
        // Deleting that file exposed the gap (epic #420 dialogs PR4) — this
        // module doesn't go through toolkitApp (it predates the toolkit
        // window lifecycle and mounts directly via mountWindow), but
        // `layeredBase` is a plain mountWindow passthrough field, not a
        // toolkitApp-exclusive one, so opting in directly here is correct.
        layeredBase: true,
        styles: styles || [],
        ...(parentWin ? { sheet: parentWin } : { modal: true }),
        // Boundary (#627): mountWindow's `body` contract is raw DOM nodes —
        // handing it Widgets isn't an option here.
        body: [bodyBox.el, btnsBox.el],
      }).then((w) => {
        win = w as WindowEl;
        if (settled) {
          // Open was cancelled before mount finished — tear down chrome, then
          // drop widgets (same dispose-after-teardown order as resolveWith).
          const sheetTd = win._sheetTeardown;
          const modalTd = win._modalTeardown;
          win._sheetTeardown = undefined;
          win._modalTeardown = undefined;
          Promise.resolve(sheetTd?.() ?? modalTd?.()).finally(() => disposeContent());
          return;
        }
        // Esc / backdrop-click (modal) and parent-gone (sheet) → cancel.
        win._onDialogDismiss = () => resolveWith(cancelValue);
        // Titlebar × → closeWindow → this action.
        win._closeAction = () => resolveWith(cancelValue);
        // Enter accepts; Escape cancels. A sheet only responds while its parent
        // is the active window (so a background sheet doesn't eat the keystroke)
        // — EXCEPT when the parent is a transient no-activate overlay (e.g. Run),
        // which is never `.active` but IS the focus while its sheet is open. The
        // sheet must consume Esc here, or it would fall through to the parent's
        // own Escape handler and close the parent out from under the sheet.
        offKeys = pushHandler("yore-dialog", (e: { key: string }) => {
          if (
            parentWin &&
            !parentWin.classList.contains("active") &&
            !parentWin.hasAttribute("no-activate")
          )
            return false;
          if (e.key === "Escape") {
            resolveWith(cancelValue);
            return true;
          }
          if (e.key === "Enter") {
            resolveWith(okValue);
            return true;
          }
          return false;
        });
        requestAnimationFrame(() => {
          // Boundary (#627): the body may be a caller-supplied raw Node (see
          // above), so the first-field lookup has to be a plain DOM query
          // over possibly-mixed content — there's no Widget to ask.
          const field = bodyBox.el.querySelector("input, textarea, select") as
            | (HTMLElement & { select?: () => void })
            | null;
          if (field) field.focus();
          else okBtn.focus();
          if (field && field.select) field.select();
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
  const dialogPromise = promise as Promise<unknown> & { primary: typeof primaryControl };
  dialogPromise.primary = primaryControl;
  return dialogPromise;
}

export function alertDialog(message: string, opts = {}) {
  const p = openDialog({ ...opts, message, mode: "alert" });
  // Talking Alerts (Speech control panel): announce the alert through the
  // system voice. The module reads its own prefs and no-ops when disabled;
  // dynamic import keeps the tts service out of the dialog path until an
  // alert actually fires. Passing `p` cancels the announcement on dismiss.
  import("./tts/alerts.ts").then((m) => m.announceAlert(message, p)).catch(() => {});
  return p;
}

export function confirmDialog(message: string, opts = {}) {
  return openDialog({ ...opts, message, mode: "confirm" });
}

// customDialog — like confirmDialog but accepts a toolkit Widget or a DOM
// Node as the body instead of plain text. Returns true on OK, false on
// Cancel/Escape/backdrop. Use for pickers, forms, anything that needs richer
// markup than a text message. Pass `cancel: false` for a single-button
// dialog (e.g. an auto-apply form: one "Done" button, no Cancel) — set
// okLabel to taste.
// `body` is a `Widget` (sdk/gui/toolkit.ts — the toolkit path every NEW
// caller should use; its whole tree is disposed when the dialog settles,
// same as a toolkit view's own teardown) or a raw DOM `Node` (the sanctioned
// escape hatch for a hand-rolled body — permission prompts, boot-session —
// that path is unchanged and stays supported indefinitely).
// `styles` adopts extra stylesheets (CSSStyleSheet | Promise) into the
// dialog's shadow root so body markup that needs its own CSS is styled —
// e.g. the file picker still adopts folder-view.js's folderViewSheet() +
// icon-tile.js's iconTileSheet() for the listing's internal DOM, butler its
// settings sheet.
// `windowClass` adds a class to the yore-window itself (light DOM) for sizing /
// making it resizable — the file picker uses it to be a 600×460 resizable
// window instead of a shrink-to-fit dialog.
// `extraButtons` adds buttons between Cancel and OK; each `{ label, value }`
// resolves the dialog with its value (e.g. the script-permission prompt's
// three-way Always / Once / Never).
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
/**
 * @param {{ title?: any, body?: any, okLabel?: any, cancelLabel?: any,
 *           extraButtons?: { label: string, value: any }[],
 *           parent?: any, cancel?: boolean, styles?: any[],
 *           windowClass?: string, growBody?: boolean,
 *           primaryEnabled?: boolean }} [opts]
 */
export function customDialog({
  title,
  body,
  okLabel,
  cancelLabel,
  extraButtons,
  parent = null,
  cancel,
  styles,
  windowClass,
  growBody,
  primaryEnabled,
}: {
  title?: string;
  body?: unknown;
  okLabel?: string;
  cancelLabel?: string;
  extraButtons?: { label: string; value: unknown }[];
  parent?: unknown;
  cancel?: boolean;
  styles?: Array<CSSStyleSheet | Promise<CSSStyleSheet>>;
  windowClass?: string;
  growBody?: boolean;
  primaryEnabled?: boolean;
} = {}) {
  return openDialog({
    title,
    body,
    okLabel,
    cancelLabel,
    extraButtons,
    parent,
    cancel,
    styles,
    windowClass,
    growBody,
    primaryEnabled,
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
//   const p = progressDialog({ title: 'Notepad', message: 'Starting…',
//                              onCancel: () => abort() });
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
// 0..1 bar (setProgress(null) reverts to indeterminate). Returns
// { setMessage(str), setProgress(frac), close() }.
/**
 * @param {{ title?: string, message?: string, cancelLabel?: string,
 *           onCancel?: () => void }} [opts]
 * @returns {{ setMessage: (m: string) => void,
 *             setProgress: (frac: number | null) => void,
 *             close: () => void }}
 */
export function progressDialog({
  title,
  message = "",
  cancelLabel,
  onCancel,
}: {
  title?: string;
  message?: string;
  cancelLabel?: string;
  onCancel?: () => void;
} = {}): {
  setMessage: (m: string) => void;
  setProgress: (frac: number | null) => void;
  close: () => void;
} {
  let settled = false;
  let win: WindowEl | null = null;
  let disposeContent = () => {};
  let labelRef: { text: (s: string) => void } | null = null;
  let barRef: { value: (v: number | null) => unknown } | null = null;
  // Buffer a setProgress() call that lands before the async mount resolves,
  // so an early tick isn't lost (small archives finish fast).
  let pendingFrac: number | null | undefined;
  // Captured from the dynamic window-actions import (static import would cycle:
  // window-actions.js imports confirmDialog from here). destroyWindowGroup
  // removes the floating window WITHOUT re-entering closeWindow → _closeAction.
  let destroyFn: ((w: unknown) => void) | null = null;

  function teardown() {
    if (settled) return;
    settled = true;
    disposeContent();
    if (win && destroyFn) destroyFn(win);
  }
  function doCancel() {
    if (settled) return;
    teardown();
    onCancel?.();
  }

  Promise.all([import("./app-mount.ts"), import("./window-actions.ts"), loadToolkit()]).then(
    ([{ mountWindow }, { destroyWindowGroup }, tk]) => {
      destroyFn = destroyWindowGroup;
      const { Box, Label, Button, Progress } = tk;
      const mobile = isMobile();

      const bodyBox = new Box()
        .cls("yore-dialog-body")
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

      const btnsBox = new Box()
        .cls("yore-actions")
        .cls("yore-dialog-buttons")
        .flexRow()
        .justify("end")
        .flexNone()
        .gap(8)
        .padX(12)
        .padB(12);
      if (mobile) {
        btnsBox.padT(12).padX(16).padB("calc(12px + env(safe-area-inset-bottom))").gap(10);
      }
      const cancelBtn = new Button(cancelLabel || "Cancel")
        .cls("yore-dialog-btn")
        .dialog({ mobile });
      cancelBtn.onClick(() => doCancel());
      btnsBox.child(cancelBtn);

      disposeContent = () => {
        bodyBox.dispose();
        btnsBox.dispose();
      };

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
        layeredBase: true,
        // Boundary (#627): mountWindow's `body` contract is raw DOM nodes.
        body: [bodyBox.el, btnsBox.el],
      }).then((w) => {
        win = w as WindowEl;
        if (settled) {
          // Cancelled/closed before the mount resolved — tear the window down.
          destroyFn?.(win);
          return;
        }
        // Titlebar-× → cancel (destroyWindowGroup in teardown avoids the
        // closeWindow → _closeAction recursion). No global Esc handler: this
        // is a non-modal floating window, so it must not swallow Escape from
        // the rest of the (still-usable) desktop — Cancel / × are the outs.
        win._closeAction = () => doCancel();
      });
    },
  );

  return {
    setMessage(m) {
      message = m;
      labelRef?.text(m);
    },
    // Set the bar to a fraction 0..1 (determinate), or null for the
    // indeterminate marching hatch. Buffered until the async mount resolves.
    setProgress(frac: number | null) {
      pendingFrac = frac;
      barRef?.value(frac == null ? null : frac * 100);
    },
    close() {
      teardown();
    },
  };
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
 * @param {string} message
 * @param {{ title?: string, defaultValue?: string, placeholder?: string,
 *           okLabel?: string, cancelLabel?: string, trim?: boolean,
 *           parent?: any }} [opts]
 * @returns {Promise<string | null>}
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
    parent?: unknown;
  } = {},
): Promise<string | null> {
  const { Box, Label, Input } = await loadToolkit();
  const body = new Box();
  if (message) body.child(new Label().text(message));
  // Bare Input + the `yore-input-flat` face (js/apps/surf/view.ts and
  // js/apps/cards/view.ts use the same recipe): a plain `<input type="text">`
  // styled entirely by the adopted base sheet's `input[type="text"]` rule
  // (font/color/bg/border/padding) plus `.yore-input-flat`'s hover/focus
  // refinements (its own OWN resting-state declarations are lower-specificity
  // than the base type-selector rule and never paint — this reproduces that
  // exactly, not "fixes" it, per CLAUDE.md's "port what painted" rule).
  const input = new Input({ bare: true }).cls("yore-input-flat").w("100%").boxBorder();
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
 * @param {{ title?: string, defaultValue?: string, okLabel?: string,
 *           cancelLabel?: string, parent?: any }} [opts]
 * @returns {Promise<string | null>}
 */
export async function promptDate(
  opts: {
    title?: string;
    defaultValue?: string;
    okLabel?: string;
    cancelLabel?: string;
    parent?: unknown;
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
  input.attr("type", "date");
  if (opts.defaultValue != null) input.value(String(opts.defaultValue));
  body.child(input);
  // openDialog focuses the first input field once the dialog is mounted.
  const ok = await customDialog({
    title: opts.title,
    body,
    okLabel: opts.okLabel,
    cancelLabel: opts.cancelLabel,
    parent: opts.parent,
  });
  if (!ok) return null;
  return input.getValue();
}

// textFieldDialog — like promptDialog, but for the richer text-input shapes
// promptDialog can't cover: a labeled primary text field PLUS one optional
// secondary field (the toolkit's `Select`). Weave's "New Page" title+format
// dialog hand-rolls near-identical markup today. Resolves `{ value, extra }`
// on OK (`extra` is the secondary field's value, or undefined when
// `extraField` wasn't passed) or `null` on Cancel/Escape/backdrop — same
// dismiss contract as promptDialog.
/**
 * @param {{ title?: string, label?: string, defaultValue?: string,
 *           placeholder?: string, okLabel?: string, cancelLabel?: string,
 *           trim?: boolean, parent?: any,
 *           extraField?: { label: string, defaultValue?: string,
 *                          options: { value: string, label: string }[] } }} [opts]
 * @returns {Promise<{ value: string, extra?: string } | null>}
 */
export async function textFieldDialog(
  opts: {
    title?: string;
    label?: string;
    defaultValue?: string;
    placeholder?: string;
    okLabel?: string;
    cancelLabel?: string;
    trim?: boolean;
    parent?: unknown;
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
  const input = new Input({ bare: true }).cls("yore-input-flat").w("100%").boxBorder();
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
  });
  if (!ok) return null;
  const value = opts.trim === false ? input.getValue() : input.getValue().trim();
  return { value, extra: select ? select.getValue() : undefined };
}
