// The thumbnail engines' geometry and colours, kept pure so it is tested headless: how a
// picture fits its square, where a film strip's sprocket holes go, and how a
// text page's lines are greeked into bars.

/** The paper, ink and frame are the picture's own colours, not the theme's:
 *  a page is white whichever mode the desktop is in. */
export const THUMBNAIL_COLORS = {
  frame: "rgba(128, 128, 128, 0.75)",
  paper: "#ffffff",
  ink: "rgba(0, 0, 0, 0.42)",
  heading: "rgba(0, 0, 0, 0.7)",
  film: "#1a1a1a",
  sprocket: "rgba(255, 255, 255, 0.85)",
} as const;

/** The size of a `width`×`height` picture fitted inside a `size` square,
 *  aspect kept, at least 1×1. */
export function fitInside(
  width: number,
  height: number,
  size: number,
): { width: number; height: number } {
  if (!(width > 0) || !(height > 0) || !(size > 0)) return { width: 1, height: 1 };
  const scale = size / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** A paper page's size in a `size` square: a letter sheet, standing. */
export function pageSize(size: number): { width: number; height: number } {
  return { width: Math.max(1, Math.round(size * 0.77)), height: Math.max(1, Math.round(size)) };
}

export interface Bar {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** The first line of the page, drawn darker like a title. */
  readonly heading: boolean;
}

/** Characters a greeked line holds at full width. */
export const GREEK_COLUMNS = 48;

/** Lines a greeked page has room for, at any size. */
export const GREEK_LINES = 48;

/** The opening lines of a text, as a greeked page shows them. */
export function openingLines(text: string): string[] {
  return text.split(/\r?\n/, GREEK_LINES);
}

/** The text lines of a `width`×`height` page as bars: one per line,
 *  wrapped at `GREEK_COLUMNS`, as long as the line's text, a blank line a
 *  gap, until the bottom margin. */
export function greekBars(lines: readonly string[], width: number, height: number): Bar[] {
  const margin = Math.max(2, Math.round(width * 0.12));
  const pitch = Math.max(2, Math.round(height / 18));
  const thick = Math.max(1, Math.round(pitch * 0.45));
  const room = width - 2 * margin;
  const bars: Bar[] = [];
  if (room <= 0) return bars;
  let y = margin;
  let heading = true;
  for (const raw of lines) {
    const line = raw.replace(/\t/g, "  ").replace(/\s+$/, "");
    const indent = line.length - line.trimStart().length;
    const text = line.trimStart();
    const chunks = text.length ? Math.ceil(text.length / GREEK_COLUMNS) : 1;
    for (let i = 0; i < chunks; i++) {
      if (y + thick > height - margin) return bars;
      const length = text.length ? Math.min(GREEK_COLUMNS, text.length - i * GREEK_COLUMNS) : 0;
      if (length > 0) {
        const x = margin + Math.round((Math.min(indent, GREEK_COLUMNS / 2) / GREEK_COLUMNS) * room);
        const w = Math.max(1, Math.round((length / GREEK_COLUMNS) * room));
        bars.push({ x, y, width: Math.min(w, margin + room - x), height: thick, heading });
        heading = false;
      }
      y += pitch;
    }
  }
  return bars;
}

/** The sprocket holes along one edge of a `width`-wide film strip whose
 *  edge band is `band` tall: their left offsets and size. */
export function sprocketHoles(width: number, band: number): { xs: number[]; size: number } {
  const size = Math.max(1, Math.round(band * 0.5));
  const gap = size * 2;
  const xs: number[] = [];
  if (band < 3) return { xs, size };
  for (let x = Math.round(gap / 2); x + size <= width; x += gap) xs.push(x);
  return { xs, size };
}
