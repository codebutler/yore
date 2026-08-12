// Modal hosting for mountWindow. A modal window is a <yore-window> placed
// inside a plain, fixed-position toolkit div (`.yore-modal-host`) — NOT a
// native <dialog> (epic #420 dialogs PR2 deleted the codebase's last
// showModal() call). A native <dialog> used to give us top-layer stacking,
// ::backdrop, the focus trap, and Esc for free; this module reimplements
// each of those as explicit mechanism:
//   - top-of-stack z-index — --z-dialog (tokens.css / window-manager Z),
//     a distinct band above the boot curtain and below menus, not DOM order.
//   - a real backdrop element (`.yore-modal-backdrop`) with the same fade the
//     old ::backdrop had.
//   - an outside-inert focus trap: every OTHER document.body child is set
//     `inert` for the duration (refcounted — see `inertOutsideChildrenOf` —
//     so a modal opened over another modal, e.g. an alert over the Log Off
//     panel, restores exactly what each host inerted, independent of close
//     order), plus an explicit Tab/Shift-Tab wrap over the host's own
//     focusable descendants (inert alone would let Tab escape to browser
//     chrome — there's nothing else on the page to receive it).
//   - Esc → onDismiss via the keyboard broker (js/keyboard.js), pushed at
//     mount so it sits UNDER dialog.js's own "yore-dialog" handler (pushed
//     after mount resolves) and consumes first when present.
//   - focus restore: the previously-focused element regains focus on close,
//     mirroring what showModal()/close() did automatically.
//   - fullscreen policy: opening a modal while the page is in
//     element-fullscreen (a game, a video) exits fullscreen first — a system
//     dialog must always be visible.
// yore-window still provides all chrome. This module is pure DOM: it knows
// nothing about promises or button semantics (that lives in dialog.js).

import { workingArea } from "./index.ts";
import {
  hostsEnabled,
  setWindowHostSkipped,
  setWindowHostBitmapFrozen,
  captureWindow,
  windowHostOf,
  disposeWindowHost,
  screenHost,
} from "../html-canvas.ts";
import { windowHandle } from "../../sdk/platform/window.ts";
import { animDuration } from "../anim-speed.ts";
// Matches genie.js BASE_DURATION — the genie warp and the parent slide are
// driven from this one duration so they run for EXACTLY the same time.
// runGenie is static too: a dynamic import() before capture was adding a
// yield on the open path even though this module already pulled GENIE_MS
// (so the chunk was loaded) — that delay let the parent slide finish
// before the warp started (reads as "delay then pop").
import { BASE_DURATION as GENIE_MS, runGenie } from "../window-effects/genie.ts";
import { fxEnabled } from "../window-effects/prefs.ts";
import { pushHandler } from "../keyboard.ts";

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

// ── Sheet open/close debug ───────────────────────────────────────────────
// localStorage["yore.sheets.debug"]="1" → narrate the whole attach/capture/
// genie/slide pipeline ([sheets] lines). Flip on, reproduce Run→Browse,
// paste the log. Left in-tree so a "still no animation" report isn't a
// guessing game.
function sheetDebug(): boolean {
  try {
    return globalThis.localStorage?.getItem("yore.sheets.debug") === "1";
  } catch {
    return false;
  }
}
function dbg(...args: unknown[]): void {
  if (sheetDebug()) console.info("[sheets]", ...args);
}

// ── Owned CSS (relocated verbatim from the deleted css/yore-dialog.css, epic
// #420 dialogs PR4) ──────────────────────────────────────────────────────
// This module builds the modal host + backdrop (`createModalHost`) and the
// sheet dim (`attachSheet`) — light-DOM elements that live in `document.body`
// / `#content`, siblings of the window they attach to. They're the only
// thing that renders these classes, so the rules that style them belong
// here, adopted globally, instead of in a shared system-chrome file. Adopted
// lazily on first use (rather than at module load) since this module is
// reachable from main.js's pre-service-worker static graph
// (main.js → run-dialog.js → app-mount.js → here) and an early
// `document.adoptedStyleSheets` write has no benefit before either helper
// below is actually called.
const DIALOG_HOST_CSS = `
/* Modal host — a chrome-less, fixed-position div (createModalHost, below)
 * that only provides modality: top-of-stack z-index (--z-dialog, above the
 * boot curtain, below menus — see tokens.css / window-manager/index.js's
 * Z), a real backdrop child element (below, since there's no native
 * ::backdrop off a plain div), an outside-inert focus trap, Esc routed
 * through the keyboard broker, and focus restore on close — everything a
 * native <dialog>'s showModal() used to give for free (epic #420 dialogs
 * PR2 deleted the last showModal() call in the codebase). It fills the
 * viewport (rather than shrink-wrapping + margin:auto centering) so the
 * absolutely-positioned window child can be placed/dragged anywhere;
 * hostModal() centres it on open. The window child carries all chrome. */
.yore-modal-host {
  position: fixed;
  inset: 0;
  z-index: var(--z-dialog);
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  max-width: none;
  max-height: none;
  overflow: visible;
}
/* The backdrop is a real child element (not a ::backdrop pseudo — that only
 * exists for a native <dialog>/fullscreen element), inserted before the
 * window child so it paints underneath. */
.yore-modal-host .yore-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.35);
  opacity: 0;
  transition: opacity 120ms ease-out;
}
.yore-modal-host.open .yore-modal-backdrop    { opacity: 1; }
.yore-modal-host.closing .yore-modal-backdrop { opacity: 0; }

/* ── Sheet mode ──────────────────────────────────────────────────────
 * The sheet + dim are siblings of the windows (in #content), positioned by
 * JS (left/top/z synced to the parent each frame, attachSheet above) so the
 * sheet is NOT clipped by the window's overflow and can be larger than it. */

/* Dim over the parent window's body region. JS sets left/top/width/
 * height/z-index inline; this styles appearance + the fade. */
.yore-dialog-sheet-dim {
  position: absolute;
  background: rgb(var(--c-fg) / 0.18);
  opacity: 0;
  transition: opacity 140ms ease-out;
  pointer-events: auto;
}
.yore-dialog-sheet-dim.open    { opacity: 1; }
.yore-dialog-sheet-dim.closing { opacity: 0; }

/* Sheet — a window attached to a parent window. attachSheet sets
 * left/top/z each frame (centered on the parent's top edge, viewport-clamped);
 * we only cap the size here. NO transform: the window owns transform for
 * its fade-in, so the JS sets the real left edge rather than
 * translateX(-50%). */
.yore-window.yore-dialog-sheet {
  position: absolute;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 24px);
}

/* Early-Mac-OS-X sheets have no titlebar of their own — they slide out of the
 * PARENT's titlebar as a borderless panel. Hide the sheet's titlebar entirely;
 * a sheet is dismissed via its own buttons, Esc, or clicking the dimmed parent
 * area (buttonless sheets rely on the latter two).
 * !important: the WindowSurface titlebar's display: flex is set INLINE at
 * construction (.flexRow()), which beats any stylesheet rule of plain
 * specificity — same reasoning as sdk/gui/window-surface.ts's FRAME_CSS
 * paper-skin rules. */
.yore-window.yore-dialog-sheet .yore-window-titlebar { display: none !important; }
`;

let dialogHostStyleSheet: CSSStyleSheet | null = null;
function ensureDialogHostStyles() {
  if (dialogHostStyleSheet) return;
  dialogHostStyleSheet = new CSSStyleSheet();
  dialogHostStyleSheet.replaceSync(DIALOG_HOST_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, dialogHostStyleSheet];
}

// Parent slide when a sheet makes room. Under permanent hosts, CSS left/top
// transitions desync from the canvas paint (inline jumps; hit-test matrices
// go stale while skipped) — so we rAF-setFrame the slide instead. Same
// duration either way so it stays locked to the genie.
const SLIDE_MS = 180;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

type SlideBox = HTMLElement & { _cbSlideToken?: object };

/** Cancel an in-flight slideFrame on this window (if any). */
function cancelSlideFrame(win: HTMLElement) {
  const box = windowHandle(win).frameNode().raw as SlideBox;
  box._cbSlideToken = undefined;
}

/**
 * Animate a window frame to (left, top) over `ms` via the handle's setFrame.
 * Applies the first sample synchronously so a genie kicked from the same
 * turn shares the clock — deferring the first write to rAF left the slide
 * one frame behind the warp and caused an end-of-appear snap when the
 * slide's final setFrame landed after reveal.
 */
function slideFrame(win: HTMLElement, left: number, top: number, ms: number) {
  const box = windowHandle(win).frameNode().raw as SlideBox;
  box.style.transition = "";
  const from = windowHandle(win).liveFrame();
  const start = performance.now();
  const token = {};
  box._cbSlideToken = token;
  const step = (now: number) => {
    if (box._cbSlideToken !== token) return;
    const t = Math.min(1, (now - start) / Math.max(1, ms));
    const e = easeOutCubic(t);
    windowHandle(win).setFrame({
      left: from.left + (left - from.left) * e,
      top: from.top + (top - from.top) * e,
    });
    if (t < 1) requestAnimationFrame(step);
    else windowHandle(win).setFrame({ left, top });
  };
  step(start);
}

// Genie sheet effect — reuse the window-minimize genie warp so a sheet warps
// out of (and sucks back into) its PARENT window's box, the way classic Mac OS X
// sheets grew out of the window that spawned them. The warp's narrow end is the
// parent's footprint (e.g. the Run dialog) and its wide end is the open sheet
// (e.g. the file picker), so the sheet appears to expand out of the parent — and
// it plays CONCURRENTLY with the parent's slide-to-make-room. Gated on the same
// drawElementImage capability as the window genie; callers fall back to the
// plain yore-window fade when it's unavailable.

function titlebarH(winEl: HTMLElement) {
  const tb = winEl.querySelector<HTMLElement>("yore-titlebar");
  return tb ? tb.offsetHeight : 0;
}

// Restore the sheet to its normal (class-governed) painted state after a warp.
function revealSheet(win: HTMLElement) {
  win.style.transform = "";
  win.style.opacity = "";
  win.style.visibility = "";
  win.style.transition = "";
  win.classList.add("visible");
}

/** Genie owns sheet appear — drop the default window fade-in so capture isn't mid-tween. */
function disarmWindowFadeIn(win: HTMLElement) {
  // `.yore-window.fade-in` starts at opacity:0 / scale(0.98) with a 0.5s
  // transition — the same ballpark as GENIE_MS. mountWindow flips `.visible`
  // right after attachSheet returns (before our rAF capture), so the open
  // snapshot was a nearly-blank mid-fade frame while close captured a settled
  // opaque window. That reads as "delay then pop" on appear, fine on dismiss.
  win.classList.remove("fade-in");
  win.style.transition = "none";
  win.classList.add("visible");
  win.style.opacity = "1";
  win.style.transform = "none";
  win.style.visibility = "visible";
  // Commit the no-transition end state before the next paint/capture.
  void win.offsetWidth;
}

// Snapshot the sheet at full size and expand it out of the parent box. Both
// endpoints are passed as FUNCTIONS (`targetFn` = the parent's live box,
// `winFn` = the sheet's live rect) so the warp TRACKS the parent as it slides —
// the genie's origin moves along with the dialog. `duration` matches the
// concurrent slide. The sheet is kept unpainted until the warp reveals it.
// Best-effort: on capture failure it just reveals normally.
type RectLike = { left: number; top: number; width: number; height: number };

/**
 * Capture the sheet and expand it out of the parent. `onReady` fires the
 * moment the warp is about to start (snapshot in hand, live sheet hidden)
 * — attachSheet uses that to kick the parent slide so the two stay locked.
 * Starting the slide any earlier (while we waited on capture) made the
 * open path read as "delay, then pop": slide finished, then the warp
 * finally appeared for a few frames at the destination.
 */
async function genieSheetIn(
  win: HTMLElement,
  targetFn: () => RectLike,
  winFn: () => RectLike,
  duration: number,
  hooks: { onReady?: () => void; onLand?: () => void } = {},
) {
  const { onReady, onLand } = hooks;
  const t0 = performance.now();
  // Keep the live host OFF the screen composite for the whole open path
  // (attachSheet already skipped it). Unskip-to-capture was the pre-genie
  // flicker: full-size sheet painted at the parent's pre-slide spot for
  // ~100ms, then the warp started. Instead: stay screen-skipped, keep the
  // host paintable (`hide: false`), warm+copy the bitmap, freeze, genie.
  disarmWindowFadeIn(win);
  setWindowHostSkipped(win, true, { hide: false });
  const host = windowHostOf(win);
  for (let i = 0; i < 3; i++) {
    if (host && host.width > 1 && host.height > 1) break;
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  }
  const snapshot = await captureWindow(win, { rect: winFn() });
  dbg("genieSheetIn:capture", {
    ms: +(performance.now() - t0).toFixed(1),
    ok: !!snapshot,
    host: host
      ? { w: host.width, h: host.height, sw: host.style.width, sh: host.style.height }
      : null,
    rect: winFn(),
    neck: targetFn(),
  });
  if (!snapshot) {
    setWindowHostSkipped(win, false);
    revealSheet(win);
    onReady?.();
    return;
  }
  // Freeze the host bitmap (visibility:hidden) so accidental paints can't
  // blank it; warp owns the pixels from here.
  setWindowHostSkipped(win, true, { hide: true });
  dbg("genieSheetIn:runGenie", { ms: +(performance.now() - t0).toFixed(1), duration });
  const ok = await runGenie(win, targetFn, "restore", {
    snapshot,
    rect: winFn,
    duration,
    neck: "top", // parent sits above the sheet — pour up into it, don't fold
    // First overlay frame is up — kick the parent slide in lockstep.
    onPrimed: () => onReady?.(),
    // Pin before the final overlay redraw (runGenie redraws at progress=1
    // between onBeforeFinish and onFinish).
    onBeforeFinish: () => {
      const last = winFn();
      onLand?.();
      const landed = winFn();
      dbg("genieSheetIn:land", {
        ms: +(performance.now() - t0).toFixed(1),
        last,
        landed,
        dLeft: +(landed.left - last.left).toFixed(2),
        dTop: +(landed.top - last.top).toFixed(2),
      });
    },
    onFinish: async () => {
      // Reveal under the (just-redrawn) overlay. Keep the host bitmap FROZEN
      // (the capture the overlay is textured with) so a live redraw can't
      // shift layout under the handoff; only composite that warm bitmap
      // into the screen. Unfreeze after the overlay has dropped.
      setWindowHostBitmapFrozen(win, true);
      setWindowHostSkipped(win, false);
      revealSheet(win);
      screenHost()?.requestPaint?.();
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      const landed = winFn();
      const screen = windowHandle(win).screenRect();
      dbg("genieSheetIn:handoff", {
        ms: +(performance.now() - t0).toFixed(1),
        landed,
        screen,
        dScreenLeft: +(screen.left - landed.left).toFixed(2),
        dScreenTop: +(screen.top - landed.top).toFixed(2),
        dScreenW: +(screen.width - landed.width).toFixed(2),
        dScreenH: +(screen.height - landed.height).toFixed(2),
      });
      dbg("genieSheetIn:finish", { ms: +(performance.now() - t0).toFixed(1) });
      // Overlay tears down on the next rAF after we return — unfreeze after.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => setWindowHostBitmapFrozen(win, false));
      });
    },
  });
  if (!ok) {
    dbg("genieSheetIn:runGenie failed", { ms: +(performance.now() - t0).toFixed(1) });
    onLand?.();
    setWindowHostBitmapFrozen(win, false);
    setWindowHostSkipped(win, false);
    revealSheet(win);
    onReady?.();
  }
}

// Reverse: collapse the (visible) sheet back into the parent box (both tracked
// as functions, so the collapse follows the parent sliding home), then `done()`.
async function genieSheetOut(
  win: HTMLElement,
  targetFn: () => RectLike,
  winFn: () => RectLike,
  duration: number,
  done: () => void,
) {
  const t0 = performance.now();
  try {
    win.style.opacity = "1";
    setWindowHostSkipped(win, false);
    const snapshot = await captureWindow(win, { rect: winFn() });
    dbg("genieSheetOut:capture", {
      ms: +(performance.now() - t0).toFixed(1),
      ok: !!snapshot,
      rect: winFn(),
      neck: targetFn(),
    });
    if (snapshot) {
      win.style.visibility = "hidden";
      setWindowHostSkipped(win, true);
      await runGenie(win, targetFn, "minimize", { snapshot, rect: winFn, duration, neck: "top" });
    }
  } finally {
    setWindowHostSkipped(win, false);
    dbg("genieSheetOut:done", { ms: +(performance.now() - t0).toFixed(1) });
    done();
  }
}

// ── Inert registry (refcounted) ──────────────────────────────────────────
// Stacked modals — e.g. alertDialog opened over the Log Off panel — each
// inert every OTHER document.body child at open time. Refcounting is what
// makes this correct order-independently: opening the second modal ALSO
// inerts the first modal's own host (so it can't be clicked through), and
// closing the second only clears `inert` on elements no OTHER open modal
// still needs inerted — closing them in either order leaves the right state.
/** @type {Map<Element, number>} */
const inertCounts: Map<Element, number> = new Map();
let openModalCount = 0;

/**
 * @param {Element} host
 * @returns {() => void}
 */
function inertOutsideChildrenOf(host: Element): () => void {
  const touched: Element[] = [];
  for (const child of Array.from(document.body.children)) {
    if (child === host) continue;
    const prev = inertCounts.get(child) || 0;
    inertCounts.set(child, prev + 1);
    if (prev === 0) (child as HTMLElement).inert = true;
    touched.push(child);
  }
  return function restore() {
    for (const child of touched) {
      const cur = (inertCounts.get(child) || 1) - 1;
      if (cur <= 0) {
        inertCounts.delete(child);
        (child as HTMLElement).inert = false;
      } else {
        inertCounts.set(child, cur);
      }
    }
  };
}

// ── Focus trap ────────────────────────────────────────────────────────────
const FOCUSABLE_SEL =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), " +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

function isVisible(el: HTMLElement) {
  return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
}

// Walk light DOM + shadow roots (a dialog's body content lives inside the
// window's shadow root) collecting focusable, visible descendants in order.
/**
 * @param {Element|ShadowRoot} root
 * @param {HTMLElement[]} out
 */
function collectFocusable(root: Element | ShadowRoot, out: HTMLElement[]) {
  for (const el of Array.from(root.children)) {
    const h = el as HTMLElement;
    if (h.matches?.(FOCUSABLE_SEL) && isVisible(h)) out.push(h);
    if (h.shadowRoot) collectFocusable(h.shadowRoot, out);
    collectFocusable(h, out);
  }
}

// document.activeElement doesn't pierce shadow roots — walk down through
// nested shadow-root activeElements to find the real focused element.
function deepActiveElement() {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  return el;
}

// Explicit Tab/Shift-Tab wrap over `host`'s own focusable descendants.
// `inert` on everything outside the host stops Tab from reaching page
// content, but does nothing to stop it escaping to browser chrome (the
// address bar, devtools) once it walks off the last/first focusable
// element inside — a native <dialog> traps this for free; we don't get it
// for free from a plain div, so wrap explicitly.
/** @param {HTMLElement} host */
function trapTab(host: HTMLElement) {
  const onKeydown = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    /** @type {HTMLElement[]} */
    const focusables: HTMLElement[] = [];
    collectFocusable(host, focusables);
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = deepActiveElement();
    if (e.shiftKey) {
      if (active === first || !focusables.includes(active as HTMLElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !focusables.includes(active as HTMLElement)) {
      e.preventDefault();
      first.focus();
    }
  };
  host.addEventListener("keydown", onKeydown);
  return () => host.removeEventListener("keydown", onKeydown);
}

// createModalHost() — build the fixed-position host div + its backdrop
// child and append to <body>, empty. Called BEFORE the window's shadow root
// is attached (app-mount.js passes this straight to WindowSurface's
// `mountToContent(host)` as the shadow's final resting parent) so the
// window mounts directly into its real home — no detached-fragment scratch
// mount + reparent needed (that dance only existed to satisfy native
// <dialog>'s call-order requirement around showModal()).
export function createModalHost() {
  ensureDialogHostStyles();
  const host = document.createElement("div");
  host.className = "yore-modal-host";
  const backdrop = document.createElement("div");
  backdrop.className = "yore-modal-backdrop";
  host.appendChild(backdrop);
  document.body.appendChild(host);
  return host;
}

// hostModal(win, host, { onDismiss }) — `win` (an already-built yore-window)
// must already be a child of `host` (mounted via createModalHost() +
// WindowSurface#mountToContent(host)). Wires up modality — centering,
// inert-outside, focus trap, Esc, backdrop-click, focus restore — and
// returns a teardown fn. onDismiss fires for Esc / backdrop-click (the
// user-initiated cancel paths); the caller decides what value that resolves
// to and then calls teardown().
/**
 * @param {HTMLElement} win
 * @param {HTMLElement} host
 * @param {{ onDismiss?: () => void }} [opts]
 */
export function hostModal(
  win: HTMLElement,
  host: HTMLElement,
  { onDismiss }: { onDismiss?: () => void } = {},
) {
  // A system dialog must always be visible — a fullscreen game/video/emulator
  // would otherwise paint over it with no way to reach the dialog underneath.
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }

  const previouslyFocused = deepActiveElement();

  // Centre the window in the viewport once. The host fills the viewport and the
  // window is absolutely positioned, so we set its real left/top edge (not a
  // translate — yore-window owns `transform` for its fade-in). After this the
  // user can freely drag it; we don't re-centre.
  const centerWindow = () => {
    const w = win.offsetWidth;
    const h = win.offsetHeight;
    if (!w || !h) return;
    windowHandle(win).setFrame({
      left: Math.max(0, Math.round((window.innerWidth - w) / 2)),
      top: Math.max(0, Math.round((window.innerHeight - h) / 2)),
    });
  };
  centerWindow();
  // Re-centre on the next frame in case chrome/styles settle the size late.
  requestAnimationFrame(() => {
    centerWindow();
    host.classList.add("open");
  });

  openModalCount++;
  const restoreInert = inertOutsideChildrenOf(host);
  const untrapTab = trapTab(host);

  // Esc, via the same capture-phase keyboard broker every other transient UI
  // (menus, popovers) uses — pushed here at mount, so it sits UNDER whatever
  // handler the caller (dialog.js's "yore-dialog", boot-session.js's per-panel
  // handlers) pushes right after mount resolves; that handler consumes Esc
  // first when present, same layering the native `cancel` event used to give
  // for free. A required boot panel (no onDismiss) simply has nothing to do.
  const offEsc = pushHandler("modal-host", (e) => {
    if (e.key === "Escape") {
      onDismiss?.();
      return true;
    }
    return false;
  });

  // Backdrop click: a mousedown landing on the host itself or its backdrop
  // child (never on the window, which is a positioned descendant) —
  // mirrors the old click-on-<dialog> behavior.
  const onDown = (e: MouseEvent) => {
    const t = e.target as Element;
    if (t === host || t.classList?.contains("yore-modal-backdrop")) onDismiss?.();
  };
  host.addEventListener("mousedown", onDown);

  return function teardownModal() {
    offEsc();
    host.removeEventListener("mousedown", onDown);
    untrapTab();
    restoreInert();
    openModalCount--;
    if (openModalCount === 0 && inertCounts.size > 0) {
      console.warn(
        "[dialog-host] hostModal: inert registry not empty after the last modal closed",
        Array.from(inertCounts.keys()),
      );
    }
    // Focus restore, mirroring what a native <dialog>'s close() did for free.
    // `.isConnected` (not `document.contains`, which only walks the LIGHT
    // DOM) is what stays true for an element inside a window's shadow root —
    // most previously-focused elements live there.
    if (
      previouslyFocused &&
      previouslyFocused !== document.body &&
      previouslyFocused.isConnected &&
      !(previouslyFocused as HTMLElement).inert
    ) {
      try {
        (previouslyFocused as HTMLElement).focus();
      } catch {}
    }
    host.classList.add("closing");
    setTimeout(() => {
      host.remove();
    }, 140);
  };
}

// attachSheet(win, parentWin, { onGone }) — visually attach an already-mounted
// yore-window (a sibling in #content) to parentWin as a sheet: a dim over the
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
// under the genie path we disarm fade-in's transform; without genie the
// plain fade still owns opacity/scale, so we still must not fight it with
// a centering translate.
/**
 * @param {HTMLElement} win
 * @param {HTMLElement} parentWin
 * @param {{ onDismiss?: () => void }} [opts]
 */
export function attachSheet(
  win: HTMLElement,
  parentWin: HTMLElement,
  { onDismiss }: { onDismiss?: () => void } = {},
) {
  ensureDialogHostStyles();
  const dim = document.createElement("div");
  dim.className = "yore-dialog-sheet-dim";
  // Insert the dim BEFORE the sheet's frame box (the window itself, or its
  // yore-win-host when permanently hosted) so the window paints on top of it.
  // dim + frame share a parent and z-index band — DOM order is the tiebreaker.
  // Do NOT assume #content: hosted windows are lifted onto #yore-screen.
  const sheetFrame = windowHandle(win).frameNode().raw;
  const layer = sheetFrame.parentNode || document.getElementById("content") || document.body;
  layer.insertBefore(dim, sheetFrame);
  // Click the dimmed parent area to dismiss (the sheet has no close button).
  dim.addEventListener("mousedown", () => onDismiss?.());
  win.classList.add("yore-dialog-sheet");

  const cbBody = parentWin.querySelector<HTMLElement>("yore-body");
  if (cbBody) cbBody.inert = true;

  // Genie unfurl when permanent hosts are up; the plain yore-window fade
  // otherwise. Under genie: disarm `.fade-in` and omit the host from the
  // screen composite immediately (still paintable) so glue/capture never
  // flash a full-size sheet at the pre-slide position before the warp.
  const useGenie = hostsEnabled() && fxEnabled("genie");
  if (useGenie) {
    disarmWindowFadeIn(win);
    setWindowHostSkipped(win, true, { hide: false });
  }

  // The sheet stays glued below the parent's titlebar (centered). If that
  // placement would push it off the working area, we move the PARENT — not the
  // sheet — so the sheet is fully visible with the parent's titlebar above it
  // (classic Mac OS X sheet). The parent's pre-sheet position is restored on
  // close.
  const parentFrame = windowHandle(parentWin).frameNode().raw;
  parentFrame.style.transition = "";
  const origPos = windowHandle(parentWin).frame();
  const origLeft = origPos.left;
  const origTop = origPos.top;

  // The genie and the parent slide run for the SAME duration (so they finish
  // together). animDuration captures Shift-slowmo / cbAnim.set at open time.
  const openDur = useGenie ? animDuration(GENIE_MS) : SLIDE_MS;

  // One-time placement: figure out where the sheet should sit and slide the
  // PARENT there if needed. Re-runs if the sheet's measured height grows
  // substantially (file picker mounts empty for a frame — a too-early place
  // would freeze a no-op and never slide the parent out of the way).
  //
  // Under the genie path the slide is DEFERRED until capture finishes
  // (`startDeferredSlide` / genieSheetIn.onReady). Starting it in place()
  // raced the async capture: parent was already at its destination by the
  // time the warp began, so the open looked like a delay then a pop.
  let placed = false;
  let placedForH = 0;
  let slideArmed = !useGenie; // non-genie path slides immediately
  let slideStarted = !useGenie;
  let pendingSlide: { left: number; top: number } | null = null;
  function place() {
    const tbH = titlebarH(parentWin);
    const parentBox = windowHandle(parentWin).frameNode().raw;
    const w = parentBox.offsetWidth || parentWin.offsetWidth;
    const h = parentBox.offsetHeight || parentWin.offsetHeight;
    const sheetBoxEl = windowHandle(win).frameNode().raw;
    const sw = sheetBoxEl.offsetWidth || win.offsetWidth;
    const sh = sheetBoxEl.offsetHeight || win.offsetHeight;
    if (!sw || !sh) return;
    if (placed && sh <= placedForH + 8) return;
    const wa = workingArea();
    const M = 12;
    const sheetCx = clamp(origLeft + w / 2, wa.left + M + sw / 2, wa.right - M - sw / 2);
    const sheetTop = clamp(origTop + tbH, wa.top + M, wa.bottom - M - sh);
    const newLeft = Math.round(clamp(sheetCx - w / 2, wa.left + M, wa.right - M - w));
    const newTop = Math.round(clamp(sheetTop - tbH, wa.top + M, wa.bottom - M - h));
    placed = true;
    placedForH = sh;
    if (newLeft === origLeft && newTop === origTop) {
      pendingSlide = null;
      dbg("place:no-slide", { origLeft, origTop, sw, sh });
      return;
    }
    pendingSlide = { left: newLeft, top: newTop };
    dbg("place:target", { origLeft, origTop, newLeft, newTop, sw, sh, slideArmed });
    if (slideArmed) {
      // rAF writeFrame slide — concurrent with the genie when armed.
      slideFrame(parentWin, newLeft, newTop, openDur);
      pendingSlide = null;
    }
  }
  /** Final parent left/top the open slide is aiming at (for handoff pin). */
  let slideDest: { left: number; top: number } | null = null;
  function startDeferredSlide() {
    if (slideStarted) return; // onReady + catch must not double-slide
    slideStarted = true;
    slideArmed = true;
    if (!pendingSlide) {
      // Height may have grown while we were capturing — recompute.
      placed = false;
      place();
      // place() may have armed a pendingSlide or decided no-slide.
      if (pendingSlide) {
        const { left, top } = pendingSlide;
        slideDest = { left, top };
        pendingSlide = null;
        dbg("startDeferredSlide", { left, top, openDur, via: "replace" });
        if (left !== origLeft || top !== origTop) slideFrame(parentWin, left, top, openDur);
      } else {
        slideDest = { left: origLeft, top: origTop };
      }
      return;
    }
    const { left, top } = pendingSlide;
    pendingSlide = null;
    slideDest = { left, top };
    dbg("startDeferredSlide", { left, top, openDur });
    if (left !== origLeft || top !== origTop) slideFrame(parentWin, left, top, openDur);
  }

  // Glue the sheet directly below the parent's titlebar (centered on it) and
  // dim the parent's body region, every frame — so dragging/resizing/raising
  // the parent moves the pair as a unit.
  let raf = 0;
  function pinSheetToParent() {
    const tbH = titlebarH(parentWin);
    const parentBox = windowHandle(parentWin).frameNode().raw;
    const { left, top, width: w, height: h } = windowHandle(parentWin).frame();
    const sw = windowHandle(win).frameNode().raw.offsetWidth || win.offsetWidth;
    const z = parseInt(getComputedStyle(parentBox).zIndex, 10) || 0;
    dim.style.left = left + "px";
    dim.style.top = top + tbH + "px";
    dim.style.width = (w || parentBox.offsetWidth) + "px";
    dim.style.height = Math.max(0, (h || parentBox.offsetHeight) - tbH) + "px";
    dim.style.zIndex = String(z);
    windowHandle(win).setFrame({
      left: Math.round(left + (w || parentBox.offsetWidth) / 2 - sw / 2),
      top: Math.round(top + tbH),
      zIndex: z,
    });
  }
  function glue() {
    if (!placed) place();
    pinSheetToParent();
    raf = requestAnimationFrame(glue);
  }
  /** Cancel in-flight parent slide and land parent+sheet on the final rect. */
  function landOpenGeometry() {
    cancelSlideFrame(parentWin);
    if (slideDest) windowHandle(parentWin).setFrame({ left: slideDest.left, top: slideDest.top });
    pinSheetToParent();
  }

  // The genie's two endpoints, re-read LIVE every frame so the warp tracks the
  // parent while it slides. Both in viewport (CSS) pixels — same space as
  // genie's vw/vh and as slideFrame/writeFrame.
  //
  // IMPORTANT: read authored frame geometry (the handle frame()), NOT
  // getBoundingClientRect(). Under permanent hosts, GBC is driven by the
  // hit-test matrix `drawElementImage` writes during screen paint. That
  // transform lags `writeFrame` by at least a frame (requestPaint is async),
  // so a GBC-based neck stays glued to the parent's *pre-slide* spot while
  // the live parent (painted from style left/top via childDrawOrigin) moves
  // — the mesh stretches into a funnel from the bottom of the screen. Inline
  // left/top are what slideFrame updates every rAF, so they stay locked to
  // the visible parent.
  // Narrow end: a zero-height strip at the parent's titlebar BOTTOM, centered
  // on the parent. Width is CAPPED at the sheet's own width — the genie should
  // only ever grow outward (when the sheet is wider than the parent), never
  // start out wider than the sheet and shrink inward.
  const neckTarget = () => {
    const p = windowHandle(parentWin).frame();
    const pw = p.width || windowHandle(parentWin).frameNode().raw.offsetWidth || 1;
    const sheetHost = windowHandle(win).frameNode().raw;
    const sheetW =
      parseFloat(sheetHost.style.width) || sheetHost.offsetWidth || win.offsetWidth || 1;
    const width = Math.min(pw, sheetW);
    return {
      left: p.left + (pw - width) / 2,
      top: p.top + titlebarH(parentWin),
      width,
      height: 0,
    };
  };
  // Wide end: SAME math as pinSheetToParent (incl. Math.round), from the
  // parent's authored frame. Reading the sheet host's own left/top lagged
  // glue by a frame (glue is a separate rAF), so the last warp frame sat a
  // few px off where reveal landed. Parent style left/top are what slideFrame
  // writes — CSS px, genie space; do NOT use GBC while skipped.
  const sheetBox = () => {
    const tbH = titlebarH(parentWin);
    const parentBox = windowHandle(parentWin).frameNode().raw;
    const { left, top, width: w } = windowHandle(parentWin).frame();
    const pw = w || parentBox.offsetWidth || 1;
    const sheetHost = windowHandle(win).frameNode().raw;
    const sw = parseFloat(sheetHost.style.width) || sheetHost.offsetWidth || win.offsetWidth || 1;
    const sh =
      parseFloat(sheetHost.style.height) || sheetHost.offsetHeight || win.offsetHeight || 1;
    return {
      left: Math.round(left + pw / 2 - sw / 2),
      top: Math.round(top + tbH),
      width: sw,
      height: sh,
    };
  };

  place();
  glue();
  requestAnimationFrame(() => dim.classList.add("open"));
  dbg("attachSheet", {
    useGenie,
    openDur,
    origLeft,
    origTop,
    parentHosted: windowHandle(parentWin).isHosted(),
    sheetHosted: windowHandle(win).isHosted(),
  });

  // Genie + parent slide start together (slide deferred until capture is
  // ready — see place/startDeferredSlide). `entering` gates the dismiss path
  // so a very-early close falls back to a plain remove rather than a half-warp.
  let cancelled = false;
  let entering = useGenie;
  if (useGenie) {
    // Kick on the next frame so glue has written the sheet's first position
    // (capture rect / host size). No dynamic import yield — modules are static.
    requestAnimationFrame(() => {
      if (cancelled) {
        entering = false;
        startDeferredSlide();
        return;
      }
      genieSheetIn(win, neckTarget, sheetBox, openDur, {
        onReady: startDeferredSlide,
        onLand: landOpenGeometry,
      })
        .catch((err) => {
          dbg("genieSheetIn:catch", err);
          landOpenGeometry();
          setWindowHostSkipped(win, false);
          revealSheet(win);
          startDeferredSlide();
        })
        .finally(() => {
          entering = false;
        });
    });
  }

  const obs = new MutationObserver(() => {
    if (!document.body.contains(parentWin)) onDismiss?.();
  });
  obs.observe(parentWin.parentNode || document.body, { childList: true });

  // Returns a Promise that resolves when the close animation (or fade) has
  // finished and the sheet DOM is gone — dialog.js awaits this before
  // disposeContent() so the genie can capture a still-painted body.
  return function teardownSheet(): Promise<void> {
    cancelled = true;
    obs.disconnect();
    if (cbBody) cbBody.inert = false;

    return new Promise((resolve) => {
      const finish = () => {
        if (raf) cancelAnimationFrame(raf);
        windowHandle(parentWin).frameNode().raw.style.transition = "";
        dim.remove();
        // Drop the sheet AND its yore-win-host — a bare win.remove() leaves an
        // orphaned host on #yore-screen whose onpaint then throws
        // "Only immediate children of the <canvas>…".
        disposeWindowHost(win);
        dbg("teardown:disposed");
        resolve();
      };

      // Collapse the sheet back into the parent's box, CONCURRENTLY with the
      // parent sliding home over the same duration — but only if the open warp
      // already finished (else the snapshot/positions are unstable). The genie
      // tracks both the parent and the glued sheet as they slide home.
      if (useGenie && !entering) {
        const closeDur = animDuration(GENIE_MS);
        slideFrame(parentWin, origLeft, origTop, closeDur);
        dim.classList.add("closing");
        genieSheetOut(win, neckTarget, sheetBox, closeDur, finish);
      } else {
        slideFrame(parentWin, origLeft, origTop, SLIDE_MS);
        dim.classList.add("closing");
        win.classList.remove("visible"); // yore-window fade-out
        win.style.opacity = "0";
        setTimeout(finish, SLIDE_MS);
      }
    });
  };
}
