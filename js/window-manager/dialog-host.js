// Modal hosting for mountWindow. A modal window is a <cb-window> placed
// INSIDE a native <dialog> so the browser provides top-layer stacking,
// ::backdrop, the focus trap, and Esc — things we don't want to re-implement.
// cb-window still provides all chrome. This module is pure DOM: it knows
// nothing about promises or button semantics (that lives in dialog.js).

import { workingArea } from "./index.js";
import { isSupported as canHtmlCanvas } from "../html-canvas.js";

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

// Parent slide when a sheet makes room (and the slide back on close).
const SLIDE_MS = 180;
const SLIDE = `left ${SLIDE_MS}ms ease-out, top ${SLIDE_MS}ms ease-out`;

// Genie sheet effect — reuse the window-minimize genie warp so a sheet warps
// out of (and sucks back into) its PARENT window's box, the way classic Mac OS X
// sheets grew out of the window that spawned them. The warp's narrow end is the
// parent's footprint (e.g. the Run dialog) and its wide end is the open sheet
// (e.g. the file picker), so the sheet appears to expand out of the parent — and
// it plays CONCURRENTLY with the parent's slide-to-make-room. Gated on the same
// drawElementImage capability as the window genie; callers fall back to the
// plain cb-window fade when it's unavailable.

function titlebarH(winEl) {
  const tb = /** @type {HTMLElement|null} */ (winEl.querySelector("cb-titlebar"));
  return tb ? tb.offsetHeight : 0;
}

// Restore the sheet to its normal (class-governed) painted state after a warp.
function revealSheet(win) {
  win.style.transform = "";
  win.style.opacity = "";
  win.style.visibility = "";
  win.classList.add("visible");
}

// Snapshot the sheet at full size and expand it out of `targetRect` (the parent
// box). `winRect` is the sheet's FINAL viewport rect (so the reveal lands where
// the live sheet settles, with no jump). The sheet is kept unpainted until the
// warp reveals it. Best-effort: on capture failure it just reveals normally.
async function genieSheetIn(win, targetRect, winRect) {
  const [{ captureWindow }, { runGenie }] = await Promise.all([
    import("../html-canvas.js"),
    import("../window-effects/genie.js"),
  ]);
  // Make the sheet paintable + full-size for a clean texture: drop the fade
  // transform/opacity and reveal it (captureWindow reparents it out of the page
  // before the next paint, so this never flashes at the sheet's spot).
  win.style.transform = "none";
  win.style.opacity = "1";
  win.style.visibility = "visible";
  const snapshot = await captureWindow(win, { rect: winRect });
  if (!snapshot) {
    revealSheet(win);
    return;
  }
  win.style.visibility = "hidden"; // overlay shows the warp; hide the live sheet
  await runGenie(win, targetRect, "restore", {
    snapshot,
    rect: winRect,
    onFinish: () => revealSheet(win),
  });
}

// Reverse: collapse the (visible) sheet back into `targetRect` (the parent box),
// then `done()`.
async function genieSheetOut(win, targetRect, done) {
  try {
    const [{ captureWindow }, { runGenie }] = await Promise.all([
      import("../html-canvas.js"),
      import("../window-effects/genie.js"),
    ]);
    win.style.opacity = "1";
    const rect = win.getBoundingClientRect();
    const snapshot = await captureWindow(win, { rect });
    if (snapshot) {
      win.style.visibility = "hidden";
      await runGenie(win, targetRect, "minimize", { snapshot, rect });
    }
  } finally {
    done();
  }
}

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

  // Genie unfurl when html-in-canvas is available; the plain cb-window fade
  // otherwise. For the genie path we keep the sheet unpainted from the start so
  // its default fade-in never shows underneath the warp.
  const useGenie = canHtmlCanvas();
  if (useGenie) win.style.visibility = "hidden";

  // The sheet stays glued below the parent's titlebar (centered). If that
  // placement would push it off the working area, we move the PARENT — not the
  // sheet — so the sheet is fully visible with the parent's titlebar above it
  // (classic Mac OS X sheet). The parent's pre-sheet position is restored on
  // close.
  const origLeft = parentWin.offsetLeft;
  const origTop = parentWin.offsetTop;
  // The parent's FINAL offset position (where place() slides it). The genie
  // reads this to compute final viewport rects without waiting for the slide.
  let finalLeft = origLeft;
  let finalTop = origTop;

  // One-time placement: figure out where the sheet should sit and slide the
  // PARENT there if needed. No-op until the sheet has a measured size.
  let placed = false;
  function place() {
    const tbH = titlebarH(parentWin);
    const w = parentWin.offsetWidth;
    const h = parentWin.offsetHeight;
    const sw = win.offsetWidth;
    const sh = win.offsetHeight;
    if (!sw || !sh) return;
    const wa = workingArea();
    const M = 12;
    const sheetCx = clamp(origLeft + w / 2, wa.left + M + sw / 2, wa.right - M - sw / 2);
    const sheetTop = clamp(origTop + tbH, wa.top + M, wa.bottom - M - sh);
    finalLeft = Math.round(clamp(sheetCx - w / 2, wa.left + M, wa.right - M - w));
    finalTop = Math.round(clamp(sheetTop - tbH, wa.top + M, wa.bottom - M - h));
    placed = true;
    if (finalLeft === origLeft && finalTop === origTop) return;
    // Slide the parent into place (Mac sheet slide) — this runs CONCURRENTLY
    // with the genie below. The per-frame glue reads the parent's interpolated
    // position, so the sheet rides along; clear the transition after so a later
    // user drag isn't laggy.
    parentWin.style.transition = SLIDE;
    parentWin.style.left = finalLeft + "px";
    parentWin.style.top = finalTop + "px";
    setTimeout(() => {
      parentWin.style.transition = "";
    }, SLIDE_MS);
  }

  // Glue the sheet directly below the parent's titlebar (centered on it) and
  // dim the parent's body region, every frame — so dragging/resizing/raising
  // the parent moves the pair as a unit.
  let raf = 0;
  function glue() {
    if (!placed) place();
    const tbH = titlebarH(parentWin);
    const w = parentWin.offsetWidth;
    const h = parentWin.offsetHeight;
    const sw = win.offsetWidth;
    const left = parentWin.offsetLeft;
    const top = parentWin.offsetTop;
    const z = parseInt(getComputedStyle(parentWin).zIndex, 10) || 0;
    dim.style.left = left + "px";
    dim.style.top = top + tbH + "px";
    dim.style.width = w + "px";
    dim.style.height = Math.max(0, h - tbH) + "px";
    dim.style.zIndex = String(z);
    win.style.left = Math.round(left + w / 2 - sw / 2) + "px";
    win.style.top = Math.round(top + tbH) + "px";
    win.style.zIndex = String(z);
    raf = requestAnimationFrame(glue);
  }

  place();
  glue();
  requestAnimationFrame(() => dim.classList.add("open"));

  // Play the genie immediately — CONCURRENTLY with the parent's slide — so the
  // sheet expands out of the parent's box as the parent shifts to make room.
  // The genie's narrow end is the parent's FINAL footprint and its wide end is
  // the sheet's FINAL rect; both are computed analytically here (the
  // offset→viewport delta is constant across the sliding parent), so neither
  // has to wait for the slide. `entering` gates the dismiss path so a very-early
  // close falls back to a plain remove rather than a half-warp.
  let cancelled = false;
  let entering = useGenie;
  if (useGenie) {
    requestAnimationFrame(() => {
      if (cancelled) {
        entering = false;
        return;
      }
      const tbH = titlebarH(parentWin);
      const w = parentWin.offsetWidth;
      const h = parentWin.offsetHeight;
      const sw = win.offsetWidth;
      const sh = win.offsetHeight;
      // offset → viewport delta (constant for both siblings in #content, even
      // while the parent is mid-slide).
      const pr = parentWin.getBoundingClientRect();
      const dx = pr.left - parentWin.offsetLeft;
      const dy = pr.top - parentWin.offsetTop;
      const parentRect = { left: finalLeft + dx, top: finalTop + dy, width: w, height: h };
      const sheetRect = {
        left: Math.round(finalLeft + w / 2 - sw / 2) + dx,
        top: finalTop + tbH + dy,
        width: sw,
        height: sh,
      };
      genieSheetIn(win, parentRect, sheetRect)
        .catch(() => revealSheet(win))
        .finally(() => {
          entering = false;
        });
    });
  }

  const obs = new MutationObserver(() => {
    if (!document.body.contains(parentWin)) onDismiss?.();
  });
  obs.observe(parentWin.parentNode || document.body, { childList: true });

  return function teardownSheet() {
    cancelled = true;
    obs.disconnect();
    if (cbBody) /** @type {any} */ (cbBody).inert = false;

    const finish = () => {
      if (raf) cancelAnimationFrame(raf);
      parentWin.style.transition = "";
      dim.remove();
      win.remove();
    };

    // Collapse the sheet back into the parent's box, CONCURRENTLY with the
    // parent sliding home — but only if the open warp already finished (else
    // the snapshot/positions are unstable). The collapse target is the parent's
    // box where it sits now (the dismiss gesture's anchor).
    if (useGenie && !entering) {
      const targetRect = parentWin.getBoundingClientRect();
      parentWin.style.transition = SLIDE;
      parentWin.style.left = origLeft + "px";
      parentWin.style.top = origTop + "px";
      dim.classList.add("closing");
      genieSheetOut(win, targetRect, finish);
    } else {
      parentWin.style.transition = SLIDE;
      parentWin.style.left = origLeft + "px";
      parentWin.style.top = origTop + "px";
      dim.classList.add("closing");
      win.classList.remove("visible"); // cb-window fade-out
      win.style.opacity = "0";
      setTimeout(finish, SLIDE_MS);
    }
  };
}
