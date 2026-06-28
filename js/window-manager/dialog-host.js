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

// Genie sheet unfurl — reuse the window-minimize genie warp so a sheet pours
// out of (and sucks back into) a thin slot at the parent's titlebar, the way
// classic Mac OS X sheets did. The slot spans the sheet's full width at its top
// edge, so the genie collapses only VERTICALLY (a pure unfurl, no horizontal
// pinch). Gated on the same drawElementImage capability as the window genie;
// callers fall back to the plain cb-window fade when it's unavailable.
const SLOT_H = 8;

function titlebarH(winEl) {
  const tb = /** @type {HTMLElement|null} */ (winEl.querySelector("cb-titlebar"));
  return tb ? tb.offsetHeight : 0;
}

// The thin slot a sheet warps out of / into: its own top edge (glued to the
// parent's titlebar bottom), spanning its width.
function slotRect(rect) {
  return { left: rect.left, top: rect.top, width: rect.width, height: SLOT_H };
}

// Snapshot the (already-positioned) sheet at full size and pour it out of the
// titlebar slot. The sheet is kept unpainted (visibility:hidden) until the warp
// reveals it, so there's no fade-in underneath. Best-effort: on capture failure
// it just reveals the sheet normally.
async function genieSheetIn(win) {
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
  const rect = win.getBoundingClientRect();
  const snapshot = await captureWindow(win, { rect });
  if (!snapshot) {
    win.style.transform = "";
    win.style.opacity = "";
    win.style.visibility = "";
    win.classList.add("visible");
    return;
  }
  win.style.visibility = "hidden"; // overlay shows the warp; hide the live sheet
  await runGenie(win, slotRect(rect), "restore", {
    snapshot,
    rect,
    onFinish: () => {
      win.style.transform = "";
      win.style.opacity = "";
      win.style.visibility = "";
      win.classList.add("visible");
    },
  });
}

// Reverse: suck the (visible) sheet back into the titlebar slot, then `done()`.
async function genieSheetOut(win, done) {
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
      await runGenie(win, slotRect(rect), "minimize", { snapshot, rect });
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

  // One-time placement: figure out where the sheet should sit and slide the
  // PARENT there if needed. Returns true if the parent moved (so the genie can
  // wait for the slide to settle before snapshotting). No-op until the sheet
  // has a measured size.
  let placed = false;
  function place() {
    const tbH = titlebarH(parentWin);
    const w = parentWin.offsetWidth;
    const h = parentWin.offsetHeight;
    const sw = win.offsetWidth;
    const sh = win.offsetHeight;
    if (!sw || !sh) return false;
    const wa = workingArea();
    const M = 12;
    const sheetCx = clamp(origLeft + w / 2, wa.left + M + sw / 2, wa.right - M - sw / 2);
    const sheetTop = clamp(origTop + tbH, wa.top + M, wa.bottom - M - sh);
    const newLeft = Math.round(clamp(sheetCx - w / 2, wa.left + M, wa.right - M - w));
    const newTop = Math.round(clamp(sheetTop - tbH, wa.top + M, wa.bottom - M - h));
    placed = true;
    if (newLeft === origLeft && newTop === origTop) return false;
    // Slide the parent into place (Mac sheet slide). The per-frame glue below
    // reads the parent's interpolated position, so the sheet rides along. Clear
    // the transition after so a later user drag isn't laggy.
    parentWin.style.transition = SLIDE;
    parentWin.style.left = newLeft + "px";
    parentWin.style.top = newTop + "px";
    setTimeout(() => {
      parentWin.style.transition = "";
    }, SLIDE_MS);
    return true;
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

  const moved = place();
  glue();
  requestAnimationFrame(() => dim.classList.add("open"));

  // Once the sheet is positioned (and any parent slide has settled so its rect
  // is final), play the genie unfurl. `entering` gates the dismiss path so a
  // very-early close falls back to a plain remove rather than a half-warp.
  let cancelled = false;
  let entering = useGenie;
  if (useGenie) {
    const begin = () => {
      if (cancelled) {
        entering = false;
        return;
      }
      genieSheetIn(win)
        .catch(() => {
          win.style.transform = "";
          win.style.opacity = "";
          win.style.visibility = "";
          win.classList.add("visible");
        })
        .finally(() => {
          entering = false;
        });
    };
    if (moved) setTimeout(begin, SLIDE_MS);
    else requestAnimationFrame(() => requestAnimationFrame(begin));
  }

  const obs = new MutationObserver(() => {
    if (!document.body.contains(parentWin)) onDismiss?.();
  });
  obs.observe(parentWin.parentNode || document.body, { childList: true });

  return function teardownSheet() {
    cancelled = true;
    obs.disconnect();
    if (cbBody) /** @type {any} */ (cbBody).inert = false;
    // Slide the parent back to where it was; keep the rAF gluing the sheet to
    // it so the pair slides together, then stop + remove once it's home.
    parentWin.style.transition = SLIDE;
    parentWin.style.left = origLeft + "px";
    parentWin.style.top = origTop + "px";
    dim.classList.add("closing");

    const finish = () => {
      if (raf) cancelAnimationFrame(raf);
      parentWin.style.transition = "";
      dim.remove();
      win.remove();
    };

    // Genie the sheet back into the titlebar slot, then remove — but only if
    // the open warp already finished (else the snapshot/positions are unstable).
    if (useGenie && !entering) {
      genieSheetOut(win, finish);
    } else {
      win.classList.remove("visible"); // cb-window fade-out
      win.style.opacity = "0";
      setTimeout(finish, SLIDE_MS);
    }
  };
}
