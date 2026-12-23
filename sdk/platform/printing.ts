// The computer's printers, where Yore runs on a computer that prints by
// itself (Linux with CUPS). Elsewhere the host has a print dialog of its own.

/** A paper, by its name in the printing standard (`iso_a4_210x297mm`). */
export interface Paper {
  readonly id: string;
  readonly label: string;
}

export interface Printer {
  readonly id: string;
  readonly label: string;
  /** What it does now. */
  readonly state: "ready" | "printing" | "stopped";
  /** What it wants of somebody ("It is out of paper."), or null. */
  readonly trouble: string | null;
  readonly isDefault: boolean;
  readonly papers: readonly Paper[];
  /** The one it takes unless it is told otherwise. */
  readonly paper: string;
  readonly printsColor: boolean;
  readonly printsBothSides: boolean;
}

/** Pages as people count them, both ends included. */
export interface PageRange {
  readonly first: number;
  readonly last: number;
}

export interface PrintChoice {
  /** Null: into a PDF file. */
  readonly printer: string | null;
  readonly copies: number;
  /** Null: all of them. */
  readonly pages: readonly PageRange[] | null;
  readonly paper: string;
  readonly orientation: "portrait" | "landscape";
  /** How a sheet is turned over: at its side, or at its top. */
  readonly bothSides: "off" | "book" | "calendar";
  readonly color: boolean;
}

/** `1-3, 5` as pages of `count`: null when it says none, or one that is not
 *  there. */
export function parsePages(text: string, count: number): readonly PageRange[] | null {
  const ranges: PageRange[] = [];
  for (const part of text.split(",")) {
    const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+)\s*)?$/.exec(part);
    if (!match) return null;
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || last < first || last > count) return null;
    ranges.push({ first, last });
  }
  return ranges;
}
