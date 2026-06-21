// Modal hosting for mountWindow. A modal window is a <cb-window> placed
// INSIDE a native <dialog> so the browser provides top-layer stacking,
// ::backdrop, the focus trap, and Esc — things we don't want to re-implement.
// cb-window still provides all chrome. This module is pure DOM: it knows
// nothing about promises or button semantics (that lives in dialog.js).

import { workingArea } from "./index.js";

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

// Parent slide when a sheet makes room (and the slide back on close).
const SLIDE_MS = 180;
const SLIDE = `left ${SLIDE_MS}ms ease-out, top ${SLIDE_MS}ms ease-out`;

// hostModal(win, { onDismiss }) — wrap an already-built cb-window in a modal
// <dialog>, show it, and return a teardown fn. onDismiss fires for Esc /
// backdrop-click (the user-initiated cancel paths); the caller decides what
// value that resolves to and then calls teardown().
/**
 * @param {HTMLElement} win
 * @param {{ onDismiss?: () => void }} [opts]
 */
export function hostModal(win, { onDismiss } = {}) {
  const host = document.createElement("dialog");
  host.className = "cb-modal-host";
  host.appendChild(win);
  document.body.appendChild(host);
  host.showModal();

  // Centre the window in the viewport once. The host fills the viewport and the
  // window is absolutely positioned, so we set its real left/top edge (not a
  // translate — cb-window owns `transform` for its fade-in). After this the
  // user can freely drag it; we don't re-centre.
  const centerWindow = () => {
    const w = win.offsetWidth;
    const h = win.offsetHeight;
    if (!w || !h) return;
    win.style.left = Math.max(0, Math.round((window.innerWidth - w) / 2)) + "px";
    win.style.top = Math.max(0, Math.round((window.innerHeight - h) / 2)) + "px";
  };
  centerWindow();
  // Re-centre on the next frame in case chrome/styles settle the size late.
  requestAnimationFrame(() => {
    centerWindow();
    host.classList.add("open");
  });

  // Native Esc fires `cancel`; prevent the default close so our animated
  // teardown owns it, then route to onDismiss.
  const onCancel = (e) => {
    e.preventDefault();
    onDismiss?.();
  };
  host.addEventListener("cancel", onCancel);
  // Backdrop click: the click lands on the <dialog> itself (content is the
  // cb-window child), mirroring the old full-screen dialog behavior.
  const onDown = (e) => {
    if (e.target === host) onDismiss?.();
  };
  host.addEventListener("mousedown", onDown);

  return function teardownModal() {
    host.removeEventListener("cancel", onCancel);
    host.removeEventListener("mousedown", onDown);
    host.classList.add("closing");
    setTimeout(() => {
      try {
        if (host.open) host.close();
      } catch {}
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
  const layer = document.getElementById("content") || document.body;
  const dim = document.createElement("div");
  dim.className = "cb-dialog-sheet-dim";
  // Insert the dim BEFORE the (already-mounted) sheet window so the window
  // paints on top of it. dim + window share the parent's z-index, so DOM
  // order is the tiebreaker — append-after would bury the sheet under its
  // own dim and make it unclickable.
  layer.insertBefore(dim, win);
  // Click the dimmed parent area to dismiss (the sheet has no close button).
  dim.addEventListener("mousedown", () => onDismiss?.());
  win.classList.add("cb-dialog-sheet");

  const cbBody = parentWin.querySelector("cb-body");
  if (cbBody) /** @type {any} */ (cbBody).inert = true;

  // The sheet stays glued below the parent's titlebar (centered). If that
  // placement would push it off the working area, we move the PARENT — not the
  // sheet — so the sheet is fully visible with the parent's titlebar above it
  // (classic Mac OS X sheet). The parent's pre-sheet position is restored on
  // close. Saved here; the actual move happens once the sheet is measured.
  const origLeft = parentWin.offsetLeft;
  const origTop = parentWin.offsetTop;
  let positioned = false;

  let raf = 0;
  function syncGeom() {
    const tbEl = /** @type {HTMLElement|null} */ (parentWin.querySelector("cb-titlebar"));
    const tbH = tbEl ? tbEl.offsetHeight : 0;
    const w = parentWin.offsetWidth;
    const h = parentWin.offsetHeight;
    const sw = win.offsetWidth;
    const sh = win.offsetHeight;
    const wa = workingArea();
    const M = 12;
    // Read the parent's position BEFORE the (possible) one-time move below, and
    // glue to that. On the move frame this is the pre-move position, so the
    // sheet starts there and rides the parent's transition rather than jumping
    // to the target and snapping back. Subsequent frames read the interpolating
    // position, so the pair slides together.
    const left = parentWin.offsetLeft;
    const top = parentWin.offsetTop;

    // One-time, once the sheet has a measured size: decide where the sheet
    // should sit (centered below the parent's titlebar, clamped to the working
    // area), then move the parent so the glued sheet lands exactly there. If
    // the parent didn't need to move, this is a no-op.
    if (!positioned && sw && sh) {
      const sheetCx = clamp(origLeft + w / 2, wa.left + M + sw / 2, wa.right - M - sw / 2);
      const sheetTop = clamp(origTop + tbH, wa.top + M, wa.bottom - M - sh);
      // Slide the parent into place (Mac sheet slide). The per-frame sheet glue
      // below reads the parent's interpolated position, so the sheet rides
      // along. Clear the transition after so a later user drag isn't laggy.
      parentWin.style.transition = SLIDE;
      parentWin.style.left =
        Math.round(clamp(sheetCx - w / 2, wa.left + M, wa.right - M - w)) + "px";
      parentWin.style.top = Math.round(clamp(sheetTop - tbH, wa.top + M, wa.bottom - M - h)) + "px";
      setTimeout(() => {
        parentWin.style.transition = "";
      }, SLIDE_MS);
      positioned = true;
    }

    // Glue the sheet directly below the parent's titlebar, centered on it, and
    // dim the parent's body region. Follows the parent every frame (so dragging
    // the parent moves the pair as a unit).
    const z = parseInt(getComputedStyle(parentWin).zIndex, 10) || 0;
    dim.style.left = left + "px";
    dim.style.top = top + tbH + "px";
    dim.style.width = w + "px";
    dim.style.height = Math.max(0, h - tbH) + "px";
    dim.style.zIndex = String(z);
    win.style.left = Math.round(left + w / 2 - sw / 2) + "px";
    win.style.top = Math.round(top + tbH) + "px";
    win.style.zIndex = String(z);
    raf = requestAnimationFrame(syncGeom);
  }
  syncGeom();
  requestAnimationFrame(() => dim.classList.add("open"));

  const obs = new MutationObserver(() => {
    if (!document.body.contains(parentWin)) onDismiss?.();
  });
  obs.observe(parentWin.parentNode || document.body, { childList: true });

  return function teardownSheet() {
    obs.disconnect();
    if (cbBody) /** @type {any} */ (cbBody).inert = false;
    // Slide the parent back to where it was; keep the rAF gluing the sheet to
    // it so the pair slides together, then stop + remove once it's home.
    parentWin.style.transition = SLIDE;
    parentWin.style.left = origLeft + "px";
    parentWin.style.top = origTop + "px";
    dim.classList.add("closing");
    win.classList.remove("visible"); // cb-window fade-out
    setTimeout(() => {
      if (raf) cancelAnimationFrame(raf);
      parentWin.style.transition = "";
      dim.remove();
      win.remove();
    }, SLIDE_MS);
  };
}
