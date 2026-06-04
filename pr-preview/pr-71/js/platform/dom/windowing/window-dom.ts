// Window DOM mechanics (HOST realm) — every el-touching operation the window
// manager performs, isolated from its decision logic. DOM is allowed here.
import type { Geometry, WindowRect } from "/js/platform/contract/windowing.ts";
export type { Geometry, WindowRect };

// ── z-order ────────────────────────────────────────────────────────────────
export function applyZ(el: HTMLElement, z: number): void {
  el.style.zIndex = String(z);
}

// ── Active / attention attributes ────────────────────────────────────────────
export function setActiveAttr(el: HTMLElement, active: boolean): void {
  el.toggleAttribute("data-active", active);
}
export function clearActiveAttr(el: HTMLElement): void {
  el.removeAttribute("data-active");
}
export function hasAttention(el: HTMLElement): boolean {
  return el.hasAttribute("attention");
}
export function setAttention(el: HTMLElement): void {
  el.setAttribute("attention", "");
}
export function clearAttention(el: HTMLElement): void {
  el.removeAttribute("attention");
}

// ── Visibility / geometry ─────────────────────────────────────────────────────
export function setDisplay(el: HTMLElement, value: string): void {
  el.style.display = value;
}
export function setOpacity(el: HTMLElement, value: string): void {
  el.style.opacity = value;
}
export function setBoxShadow(el: HTMLElement, value: string): void {
  el.style.boxShadow = value;
}
export function readGeometry(el: HTMLElement): Geometry {
  return { left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height };
}
export function applyGeometry(el: HTMLElement, geo: Partial<Geometry>): void {
  if (geo.left !== undefined) el.style.left = geo.left;
  if (geo.top !== undefined) el.style.top = geo.top;
  if (geo.width !== undefined) el.style.width = geo.width;
  if (geo.height !== undefined) el.style.height = geo.height;
}
// The window's LIVE laid-out rect (getBoundingClientRect → plain numbers). The
// inert projection placement/menus measure through — no DOMRect crosses out.
export function measureRect(el: HTMLElement): WindowRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
}
// Animate a window's left/top to a new position over durationMs, then strip the
// transition so subsequent (per-rAF) geometry writes aren't animated. Used by a
// sheet to slide its parent into a position where the sheet fits on-screen.
export function slideTo(el: HTMLElement, left: number, top: number, durationMs: number): void {
  el.style.transition = `left ${durationMs}ms ease, top ${durationMs}ms ease`;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  setTimeout(() => {
    el.style.transition = "";
  }, durationMs);
}

// ── Reads ──────────────────────────────────────────────────────────────────
export function isConnected(el: HTMLElement): boolean {
  return el.isConnected;
}
// Offset readers with an inline-style fallback (offset* reads 0 on a
// display:none window, so fall back to the stored left/top).
export function offsetLeft(el: HTMLElement): number {
  return el.offsetLeft || parseFloat(el.style.left) || 0;
}
export function offsetTop(el: HTMLElement): number {
  return el.offsetTop || parseFloat(el.style.top) || 0;
}
// Inline-style left/top (the drag origin) — no live-layout fallback.
export function styleLeft(el: HTMLElement): number {
  return parseFloat(el.style.left) || 0;
}
export function styleTop(el: HTMLElement): number {
  return parseFloat(el.style.top) || 0;
}

// ── Resize grip ──────────────────────────────────────────────────────────────
// Hidden while maximized (v1 hides cb-resize on `.maximized`).
export function setGripVisible(el: HTMLElement, visible: boolean): void {
  const grip = el.querySelector("[data-wm-resize]");
  if (grip instanceof HTMLElement) grip.style.display = visible ? "" : "none";
}

// ── Modal scrim ──────────────────────────────────────────────────────────────
// Build the pointer-intercepting scrim for a modal. A desktop modal (no parent)
// covers the full viewport; a sheet covers its parent window's rect — read from
// the live rect, falling back to the parent's inline geometry pre-paint. The
// scrim sits one z below its own modal so it traps everything beneath the modal
// without occluding the modal surface.
// onDismiss (optional): called with NO ARGS when the user mousedowns directly on
// the scrim (not a child bubble). For desktop modals this cancels the dialog —
// matching v1 dialog-host.js:40-43 (`e.target === host → onDismiss()`). The
// MouseEvent is never passed (host DOM ref must not cross the membrane).
export function createScrim(
  id: string,
  parentEl: HTMLElement | null,
  z: number,
  onDismiss?: () => void,
): HTMLElement {
  const scrim = document.createElement("div");
  scrim.setAttribute("data-modal-scrim", id);
  scrim.style.zIndex = String(z - 1);
  scrim.style.cursor = "var(--cursor-not-allowed)";
  scrim.style.position = "fixed";
  scrim.style.background = "rgba(0, 0, 0, 0.35)";
  scrim.style.opacity = "0";
  scrim.style.transition = "opacity 120ms ease-out";
  if (parentEl) {
    const sizeToParent = (): void => {
      const r = parentEl.getBoundingClientRect();
      const left = r.width ? r.left : parseFloat(parentEl.style.left) || 0;
      const top = r.height ? r.top : parseFloat(parentEl.style.top) || 0;
      const width = r.width || parseFloat(parentEl.style.width) || 0;
      const height = r.height || parseFloat(parentEl.style.height) || 0;
      scrim.style.left = `${left}px`;
      scrim.style.top = `${top}px`;
      scrim.style.width = `${width}px`;
      scrim.style.height = `${height}px`;
    };
    sizeToParent();
    requestAnimationFrame(sizeToParent);
  } else {
    scrim.style.inset = "0";
  }
  const swallow = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };
  // Dismiss + swallow on POINTERDOWN — the first event of a real click. It must
  // be pointerdown, NOT mousedown: this handler's preventDefault() suppresses the
  // compatibility mousedown (pointer-events spec), so an onDismiss wired to
  // mousedown never fires on a real pointer-driven click (it only fired under a
  // synthetic mousedown dispatch). onDismiss is called with NO ARGS — the event
  // is intentionally withheld so no host DOM ref crosses the membrane.
  // e.target === scrim mirrors v1 dialog-host.js:40-43 (dismiss only a direct
  // scrim press, not a child bubble). Desktop modals provide onDismiss; sheets do not.
  scrim.addEventListener(
    "pointerdown",
    (e: Event): void => {
      if (onDismiss && e.target === scrim) onDismiss();
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  scrim.addEventListener("mousedown", swallow, true);
  scrim.addEventListener("click", swallow, true);
  return scrim;
}
// Mount the scrim + fade it in on the next frame (opacity starts at 0).
export function mountScrim(scrim: HTMLElement): void {
  document.body.appendChild(scrim);
  requestAnimationFrame(() => { scrim.style.opacity = "1"; });
}
export function removeScrim(scrim: HTMLElement): void {
  scrim.remove();
}
