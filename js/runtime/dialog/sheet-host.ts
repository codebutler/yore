// Sheet host — visually attaches a sheet dialog Window to its parent window:
//   • a body-only dim over the parent's content (the parent titlebar stays
//     interactive above it, and the rest of the desktop stays usable);
//   • the sheet centered horizontally just below the parent titlebar, following
//     the parent each frame so dragging the parent moves the pair;
//   • a one-time parent slide so the sheet lands fully on-screen, reversed on close;
//   • the parent BODY set inert while the sheet is open (v1 dialog-host parity).
//
// HOST REALM only (no compartment boundary). Window frames live inside per-window
// shadow roots, so els are resolved through the WindowingHost registry
// (activePlatform().windowing.hostEl(key)), NOT a light-DOM document.querySelector
// (which can't pierce the shadow) and NOT off the WM policy struct (which no
// longer carries el). The dim is a host div the sheet host owns + repositions
// each frame — a WM scrim sizes once and can't follow a parent drag.
import { activePlatform } from "/js/platform/contract/index.ts";

const SLIDE_MS = 180;
// Sheet reveal: it emerges from BEHIND the parent titlebar — starts hidden above
// its resting top (clipped to the titlebar's bottom edge) and slides DOWN into
// place. Classic early-Mac-OS-X sheet (v1 css/cb-dialog.css@77dbc58e:
// `.cb-dialog-sheet-host{overflow:hidden}` + child `translateY(-100%)→0`); the
// slide CSS was dropped when v1's dialog CSS moved to JS and never reimplemented.
const SHEET_ENTRY_MS = 220;
const FALLBACK_TITLEBAR_H = 20;
const MARGIN = 12;
const TASKBAR_RESERVE = 28;

// Ease-out cubic — fast then settling, matching the v1 `ease-out` slide.
function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}
// Above the normal window band, below the modal band the sheet itself rides
// (pushModal puts the sheet at Z.modal + …), so the sheet paints over its dim.
const SHEET_DIM_Z = 1400;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi));
}

/**
 * Attach a sheet (already mounted + registered in the WM) to its parent window
 * by instanceKey. `onDismiss` is called with NO args when the dim is pressed.
 * Returns a teardown fn that stops the rAF loop, clears the parent body inert,
 * removes the dim, and slides the parent back to its original position.
 */
export function attachSheetGlue(sheetKey: string, parentKey: string, onDismiss: () => void): () => void {
  const parentEl = activePlatform().windowing.hostEl(parentKey);
  const sheetEl = activePlatform().windowing.hostEl(sheetKey);
  if (!parentEl || !sheetEl) return () => {};
  const parent: HTMLElement = parentEl;
  const sheet: HTMLElement = sheetEl;

  const origLeft = parseFloat(parent.style.left) || parent.offsetLeft;
  const origTop = parseFloat(parent.style.top) || parent.offsetTop;
  let positioned = false;
  let rafId = 0;
  // Timestamp the reveal began (set on the first frame the sheet has a measured
  // size). Null until then; once past SHEET_ENTRY_MS the slide is done.
  let entryStart: number | null = null;

  // Parent body inert while the sheet is open (the body, not the titlebar — so
  // the titlebar stays draggable + closeable). This is the sheet's modality.
  const body = parent.querySelector<HTMLElement>("[data-window-body]");
  if (body) body.inert = true;

  // Body-only dim the sheet host owns + repositions each frame.
  const dim = document.createElement("div");
  dim.setAttribute("data-sheet-dim", sheetKey);
  dim.style.position = "fixed";
  dim.style.zIndex = String(SHEET_DIM_Z);
  dim.style.background = "rgb(var(--c-fg) / 0.18)";
  dim.style.opacity = "0";
  dim.style.transition = "opacity 140ms ease-out";
  dim.style.cursor = "var(--cursor-not-allowed)";
  const onPointerDown = (e: Event): void => {
    if (e.target === dim) onDismiss();
    e.preventDefault();
    e.stopPropagation();
  };
  dim.addEventListener("pointerdown", onPointerDown, true);
  document.body.appendChild(dim);
  requestAnimationFrame(() => {
    dim.style.opacity = "1";
  });

  function titlebarH(): number {
    const tb = parent.querySelector<HTMLElement>("[data-titlebar]");
    return tb ? tb.offsetHeight : FALLBACK_TITLEBAR_H;
  }

  function sync(): void {
    const p = parent.getBoundingClientRect();
    const tbH = titlebarH();
    const sw = sheet.offsetWidth;
    const sh = sheet.offsetHeight;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const waRight = vw;
    const waBottom = vh - TASKBAR_RESERVE;

    // Dim covers the parent BODY region only (below the titlebar).
    dim.style.left = `${Math.round(p.left)}px`;
    dim.style.top = `${Math.round(p.top + tbH)}px`;
    dim.style.width = `${Math.round(p.width)}px`;
    dim.style.height = `${Math.round(Math.max(0, p.height - tbH))}px`;

    // One-time: once the sheet has a measured size, slide the parent so the
    // sheet fits fully on-screen below the titlebar.
    if (!positioned && sw > 0 && sh > 0) {
      const idealLeft = clamp(origLeft, MARGIN, waRight - MARGIN - p.width);
      const idealTop = clamp(origTop, MARGIN, waBottom - MARGIN - tbH - sh);
      if (Math.round(idealLeft) !== Math.round(origLeft) || Math.round(idealTop) !== Math.round(origTop)) {
        activePlatform().windowing.slideWindowTo(parentKey, { left: Math.round(idealLeft), top: Math.round(idealTop) }, SLIDE_MS);
      }
      positioned = true;
    }

    // Sheet centered horizontally on the parent, resting just below its
    // titlebar. `top` always tracks the parent (so a parent drag moves the pair);
    // the reveal rides ON TOP via `transform`, so the two never fight.
    const pLeft = parseFloat(parent.style.left) || p.left;
    const pTop = parseFloat(parent.style.top) || p.top;
    sheet.style.left = `${Math.round(pLeft + p.width / 2 - sw / 2)}px`;
    sheet.style.top = `${Math.round(pTop + tbH)}px`;

    // Reveal: translate the sheet up behind the titlebar by the not-yet-revealed
    // amount, and clip that same amount off its top — so it appears to slide DOWN
    // out from under the parent titlebar. Cleared once the slide completes.
    if (entryStart === null && sw > 0 && sh > 0) entryStart = performance.now();
    if (entryStart !== null) {
      const t = Math.min(1, (performance.now() - entryStart) / SHEET_ENTRY_MS);
      const hidden = (1 - easeOutCubic(t)) * sh;
      if (t < 1) {
        sheet.style.transform = `translateY(${-hidden}px)`;
        sheet.style.clipPath = `inset(${Math.ceil(hidden)}px 0 0 0)`;
      } else {
        sheet.style.transform = "";
        sheet.style.clipPath = "";
      }
    }

    rafId = requestAnimationFrame(sync);
  }
  sync();

  return function teardown(): void {
    cancelAnimationFrame(rafId);
    if (body) body.inert = false;
    dim.removeEventListener("pointerdown", onPointerDown, true);
    if (dim.parentNode) dim.parentNode.removeChild(dim);
    activePlatform().windowing.slideWindowTo(parentKey, { left: origLeft, top: origTop }, SLIDE_MS);
  };
}
