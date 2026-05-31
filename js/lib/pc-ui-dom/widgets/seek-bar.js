// SeekBar — pc-ui widget. Absorbed from the former
// js/components/seek-bar.js + css/cb-seek.css pair: shared media-style
// scrubbing bar with pointer-capture drag.
//
// Factory shape — consumers call `SeekBar({...})` imperatively in
// their `setup(win, root)` callback and append the returned `.el` into
// the DOM. The factory mirrors the original `createSeekBar` API so
// flick and amp don't have to change their call sites:
//
//   const seek = SeekBar({
//     ariaLabel: "Track position",
//     onScrubStart() { wasPlaying = isPlaying; pause(); },
//     onScrub(v)    { renderFrame(v); },                  // preview
//     onScrubEnd(v) { commit(v); if (wasPlaying) play(); },
//   });
//   container.appendChild(seek.el);
//   seek.setMax(frames.length - 1);
//   seek.setValue(currentFrame);  // ignored while user is scrubbing
//
// Returned controls:
//   .el           — the host element to append into the DOM
//   .setMax(m)    — set the seekable range upper bound (integer)
//   .setValue(v)  — set the displayed value (no-op while scrubbing)
//   .getValue()   — read the current value (last paint / drag pos)
//   .isScrubbing()— true while the user is dragging
//
// Values are integers (frame indexes, sample counts, etc.). The widget
// doesn't know about time units — convert at the boundary if you want
// seconds. setMax(0) disables interaction; we keep no-op clicks silent
// rather than letting them fire onScrub with NaN.
//
// Self-contained: the root div carries its own shadow root with the
// stylesheet adopted in, so the bar renders correctly whether it's
// dropped into a legacy light-DOM app or an isolated app's shadow
// root (where the page's global CSS no longer reaches). `.cb-seek` on
// the host stays so apps that size the bar from their own CSS still
// work; the fill div lives inside the shadow and is styled by a plain
// class selector there.

// The seek-bar's own CSS — absorbed verbatim from the deleted
// css/cb-seek.css. Built lazily into a constructable CSSStyleSheet so
// the parse cost is paid once across every instance, and so headless
// `bun test` environments (where CSSStyleSheet may not exist) don't
// crash on import.

const SEEK_CSS = `
/* Shared seek bar — pattern lifted from Amp's track progress, now
   used by Flick for frame scrubbing and any future app that wants a
   simple pointer-scrubbed bar. Host wraps it in whatever chrome they
   want (toolbar row, strip, etc.); the bar fills 100% width. */

:host {
  position: relative;
  height: 12px;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.04);
  cursor: var(--cursor-pointer);
  touch-action: none;
  box-sizing: border-box;
}
:host(.is-scrubbing) { background: rgb(var(--c-accent) / 0.08); }
.cb-seek-fill {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: 0%;
  background: rgb(var(--c-accent) / 0.45);
  pointer-events: none;
}
:host(:hover) .cb-seek-fill { background: rgb(var(--c-accent) / 0.55); }
`;

let _seekSheet = null;
function seekSheet() {
  if (_seekSheet) return _seekSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(SEEK_CSS);
  } catch {
    sheet.replace(SEEK_CSS).catch(() => {});
  }
  _seekSheet = sheet;
  return _seekSheet;
}

/**
 * @param {{
 *   ariaLabel?: string,
 *   onScrubStart?: () => void,
 *   onScrub?: (v: number) => void,
 *   onScrubEnd?: (v: number) => void,
 * }} [opts]
 */
export function SeekBar(opts) {
  const { onScrubStart, onScrub, onScrubEnd, ariaLabel = "Seek" } = opts || {};

  const root = document.createElement("div");
  root.className = "cb-seek";
  root.setAttribute("role", "slider");
  root.setAttribute("aria-label", ariaLabel);
  root.setAttribute("aria-valuemin", "0");
  root.setAttribute("aria-valuemax", "0");
  root.setAttribute("aria-valuenow", "0");

  const shadow = root.attachShadow({ mode: "open" });
  const sheet = seekSheet();
  if (sheet) shadow.adoptedStyleSheets = [sheet];

  const fill = document.createElement("div");
  fill.className = "cb-seek-fill";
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

  function valueAt(clientX) {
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
  const release = (e) => {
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
    el: root,
    setMax(m) {
      max = Math.max(0, m | 0);
      if (value > max) value = max;
      paint();
    },
    setValue(v) {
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
