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

export function wireSplitter(
  divider: {
    addEventListener: (arg0: string, arg1: (e: any) => void) => void;
    setPointerCapture: (arg0: any) => void;
    classList: { add: (arg0: string) => void; remove: (arg0: string) => void };
    releasePointerCapture: (arg0: any) => void;
  },
  opts: { axis: any; getSize: any; setSize: any; min: any; max: any; persistKey: any },
) {
  const { axis, getSize, setSize, min, max, persistKey } = opts;
  if (!divider || !getSize || !setSize) return;

  if (persistKey) {
    try {
      const raw = localStorage.getItem(PERSIST_PREFIX + persistKey);
      const stored = raw != null ? parseFloat(raw) : NaN;
      if (Number.isFinite(stored)) setSize(clamp(stored, min, max));
    } catch {}
  }

  divider.addEventListener(
    "pointerdown",
    (e: {
      button: number;
      preventDefault: () => void;
      clientX: any;
      clientY: any;
      pointerId: any;
    }) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startSize = getSize();
      const startPos = axis === "x" ? e.clientX : e.clientY;
      // Track the last clamped size from onMove so teardown can persist it
      // without re-reading getSize() — the leading pane may already be
      // detached (size 0) by the time we finish if the owning view tore the
      // divider out mid-drag (see finish()).
      let lastSize = startSize;
      let finished = false;
      divider.setPointerCapture(e.pointerId);
      divider.classList.add("is-dragging");

      const onMove = (ev: { clientX: any; clientY: any }) => {
        const pos = axis === "x" ? ev.clientX : ev.clientY;
        lastSize = clamp(startSize + (pos - startPos), min, max);
        setSize(lastSize);
      };
      // Single, idempotent teardown. Move/up/cancel are bound to `window`,
      // not the divider, on purpose: an owning view may re-render its body
      // mid-drag and tear the divider out of the DOM (Filer rebuilds on every
      // VFS event), and a detached element never receives its own pointerup —
      // so listeners on it would leak and the pointer capture would never be
      // released, wedging every subsequent pointer interaction (notably in
      // WebKit). `window` always fires, so we always finalize.
      const finish = () => {
        if (finished) return;
        finished = true;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        try {
          divider.releasePointerCapture(e.pointerId);
        } catch {}
        divider.classList.remove("is-dragging");
        if (persistKey) {
          try {
            localStorage.setItem(PERSIST_PREFIX + persistKey, String(lastSize));
          } catch {}
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
  );
}

function clamp(v: number, min: number, max: number) {
  if (min != null && v < min) v = min;
  if (max != null && v > max) v = max;
  return v;
}
