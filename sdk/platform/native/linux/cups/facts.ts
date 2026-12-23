// What a printer, or CUPS for it, says of itself, in Yore's words.
import { papersOf } from "../../../papers.ts";
import type { PrintJob, Printer } from "../../../printing.ts";
import { numberOf, textOf, textsOf, type IppAttributes } from "./ipp.ts";

/** What is asked of a printer. */
export const PRINTER_FACTS = [
  "printer-name",
  "printer-info",
  "printer-make-and-model",
  "printer-location",
  "printer-state",
  "printer-state-message",
  "printer-state-reasons",
  "printer-is-temporary",
  "device-uri",
  "media-supported",
  "media-default",
  "media-ready",
  "sides-supported",
  "print-color-mode-supported",
] as const;

export type PrinterFacts = Omit<Printer, "id" | "isDefault" | "isOwn">;

const STOPPED = 5;
const PRINTING = 4;

/** The first that is there is told. */
const TROUBLE: readonly (readonly [RegExp, string])[] = [
  [/^(media-jam|media-path-.*-jam)/, "Paper is stuck in it."],
  [/^(cover|door|interlock|.*-cover|.*-door)-open/, "It is open."],
  [/^media-(empty|needed)/, "It is out of paper."],
  [/^(input-tray-missing|.*-tray-missing)/, "Its paper tray is missing."],
  [/^(toner|marker-supply|developer|marker-.*)-empty/, "It is out of ink or toner."],
  [/^(marker-waste|.*-waste)(-.*)?-full/, "Its container for waste ink is full."],
  [/^(output-area|output-tray|.*-output)-(almost-)?full/, "Take the printed pages out of it."],
  [/^(offline|timed-out|connecting-to-device|shutdown)/, "It does not answer."],
];

/** What a printer wants of somebody. A mere "-report" is none, but for the
 *  two that say it cannot print: a second tray is empty often. */
export function troubleOf(attributes: IppAttributes): string | null {
  const reasons = textsOf(attributes, "printer-state-reasons").filter(
    (each) => !each.endsWith("-report") || /^(media-needed|offline)-/.test(each),
  );
  for (const [reason, words] of TROUBLE)
    if (reasons.some((each) => reason.test(each))) return words;
  if (numberOf(attributes, "printer-state") !== STOPPED) return null;
  if (reasons.some((each) => each.startsWith("paused"))) return "It is paused.";
  return textOf(attributes, "printer-state-message") || "It has stopped.";
}

export function factsOf(attributes: IppAttributes, name: string): PrinterFacts {
  const state = numberOf(attributes, "printer-state");
  const ready = textsOf(attributes, "media-ready");
  const usual = textOf(attributes, "media-default");
  const papers = papersOf(textsOf(attributes, "media-supported"));
  const loaded = ready.includes(usual) ? usual : ready[0];
  return {
    label: textOf(attributes, "printer-info") || name,
    model: textOf(attributes, "printer-make-and-model").replace(/ - IPP Everywhere$/, ""),
    place: textOf(attributes, "printer-location"),
    state: state === STOPPED ? "stopped" : state === PRINTING ? "printing" : "ready",
    trouble: troubleOf(attributes),
    papers,
    loaded: papers.some(({ id }) => id === loaded) ? (loaded ?? null) : null,
    printsColor: textsOf(attributes, "print-color-mode-supported").includes("color"),
    printsBothSides: textsOf(attributes, "sides-supported").includes("two-sided-long-edge"),
  };
}

export const JOB_FACTS = [
  "job-id",
  "job-name",
  "job-state",
  "job-state-reasons",
  "job-printer-uri",
  "job-printer-state-message",
  "job-media-sheets-completed",
] as const;

/** The queue an address of CUPS's names. */
export const queueOf = (uri: string): string =>
  decodeURIComponent(/\/(?:printers|classes)\/([^/?]+)/.exec(uri)?.[1] ?? "");

/** How a job stands; null for one that is over. `trouble` is its printer's. */
export function jobOf(
  attributes: IppAttributes,
  printer: { readonly label: string; readonly trouble: string | null },
): PrintJob | null {
  const id = numberOf(attributes, "job-id");
  const state = numberOf(attributes, "job-state") ?? 0;
  if (id === null || state < 3 || state > 6) return null;
  const why =
    state === 6
      ? `It was not printed. ${textOf(attributes, "job-printer-state-message")}`.trim()
      : state === 4
        ? "It is held back until somebody lets it print."
        : printer.trouble;
  return {
    id,
    title: textOf(attributes, "job-name") || "Untitled",
    printer: printer.label,
    state: why !== null ? "stuck" : state === 5 ? "printing" : "waiting",
    sheets: numberOf(attributes, "job-media-sheets-completed") ?? 0,
    trouble: why,
  };
}

/** The name CUPS's own programs give the queue of a printer they find, so
 *  that `lp` and Yore mean the same one. */
export function queueName(service: string): string {
  const name = service.replace(/[^A-Za-z0-9]+/g, "_").replace(/(.)_$/, "$1");
  if (/[A-Za-z0-9]/.test(name)) return name.slice(0, 127);
  // One whose name has no letter that a queue's may have.
  return `Printer_${Array.from(service, (each) => (each.codePointAt(0) ?? 0).toString(36))
    .join("")
    .slice(0, 100)}`;
}
