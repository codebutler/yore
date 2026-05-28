// Modal hosting for mountWindow. A modal window is a <cb-window> placed
// INSIDE a native <dialog> so the browser provides top-layer stacking,
// ::backdrop, the focus trap, and Esc — things we don't want to re-implement.
// cb-window still provides all chrome. This module is pure DOM: it knows
// nothing about promises or button semantics (that lives in dialog.js).

import { workingArea } from './index.js';

// hostModal(win, { onDismiss }) — wrap an already-built cb-window in a modal
// <dialog>, show it, and return a teardown fn. onDismiss fires for Esc /
// backdrop-click (the user-initiated cancel paths); the caller decides what
// value that resolves to and then calls teardown().
/**
 * @param {HTMLElement} win
 * @param {{ onDismiss?: () => void }} [opts]
 */
export function hostModal(win, { onDismiss } = {}) {
  const host = document.createElement('dialog');
  host.className = 'cb-modal-host';
  host.appendChild(win);
  document.body.appendChild(host);
  host.showModal();
  requestAnimationFrame(() => host.classList.add('open'));

  // Native Esc fires `cancel`; prevent the default close so our animated
  // teardown owns it, then route to onDismiss.
  const onCancel = (e) => { e.preventDefault(); onDismiss?.(); };
  host.addEventListener('cancel', onCancel);
  // Backdrop click: the click lands on the <dialog> itself (content is the
  // cb-window child), mirroring the old full-screen dialog behavior.
  const onDown = (e) => { if (e.target === host) onDismiss?.(); };
  host.addEventListener('mousedown', onDown);

  return function teardownModal() {
    host.removeEventListener('cancel', onCancel);
    host.removeEventListener('mousedown', onDown);
    host.classList.add('closing');
    setTimeout(() => {
      try { if (host.open) host.close(); } catch {}
      host.remove();
    }, 140);
  };
}

// attachSheet(win, parentWin, { onGone }) — visually attach an already-mounted
// cb-window (a sibling in #content) to parentWin as a sheet: a dim over the
// parent's body region (with the body made inert so it can't be interacted
// with), and a rAF loop that anchors the sheet centered on the parent's top
// edge and clamps it to the viewport so it tracks the parent's drags/resizes/
// raises. onDismiss fires if the parent leaves the DOM OR the user clicks the
// dimmed parent area (sheets have no titlebar/close, so the dim is the
// click-away dismiss — important for buttonless sheets). Returns a teardown fn
// that animates the sheet + dim out, removes them, and clears the inert flag.
//
// Unlike the old <dialog>-based sheet, the window is centered by computing its
// real left edge (cx - width/2) rather than `left: cx` + translateX(-50%) —
// cb-window already owns `transform` for its fade-in, so we must not fight it.
/**
 * @param {HTMLElement} win
 * @param {HTMLElement} parentWin
 * @param {{ onDismiss?: () => void }} [opts]
 */
export function attachSheet(win, parentWin, { onDismiss } = {}) {
  const layer = document.getElementById('content') || document.body;
  const dim = document.createElement('div');
  dim.className = 'cb-dialog-sheet-dim';
  // Insert the dim BEFORE the (already-mounted) sheet window so the window
  // paints on top of it. dim + window share the parent's z-index, so DOM
  // order is the tiebreaker — append-after would bury the sheet under its
  // own dim and make it unclickable.
  layer.insertBefore(dim, win);
  // Click the dimmed parent area to dismiss (the sheet has no close button).
  dim.addEventListener('mousedown', () => onDismiss?.());
  win.classList.add('cb-dialog-sheet');

  const cbBody = parentWin.querySelector('cb-body');
  if (cbBody) /** @type {any} */ (cbBody).inert = true;

  let raf = 0;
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
    // Center the sheet on the parent's top edge, clamped to the WORKING AREA
    // (viewport minus the taskbar / chrome struts) so it never tucks under the
    // taskbar. #content is fixed inset:0, so its coords == viewport coords.
    const wa = workingArea();
    const M = 12;
    const sw = win.offsetWidth;
    const minX = wa.left + M + sw / 2, maxX = wa.right - M - sw / 2;
    const cx = minX > maxX ? (wa.left + wa.right) / 2 : Math.min(Math.max(left + w / 2, minX), maxX);
    const minY = wa.top + M, maxY = Math.max(minY, wa.bottom - M - win.offsetHeight);
    const ty = Math.min(Math.max(top + tbH, minY), maxY);
    win.style.left = Math.round(cx - sw / 2) + 'px';
    win.style.top = Math.round(ty) + 'px';
    win.style.zIndex = String(z);
    raf = requestAnimationFrame(syncGeom);
  }
  syncGeom();
  requestAnimationFrame(() => dim.classList.add('open'));

  const obs = new MutationObserver(() => {
    if (!document.body.contains(parentWin)) onDismiss?.();
  });
  obs.observe(parentWin.parentNode || document.body, { childList: true });

  return function teardownSheet() {
    if (raf) cancelAnimationFrame(raf);
    obs.disconnect();
    if (cbBody) /** @type {any} */ (cbBody).inert = false;
    dim.classList.add('closing');
    win.classList.remove('visible'); // cb-window fade-out
    setTimeout(() => { dim.remove(); win.remove(); }, 140);
  };
}
