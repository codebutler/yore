// The Itinerary panel's words (spec § "Itinerary panel"): each step as an
// instruction in styled runs (highway shields inline, places in bold) and as
// plain spoken text (speak.ts reads the same words), and each row's other
// cells — its mark (step number, stop letter or the night glyph), heading,
// leg and total miles and clock time. Pure and headless (instructions.test.ts).
//
// Wording, by step kind:
//   depart   "Depart <stop> <heading> on [shield] toward <X>"
//   continue "Continue on [shield] toward <X>"
//   bear/turn/sharp "Bear|Turn|Sharp left|right onto [shield] toward <X>"
//   exit     "Take the exit onto [shield] toward <X>"
//   merge    "Merge onto [shield] toward <X>"
//   ferry    "Take the <Name> Ferry toward <X>" ("Take the ferry toward <X>"
//            when the crossing has no ferry name of its own)
//   state    "Enter **<State>**"
//   stop     "Arrive **<label>** · stop"
//   overnight "Day N ends near <X> — H h driven"
//   arrive   "Arrive **<label>**"
// A road with no number is its name ("the road" when it has none); a row
// with no `toward` says nothing of where it heads.
//
// Rows: the first depart row is stop A (where the trip starts), stops and the
// arrival take the next letters (a round trip's return is A again), overnight
// rows the moon glyph, and the other driving rows are numbered 1, 2, 3…; a
// state row has no mark. Point rows (state, stop, overnight, arrive) have no
// heading or leg; state, stop and overnight rows are muted. Time is the row's
// clock, with the weekday on each day's first row.

import { must } from "./must.ts";
import { run, type Run } from "../../sdk/gui/styled-text.ts";
import { clockText } from "./directions-model.ts";
import type { Compass8, Itinerary, RoadRef, Step } from "./itinerary.ts";
import { stopLetters } from "./ribbon.ts";
import { shieldRun, shieldSpec } from "./shields.ts";

const MI = 1609.344;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const HEADING_WORDS: Record<Compass8, string> = {
  N: "north",
  NE: "northeast",
  E: "east",
  SE: "southeast",
  S: "south",
  SW: "southwest",
  W: "west",
  NW: "northwest",
};

const SIDE_VERBS: Partial<Record<Step["kind"], string>> = {
  bear: "Bear",
  turn: "Turn",
  sharp: "Sharp",
};

/** What a row's words need beyond its step: an overnight row's day (1-based)
 *  and the hours driven that day. */
export interface RowFacts {
  day: number;
  hours: number;
}

type Part = string | Run;

/** One road, in runs (the shield) or spoken. */
function roadPart(road: RoadRef, spoken: boolean): Part {
  if (!road.number && !road.name) return "the road";
  if (spoken) return shieldSpec(road)?.spoken ?? (road.name || "the road");
  return shieldRun(road);
}

/** Whether a stop label starts with the road's own designation ("US-160",
 *  "I-80", "Elm St"). */
function labelNamesRoad(label: string, road: RoadRef): boolean {
  const text = label.toLowerCase();
  if (road.number) {
    const n = road.number.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`^[a-z]{0,3}[- ]?${n}(?![0-9a-z])`).test(text)) return true;
  }
  return road.name !== "" && !road.number && text.startsWith(road.name.toLowerCase());
}

function hoursText(hours: number): string {
  return String(Number((Math.round(hours * 10) / 10).toFixed(1)));
}

/** The instruction's parts; `place` styles a bold place name, `road` a road. */
function parts(
  step: Step,
  facts: RowFacts | undefined,
  place: (name: string) => Part,
  road: (r: RoadRef) => Part,
): Part[] {
  const onto = (verb: string, word: "on" | "onto"): Part[] => {
    const out: Part[] = [verb];
    if (step.road) out.push(` ${word} `, road(step.road));
    if (step.toward) out.push(` toward ${step.toward}`);
    return out;
  };
  switch (step.kind) {
    case "depart": {
      let lead = "Depart";
      if (step.near) lead += ` ${step.near}`;
      lead += ` ${HEADING_WORDS[step.heading]}`;
      // A stop label that already names its road ("US-160 near Trinidad, CO")
      // is not followed by "on <road>".
      if (step.road && step.near && labelNamesRoad(step.near, step.road)) {
        return [lead, ...(step.toward ? [` toward ${step.toward}`] : [])];
      }
      return onto(lead, "on");
    }
    case "continue":
      return onto("Continue", "on");
    case "bear":
    case "turn":
    case "sharp": {
      const verb = must(SIDE_VERBS[step.kind], "SIDE_VERBS[step.kind]");
      return onto(step.side ? `${verb} ${step.side}` : verb, "onto");
    }
    case "exit":
      return onto("Take the exit", "onto");
    case "merge":
      return onto("Merge", "onto");
    case "ferry": {
      const out: Part[] = step.road?.name ? ["Take the ", step.road.name] : ["Take the ferry"];
      if (step.toward) out.push(` toward ${step.toward}`);
      return out;
    }
    case "state":
      return ["Enter ", place(step.state ?? "a new state")];
    case "stop":
      return ["Arrive ", place(step.near ?? "the stop"), " · stop"];
    case "arrive":
      return ["Arrive ", place(step.near ?? "the destination")];
    case "overnight": {
      const day = facts?.day ?? 1;
      const near = step.near ? ` near ${step.near}` : "";
      const hours = facts ? ` — ${hoursText(facts.hours)} h driven` : "";
      return [`Day ${String(day)} ends${near}${hours}`];
    }
  }
}

/** A step's instruction as styled runs: shields inline, places bold. */
export function instructionRuns(step: Step, facts?: RowFacts): Part[] {
  return parts(
    step,
    facts,
    (name) => run(name).bold(),
    (r) => roadPart(r, false),
  );
}

/** The same instruction as plain text, shields spoken in full ("Interstate 80"). */
export function instructionText(step: Step, facts?: RowFacts): string {
  return parts(
    step,
    facts,
    (name) => name,
    (r) => roadPart(r, true),
  ).join("");
}

/** Miles from metres: one decimal under ten miles, else whole miles with
 *  thousands separators. */
export function formatMiles(meters: number): string {
  const miles = meters / MI;
  if (miles < 9.95) return miles.toFixed(1);
  return String(Math.round(miles)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** A row's mark in the # column. */
export type RowMark = { number: number } | { letter: string } | { night: true } | null;

/** One row of the Itinerary table, as values. */
export interface ItineraryRow {
  step: Step;
  mark: RowMark;
  head: string;
  leg: string;
  total: string;
  time: string;
  muted: boolean;
  /** The day and hours an overnight row's words need. */
  facts?: RowFacts;
}

const POINT_KINDS = new Set<Step["kind"]>(["state", "stop", "overnight", "arrive"]);
const MUTED_KINDS = new Set<Step["kind"]>(["state", "stop", "overnight"]);

/** The table's rows for an itinerary (see the header for every rule). */
export function itineraryRows(it: Itinerary): ItineraryRow[] {
  const letters = stopLetters(it);
  const rows: ItineraryRow[] = [];
  let number = 0;
  let day = 1;
  let dayStart = it.steps[0]?.clock ?? 0;
  let lastDate = "";
  it.steps.forEach((step, i) => {
    const letter = letters.get(i);
    let mark: RowMark = null;
    if (letter) mark = { letter };
    else if (step.kind === "overnight") mark = { night: true };
    else if (!POINT_KINDS.has(step.kind)) mark = { number: ++number };
    const d = new Date(step.clock);
    const date = `${String(d.getFullYear())}-${String(d.getMonth())}-${String(d.getDate())}`;
    const clock = clockText(step.clock);
    const time = date === lastDate ? clock : `${String(DAY_NAMES[d.getDay()])} ${clock}`;
    lastDate = date;
    const point = POINT_KINDS.has(step.kind);
    const row: ItineraryRow = {
      step,
      mark,
      head: point ? "" : step.heading,
      leg: point ? "" : formatMiles(step.legMeters),
      total: formatMiles(step.totalMeters),
      time,
      muted: MUTED_KINDS.has(step.kind),
    };
    if (step.kind === "overnight") {
      row.facts = { day, hours: (step.clock - dayStart) / 3600_000 };
      day++;
      dayStart = it.steps[i + 1]?.clock ?? step.clock;
    }
    rows.push(row);
  });
  return rows;
}
