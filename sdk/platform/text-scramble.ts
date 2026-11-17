// Pure decode-settle frame for HUD labels: characters resolve left to right
// into the target while the unsettled tail shows random hex/line glyphs.

const GLYPHS = "0123456789ABCDEF/|\\-";

/** One frame of `target` decoding at `progress` (0..1). Spaces never scramble. */
export function scrambleText(target: string, progress: number, rand: () => number): string {
  const settled = Math.floor(Math.max(0, Math.min(1, progress)) * target.length);
  let out = "";
  for (let i = 0; i < target.length; i++) {
    const ch = target[i];
    if (ch === undefined) throw new Error("Scramble source character is missing");
    if (i < settled || ch === " ") out += ch;
    else out += String(GLYPHS[Math.floor(rand() * GLYPHS.length) % GLYPHS.length]);
  }
  return out;
}
