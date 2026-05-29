// @ts-nocheck
import { test, expect, spyOn } from "bun:test";
import { parseTracksString, parsePlacementString, parseGapString } from "./css-parse.js";
import { FR, PX, PERCENT, AUTO, MINMAX } from "../pc-ui-recipes/grid.js";

// ── parseTracksString: supported features ────────────────────────────

test("parseTracksString: bare fr / px / % / auto", () => {
  expect(parseTracksString("1fr 2fr 1fr")).toEqual([
    { kind: FR, value: 1 },
    { kind: FR, value: 2 },
    { kind: FR, value: 1 },
  ]);
  expect(parseTracksString("120px 1fr 200px")).toEqual([
    { kind: PX, value: 120 },
    { kind: FR, value: 1 },
    { kind: PX, value: 200 },
  ]);
  expect(parseTracksString("50% 50%")).toEqual([
    { kind: PERCENT, value: 50 },
    { kind: PERCENT, value: 50 },
  ]);
  expect(parseTracksString("auto auto")).toEqual([{ kind: AUTO }, { kind: AUTO }]);
});

test("parseTracksString: repeat(N, ...) expands inline", () => {
  expect(parseTracksString("repeat(3, 1fr)")).toEqual([
    { kind: FR, value: 1 },
    { kind: FR, value: 1 },
    { kind: FR, value: 1 },
  ]);
});

test("parseTracksString: minmax()", () => {
  expect(parseTracksString("minmax(100px, 1fr)")).toEqual([
    { kind: MINMAX, min: { kind: PX, value: 100 }, max: { kind: FR, value: 1 } },
  ]);
});

test("parseTracksString: minmax() with auto + repeat()", () => {
  expect(parseTracksString("repeat(2, minmax(100px, 1fr))")).toEqual([
    { kind: MINMAX, min: { kind: PX, value: 100 }, max: { kind: FR, value: 1 } },
    { kind: MINMAX, min: { kind: PX, value: 100 }, max: { kind: FR, value: 1 } },
  ]);
});

test("parseTracksString: mixed tracks (fr + px + auto + minmax)", () => {
  const out = parseTracksString("120px 1fr minmax(100px, 1fr) auto");
  expect(out).toEqual([
    { kind: PX, value: 120 },
    { kind: FR, value: 1 },
    { kind: MINMAX, min: { kind: PX, value: 100 }, max: { kind: FR, value: 1 } },
    { kind: AUTO },
  ]);
});

// ── parseTracksString: unsupported (warn + auto fallback) ────────────

test("parseTracksString: min-content / max-content warn → auto", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const out = parseTracksString("min-content 1fr max-content", "test-prop");
    expect(out).toEqual([{ kind: AUTO }, { kind: FR, value: 1 }, { kind: AUTO }]);
    // At least two warnings — one per unsupported identifier. (One-time
    // dedup is keyed by prop+feature, so reusing the same propName +
    // "min-content"/"max-content" may produce one each across the suite.)
    const messages = spy.mock.calls.map((c) => c.join(" "));
    expect(messages.some((m) => m.includes("min-content"))).toBeTrue();
    expect(messages.some((m) => m.includes("max-content"))).toBeTrue();
  } finally {
    spy.mockRestore();
  }
});

test("parseTracksString: fit-content() warns → auto", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const out = parseTracksString("fit-content(200px) 1fr", "test-prop");
    expect(out).toEqual([{ kind: AUTO }, { kind: FR, value: 1 }]);
    const messages = spy.mock.calls.map((c) => c.join(" "));
    expect(messages.some((m) => m.includes("fit-content"))).toBeTrue();
  } finally {
    spy.mockRestore();
  }
});

test("parseTracksString: calc() and var() warn → auto", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const calcOut = parseTracksString("calc(50% - 10px) 1fr", "test-prop");
    expect(calcOut[0]).toEqual({ kind: AUTO });
    const varOut = parseTracksString("var(--x) 1fr", "test-prop");
    expect(varOut[0]).toEqual({ kind: AUTO });
  } finally {
    spy.mockRestore();
  }
});

test("parseTracksString: [line-name] is stripped + warns", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const out = parseTracksString("[start] 1fr [middle] 1fr [end]", "test-prop");
    expect(out).toEqual([
      { kind: FR, value: 1 },
      { kind: FR, value: 1 },
    ]);
  } finally {
    spy.mockRestore();
  }
});

test("parseTracksString: repeat(auto-fill, ...) warns and yields auto", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const out = parseTracksString("repeat(auto-fill, minmax(100px, 1fr))", "test-prop");
    expect(out).toEqual([{ kind: AUTO }]);
  } finally {
    spy.mockRestore();
  }
});

// ── parseTracksString: invalid ───────────────────────────────────────

test("parseTracksString: invalid CSS warns and returns [auto]", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(parseTracksString("bogus garbage")).toEqual([{ kind: AUTO }]);
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test("parseTracksString: non-string input → null", () => {
  expect(parseTracksString(123)).toBeNull();
  expect(parseTracksString(null)).toBeNull();
  expect(parseTracksString({ kind: "fr", value: 1 })).toBeNull();
});

// ── parsePlacementString ─────────────────────────────────────────────

test("parsePlacementString: number → start only", () => {
  expect(parsePlacementString("2")).toEqual({ start: 2 });
  expect(parsePlacementString("3")).toEqual({ start: 3 });
});

test("parsePlacementString: 'span N' (auto-placed)", () => {
  expect(parsePlacementString("span 2")).toEqual({ span: 2 });
  expect(parsePlacementString("span 4")).toEqual({ span: 4 });
});

test("parsePlacementString: '<line> / span <N>'", () => {
  expect(parsePlacementString("2 / span 3")).toEqual({ start: 2, span: 3 });
  expect(parsePlacementString("1 / span 4")).toEqual({ start: 1, span: 4 });
});

test("parsePlacementString: explicit '<line> / <line>'", () => {
  expect(parsePlacementString("3 / 7")).toEqual({ start: 3, end: 7 });
  expect(parsePlacementString("1 / 4")).toEqual({ start: 1, end: 4 });
});

test("parsePlacementString: invalid → null + warn", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(parsePlacementString("###")).toBeNull();
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test("parsePlacementString: non-string → null", () => {
  expect(parsePlacementString(null)).toBeNull();
  expect(parsePlacementString(undefined)).toBeNull();
  expect(parsePlacementString(2)).toBeNull();
});

// ── parseGapString ───────────────────────────────────────────────────

test("parseGapString: single length → bare number", () => {
  expect(parseGapString("8px")).toBe(8);
  expect(parseGapString("16px")).toBe(16);
});

test("parseGapString: bare number (no unit) → bare number", () => {
  expect(parseGapString("8")).toBe(8);
});

test("parseGapString: '<row> <column>' shorthand → {x, y}", () => {
  // CSS gap shorthand is "row column", so "4px 12px" = row 4, column 12.
  expect(parseGapString("4px 12px")).toEqual({ x: 12, y: 4 });
});

test("parseGapString: unsupported unit warns + returns null", () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(parseGapString("1em")).toBeNull();
    const messages = spy.mock.calls.map((c) => c.join(" "));
    expect(messages.some((m) => m.includes("em"))).toBeTrue();
  } finally {
    spy.mockRestore();
  }
});

test("parseGapString: non-string → null", () => {
  expect(parseGapString(null)).toBeNull();
  expect(parseGapString(8)).toBeNull();
});
