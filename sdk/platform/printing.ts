// The computer's printers, where Yore runs on a computer that prints by
// itself (Linux with CUPS). Elsewhere the host has a print dialog of its own.
import type { Paper } from "./papers.ts";

export interface Printer {
  readonly id: string;
  readonly label: string;
  /** What it is ("Example Laser 9"), and where it stands; "" where it does
   *  not say. */
  readonly model: string;
  readonly place: string;
  /** What it does now. "away": it does not answer. */
  readonly state: "ready" | "printing" | "stopped" | "away";
  /** What it wants of somebody ("It is out of paper."), or null. What is sent
   *  meanwhile waits. */
  readonly trouble: string | null;
  readonly isDefault: boolean;
  /** The user added it: it can be removed. Others are the whole computer's. */
  readonly isOwn: boolean;
  readonly papers: readonly Paper[];
  /** The paper in it, where it says so. */
  readonly loaded: string | null;
  readonly printsColor: boolean;
  readonly printsBothSides: boolean;
}

/** A printer that is heard and not added. */
export interface FoundPrinter {
  readonly id: string;
  readonly label: string;
  readonly model: string;
  readonly place: string;
  /** It prints without a driver of its maker's. */
  readonly works: boolean;
}

export interface PrintJob {
  readonly id: number;
  readonly title: string;
  readonly printer: string;
  readonly state: "waiting" | "printing" | "stuck";
  /** How many pages are printed already. */
  readonly pages: number;
  /** Why it is stuck, or null. */
  readonly trouble: string | null;
}

export interface PrintingState {
  /** Those to print on: the user's, and the computer's. */
  readonly printers: readonly Printer[];
  /** While something looks for them. */
  readonly found: readonly FoundPrinter[];
  /** What this user prints, the oldest first. */
  readonly jobs: readonly PrintJob[];
  /** Why none can be looked for, or null. */
  readonly why: string | null;
  /** What prints here, or finds printers, does not run: `switchOn` starts it. */
  readonly isOff: boolean;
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
  /** Which edge a sheet is turned over at. */
  readonly twoSided: "off" | "long-edge" | "short-edge";
  readonly color: boolean;
}

/** What starts the next time as it was: not how many copies, nor which pages
 *  or which way they lie, which are the document's. */
export type KeptChoice = Pick<PrintChoice, "paper" | "twoSided" | "color">;

export interface PrintingHost {
  /** Null until it is first read, and where nothing prints. */
  read(): PrintingState | null;
  /** Follows the printers and what they print until the returned function
   *  runs. */
  subscribe(listener: () => void): () => void;
  /** Looks for printers until the returned function runs. */
  look(): () => void;
  /** Starts what printing needs, now and whenever the computer starts. The
   *  user is asked for an administrator's password. */
  switchOn(): Promise<void>;
  /** Adds one that was found. */
  add(printer: string): Promise<void>;
  remove(printer: string): Promise<void>;
  /** For every program of this user's. */
  setDefault(printer: string): Promise<void>;
  /** What was chosen the last time with a printer; null: with the PDF. */
  lastChoice(printer: string | null): Partial<KeptChoice>;
  /** The paper of the country the computer is set to. */
  readonly regionPaper: string;
  /** Hands a PDF to a printer; it is printed after this is done. `fits`: its
   *  pages may be larger than the paper, and are then made smaller. */
  print(
    document: Uint8Array,
    title: string,
    choice: PrintChoice,
    options?: { readonly fits?: boolean },
  ): Promise<void>;
  cancel(job: number): Promise<void>;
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

/** The paper a print starts with: the one chosen the last time, the one in
 *  the printer, or the country's. */
export function startPaper(
  papers: readonly Paper[],
  ...wanted: readonly (string | null | undefined)[]
): string {
  return (
    wanted.find((id) => papers.some((each) => each.id === id)) ??
    papers[0]?.id ??
    wanted.at(-1) ??
    ""
  );
}

let current: PrintingHost | null = null;

export function bindPrintingHost(host: PrintingHost): () => void {
  if (current) throw new Error("Printing is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function printingHost(): PrintingHost | null {
  return current;
}
