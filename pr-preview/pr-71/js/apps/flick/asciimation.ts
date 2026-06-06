// Parser for Simon Jansen's ASCIImation frame stream (the format used by Star
// Wars: ASCIImation and community remixes). Pure, browser-free → bun-testable,
// runs unchanged in the Flick compartment.
//
// Layout: one delay-in-ticks integer on its own line, followed by exactly 13
// lines of frame content. Repeat to end of file. The original player runs at
// ~15fps (one "tick" ≈ 67ms), so delay=2 holds the frame ~133ms and delay=60
// holds it ~4s. Frames are 13 rows × 67 cols — short lines are space-filled by
// the renderer, not here.

export const FRAME_ROWS = 13;
export const TICK_MS = 67; // ~15fps, matching Jansen's player

export interface AsciiFrame {
  /** Dwell in ticks (>= 1). */
  delay: number;
  /** 13-line frame body (joined with "\n"). */
  body: string;
  /** Cumulative start time (ms) — durations chain across frames. */
  startMs: number;
}

export function parseAsciimation(text: string): AsciiFrame[] {
  // Normalize line endings; drop a trailing blank so the final record doesn't
  // pick up an empty frame.
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();

  const frames: AsciiFrame[] = [];
  const stride = 1 + FRAME_ROWS;
  let cumulativeMs = 0;
  for (let i = 0; i + stride <= lines.length; i += stride) {
    const delay = parseInt(lines[i], 10);
    if (!Number.isFinite(delay)) continue;
    const body = lines.slice(i + 1, i + 1 + FRAME_ROWS).join("\n");
    const clamped = Math.max(1, delay);
    frames.push({ delay: clamped, body, startMs: cumulativeMs });
    cumulativeMs += clamped * TICK_MS;
  }
  return frames;
}

/** Total runtime (ms) — the sum of every frame's dwell. */
export function totalDurationMs(frames: AsciiFrame[]): number {
  if (!frames.length) return 0;
  const last = frames[frames.length - 1];
  return last.startMs + last.delay * TICK_MS;
}

/** The frame index showing at time `ms` (clamped to the frame range). */
export function frameIndexAtMs(frames: AsciiFrame[], ms: number): number {
  if (!frames.length) return 0;
  // Frames are start-time-ordered; linear scan is fine (asciimation seeks by
  // index in practice — this is for a time-based progress readout).
  for (let i = frames.length - 1; i >= 0; i--) {
    if (ms >= frames[i].startMs) return i;
  }
  return 0;
}
