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

import { pushHandler } from "./keyboard.js";
import { activeWindow } from "./window-manager/index.js";
import { isWindowEl } from "./window-manager/window-el.js";
import { importCss } from "./css-import.js";

// Dialogs are now mountWindow windows: a parentless dialog is `modal: true`
// (hosted in a native <dialog> for backdrop/focus-trap/Esc), a parented one
// is `sheet: parentWin` (attached + dims the parent). The frame/chrome comes
// from cb-window; the teardown (host removal, dim removal, inert restore) is
// owned by window-manager/dialog-host.js and lands on win._modalTeardown /
// win._sheetTeardown. This module only adds button/Esc/Enter resolution.
//
// Body styling under shadow-DOM isolation: a dialog's body renders inside the
// window's shadow root, so the global cb-dialog.css (which styles the
// light-DOM chrome: .cb-modal-host, cb-window.cb-dialog, the sheet dim) can't
// reach .cb-dialog-body / .cb-dialog-buttons / .cb-dialog-btn there. We adopt
// cb-dialog.css into every dialog shadow via `styles`. Callers whose body has
// its own markup (the file picker, butler's settings) pass their own sheet in
// `styles` the same way — exactly how any isolated app declares CSS.
const dialogSheet = importCss(import.meta.url, "../css/cb-dialog.css");
//
// Concurrency: one full-screen modal at a time (this slot); one sheet per
// parent window (tracked on parentWin._cbSheet). Each slot holds { reject }.
/** @type {any} */
let screenDialog = null;

/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, extraButtons?: { label: string, value: any }[],
 *           mode?: any, parent?: any,
 *           cancel?: boolean, styles?: any[], windowClass?: string }} opts
 */
function openDialog({
  title,
  message,
  body: bodyNode,
  okLabel,
  cancelLabel,
  extraButtons,
  mode,
  parent,
  cancel: showCancel = true,
  styles,
  windowClass,
}) {
  return new Promise((resolve) => {
    const cancelValue = mode === "confirm" || mode === "custom" ? false : undefined;
    const okValue = mode === "confirm" || mode === "custom" ? true : undefined;

    // Resolve the parent window. Explicit `parent` wins — including an
    // explicit `null`, which forces a centered screen modal (use when the
    // dialog isn't "about" the active window, e.g. a refusal to launch).
    // When `parent` is omitted entirely, fall back to the active window.
    // A connected window → sheet; otherwise full-screen modal.
    let parentWin = parent === undefined ? activeWindow() : parent;
    // Mobile has no window metaphor — always full-screen, never a sheet.
    if (document.documentElement.classList.contains("mobile")) parentWin = null;
    if (parentWin && (!isWindowEl(parentWin) || !document.body.contains(parentWin))) {
      parentWin = null;
    }
    // Concurrency: replace any existing dialog on the same target.
    if (parentWin) {
      if (parentWin._cbSheet) parentWin._cbSheet.reject();
    } else if (screenDialog) screenDialog.reject();

    const defaultTitle = mode === "confirm" ? "Confirm" : mode === "custom" ? "" : "Alert";

    // Content — body + optional action row. cb-window wraps these in its
    // <cb-body>; the chrome (titlebar + close) is the window's own.
    const bodyEl = document.createElement("div");
    bodyEl.className = "cb-dialog-body";
    if (bodyNode) bodyEl.appendChild(bodyNode);
    else bodyEl.textContent = message || "";
    const content = [bodyEl];

    // Action row. Every dialog has at least the primary button; Cancel renders
    // for confirm/custom unless the caller opts out (`cancel: false`) — e.g. an
    // auto-apply dialog with a single "Done" button (the changes already
    // committed live, so there's nothing to cancel).
    const btns = document.createElement("div");
    btns.className = "cb-actions cb-dialog-buttons";
    if ((mode === "confirm" || mode === "custom") && showCancel) {
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "cb-dialog-btn";
      cancelBtn.textContent = cancelLabel || "Cancel";
      cancelBtn.addEventListener("click", () => resolveWith(false));
      btns.appendChild(cancelBtn);
    }
    for (const extra of extraButtons || []) {
      const btn = document.createElement("button");
      btn.className = "cb-dialog-btn";
      btn.textContent = extra.label;
      btn.addEventListener("click", () => resolveWith(extra.value));
      btns.appendChild(btn);
    }
    const ok = document.createElement("button");
    ok.className = "cb-dialog-btn primary";
    ok.textContent = okLabel || "OK";
    ok.addEventListener("click", () => resolveWith(okValue));
    btns.appendChild(ok);
    content.push(btns);

    // Single settle path: clears the concurrency slot, drops the key handler,
    // tears down the host/sheet (via the hooks set by mountWindow), resolves.
    let settled = false;
    let offKeys = /** @type {null | (() => void)} */ (null);
    let win = /** @type {any} */ (null);
    const slot = { reject: () => resolveWith(cancelValue) };
    function resolveWith(value) {
      if (settled) return;
      settled = true;
      offKeys?.();
      if (parentWin) {
        if (parentWin._cbSheet === slot) parentWin._cbSheet = null;
      } else if (screenDialog === slot) screenDialog = null;
      win?._sheetTeardown?.();
      win?._modalTeardown?.();
      resolve(value);
    }
    if (parentWin) parentWin._cbSheet = slot;
    else screenDialog = slot;

    // Dynamic import breaks the static cycle dialog → app-mount → window-actions
    // → dialog. mountWindow is only needed at call time, so this is safe.
    import("./app-mount.js")
      .then(({ mountWindow }) =>
        mountWindow({
          app: "dialog",
          title: title || defaultTitle,
          // windowClass tags the cb-window itself (light DOM) so app/picker CSS
          // can size/resize it — :has() on shadow body content can't reach the
          // window across the shadow boundary.
          classNames: windowClass ? `cb-dialog ${windowClass}` : "cb-dialog",
          noMinimize: true,
          noMaximize: true,
          noResize: true,
          noTaskButton: true,
          noActivate: true,
          styles: [dialogSheet, ...(styles || [])],
          ...(parentWin ? { sheet: parentWin } : { modal: true }),
          body: content,
        }),
      )
      .then((w) => {
        win = w;
        if (settled) {
          win._sheetTeardown?.();
          win._modalTeardown?.();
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
        offKeys = pushHandler("cb-dialog", (e) => {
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
          const field = /** @type {HTMLElement|null} */ (
            bodyEl.querySelector("input, textarea, select")
          );
          (field || ok || win).focus?.();
          if (field && /** @type {any} */ (field).select) /** @type {any} */ (field).select();
        });
      });
  });
}

export function alertDialog(message, opts = {}) {
  const p = openDialog({ ...opts, message, mode: "alert" });
  // Talking Alerts (Speech control panel): announce the alert through the
  // system voice. The module reads its own prefs and no-ops when disabled;
  // dynamic import keeps the tts service out of the dialog path until an
  // alert actually fires. Passing `p` cancels the announcement on dismiss.
  import("./tts/alerts.js").then((m) => m.announceAlert(message, p)).catch(() => {});
  return p;
}

export function confirmDialog(message, opts = {}) {
  return openDialog({ ...opts, message, mode: "confirm" });
}

// customDialog — like confirmDialog but accepts a DOM Node as the body
// instead of plain text. Returns true on OK, false on Cancel/Escape/
// backdrop. Use for pickers, forms, anything that needs richer markup
// than a text message. Pass `cancel: false` for a single-button dialog (e.g.
// an auto-apply form: one "Done" button, no Cancel) — set okLabel to taste.
// `styles` adopts extra stylesheets (CSSStyleSheet | Promise) into the
// dialog's shadow root so body markup that needs its own CSS is styled —
// e.g. the file picker passes cb-file-picker.css, butler its settings sheet.
// `windowClass` adds a class to the cb-window itself (light DOM) for sizing /
// making it resizable — the file picker uses it to be a 600×460 resizable
// window instead of a shrink-to-fit dialog.
// `extraButtons` adds buttons between Cancel and OK; each `{ label, value }`
// resolves the dialog with its value (e.g. the script-permission prompt's
// three-way Always / Once / Never).
//
// `parent` defaults to a CENTERED MODAL (null), NOT the active window. A
// custom dialog is usually a system-level surface (picker, Open With, form)
// that isn't "about" whatever window happens to be focused — silently
// sheeting it onto a random active window is a footgun. Callers that DO want
// a sheet attached to a specific window opt in explicitly with
// `parent: someWin`. (alert/confirm/prompt keep the activeWindow() default —
// a yes/no prompt usually IS about the active window.)
/**
 * @param {{ title?: any, body?: any, okLabel?: any, cancelLabel?: any,
 *           extraButtons?: { label: string, value: any }[],
 *           parent?: any, cancel?: boolean, styles?: any[],
 *           windowClass?: string }} [opts]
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
    mode: "custom",
  });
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
export async function promptDialog(message, opts = {}) {
  const body = document.createElement("div");
  body.className = "cb-prompt-body";
  if (message) {
    const label = document.createElement("div");
    label.className = "cb-prompt-label";
    label.textContent = message;
    body.appendChild(label);
  }
  const input = document.createElement("input");
  input.type = "text";
  input.className = "cb-input-flat";
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.defaultValue != null) input.value = String(opts.defaultValue);
  input.style.width = "100%";
  input.style.boxSizing = "border-box";
  body.appendChild(input);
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
  const value = opts.trim === false ? input.value : input.value.trim();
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
export async function promptDate(opts = {}) {
  const body = document.createElement("div");
  body.style.cssText = "display:flex;justify-content:center;padding:4px 0;";
  const input = document.createElement("input");
  input.type = "date";
  input.style.cssText =
    "background:var(--bg-input);color:rgb(var(--c-fg));" +
    "border:1px solid rgb(var(--c-accent) / 0.5);" +
    "font-family:'VT323', monospace;font-size:16px;padding:4px 8px;";
  if (opts.defaultValue != null) input.value = String(opts.defaultValue);
  body.appendChild(input);
  setTimeout(() => input.focus(), 0);
  const ok = await customDialog({
    title: opts.title,
    body,
    okLabel: opts.okLabel,
    cancelLabel: opts.cancelLabel,
    parent: opts.parent,
  });
  if (!ok) return null;
  return input.value;
}

// textFieldDialog — like promptDialog, but for the richer text-input shapes
// promptDialog can't cover: a labeled primary text field PLUS one optional
// secondary field (a <cb-select> of choices). Weave's "New Page" title+format
// dialog and Stickies' rename dialog hand-roll this today with near-identical
// `.cb-prompt-body` markup. Resolves `{ value, extra }` on OK (`extra` is the
// secondary field's value, or undefined when `extraField` wasn't passed) or
// `null` on Cancel/Escape/backdrop — same dismiss contract as promptDialog.
/**
 * @param {{ title?: string, label?: string, defaultValue?: string,
 *           placeholder?: string, okLabel?: string, cancelLabel?: string,
 *           trim?: boolean, parent?: any,
 *           extraField?: { label: string, defaultValue?: string,
 *                          options: { value: string, label: string }[] } }} [opts]
 * @returns {Promise<{ value: string, extra?: string } | null>}
 */
export async function textFieldDialog(opts = {}) {
  const body = document.createElement("div");
  body.className = "cb-prompt-body";
  if (opts.label) {
    const label = document.createElement("div");
    label.className = "cb-prompt-label";
    label.textContent = opts.label;
    body.appendChild(label);
  }
  const input = document.createElement("input");
  input.type = "text";
  input.className = "cb-input-flat";
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.defaultValue != null) input.value = String(opts.defaultValue);
  input.style.width = "100%";
  input.style.boxSizing = "border-box";
  body.appendChild(input);

  /** @type {any} */
  let select = null;
  if (opts.extraField) {
    const row = document.createElement("label");
    row.style.cssText = "display:flex;align-items:center;gap:8px;margin-top:10px;";
    const fieldLabel = document.createElement("span");
    fieldLabel.textContent = opts.extraField.label;
    select = document.createElement("cb-select");
    for (const { value, label: optLabel } of opts.extraField.options) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = optLabel;
      select.appendChild(opt);
    }
    if (opts.extraField.defaultValue != null) select.value = opts.extraField.defaultValue;
    row.append(fieldLabel, select);
    body.appendChild(row);
  }
  setTimeout(() => {
    input.focus();
    input.select();
  }, 0);

  const ok = await customDialog({
    title: opts.title,
    body,
    okLabel: opts.okLabel,
    cancelLabel: opts.cancelLabel,
    parent: opts.parent,
  });
  if (!ok) return null;
  const value = opts.trim === false ? input.value : input.value.trim();
  return { value, extra: select ? select.value : undefined };
}
