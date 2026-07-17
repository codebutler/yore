// Long-press → synthetic contextmenu. Touch right-click without
// platform-specific gestures: pointerdown with type==='touch' starts a
// timer; if the finger stays put for HOLD_MS without lifting or
// scrolling, we dispatch a `contextmenu` PointerEvent at the same target
// + coordinates. Existing contextmenu listeners (desktop, taskbar, icon
// tiles, file grids) fire from the synthetic event with no changes.
//
// Self-installs only when isMobile(). On desktop the import is a no-op.

import { isMobile } from "./mobile.ts";

const HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 8;

if (isMobile()) install();

function install() {
  let timer: number | null = null;
  let startX = 0;
  let startY = 0;
  let target: EventTarget | null = null;
  let pointerId: number | null = null;

  function cancel() {
    if (timer != null) {
      clearTimeout(timer);
      timer = null;
    }
    target = null;
    pointerId = null;
  }

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.pointerType !== "touch") return;
      if (e.button !== 0 && e.button !== -1) return;
      cancel();
      startX = e.clientX;
      startY = e.clientY;
      target = e.target;
      pointerId = e.pointerId;
      timer = setTimeout(() => {
        timer = null;
        if (!target) return;
        const ev = new PointerEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: startX,
          clientY: startY,
          pointerType: "touch",
          button: 2,
        });
        target.dispatchEvent(ev);
        target = null;
        pointerId = null;
      }, HOLD_MS);
    },
    true,
  );

  document.addEventListener(
    "pointermove",
    (e) => {
      if (pointerId == null || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (dx * dx + dy * dy > MOVE_TOLERANCE_PX * MOVE_TOLERANCE_PX) cancel();
    },
    true,
  );

  document.addEventListener("pointerup", cancel, true);
  document.addEventListener("pointercancel", cancel, true);
  // Native contextmenu (e.g. mouse right-click on a hybrid device) wins.
  document.addEventListener("contextmenu", cancel, true);
}
