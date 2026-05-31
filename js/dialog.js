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
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// Dialogs are now mountWindow windows: a parentless dialog is `modal: true`
// (hosted in a native <dialog> for backdrop/focus-trap/Esc), a parented one
// is `sheet: parentWin` (attached + dims the parent). The frame/chrome comes
// from cb-window; the teardown (host removal, dim removal, inert restore) is
// owned by window-manager/dialog-host.js and lands on win._modalTeardown /
// win._sheetTeardown. This module only adds button/Esc/Enter resolution.
//
// CSS — verbatim port of the former css/cb-dialog.css. The rules target a
// MIX of light-DOM chrome (`.cb-modal-host`, `cb-window.cb-dialog`,
// `.cb-dialog-sheet-dim`, `cb-window.cb-dialog-sheet`) AND shadow-rooted
// body content (`.cb-dialog-body`, `.cb-dialog-buttons`, `.cb-dialog-btn`).
// We inject globally so the light-DOM selectors match, AND re-expose the
// same rules as a constructable CSSStyleSheet via `dialogSheet()` so the
// shadow body picks them up too (each dialog window adopts it via `styles`).
// Callers whose body has its own markup (the file picker, butler's settings)
// pass their own sheet in `styles` the same way.
const DIALOG_CSS = `
/* System modal dialogs (alert / confirm). One full-screen backdrop
   covers everything else; the dialog itself shares cb-window's chrome
   vocabulary (VT323, accent borders, scanline texture). */

/* Dialogs are mountWindow windows tagged \`.cb-dialog\`: the frame, titlebar,
   close glyph, border, and scanline texture all come from cb-window.css. A
   parentless dialog is \`modal: true\` (hosted in a native <dialog> — see
   .cb-modal-host below); a parented one is \`sheet: parentWin\`. These rules add
   only the dialog-specific bits on top of the window chrome.

   Sizing: shrink-to-fit (noResize) but clamped so alerts aren't too narrow
   and long messages don't run edge-to-edge. The file picker widens this via
   .cb-dialog:has(.cb-file-picker) in cb-file-picker.css. */
cb-window.cb-dialog {
  min-width: 280px;
  max-width: 440px;
  max-height: calc(100vh - 32px);
}

/* The titlebar is NOT a drag handle (modals are centered; sheets follow their
   parent), so drop the grab cursor the window titlebar carries. */
cb-window.cb-dialog cb-titlebar { cursor: var(--cursor-default); }

/* No roll-up affordance on a dialog — cb-window always stamps <cb-collapse>,
   so suppress it (same approach Butler uses). Close is the only chrome button
   (minimize/maximize are suppressed at mount via noMinimize/noMaximize). */
cb-window.cb-dialog cb-collapse { display: none; }

/* Dialogs/sheets and the Run launcher sit OUTSIDE the window activation stack
   (a modal lives in a <dialog> host; a sheet/Run loses focus only by being
   dismissed), so they never reliably get the .active class. Without this they
   render dimmed + destriped and — worst — the generic inactive rule
   \`cb-window:not(.active) button { pointer-events:none }\` disables their OWN
   buttons. Force the active presentation. Higher specificity than the inactive
   rules (no !important) so the fade-in start state is preserved. */
cb-window.cb-dialog.fade-in.visible:not(.active),
cb-window.cb-run-dialog.fade-in.visible:not(.active) { opacity: 1; }
cb-window.cb-dialog:not(.active) :is(button, [role="button"]),
cb-window.cb-run-dialog:not(.active) :is(button, [role="button"]) { pointer-events: auto; }
cb-window.cb-dialog:not(.active) cb-titlebar,
cb-window.cb-run-dialog:not(.active) cb-titlebar {
  background: repeating-linear-gradient(
    0deg, transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px
  ) !important;
}
cb-window.cb-dialog:not(.active) .cb-title,
cb-window.cb-run-dialog:not(.active) .cb-title { background: var(--bg-button); }

/* Modal centering: the cb-window inside the .cb-modal-host <dialog> must be
   in-flow so the host (margin:auto) centers it in the viewport — cb-window's
   default position:absolute would take it out of flow and offset it. */
.cb-modal-host cb-window { position: static; }

.cb-dialog-body {
  padding: 16px 16px 18px;
  font-size: 17px;
  line-height: 1.3;
  white-space: pre-wrap;
}

/* Layout chrome from .cb-actions in base.css; this only sets the
   dialog-specific gap + bottom padding. */
.cb-dialog-buttons {
  gap: 8px;
  padding: 0 12px 12px;
}

.cb-dialog-btn {
  font-family: 'VT323', monospace;
  font-size: 15px;
  letter-spacing: 0.05em;
  background: var(--bg-button);
  border: 1px solid rgb(var(--c-fg) / 0.55);
  color: rgb(var(--c-fg) / 0.9);
  padding: 3px 16px;
  cursor: var(--cursor-pointer);
  min-width: 72px;
}
.cb-dialog-btn:hover {
  background: rgb(var(--c-accent) / 0.12);
  border-color: rgb(var(--c-accent) / 0.7);
  color: rgb(var(--c-accent) / 1);
}
.cb-dialog-btn:focus {
  outline: 1px dashed rgb(var(--c-accent) / 0.55);
  outline-offset: 2px;
}
.cb-dialog-btn.primary {
  background: rgb(var(--c-accent) / 0.18);
  border-color: rgb(var(--c-accent) / 0.7);
  color: rgb(var(--c-accent) / 0.95);
}
.cb-dialog-btn.primary:hover {
  background: rgb(var(--c-accent) / 0.28);
}

/* Mobile: dialogs become full-screen windows — phone-sized screens have
   no room for a centered popover that's smaller than the viewport. The
   backdrop becomes part of the dialog frame; the dialog itself spans
   edge-to-edge with the buttons pinned to the bottom. */
html.mobile .cb-dialog {
  position: fixed;
  inset: 0;
  margin: 0;
  width: auto;
  max-width: none;
  height: auto;
  max-height: none;
  display: flex;
  flex-direction: column;
  border-width: 0;
  box-shadow: none;
  transform: none;
}
html.mobile .cb-dialog.open    { transform: none; }
html.mobile .cb-dialog.closing { transform: none; }
/* The generic mobile rule hides every cb-window titlebar; a dialog still
   needs its close X, so re-show it (higher specificity than the hide rule). */
html.mobile cb-window.cb-dialog > cb-titlebar { display: flex; }
html.mobile .cb-dialog cb-titlebar {
  height: 44px;
  padding: 0 8px;
  flex: 0 0 auto;
}
html.mobile .cb-dialog .cb-title {
  font-size: 16px;
  height: auto;
  line-height: 1.2;
  padding: 4px 12px;
}
/* Touch-first: the X is the primary dismissal (no Esc / backdrop), so
   enlarge the shared cb-close to a 36px tap target and force the glyph
   visible (no hover on touch). */
html.mobile .cb-dialog cb-close {
  width: 36px;
  height: 36px;
  left: 6px;
  border-color: rgb(var(--c-accent) / 0.35);
}
html.mobile .cb-dialog cb-close::after {
  inset: 9px;
  opacity: 1;
}
html.mobile .cb-dialog-body {
  flex: 1 1 auto;
  padding: 20px 20px;
  font-size: 17px;
  overflow-y: auto;
}
html.mobile .cb-dialog-buttons {
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
  gap: 10px;
  justify-content: stretch;
}
html.mobile .cb-dialog-btn {
  flex: 1 1 auto;
  font-size: 16px;
  padding: 12px 18px;
  min-height: 48px;
  min-width: 0;
}
/* ── Sheet mode ──────────────────────────────────────────────────────
   The sheet + dim are siblings of the windows (in #content), positioned
   by JS (left/top/z synced to the parent each frame) so the sheet is NOT
   clipped by the window's overflow and can be larger than it. */

/* Dim over the parent window's body region. JS sets left/top/width/
   height/z-index inline; this styles appearance + the fade. */
.cb-dialog-sheet-dim {
  position: absolute;
  background: rgb(var(--c-fg) / 0.18);
  opacity: 0;
  transition: opacity 140ms ease-out;
  pointer-events: auto;
}
.cb-dialog-sheet-dim.open    { opacity: 1; }
.cb-dialog-sheet-dim.closing { opacity: 0; }

/* Sheet — a cb-window attached to a parent window. dialog-host.js sets
   left/top/z each frame (centered on the parent's top edge, viewport-clamped);
   we only cap the size here. NO transform: cb-window owns \`transform\` for its
   fade-in, so the JS sets the real left edge rather than translateX(-50%). */
cb-window.cb-dialog-sheet {
  position: absolute;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 24px);
}

/* Early-Mac-OS-X sheets have no titlebar of their own — they slide out of the
   PARENT's titlebar as a borderless panel. Hide the sheet's titlebar entirely;
   a sheet is dismissed via its own buttons, Esc, or clicking the dimmed parent
   area (buttonless sheets rely on the latter two). */
cb-window.cb-dialog-sheet cb-titlebar { display: none; }

/* Modal host — a chrome-less native <dialog> that only provides modality
   (top-layer, ::backdrop, focus trap, Esc). The cb-window child carries all
   chrome, so the host itself is just a transparent centering container. */
.cb-modal-host {
  margin: auto;
  padding: 0;
  border: 0;
  background: transparent;
  max-width: none;
  max-height: none;
  overflow: visible;
}
.cb-modal-host::backdrop {
  background: rgba(0, 0, 0, 0.35);
  opacity: 0;
  transition: opacity 120ms ease-out;
}
.cb-modal-host.open::backdrop    { opacity: 1; }
.cb-modal-host.closing::backdrop { opacity: 0; }
`;

injectGlobalCss(DIALOG_CSS);

// Constructable mirror of DIALOG_CSS, lazily built once per session and
// adopted into the dialog's shadow body. Built lazily so importing this
// module under headless `bun test` (where `CSSStyleSheet` may be absent)
// doesn't throw at module load. Cross-module consumers (boot-session,
// run-dialog, file-picker) import this and prepend it to their own
// shadow sheets so the body markup (.cb-dialog-body / .cb-dialog-btn /
// .cb-dialog-buttons) renders correctly under shadow-DOM isolation.
/** @type {CSSStyleSheet | null} */
let _dialogSheet = null;
export function dialogSheet() {
  if (_dialogSheet) return _dialogSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(DIALOG_CSS);
  } catch {
    sheet.replace(DIALOG_CSS).catch(() => {});
  }
  _dialogSheet = sheet;
  return _dialogSheet;
}

//
// Concurrency: one full-screen modal at a time (this slot); one sheet per
// parent window (tracked on parentWin._cbSheet). Each slot holds { reject }.
/** @type {any} */
let screenDialog = null;

/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, mode?: any, parent?: any,
 *           cancel?: boolean, styles?: any[], windowClass?: string }} opts
 */
function openDialog({
  title,
  message,
  body: bodyNode,
  okLabel,
  cancelLabel,
  mode,
  parent,
  cancel: showCancel = true,
  styles,
  windowClass,
}) {
  return new Promise((resolve) => {
    const cancelValue = mode === "confirm" || mode === "custom" ? false : undefined;
    const okValue = mode === "confirm" || mode === "custom" ? true : undefined;

    // Resolve the parent window: explicit opt, else the active window.
    // A connected cb-window → sheet; otherwise full-screen modal.
    let parentWin = parent || activeWindow();
    // Mobile has no window metaphor — always full-screen, never a sheet.
    if (document.documentElement.classList.contains("mobile")) parentWin = null;
    if (parentWin && (parentWin.tagName !== "CB-WINDOW" || !document.body.contains(parentWin))) {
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
          styles: [dialogSheet(), ...(styles || [])].filter(Boolean),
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
  return openDialog({ ...opts, message, mode: "alert" });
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
/**
 * @param {{ title?: any, body?: any, okLabel?: any, cancelLabel?: any,
 *           parent?: any, cancel?: boolean, styles?: any[],
 *           windowClass?: string }} [opts]
 */
export function customDialog({
  title,
  body,
  okLabel,
  cancelLabel,
  parent,
  cancel,
  styles,
  windowClass,
} = {}) {
  return openDialog({
    title,
    body,
    okLabel,
    cancelLabel,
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
