// Browser touch gesture realization for the shared context-menu action.
import type { Dispose } from "./input.ts";

/** Install the mobile long-press gesture that emits the platform context-menu action. */
export function installLongPressContextMenu(
  holdMs = 500,
  moveTolerancePx = 8,
  suppressClickMs = 400,
): Dispose {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  let target: EventTarget | null = null;
  let pointerId: number | null = null;
  // After dispatching a synthetic contextmenu, suppress the trailing release
  // click synthesis for that gesture so lifting the finger never immediately
  // activates the underlying desktop icon, list row, or button.
  let suppressedPointerId: number | null = null;
  let suppressNextClick = false;
  let suppressTimer: ReturnType<typeof setTimeout> | null = null;

  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    target = null;
    pointerId = null;
  };
  const clearSuppression = (): void => {
    suppressedPointerId = null;
    suppressNextClick = false;
    if (suppressTimer !== null) {
      clearTimeout(suppressTimer);
      suppressTimer = null;
    }
  };
  const armClickExpiry = (): void => {
    if (suppressTimer !== null) clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => {
      suppressTimer = null;
      suppressNextClick = false;
      suppressedPointerId = null;
    }, suppressClickMs);
  };
  const down = (event: PointerEvent): void => {
    // A new press (such as tapping an item in the opened context menu) ends
    // any lingering click suppression from the prior long-press immediately.
    clearSuppression();
    if (event.pointerType !== "touch" || (event.button !== 0 && event.button !== -1)) return;
    cancel();
    startX = event.clientX;
    startY = event.clientY;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    target = path[0] ?? event.target;
    pointerId = event.pointerId;
    timer = setTimeout(() => {
      timer = null;
      const firedTarget = target;
      const firedPointerId = pointerId;
      target = null;
      pointerId = null;
      if (!firedTarget) return;
      suppressedPointerId = firedPointerId;
      suppressNextClick = true;
      firedTarget.dispatchEvent(
        new PointerEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: startX,
          clientY: startY,
          pointerType: "touch",
          button: 2,
        }),
      );
    }, holdMs);
  };
  const move = (event: PointerEvent): void => {
    if (pointerId === null || event.pointerId !== pointerId) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (dx * dx + dy * dy > moveTolerancePx * moveTolerancePx) cancel();
  };
  const up = (event: PointerEvent): void => {
    if (pointerId !== null && event.pointerId === pointerId) cancel();
    if (suppressedPointerId !== null && event.pointerId === suppressedPointerId) {
      suppressedPointerId = null;
      event.preventDefault();
      armClickExpiry();
    }
  };
  const pointerCancel = (event: PointerEvent): void => {
    if (pointerId !== null && event.pointerId === pointerId) cancel();
    if (suppressedPointerId !== null && event.pointerId === suppressedPointerId) {
      suppressedPointerId = null;
      armClickExpiry();
    }
  };
  const suppressClick = (event: MouseEvent): void => {
    if (!suppressNextClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearSuppression();
  };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", pointerCancel, true);
  document.addEventListener("contextmenu", cancel, true);
  document.addEventListener("click", suppressClick, true);
  return () => {
    cancel();
    clearSuppression();
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", pointerCancel, true);
    document.removeEventListener("contextmenu", cancel, true);
    document.removeEventListener("click", suppressClick, true);
  };
}
