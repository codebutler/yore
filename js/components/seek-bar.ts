// Shared seek-bar component. Same pattern Amp has used for its track
// progress bar — a thin track with a pointer-driven fill, pointer-capture
// scrubbing, and three lifecycle callbacks so the host can pause/preview/
// commit how it likes.
//
//   const seek = createSeekBar({
//     onScrubStart() { paused = isPlaying; pause(); },
//     onScrub(v)    { renderFrame(v); },                // preview while dragging
//     onScrubEnd(v) { commitFrame(v); if (paused) play(); },
//   });
//   container.appendChild(seek.el);
//   seek.setMax(frames.length - 1);
//   seek.setValue(currentFrame);  // ignored while user is scrubbing
//
// Values are integers (frame indexes, sample counts, etc.). The component
// doesn't know about time units — convert at the boundary if you want
// seconds. setMax(0) disables interaction; we keep no-op clicks silent
// rather than letting them fire onScrub with NaN.
//
// Self-contained: the root div carries its own shadow root with the
// stylesheet adopted in, so the bar renders correctly whether it's dropped
// into a legacy light-DOM app or an isolated app's shadow root (where the
// page's global CSS no longer reaches). `.yore-seek` on the host stays so
// apps that size the bar from their own CSS still work; the fill div lives
// inside the shadow and is styled by a plain class selector there.

import { importCss } from "../css-import.ts";
import { wrapEl } from "../../sdk/platform/dom.ts";

const sheet = await importCss(import.meta.url, "../../css/yore-seek.css");

export function createSeekBar(
  { onScrubStart, onScrub, onScrubEnd, ariaLabel = "Seek" } = {} as {
    onScrubStart?: () => void;
    onScrub?: (v: number) => void;
    onScrubEnd?: (v: number) => void;
    ariaLabel?: string;
  },
) {
  const root = document.createElement("div");
  root.className = "yore-seek";
  root.setAttribute("role", "slider");
  root.setAttribute("aria-label", ariaLabel);
  root.setAttribute("aria-valuemin", "0");
  root.setAttribute("aria-valuemax", "0");
  root.setAttribute("aria-valuenow", "0");

  const shadow = root.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [sheet];

  const fill = document.createElement("div");
  fill.className = "yore-seek-fill";
  shadow.appendChild(fill);

  let max = 0;
  let value = 0;
  let scrubbing = false;

  function paint() {
    const pct = max > 0 ? (value / max) * 100 : 0;
    fill.style.width = pct + "%";
    root.setAttribute("aria-valuenow", String(value));
    root.setAttribute("aria-valuemax", String(max));
  }

  function valueAt(clientX: number) {
    const r = root.getBoundingClientRect();
    if (!r.width) return 0;
    const pct = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return Math.round(pct * max);
  }

  root.addEventListener("pointerdown", (e) => {
    if (max <= 0) return;
    e.preventDefault();
    try {
      root.setPointerCapture(e.pointerId);
    } catch {}
    scrubbing = true;
    root.classList.add("is-scrubbing");
    onScrubStart?.();
    value = valueAt(e.clientX);
    paint();
    onScrub?.(value);
  });
  root.addEventListener("pointermove", (e) => {
    if (!scrubbing) return;
    value = valueAt(e.clientX);
    paint();
    onScrub?.(value);
  });
  const release = (e: { pointerId: number }) => {
    if (!scrubbing) return;
    scrubbing = false;
    root.classList.remove("is-scrubbing");
    try {
      root.releasePointerCapture(e.pointerId);
    } catch {}
    onScrubEnd?.(value);
  };
  root.addEventListener("pointerup", release);
  root.addEventListener("pointercancel", release);

  return {
    /** The raw host element — for a DOM-side caller that appends it itself
     *  (the toolkit's `Widget.adoptEl` escape hatch). */
    el: root,
    /** The same element as a platform `El` handle, so a DOM-FREE caller can
     *  mount it (`mountHostChild(host, seek.node)`) without ever naming
     *  `wrapUnknown`/an element type — #627/#807. */
    node: wrapEl(root),
    setMax(m: number) {
      max = Math.max(0, m | 0);
      if (value > max) value = max;
      paint();
    },
    setValue(v: number) {
      // Suppress updates while the user is actively scrubbing so the
      // host's playback loop doesn't fight the drag.
      if (scrubbing) return;
      value = Math.max(0, Math.min(max, v | 0));
      paint();
    },
    getValue() {
      return value;
    },
    isScrubbing() {
      return scrubbing;
    },
  };
}
