// Paint scheduler — tiny, no Solid dependency. Lives here (split from
// renderer.js) so that the paint/layout modules can import it
// without dragging Solid into their dependency closure. The headless
// test harness (scripts/wpt/) imports paint + yoga; pulling Solid into
// that chain forces a runtime solid-js install with a different export
// surface than our vendored bundle.
//
// API:
//   setPaintCallback(cb | null)  — install/clear the render hook.
//   schedulePaint()              — coalesces multiple calls per frame.
//
// The default scheduler uses requestAnimationFrame in browsers and
// queueMicrotask in headless runtimes; the test harness can also set
// a null callback to fully disable paints.

let pendingPaint = false;
let paintCallback = /** @type {(() => void)|null} */ (null);

const _raf =
  typeof requestAnimationFrame !== "undefined"
    ? requestAnimationFrame
    : typeof queueMicrotask !== "undefined"
      ? (fn) => queueMicrotask(fn)
      : (fn) => setTimeout(fn, 0);

export function setPaintCallback(cb) {
  paintCallback = cb;
}

export function schedulePaint() {
  if (pendingPaint || !paintCallback) return;
  pendingPaint = true;
  _raf(() => {
    pendingPaint = false;
    if (paintCallback) paintCallback();
  });
}
