// SeekBar — a thin pointer-scrubbed progress bar (faithful port of v1's shared
// createSeekBar / css/cb-seek.css). A track with a left-anchored fill (NO thumb)
// and pointer-capture scrubbing, with three lifecycle callbacks so the host can
// pause / preview / commit how it likes (Flick frame-scrub, any media transport).
//
// CONTROLLED like the other v2 widgets: the host owns `value` + `max` (accessors)
// and echoes the scrub through them (onScrub → host updates value → the fill
// reactively follows). Values are integers (frame indexes, sample counts …); the
// bar knows no time units — convert at the boundary. max() <= 0 disables scrubbing.
import { Box } from "/js/ui/primitives.ts";
import { createEffect } from "solid";
import type { ElementSpec, StyleObject, BoxHandle } from "/js/ui/types.ts";

export interface SeekBarProps {
  /** Current value (integer, 0..max) — CONTROLLED; the fill tracks this reactively. */
  value: () => number;
  /** Upper bound (integer). max() <= 0 renders an empty bar + disables scrubbing. */
  max: () => number;
  /** Fired on pointer-down before the first onScrub (host pauses playback here). */
  onScrubStart?: () => void;
  /** Fired on pointer-down + each move with the value under the pointer (preview). */
  onScrub?: (value: number) => void;
  /** Fired on pointer-up / cancel with the final value (host commits + resumes). */
  onScrubEnd?: (value: number) => void;
  ariaLabel?: string;
  /** Merged onto the track (e.g. an explicit width inside a flex transport row). */
  style?: StyleObject;
}

// v1 css/cb-seek.css: 12px track, 1px accent/0.4 border, faint accent fill that
// brightens on hover, a touch darker while scrubbing.
const TRACK: StyleObject = {
  position: "relative",
  height: "12px",
  boxSizing: "border-box",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "rgb(var(--c-accent) / 0.04)",
  cursor: "var(--cursor-pointer)",
  touchAction: "none",
  "&[data-scrubbing]": { background: "rgb(var(--c-accent) / 0.08)" },
  "&:hover [data-seek-fill]": { background: "rgb(var(--c-accent) / 0.55)" },
};
const FILL: StyleObject = {
  position: "absolute",
  top: "0",
  left: "0",
  bottom: "0",
  width: "0%",
  background: "rgb(var(--c-accent) / 0.45)",
  pointerEvents: "none",
};

export function SeekBar(props: SeekBarProps): ElementSpec {
  // Transient interaction state (not data) — a track handle for measure +
  // pointer-capture, and the in-flight scrubbing flag.
  let track: BoxHandle | null = null;
  let scrubbing = false;

  // Pointer x → integer value, clamped to [0, max] against the track's width.
  const valueAt = (clientX: number): number => {
    const m = props.max();
    if (!track || m <= 0) return 0;
    const r = track.getBoundingClientRect();
    if (!r.width) return 0;
    const pct = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return Math.round(pct * m);
  };
  const setScrubbing = (on: boolean): void => {
    scrubbing = on;
    track?.setAttribute("data-scrubbing", on ? "" : null);
  };
  // setPointerCapture can throw if the pointer isn't active — ignore (v1 parity).
  const capture = (id: number): void => { try { track?.setPointerCapture(id); } catch { /* no active pointer */ } };
  const release = (id: number): void => { try { track?.releasePointerCapture(id); } catch { /* already released */ } };

  return (
    <Box
      role="slider"
      aria-label={props.ariaLabel ?? "Seek"}
      style={{ ...TRACK, ...props.style }}
      controllerRef={(h: BoxHandle) => { track = h; }}
      onPointerDown={(e: PointerEvent) => {
        if (props.max() <= 0) return;
        e.preventDefault();
        capture(e.pointerId);
        setScrubbing(true);
        props.onScrubStart?.();
        props.onScrub?.(valueAt(e.clientX));
      }}
      onPointerMove={(e: PointerEvent) => {
        if (!scrubbing) return;
        props.onScrub?.(valueAt(e.clientX));
      }}
      onPointerUp={(e: PointerEvent) => {
        if (!scrubbing) return;
        setScrubbing(false);
        release(e.pointerId);
        props.onScrubEnd?.(valueAt(e.clientX));
      }}
      onPointerCancel={(e: PointerEvent) => {
        if (!scrubbing) return;
        setScrubbing(false);
        release(e.pointerId);
        props.onScrubEnd?.(props.value());
      }}
    >
      <Box
        data-seek-fill=""
        style={FILL}
        controllerRef={(h: BoxHandle) => {
          // Reactive fill: width follows value()/max() (the host echoes scrubs
          // through value), so playback + drag both move the bar with no imperative paint.
          createEffect(() => {
            const m = props.max();
            const pct = m > 0 ? Math.max(0, Math.min(100, (props.value() / m) * 100)) : 0;
            h.setStyle("width", `${pct}%`);
          });
        }}
      />
    </Box>
  );
}
