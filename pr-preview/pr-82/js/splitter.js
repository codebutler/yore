// Lightweight pane splitter — drag a thin divider between two flex
// children to resize them. No web component; just a helper that wires
// pointer events on an existing divider element.
//
// Usage:
//
//   wireSplitter(dividerEl, {
//     axis: 'x',                            // 'x' = vertical bar that moves horizontally;
//                                           // 'y' = horizontal bar that moves vertically
//     getSize: () => leadingEl.getBoundingClientRect().width,
//     setSize: (px) => { leadingEl.style.flex = `0 0 ${px}px`; },
//     min: 100, max: 400,                   // optional clamps in pixels
//     persistKey: 'mail.folders.w',         // optional localStorage key
//   });
//
// The leading element is the pane on the divider's "before" side. For a
// vertical divider (axis: 'x'), the leading pane is to the left; for a
// horizontal divider (axis: 'y'), the leading pane is above. setSize
// receives a clamped pixel value and is responsible for applying it.
//
// If `persistKey` is set, the helper loads the stored size on mount
// (calling setSize immediately) and writes back on pointerup.

const PERSIST_PREFIX = "cb-splitter.";

export function wireSplitter(divider, opts) {
  const { axis, getSize, setSize, min, max, persistKey } = opts;
  if (!divider || !getSize || !setSize) return;

  if (persistKey) {
    try {
      const raw = localStorage.getItem(PERSIST_PREFIX + persistKey);
      const stored = raw != null ? parseFloat(raw) : NaN;
      if (Number.isFinite(stored)) setSize(clamp(stored, min, max));
    } catch {}
  }

  divider.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startSize = getSize();
    const startPos = axis === "x" ? e.clientX : e.clientY;
    divider.setPointerCapture(e.pointerId);
    divider.classList.add("is-dragging");

    const onMove = (ev) => {
      const pos = axis === "x" ? ev.clientX : ev.clientY;
      const next = clamp(startSize + (pos - startPos), min, max);
      setSize(next);
    };
    const onUp = () => {
      divider.removeEventListener("pointermove", onMove);
      divider.removeEventListener("pointerup", onUp);
      divider.removeEventListener("pointercancel", onUp);
      try {
        divider.releasePointerCapture(e.pointerId);
      } catch {}
      divider.classList.remove("is-dragging");
      if (persistKey) {
        try {
          localStorage.setItem(PERSIST_PREFIX + persistKey, String(getSize()));
        } catch {}
      }
    };
    divider.addEventListener("pointermove", onMove);
    divider.addEventListener("pointerup", onUp);
    divider.addEventListener("pointercancel", onUp);
  });
}

function clamp(v, min, max) {
  if (min != null && v < min) v = min;
  if (max != null && v > max) v = max;
  return v;
}
