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
// Built on top of one shared mount point — only one dialog can be open
// at a time. A second open() resolves the previous one as cancelled.

import { pushHandler } from './keyboard.js';
import { activeWindow } from './window-manager/index.js';

// The single full-screen (parentless) dialog slot. Sheet dialogs are
// tracked per-window on win._cbSheet (Task 3). Each entry:
//   { dialog: HTMLDialogElement, reject: () => void, offKeys: () => void,
//     parent: HTMLElement | null, observer: MutationObserver | null }
/** @type {any} */
let screenDialog = null;

// Tear a dialog record down: stop key handling, animate out, remove the
// <dialog> node, then resolve the caller's promise.
function teardownRecord(rec, result, resolve) {
  if (!rec) { resolve(result); return; }
  rec.offKeys?.();
  rec.observer?.disconnect();
  if (rec.parent) {
    // Sheet: un-block the parent window (Task 3 sets inert on cb-body).
    const body = rec.parent.querySelector('cb-body');
    if (body) body.inert = false;
    if (rec.parent._cbSheet === rec) rec.parent._cbSheet = null;
  } else if (screenDialog === rec) {
    screenDialog = null;
  }
  const dlg = rec.dialog;
  dlg.classList.add('closing');
  setTimeout(() => {
    try { if (dlg.open) dlg.close(); } catch {}
    dlg.remove();
    rec.host?.remove();
  }, 140);
  resolve(result);
}

// Mount a sheet <dialog> inside the parent window: a host that overlays
// the body region (below the titlebar), a dim layer, and the dialog on
// top sliding down. The host is a SIBLING of <cb-body> so setting inert
// on cb-body doesn't also inert the sheet. Returns the host element.
function mountSheetHost(parent, dlg) {
  const host = document.createElement('div');
  host.className = 'cb-dialog-sheet-host';
  const titlebar = /** @type {HTMLElement | null} */ (parent.querySelector('cb-titlebar'));
  // Overlay the area below the titlebar. Measured at open; the host is
  // absolutely positioned within the (position:absolute) cb-window.
  host.style.top = (titlebar ? titlebar.offsetHeight : 0) + 'px';
  const dim = document.createElement('div');
  dim.className = 'cb-dialog-sheet-dim';
  host.appendChild(dim);
  host.appendChild(dlg);
  parent.appendChild(host);
  return host;
}

/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, mode?: any, parent?: any }} opts
 */
function openDialog({ title, message, body: bodyNode, okLabel, cancelLabel, mode, parent }) {
  return new Promise((resolve) => {
    const cancelValue = (mode === 'confirm' || mode === 'custom') ? false : undefined;
    const okValue     = (mode === 'confirm' || mode === 'custom') ? true  : undefined;

    // Resolve the parent window: explicit opt, else the active window.
    // A connected cb-window → sheet; otherwise full-screen fallback.
    let parentWin = parent || activeWindow();
    // Mobile has no window metaphor — always full-screen, never a sheet.
    if (document.documentElement.classList.contains('mobile')) parentWin = null;
    if (parentWin && (parentWin.tagName !== 'CB-WINDOW' || !document.body.contains(parentWin))) {
      parentWin = null;
    }
    if (parentWin) {
      // One sheet per window: replace any existing sheet on this parent.
      if (parentWin._cbSheet) parentWin._cbSheet.reject();
    } else {
      if (screenDialog) screenDialog.reject();
    }

    const dlg = document.createElement('dialog');
    dlg.className = 'cb-dialog';

    const tb = document.createElement('div');
    tb.className = 'cb-dialog-titlebar';
    const defaultTitle = mode === 'confirm' ? 'Confirm' : mode === 'custom' ? '' : 'Alert';
    const tbTitle = document.createElement('span');
    tbTitle.className = 'cb-title';
    tbTitle.textContent = title || defaultTitle;
    tb.appendChild(tbTitle);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cb-dialog-close';
    closeBtn.setAttribute('aria-label', 'Close');
    tb.appendChild(closeBtn);
    dlg.appendChild(tb);

    const body = document.createElement('div');
    body.className = 'cb-dialog-body';
    if (bodyNode) body.appendChild(bodyNode);
    else          body.textContent = message || '';
    dlg.appendChild(body);

    const btns = document.createElement('div');
    btns.className = 'cb-actions cb-dialog-buttons';
    if (mode === 'confirm' || mode === 'custom') {
      const cancel = document.createElement('button');
      cancel.className = 'cb-dialog-btn';
      cancel.textContent = cancelLabel || 'Cancel';
      cancel.addEventListener('click', () => teardownRecord(rec, false, resolve));
      btns.appendChild(cancel);
    }
    const ok = document.createElement('button');
    ok.className = 'cb-dialog-btn primary';
    ok.textContent = okLabel || 'OK';
    ok.addEventListener('click', () => teardownRecord(rec, okValue, resolve));
    btns.appendChild(ok);
    dlg.appendChild(btns);

    /** @type {any} */
    const rec = { dialog: dlg, host: null, parent: null, observer: null, offKeys: null,
                  reject: () => teardownRecord(rec, cancelValue, resolve) };

    closeBtn.addEventListener('click', () => teardownRecord(rec, cancelValue, resolve));

    if (parentWin) {
      // ── Sheet mode ──────────────────────────────────────────────────
      rec.parent = parentWin;
      parentWin._cbSheet = rec;
      rec.host = mountSheetHost(parentWin, dlg);
      // Block the parent window's content (window-modal). Other windows
      // are untouched, so they stay interactive.
      const cbBody = parentWin.querySelector('cb-body');
      if (cbBody) /** @type {any} */ (cbBody).inert = true;
      dlg.show(); // non-modal: stays in the window's stacking context
      requestAnimationFrame(() => { dlg.classList.add('open'); ok.focus(); });

      // Keyboard via the broker, gated to when the parent window is the
      // active one (window-modal: keys only act on the focused window's
      // sheet). Pushed last → top of the broker stack.
      const off = pushHandler('cb-sheet', (e) => {
        if (!parentWin.classList.contains('active')) return false;
        if (e.key === 'Escape') { teardownRecord(rec, cancelValue, resolve); return true; }
        if (e.key === 'Enter')  { teardownRecord(rec, okValue, resolve);     return true; }
        return false;
      });
      rec.offKeys = off;

      // If the parent window is removed (closed) while the sheet is open,
      // resolve as cancelled so the awaiting caller doesn't hang.
      const obs = new MutationObserver(() => {
        if (!document.body.contains(parentWin)) teardownRecord(rec, cancelValue, resolve);
      });
      obs.observe(parentWin.parentNode || document.body, { childList: true });
      rec.observer = obs;
    } else {
      // ── Full-screen modal ───────────────────────────────────────────
      screenDialog = rec;
      document.body.appendChild(dlg);
      dlg.showModal();
      requestAnimationFrame(() => { dlg.classList.add('open'); ok.focus(); });

      // Backdrop click cancels (the click lands on the <dialog> element
      // itself, since the content is inside child elements).
      dlg.addEventListener('mousedown', (e) => {
        if (e.target === dlg) teardownRecord(rec, cancelValue, resolve);
      });

      // ESC: native <dialog> fires `cancel`. Prevent the default close so
      // our animated teardown owns it. Enter accepts (keydown on dialog).
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        teardownRecord(rec, cancelValue, resolve);
      });
      const onKey = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); teardownRecord(rec, okValue, resolve); }
      };
      dlg.addEventListener('keydown', onKey);
      rec.offKeys = () => dlg.removeEventListener('keydown', onKey);
    }
  });
}

export function alertDialog(message, opts = {}) {
  return openDialog({ ...opts, message, mode: 'alert' });
}

export function confirmDialog(message, opts = {}) {
  return openDialog({ ...opts, message, mode: 'confirm' });
}

// customDialog — like confirmDialog but accepts a DOM Node as the body
// instead of plain text. Returns true on OK, false on Cancel/Escape/
// backdrop. Use for pickers, forms, anything that needs richer markup
// than a text message.
/**
 * @param {{ title?: any, body?: any, okLabel?: any, cancelLabel?: any, parent?: any }} [opts]
 */
export function customDialog({ title, body, okLabel, cancelLabel, parent } = {}) {
  return openDialog({ title, body, okLabel, cancelLabel, parent, mode: 'custom' });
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
  const body = document.createElement('div');
  body.className = 'cb-prompt-body';
  if (message) {
    const label = document.createElement('div');
    label.className = 'cb-prompt-label';
    label.textContent = message;
    body.appendChild(label);
  }
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'cb-input-flat';
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.defaultValue != null) input.value = String(opts.defaultValue);
  input.style.width = '100%';
  input.style.boxSizing = 'border-box';
  body.appendChild(input);
  // Enter inside the input should accept the dialog. The dialog's own
  // Enter handler does this, but only if the input doesn't intercept it.
  setTimeout(() => { input.focus(); input.select(); }, 0);
  const ok = await customDialog({
    title: opts.title, body,
    okLabel: opts.okLabel, cancelLabel: opts.cancelLabel,
    parent: opts.parent,
  });
  if (!ok) return null;
  const value = opts.trim === false ? input.value : input.value.trim();
  return value;
}
