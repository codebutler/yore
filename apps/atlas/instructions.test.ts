import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { plainText, Run } from "../../sdk/gui/styled-text.ts";
import type { Itinerary, Step } from "./itinerary.ts";
import {
  formatMiles,
  instructionRuns,
  instructionText,
  itineraryRows,
  type RowFacts,
} from "./instructions.ts";

const MI = 1609.344;
const I80 = { kind: "I" as const, number: "80", name: "80" };
const US6 = { kind: "US" as const, number: "6", name: "6" };
const ELM = { kind: "O" as const, name: "Elm St" };

function step(kind: Step["kind"], over: Partial<Step> = {}): Step {
  return { kind, heading: "E", legMeters: 0, totalMeters: 0, clock: 0, path: [], ...over };
}

const text = (s: Step, facts?: RowFacts) => plainText(instructionRuns(s, facts));

describe("instructionRuns", () => {
  test("depart names the stop, the heading, the road and where it heads", () => {
    const s = step("depart", {
      near: "San Francisco, CA",
      heading: "NE",
      road: I80,
      toward: "Sacramento",
    });
    expect(text(s)).toBe("Depart San Francisco, CA northeast on 80 toward Sacramento");
    expect(instructionText(s)).toBe(
      "Depart San Francisco, CA northeast on Interstate 80 toward Sacramento",
    );
    // The shield is a run of its own (the badge), not the text "80".
    expect(instructionRuns(s).some((p) => p instanceof Run && plainText(p) === "80")).toBe(true);
  });

  test("continue, and an unnamed number is its name", () => {
    expect(text(step("continue", { road: US6, toward: "Ely" }))).toBe("Continue on 6 toward Ely");
    expect(instructionText(step("continue", { road: US6, toward: "Ely" }))).toBe(
      "Continue on US Route 6 toward Ely",
    );
    expect(text(step("continue", { road: ELM }))).toBe("Continue on Elm St");
  });

  test("bear, turn and sharp take the side", () => {
    expect(text(step("bear", { side: "left", road: I80, toward: "Reno" }))).toBe(
      "Bear left onto 80 toward Reno",
    );
    expect(text(step("turn", { side: "right", road: ELM }))).toBe("Turn right onto Elm St");
    expect(instructionText(step("sharp", { side: "left", road: US6, toward: "Ely" }))).toBe(
      "Sharp left onto US Route 6 toward Ely",
    );
  });

  test("exit and merge", () => {
    expect(text(step("exit", { road: US6, toward: "Ely" }))).toBe(
      "Take the exit onto 6 toward Ely",
    );
    expect(text(step("merge", { road: I80, toward: "Reno" }))).toBe("Merge onto 80 toward Reno");
  });

  test("ferry: by its own name, else the ferry", () => {
    const ferry = { kind: "S" as const, name: "Glastonbury-Rocky Hill Ferry" };
    expect(text(step("ferry", { road: ferry, toward: "Glastonbury" }))).toBe(
      "Take the Glastonbury-Rocky Hill Ferry toward Glastonbury",
    );
    expect(instructionText(step("ferry", { toward: "Port Townsend" }))).toBe(
      "Take the ferry toward Port Townsend",
    );
  });

  test("a road with no name is the road", () => {
    expect(text(step("turn", { side: "left", road: { kind: "O", name: "" } }))).toBe(
      "Turn left onto the road",
    );
  });

  test("state, stop and arrive are bold where they name a place", () => {
    const st = instructionRuns(step("state", { state: "Nevada" }));
    expect(plainText(st)).toBe("Enter Nevada");
    expect(st.at(-1)).toBeInstanceOf(Run);
    expect(text(step("stop", { near: "Denver, CO" }))).toBe("Arrive Denver, CO · stop");
    expect(text(step("arrive", { near: "Chicago, IL" }))).toBe("Arrive Chicago, IL");
    expect(instructionText(step("arrive", { near: "Chicago, IL" }))).toBe("Arrive Chicago, IL");
  });

  test("overnight takes its day and hours from the row facts", () => {
    const s = step("overnight", { near: "Elko, NV" });
    expect(text(s, { day: 1, hours: 8 })).toBe("Day 1 ends near Elko, NV — 8 h driven");
    expect(instructionText(s, { day: 2, hours: 7.46 })).toBe(
      "Day 2 ends near Elko, NV — 7.5 h driven",
    );
  });
});

describe("formatMiles", () => {
  test("a decimal under ten miles, whole miles with separators above", () => {
    expect(formatMiles(0)).toBe("0.0");
    expect(formatMiles(3.26 * MI)).toBe("3.3");
    expect(formatMiles(9.94 * MI)).toBe("9.9");
    expect(formatMiles(12.4 * MI)).toBe("12");
    expect(formatMiles(1234.6 * MI)).toBe("1,235");
    expect(formatMiles(1234567 * MI)).toBe("1,234,567");
  });
});

function trip(roundTrip = false): Itinerary {
  const d0 = new Date(2026, 10, 14, 8, 0).getTime(); // Sat 8:00 AM
  const h = 3600_000;
  const steps: Step[] = [
    step("depart", { near: "A town", road: I80, legMeters: 100 * MI, heading: "E", clock: d0 }),
    step("state", { state: "Nevada", totalMeters: 50 * MI, clock: d0 + h }),
    step("turn", {
      road: US6,
      side: "left",
      legMeters: 300 * MI,
      totalMeters: 100 * MI,
      heading: "NE",
      clock: d0 + 2 * h,
    }),
    step("overnight", { near: "Ely", totalMeters: 250 * MI, clock: d0 + 8 * h }),
    step("depart", {
      near: "Ely",
      road: US6,
      legMeters: 150 * MI,
      totalMeters: 250 * MI,
      clock: d0 + 24 * h,
    }),
    step("stop", { near: "B town", totalMeters: 400 * MI, clock: d0 + 27 * h }),
    step("depart", {
      near: "B town",
      road: I80,
      legMeters: 400 * MI,
      totalMeters: 400 * MI,
      clock: d0 + 27 * h,
    }),
    step("arrive", {
      near: roundTrip ? "A town" : "C town",
      totalMeters: 800 * MI,
      clock: d0 + 33.5 * h,
    }),
  ];
  return {
    steps,
    passes: [],
    meters: 800 * MI,
    seconds: 0,
    days: 2,
    states: [],
    gallons: 0,
    fuelCost: 0,
    ...(roundTrip ? { roundTrip } : {}),
  };
}

describe("itineraryRows", () => {
  test("marks, headings, miles and times", () => {
    const rows = itineraryRows(trip());
    expect(rows.map((r) => r.mark)).toEqual([
      { letter: "A" },
      null,
      { number: 1 },
      { night: true },
      { number: 2 },
      { letter: "B" },
      { number: 3 },
      { letter: "C" },
    ]);
    expect(rows.map((r) => r.muted)).toEqual([false, true, false, true, false, true, false, false]);
    expect(requiredFixtureValue(rows[2], "expected rows[2]").head).toBe("NE");
    expect(requiredFixtureValue(rows[1], "expected rows[1]").head).toBe("");
    expect(requiredFixtureValue(rows[2], "expected rows[2]").leg).toBe("300");
    expect(requiredFixtureValue(rows[1], "expected rows[1]").leg).toBe("");
    expect(requiredFixtureValue(rows[3], "expected rows[3]").total).toBe("250");
    // The day is shown on each day's first row.
    expect(rows.map((r) => r.time)).toEqual([
      "Sat 8:00 AM",
      "9:00 AM",
      "10:00 AM",
      "4:00 PM",
      "Sun 8:00 AM",
      "11:00 AM",
      "11:00 AM",
      "5:30 PM",
    ]);
    expect(requiredFixtureValue(rows[3], "expected rows[3]").facts).toEqual({ day: 1, hours: 8 });
  });

  test("a round trip's return is A", () => {
    expect(
      requiredFixtureValue(
        itineraryRows(trip(true)).at(-1),
        "expected itineraryRows(trip(true)).at(-1)",
      ).mark,
    ).toEqual({ letter: "A" });
  });
});

describe("depart with a label that names its road", () => {
  test("no second 'on <road>'", () => {
    const s = step("depart", {
      near: "US-160 near Trinidad, CO",
      heading: "E",
      road: { kind: "US", number: "160", name: "160" },
      toward: "Pueblo",
    });
    expect(instructionText(s)).toBe("Depart US-160 near Trinidad, CO east toward Pueblo");
    expect(text(s)).toBe("Depart US-160 near Trinidad, CO east toward Pueblo");
  });
});
