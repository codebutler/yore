// Add to Calendar… and Mail Directions… (spec § Trips): a planned trip as
// Calendar events (one per driving day) and as a letter. Pure and headless
// (bun-tested); view.ts hands the results to Calendar's `addEvent` and Mail's
// `openCompose` through the app registry, and mail-card.ts reads a received
// letter back with `parseDirectionsMail`.
//
// The letter is plain text in a fixed format, so a reader without Atlas sees
// ordinary directions, and it ends in an `atlas:route?…` link:
//
//   Directions: San Francisco → Denver → Chicago
//   2,128 mi · 31 h 40 m est.
//   Arrive Mon 2:40 PM · 4 days
//   88.7 gal · $175.60 fuel · 6 states
//
//   A  San Francisco
//   1. Continue on Interstate 80 toward Sacramento — 72 mi (11)
//   …
//   B  Denver
//   …
//   C  Chicago
//
//   Open in Atlas: atlas:route?from=…&via=…&to=…
//
// The numbered lines are the Itinerary's numbered rows, with the table's
// numbers: the start's depart row is the "A" line (the table letters it A),
// and its state, stop, overnight and arrive rows are not written. Each stop's
// letter line stands before its leg's first numbered step; the last stop's
// follows the last step, and a round trip's return is "A" again, as in the
// table and Print Trip….
//
// A received letter is untrusted: the parser reads only this format, caps its
// size before any work, and accepts only the canonical route link (the one
// `routeLink` writes for the link's own stops), so Open in Atlas follows a
// link Atlas itself would have written.

import { must } from "./must.ts";
import { formatMiles, instructionText, itineraryRows } from "./instructions.ts";
import type { Itinerary } from "./itinerary.ts";
import { parseAtlasLink, routeLink } from "./links.ts";
import { MI } from "./ribbon.ts";
import { stopLetter } from "./stops.ts";
import { stopLetters } from "./ribbon.ts";
import { MAX_STOPS } from "./trip-file.ts";
import { summaryLines } from "./directions-model.ts";

/** One Calendar event: a driving day. Times are ISO local "YYYY-MM-DDTHH:MM". */
export interface CalendarDay {
  title: string;
  start: string;
  end: string;
  location: string;
  notes: string;
}

/** A Mail Directions… letter, as values. */
export interface DirectionsMail {
  /** The subject, and the body's first line: "Directions: A → … → Z". */
  title: string;
  /** The summary box's three lines. */
  summary: string[];
  /** The stops' names, in order (A, B, …). */
  stops: string[];
  /** The numbered steps. `miles` and `total` are miles as the letter writes them. */
  steps: { text: string; miles: number; total: number }[];
  /** How many steps each leg has (stops.length − 1 legs; their sum is steps.length). */
  legs: number[];
  /** The trip returns to A: the last stop's line is lettered "A" again. */
  roundTrip: boolean;
  /** The `atlas:route?…` link that plans the trip again. */
  link: string;
}

/** The Mail envelope kind of a directions letter (Atlas's `mailKinds`). */
export const DIRECTIONS_KIND = "atlas-directions";

const pad = (n: number): string => String(n).padStart(2, "0");

/** Epoch ms → "YYYY-MM-DDTHH:MM" on the local clock. */
function isoLocal(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The departure clock time `n` calendar days after `departMs`. */
function dayStart(departMs: number, n: number): number {
  const d = new Date(departMs);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/**
 * The trip's driving days as Calendar events. Day N starts at the departure
 * clock time on the Nth calendar day and ends at the clock of the day's
 * overnight row (the last day at the arrival). Its title is `Drive: <from> →
 * <to> (Day N of D)`, from the day's first stop or overnight town to its end
 * town or stop; `location` is where it starts, `notes` the day's step texts,
 * one per line, then `link`.
 */
export function calendarDays(
  it: Itinerary,
  stops: string[],
  departMs: number,
  link: string,
): CalendarDay[] {
  const rows = itineraryRows(it);
  if (!rows.length) return [];
  const spans: { from: number; to: number }[] = [];
  let from = 0;
  rows.forEach((row, i) => {
    if (row.step.kind === "overnight") {
      spans.push({ from, to: i });
      from = i + 1;
    }
  });
  if (from < rows.length || !spans.length) spans.push({ from, to: rows.length - 1 });
  const total = spans.length;
  let place = stops[0] ?? must(rows[0], "rows[0]").step.near ?? "";
  return spans.map((span, n) => {
    const last = must(rows[span.to], "rows[span.to]").step;
    const end = n === total - 1 ? (stops.at(-1) ?? last.near ?? "") : (last.near ?? "");
    const lines = rows.slice(span.from, span.to + 1).map((r) => instructionText(r.step, r.facts));
    const day: CalendarDay = {
      title: `Drive: ${place} → ${end} (Day ${String(n + 1)} of ${String(total)})`,
      start: isoLocal(dayStart(departMs, n)),
      end: isoLocal(last.clock),
      location: place,
      notes: [...lines, link].join("\n"),
    };
    place = end;
    return day;
  });
}

/** The plan's stops by name, in letter order: the itinerary's own lettered
 *  rows (a round trip's return to A included), as Print Trip… lists them. */
export function stopNames(it: Itinerary): string[] {
  return [...stopLetters(it).keys()].map((i) => must(it.steps[i], "it.steps[i]").near ?? "");
}

/** Miles as the letter writes them (formatMiles), read back as a number. */
function writtenMiles(meters: number): number {
  return Number(formatMiles(meters).replace(/,/g, ""));
}

/** The letter for a planned trip: `stops` are the stops' names, `link` its route link. */
export function directionsMail(it: Itinerary, stops: string[], link: string): DirectionsMail {
  const s = summaryLines(it);
  const steps: DirectionsMail["steps"] = [];
  const legs: number[] = [];
  let leg = 0;
  for (const row of itineraryRows(it)) {
    if (row.step.kind === "stop") {
      legs.push(leg);
      leg = 0;
    }
    if (!row.mark || !("number" in row.mark)) continue;
    steps.push({
      text: instructionText(row.step, row.facts),
      miles: writtenMiles(row.step.legMeters),
      total: writtenMiles(row.step.totalMeters),
    });
    leg++;
  }
  legs.push(leg);
  return {
    title: `Directions: ${stops.join(" → ")}`,
    summary: [s.totals, s.arrival, s.fuel],
    stops,
    steps,
    legs,
    roundTrip: it.roundTrip === true && stops.length > 2,
    link,
  };
}

/** A stop's letter in the letter: a round trip's last stop is A again. */
export function mailStopLetter(m: Pick<DirectionsMail, "stops" | "roundTrip">, i: number): string {
  return m.roundTrip && i === m.stops.length - 1 ? "A" : stopLetter(i);
}

const miles = (m: number): string => formatMiles(m * MI);

/** The letter's body, in the exact format above. */
export function directionsMailBody(m: DirectionsMail): string {
  const out = [m.title, ...m.summary, ""];
  let k = 0;
  m.stops.forEach((stop, i) => {
    out.push(`${mailStopLetter(m, i)}  ${stop}`);
    const count = m.legs[i] ?? 0;
    for (let j = 0; j < count; j++, k++) {
      const s = must(m.steps[k], "m.steps[k]");
      out.push(`${String(k + 1)}. ${s.text} — ${miles(s.miles)} mi (${miles(s.total)})`);
    }
  });
  out.push("", `Open in Atlas: ${m.link}`);
  return out.join("\n");
}

/** A received letter is untrusted: longer bodies, or more steps, are not read. */
export const MAX_BODY = 256 * 1024;
export const MAX_STEPS = 5000;
/** A longer step or stop line is not one this format writes. The title
 *  (every stop's name) and the link line are longer by design; no pattern
 *  that could backtrack runs over either. */
export const MAX_LINE = 4096;
const MAX_TITLE = 64 * 1024;
const MAX_LINK_LINE = 8192 + "Open in Atlas: ".length;

const STOP_LINE = /^([A-Z]{1,2}) {2}(.+)$/;
const STEP_LINE = /^(\d+)\. (.+) — ([\d,.]+) mi \(([\d,.]+)\)$/;
const NUMBER = (t: string): number => Number(t.replace(/,/g, ""));
const valid = (n: number): boolean => Number.isFinite(n) && n >= 0;

/**
 * A directions letter's body read back, or null when it is not one: the
 * first line must start "Directions: ", three summary lines and a blank
 * follow, then letter and step lines in order, a blank, and an
 * `Open in Atlas:` line whose link is an `atlas:route` link (a received
 * letter is untrusted: parseAtlasLink applies its caps).
 */
export function parseDirectionsMail(body: string): DirectionsMail | null {
  // Size and the first words first: nothing below runs on a foreign body,
  // and no pattern ever runs over the whole body (only over capped lines).
  if (typeof body !== "string" || body.length > MAX_BODY) return null;
  if (!body.startsWith("Directions: ")) return null;
  const lines = body.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  // A text field may add or keep trailing blank lines.
  while (lines.length && must(lines.at(-1), "lines.at(-1)").trim() === "") lines.pop();
  if (lines.length < 8) return null;
  const last = lines.length - 1;
  const tooLong = (l: string, n: number): boolean =>
    l.length > (n === 0 ? MAX_TITLE : n === last ? MAX_LINK_LINE : MAX_LINE);
  if (lines.some(tooLong)) return null;
  const title = must(lines[0], "lines[0]");
  const summary = lines.slice(1, 4);
  if (lines[4] !== "") return null;
  const stops: string[] = [];
  const steps: DirectionsMail["steps"] = [];
  const legs: number[] = [];
  let roundTrip = false;
  let i = 5;
  for (; i < lines.length && lines[i] !== ""; i++) {
    const line = must(lines[i], "lines[i]");
    const stop = STOP_LINE.exec(line);
    if (stop) {
      // A round trip's return (A again) is the last stop: nothing follows it.
      if (roundTrip || stops.length >= MAX_STOPS) return null;
      if (stop[1] === "A" && stops.length >= 2) roundTrip = true;
      else if (stop[1] !== stopLetter(stops.length)) return null;
      stops.push(must(stop[2], "stop[2]"));
      legs.push(0);
      continue;
    }
    const step = STEP_LINE.exec(line);
    if (!step || !stops.length || roundTrip || Number(step[1]) !== steps.length + 1) return null;
    const miles = NUMBER(must(step[3], "step[3]"));
    const total = NUMBER(must(step[4], "step[4]"));
    if (steps.length >= MAX_STEPS || !valid(miles) || !valid(total)) return null;
    steps.push({ text: must(step[2], "step[2]"), miles, total });
    legs[legs.length - 1] = must(legs.at(-1), "the current leg") + 1;
  }
  // The last stop's line follows the last step: it starts no leg.
  if (stops.length < 2 || legs.pop() !== 0) return null;
  if (i + 2 !== lines.length) return null;
  const m = /^Open in Atlas: (\S+)$/.exec(must(lines[i + 1], "lines[i + 1]"));
  const link = m?.[1] ?? "";
  if (!isCanonicalRouteLink(link)) return null;
  return { title, summary, stops, steps, legs, roundTrip, link };
}

/** A route link exactly as `routeLink` writes it for its own stops: no
 *  fragment, no extra or reordered parameters, nothing re-encoded. */
export function isCanonicalRouteLink(link: string): boolean {
  if (link.includes("#")) return false;
  const parsed = parseAtlasLink(link);
  return parsed?.kind === "route" && routeLink(parsed.stops) === link;
}
