// Window DOM mechanics (HOST realm) — every el-touching operation the window
// manager performs, isolated from its decision logic. DOM is allowed here.
import type { Geometry, WindowRect, WindowHandle } from "/js/platform/contract/windowing.ts";
import { computeFlipTransform, flipTransformToCss } from "/js/shared/geometry/window-flip.ts";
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

// ── Sheet glue (driven by the agnostic sheet-host via the WindowHandle) ──────
// The realized titlebar's height (a sheet rests just below the parent's), with a
// fallback for a window that has no titlebar.
export function titlebarHeight(el: HTMLElement): number {
  const tb = el.querySelector<HTMLElement>("[data-titlebar]");
  return tb ? tb.offsetHeight : 20;
}
// Set the window BODY inert (a sheet's modality — the titlebar stays live so the
// parent is still draggable/closeable). Toggled on sheet attach/detach.
export function setBodyInert(el: HTMLElement, inert: boolean): void {
  const body = el.querySelector<HTMLElement>("[data-window-body]");
  if (body) body.inert = inert;
}
// The sheet reveal: translate the window up behind the parent titlebar by the
// not-yet-revealed amount + clip that off the top, so it appears to slide DOWN.
// `null` clears (reveal complete).
export function setReveal(el: HTMLElement, hiddenPx: number | null): void {
  if (hiddenPx === null) {
    el.style.transform = "";
    el.style.clipPath = "";
  } else {
    el.style.transform = `translateY(${-hiddenPx}px)`;
    el.style.clipPath = `inset(${Math.ceil(hiddenPx)}px 0 0 0)`;
  }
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

// ── WindowHandle — the inert per-window control surface ──────────────────────
// What realizing a Window primitive yields (via the spec's windowControllerRef):
// the window-manager POLICY drives the window through this, never a raw el. Each
// method delegates to the el-ops above (closing over the realized frame); only
// structs (Geometry/WindowRect) or void cross out, so no host node escapes the
// realm boundary (WindowHandle : window :: BoxHandle : box).
const SHRINK_MS = 300;

// The window's task-button rect, read live by instanceKey — the minimize/restore
// FLIP target. Null when no task button (utility window) → caller hides instantly.
function taskButtonRect(key: string): DOMRect | null {
  if (typeof document === "undefined") return null;
  const btn = document.querySelector(`[data-task-button="${key}"]`);
  return btn instanceof HTMLElement ? btn.getBoundingClientRect() : null;
}

export function makeWindowHandle(el: HTMLElement, key: string): WindowHandle {
  // Per-handle re-entrancy guard for the minimize/restore FLIP (was a module Set
  // keyed by instanceKey; now a closure flag — one window, one handle).
  let animating = false;
  return {
    setZ: (z) => applyZ(el, z),
    setActive: (active) => setActiveAttr(el, active),
    clearActive: () => clearActiveAttr(el),
    hasAttention: () => hasAttention(el),
    setAttention: () => setAttention(el),
    clearAttention: () => clearAttention(el),
    setDisplay: (v) => setDisplay(el, v),
    setOpacity: (v) => setOpacity(el, v),
    setBoxShadow: (v) => setBoxShadow(el, v),
    readGeometry: () => readGeometry(el),
    measure: () => measureRect(el),
    applyGeometry: (geo) => applyGeometry(el, geo),
    slideTo: (pos, durationMs) => slideTo(el, pos.left, pos.top, durationMs),
    setGripVisible: (visible) => setGripVisible(el, visible),
    isConnected: () => isConnected(el),
    offsetLeft: () => offsetLeft(el),
    offsetTop: () => offsetTop(el),
    titlebarHeight: () => titlebarHeight(el),
    setBodyInert: (inert) => setBodyInert(el, inert),
    setReveal: (hiddenPx) => setReveal(el, hiddenPx),
    isAnimating: () => animating,
    // Minimize: collapse into the task button via a composited transform (whole
    // window, contents included — no fade, no reflow), then hide. With no task
    // button (utility window) hide instantly. Re-entrant calls ignored.
    minimizeToTaskbar: (onComplete) => {
      if (animating) return;
      const target = taskButtonRect(key);
      if (!target) {
        setDisplay(el, "none");
        onComplete();
        return;
      }
      const transform = flipTransformToCss(computeFlipTransform(el.getBoundingClientRect(), target));
      animating = true;
      el.style.transformOrigin = "center";
      el.style.transition = `transform ${SHRINK_MS}ms ease`;
      void el.offsetHeight;
      el.style.transform = transform;
      setTimeout(() => {
        setDisplay(el, "none");
        el.style.transform = "";
        el.style.transition = "";
        el.style.transformOrigin = "";
        animating = false;
        onComplete();
      }, SHRINK_MS);
    },
    // Restore: start collapsed at the task button (matching the minimize end-state),
    // then grow back to rest. With no task button just show. Re-entrant calls ignored.
    restoreFromTaskbar: () => {
      if (animating) return;
      setDisplay(el, "");
      const target = taskButtonRect(key);
      if (!target) return;
      const transform = flipTransformToCss(computeFlipTransform(el.getBoundingClientRect(), target));
      animating = true;
      el.style.transformOrigin = "center";
      el.style.transition = "none";
      el.style.transform = transform;
      void el.offsetHeight;
      el.style.transition = `transform ${SHRINK_MS}ms ease`;
      el.style.transform = "";
      setTimeout(() => {
        el.style.transition = "";
        el.style.transform = "";
        el.style.transformOrigin = "";
        animating = false;
      }, SHRINK_MS);
    },
    remove: () => el.remove(),
  };
}
