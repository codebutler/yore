// Parser for Simon Jansen's ASCIImation frame stream (the format used
// by Star Wars: ASCIImation and a handful of community remixes).
//
// Layout: one delay-in-ticks integer on its own line, followed by
// exactly 13 lines of frame content. Repeat to end of file. The
// original player runs at ~15fps (one "tick" ≈ 67ms), so delay=2 holds
// the frame for ~133ms and delay=60 holds for ~4 seconds.
//
// Frames are 13 rows × 67 columns. We don't pad short lines here —
// the renderer fills with spaces as needed. Trailing whitespace in the
// source is preserved if present.

export const FRAME_ROWS = 13;
export const TICK_MS = 67; // ~15fps, matching Jansen's player

export interface AsciimationFrame {
  delay: number;
  body: string;
  startMs: number;
}

export function parseAsciimation(text: string): AsciimationFrame[] {
  // Normalize line endings; trim any trailing newline so the final
  // record doesn't pick up an empty frame.
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();

  const frames: AsciimationFrame[] = [];
  const stride = 1 + FRAME_ROWS;
  let cumulativeMs = 0;
  for (let i = 0; i + stride <= lines.length; i += stride) {
    const delay = parseInt(lines[i], 10);
    if (!Number.isFinite(delay)) continue;
    const body = lines.slice(i + 1, i + 1 + FRAME_ROWS).join("\n");
    const clamped = Math.max(1, delay);
    // startMs = audible time this frame is shown; durations chain.
    frames.push({ delay: clamped, body, startMs: cumulativeMs });
    cumulativeMs += clamped * TICK_MS;
  }
  return frames;
}

// Total runtime in milliseconds — sum of every frame's dwell.
export function totalDurationMs(frames: AsciimationFrame[]): number {
  if (!frames.length) return 0;
  const last = frames[frames.length - 1];
  return last.startMs + last.delay * TICK_MS;
}
