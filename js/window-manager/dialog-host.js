// Modal hosting for mountWindow. A modal window is a <cb-window> placed
// INSIDE a native <dialog> so the browser provides top-layer stacking,
// ::backdrop, the focus trap, and Esc — things we don't want to re-implement.
// cb-window still provides all chrome. This module is pure DOM: it knows
// nothing about promises or button semantics (that lives in dialog.js).

import { workingArea } from "./index.js";
import { isSupported as canHtmlCanvas } from "../html-canvas.js";
import { animDuration } from "../anim-speed.js";
// Matches genie.js BASE_DURATION — the genie warp and the parent slide are
// driven from this one duration so they run for EXACTLY the same time.
import { BASE_DURATION as GENIE_MS } from "../window-effects/genie.js";

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

// Parent slide (fallback, non-genie path) when a sheet makes room.
const SLIDE_MS = 180;
const SLIDE = `left ${SLIDE_MS}ms ease-out, top ${SLIDE_MS}ms ease-out`;
// The genie path slides the parent over the genie's own duration (`ms`), so the
// two animations finish together.
const slideFor = (ms) => `left ${ms}ms ease-out, top ${ms}ms ease-out`;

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

// Snapshot the sheet at full size and expand it out of the parent box. Both
// endpoints are passed as FUNCTIONS (`targetFn` = the parent's live box,
// `winFn` = the sheet's live rect) so the warp TRACKS the parent as it slides —
// the genie's origin moves along with the dialog. `duration` matches the
// concurrent slide. The sheet is kept unpainted until the warp reveals it.
// Best-effort: on capture failure it just reveals normally.
async function genieSheetIn(win, targetFn, winFn, duration) {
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
  const snapshot = await captureWindow(win, { rect: winFn() });
  if (!snapshot) {
    revealSheet(win);
    return;
  }
  win.style.visibility = "hidden"; // overlay shows the warp; hide the live sheet
  await runGenie(win, targetFn, "restore", {
    snapshot,
    rect: winFn,
    duration,
    neck: "top", // parent sits above the sheet — pour up into it, don't fold
    onFinish: () => revealSheet(win),
  });
}

// Reverse: collapse the (visible) sheet back into the parent box (both tracked
// as functions, so the collapse follows the parent sliding home), then `done()`.
async function genieSheetOut(win, targetFn, winFn, duration, done) {
  try {
    const [{ captureWindow }, { runGenie }] = await Promise.all([
      import("../html-canvas.js"),
      import("../window-effects/genie.js"),
    ]);
    win.style.opacity = "1";
    const snapshot = await captureWindow(win, { rect: winFn() });
    if (snapshot) {
      win.style.visibility = "hidden";
      await runGenie(win, targetFn, "minimize", { snapshot, rect: winFn, duration, neck: "top" });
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

  // The genie and the parent slide run for the SAME duration (so they finish
  // together). animDuration captures Shift-slowmo / cbAnim.set at open time.
  const openDur = useGenie ? animDuration(GENIE_MS) : SLIDE_MS;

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
    const newLeft = Math.round(clamp(sheetCx - w / 2, wa.left + M, wa.right - M - w));
    const newTop = Math.round(clamp(sheetTop - tbH, wa.top + M, wa.bottom - M - h));
    placed = true;
    if (newLeft === origLeft && newTop === origTop) return;
    // Slide the parent into place (Mac sheet slide) — CONCURRENTLY with the
    // genie, over the same duration. The genie tracks the parent's live
    // (interpolating) position every frame, so the warp's origin moves with the
    // dialog. Clear the transition after so a later user drag isn't laggy.
    parentWin.style.transition = slideFor(openDur);
    parentWin.style.left = newLeft + "px";
    parentWin.style.top = newTop + "px";
    setTimeout(() => {
      parentWin.style.transition = "";
    }, openDur);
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

  // The genie's two endpoints, re-read LIVE every frame so the warp tracks the
  // parent while it slides. Both in viewport coords.
  // Narrow end: a zero-height strip at the parent's titlebar BOTTOM, centered on
  // the parent. Its width is CAPPED at the sheet's own width — the genie should
  // only ever grow outward (when the sheet is wider than the parent), never
  // start out wider than the sheet and shrink inward. So on a parent that's
  // already wider than the sheet, the strip is the sheet's width (no horizontal
  // motion); on a narrower parent, it's the parent's width and the sheet expands
  // out past the edges. The top edge collapses onto this strip's center — i.e.
  // exactly the titlebar bottom, where the sheet's own top edge attaches — so
  // the top of the warp stays glued to the titlebar instead of riding up into
  // the parent body.
  const neckTarget = () => {
    const r = parentWin.getBoundingClientRect();
    const width = Math.min(r.width, win.offsetWidth);
    return {
      left: r.left + (r.width - width) / 2,
      top: r.top + titlebarH(parentWin),
      width,
      height: 0,
    };
  };
  // Wide end: the sheet's current (glued) rect.
  const sheetBox = () => {
    const r = parentWin.getBoundingClientRect();
    const sw = win.offsetWidth;
    const sh = win.offsetHeight;
    return {
      left: r.left + (r.width - sw) / 2,
      top: r.top + titlebarH(parentWin),
      width: sw,
      height: sh,
    };
  };

  place();
  glue();
  requestAnimationFrame(() => dim.classList.add("open"));

  // Play the genie CONCURRENTLY with the parent's slide — the sheet expands out
  // of the parent's box, its origin tracking the dialog as it shifts to make
  // room. `entering` gates the dismiss path so a very-early close falls back to
  // a plain remove rather than a half-warp.
  let cancelled = false;
  let entering = useGenie;
  if (useGenie) {
    requestAnimationFrame(() => {
      if (cancelled) {
        entering = false;
        return;
      }
      genieSheetIn(win, neckTarget, sheetBox, openDur)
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
    // parent sliding home over the same duration — but only if the open warp
    // already finished (else the snapshot/positions are unstable). The genie
    // tracks both the parent and the glued sheet as they slide home.
    if (useGenie && !entering) {
      const closeDur = animDuration(GENIE_MS);
      parentWin.style.transition = slideFor(closeDur);
      parentWin.style.left = origLeft + "px";
      parentWin.style.top = origTop + "px";
      dim.classList.add("closing");
      genieSheetOut(win, neckTarget, sheetBox, closeDur, finish);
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
