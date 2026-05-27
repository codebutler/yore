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

import { pushHandler } from './keyboard.js';
import { activeWindow } from './window-manager/index.js';

// The single full-screen (parentless) dialog slot. Sheet dialogs are
// tracked per-window on win._cbSheet. Each entry:
//   { dialog: HTMLDialogElement, reject, offKeys, parent, observer,
//     dim: HTMLElement | null, raf: number }
/** @type {any} */
let screenDialog = null;

// Tear a dialog record down: stop key handling, animate out, remove the
// <dialog> node, then resolve the caller's promise.
function teardownRecord(rec, result, resolve) {
  if (!rec) { resolve(result); return; }
  rec.offKeys?.();
  rec.observer?.disconnect();
  if (rec.raf) { cancelAnimationFrame(rec.raf); rec.raf = 0; }
  if (rec.parent) {
    // Sheet: un-block the parent window (inert was set on cb-body).
    const body = rec.parent.querySelector('cb-body');
    if (body) /** @type {any} */ (body).inert = false;
    if (rec.parent._cbSheet === rec) rec.parent._cbSheet = null;
  } else if (screenDialog === rec) {
    screenDialog = null;
  }
  const dlg = rec.dialog;
  dlg.classList.add('closing');
  rec.dim?.classList.add('closing');
  setTimeout(() => {
    try { if (dlg.open) dlg.close(); } catch {}
    dlg.remove();
    rec.dim?.remove();
  }, 140);
  resolve(result);
}


/**
 * @param {{ title?: any, message?: any, body?: any, okLabel?: any,
 *           cancelLabel?: any, mode?: any, parent?: any,
 *           buttons?: boolean }} opts
 */
function openDialog({ title, message, body: bodyNode, okLabel, cancelLabel, mode, parent, buttons = true }) {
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

    // Titlebar reuses the window chrome elements (<cb-titlebar> + <cb-close>)
    // so the band, title chip, and close glyph are styled once in
    // cb-window.css. The cb-close click routes to dlg._cbClose (set below)
    // via the delegator's .cb-dialog fallback.
    const tb = document.createElement('cb-titlebar');
    const closeEl = document.createElement('cb-close');
    closeEl.setAttribute('aria-label', 'Close');
    tb.appendChild(closeEl);
    const defaultTitle = mode === 'confirm' ? 'Confirm' : mode === 'custom' ? '' : 'Alert';
    const tbTitle = document.createElement('span');
    tbTitle.className = 'cb-title';
    tbTitle.textContent = title || defaultTitle;
    tb.appendChild(tbTitle);
    dlg.appendChild(tb);

    const body = document.createElement('div');
    body.className = 'cb-dialog-body';
    if (bodyNode) body.appendChild(bodyNode);
    else          body.textContent = message || '';
    dlg.appendChild(body);

    // Buttonless mode (e.g. an auto-apply settings sheet): skip the whole
    // action row. The titlebar × and Esc are the dismissal affordances.
    /** @type {HTMLButtonElement | null} */
    let ok = null;
    if (buttons) {
      const btns = document.createElement('div');
      btns.className = 'cb-actions cb-dialog-buttons';
      if (mode === 'confirm' || mode === 'custom') {
        const cancel = document.createElement('button');
        cancel.className = 'cb-dialog-btn';
        cancel.textContent = cancelLabel || 'Cancel';
        cancel.addEventListener('click', () => teardownRecord(rec, false, resolve));
        btns.appendChild(cancel);
      }
      ok = document.createElement('button');
      ok.className = 'cb-dialog-btn primary';
      ok.textContent = okLabel || 'OK';
      ok.addEventListener('click', () => teardownRecord(rec, okValue, resolve));
      btns.appendChild(ok);
      dlg.appendChild(btns);
    }

    /** @type {any} */
    const rec = { dialog: dlg, parent: null, observer: null, offKeys: null,
                  dim: null, raf: 0,
                  reject: () => teardownRecord(rec, cancelValue, resolve) };

    // The titlebar <cb-close> routes here (delegator .cb-dialog fallback).
    /** @type {any} */ (dlg)._cbClose = () => teardownRecord(rec, cancelValue, resolve);

    if (parentWin) {
      // ── Sheet mode ──────────────────────────────────────────────────
      // Render OUTSIDE the window (sibling in #content) so the window's
      // overflow:hidden can't clip it and the sheet can be larger than
      // the window. A rAF loop syncs position + z to the parent so the
      // sheet follows drags/resizes/raises.
      rec.parent = parentWin;
      parentWin._cbSheet = rec;
      const layer = document.getElementById('content') || document.body;

      // Dim covers the parent's BODY region only (titlebar stays
      // draggable — the sheet follows the drag). inert on cb-body is the
      // real interaction block.
      const dim = document.createElement('div');
      dim.className = 'cb-dialog-sheet-dim';
      layer.appendChild(dim);
      dlg.classList.add('cb-dialog-sheet');
      layer.appendChild(dlg);
      rec.dim = dim;

      const cbBody = parentWin.querySelector('cb-body');
      if (cbBody) /** @type {any} */ (cbBody).inert = true;
      dlg.show(); // non-modal

      // Anchor the dim over the window body and the sheet centered on the
      // window's top edge (just below the titlebar). Re-run every frame
      // so it tracks the window's geometry + stacking.
      function syncGeom() {
        const tbEl = /** @type {HTMLElement|null} */ (parentWin.querySelector('cb-titlebar'));
        const tbH = tbEl ? tbEl.offsetHeight : 0;
        const left = parentWin.offsetLeft;
        const top = parentWin.offsetTop;
        const w = parentWin.offsetWidth;
        const h = parentWin.offsetHeight;
        const z = parseInt(getComputedStyle(parentWin).zIndex, 10) || 0;
        dim.style.left = left + 'px';
        dim.style.top = (top + tbH) + 'px';
        dim.style.width = w + 'px';
        dim.style.height = Math.max(0, h - tbH) + 'px';
        dim.style.zIndex = String(z);
        // Anchor the sheet centered on the window's top edge, then clamp
        // to the viewport so a sheet wider/taller than the space (e.g. the
        // file picker on a small or edge-hugging window) can't spill off
        // screen. #content is fixed inset:0, so its coords == viewport.
        const M = 12;
        const halfW = dlg.offsetWidth / 2;
        const minX = M + halfW, maxX = window.innerWidth - M - halfW;
        let cx = left + w / 2;
        cx = minX > maxX ? window.innerWidth / 2 : Math.min(Math.max(cx, minX), maxX);
        let ty = top + tbH;
        const maxTop = window.innerHeight - M - dlg.offsetHeight;
        if (ty > maxTop) ty = maxTop;
        if (ty < M) ty = M;
        dlg.style.left = cx + 'px';
        dlg.style.top = ty + 'px';
        dlg.style.zIndex = String(z);
        rec.raf = requestAnimationFrame(syncGeom);
      }
      syncGeom();

      requestAnimationFrame(() => {
        dlg.classList.add('open');
        dim.classList.add('open');
        ok?.focus();
      });

      const off = pushHandler('cb-sheet', (e) => {
        if (!parentWin.classList.contains('active')) return false;
        if (e.key === 'Escape') { teardownRecord(rec, cancelValue, resolve); return true; }
        if (e.key === 'Enter')  { teardownRecord(rec, okValue, resolve);     return true; }
        return false;
      });
      rec.offKeys = off;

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
      requestAnimationFrame(() => { dlg.classList.add('open'); ok?.focus(); });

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
// than a text message. Pass `buttons: false` for an auto-apply sheet that
// commits on each control change and dismisses via the titlebar × / Esc.
/**
 * @param {{ title?: any, body?: any, okLabel?: any, cancelLabel?: any,
 *           parent?: any, buttons?: boolean }} [opts]
 */
export function customDialog({ title, body, okLabel, cancelLabel, parent, buttons } = {}) {
  return openDialog({ title, body, okLabel, cancelLabel, parent, buttons, mode: 'custom' });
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
