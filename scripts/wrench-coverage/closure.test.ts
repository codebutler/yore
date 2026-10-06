import { describe, expect, test } from "bun:test";
import { coveredApps, openGapIds, openGapsFor, overallSummary, phaseReport } from "./closure.mjs";

const ledger = {
  gaps: [
    { id: "A", phase: "P1", detector: "yes" },
    { id: "B", phase: "P1", detector: "no" },
    { id: "C", phase: "P2", detector: "no" },
    { id: "D", phase: "never", detector: "no" },
  ],
  apps: [
    { app: "one", kind: "app", bucket: "in-scope", gaps: ["A"] }, // fully closed
    { app: "two", kind: "app", bucket: "in-scope", gaps: ["A", "B"] }, // blocked only by P1
    { app: "three", kind: "app", bucket: "in-scope", gaps: ["B", "C"] }, // blocked by two phases
    { app: "skip", kind: "app", bucket: "impossible", gaps: ["B"] }, // not counted
  ],
};

const detectors = { yes: () => true, no: () => false };

describe("openGapIds", () => {
  test("runs each gap's named detector with its args", () => {
    const open = openGapIds(ledger, detectors);
    expect(open.get("A")).toBe(false);
    expect(open.get("B")).toBe(true);
    expect(open.get("C")).toBe(true);
  });

  test("throws on a ledger entry naming an unknown detector", () => {
    const bad = { gaps: [{ id: "X", phase: "P1", detector: "missing" }], apps: [] };
    expect(() => openGapIds(bad, detectors)).toThrow(/unknown detector/);
  });

  test("passes args through to the detector", () => {
    const withArgs = {
      gaps: [{ id: "X", phase: "P1", detector: "eq", args: ["a", "a"] }],
      apps: [],
    };
    const open = openGapIds(withArgs, { eq: (a, b) => a === b });
    expect(open.get("X")).toBe(false);
  });
});

describe("coveredApps / openGapsFor", () => {
  test("an in-scope app with every gap closed is covered", () => {
    const open = openGapIds(ledger, detectors);
    const covered = coveredApps(ledger, open).map((a) => a.app);
    expect(covered).toEqual(["one"]);
  });

  test("openGapsFor lists only the still-open ones", () => {
    const open = openGapIds(ledger, detectors);
    expect(openGapsFor(ledger.apps[1], open)).toEqual(["B"]);
    expect(openGapsFor(ledger.apps[0], open)).toEqual([]);
  });

  test("the impossible bucket never counts as covered even with no open gaps", () => {
    const allClosed = {
      gaps: ledger.gaps,
      apps: [{ app: "x", kind: "app", bucket: "impossible", gaps: [] }],
    };
    const open = openGapIds(allClosed, detectors);
    expect(coveredApps(allClosed, open)).toEqual([]);
  });
});

describe("phaseReport", () => {
  test("needs counts every in-scope app that declares a gap in that phase", () => {
    const open = openGapIds(ledger, detectors);
    const report = phaseReport(ledger, open, ["P1", "P2"]);
    const p1 = report.find((r) => r.phase === "P1");
    expect(p1.needs.sort()).toEqual(["one", "three", "two"]);
  });

  test("unlocks only counts an app whose entire remaining set is this phase", () => {
    const open = openGapIds(ledger, detectors);
    const report = phaseReport(ledger, open, ["P1", "P2"]);
    const p1 = report.find((r) => r.phase === "P1");
    // "two" needs only B (P1) once closed; "three" also needs C (P2), so P1
    // alone would not finish it.
    expect(p1.unlocks).toEqual(["two"]);
    const p2 = report.find((r) => r.phase === "P2");
    expect(p2.unlocks).toEqual([]); // "three" still has B (P1) open too
  });

  test("splits each phase's own gaps into open and closed", () => {
    const open = openGapIds(ledger, detectors);
    const report = phaseReport(ledger, open, ["P1", "P2"]);
    const p1 = report.find((r) => r.phase === "P1");
    expect(p1.closedGapIds).toEqual(["A"]);
    expect(p1.openGapIds).toEqual(["B"]);
  });

  test("a gap phase absent from phaseOrder is simply not reported", () => {
    const open = openGapIds(ledger, detectors);
    const report = phaseReport(ledger, open, ["P1"]);
    expect(report.map((r) => r.phase)).toEqual(["P1"]);
  });
});

describe("overallSummary", () => {
  test("counts covered against in-scope apps only", () => {
    const open = openGapIds(ledger, detectors);
    expect(overallSummary(ledger, open)).toEqual({ covered: 1, total: 3 });
  });
});
