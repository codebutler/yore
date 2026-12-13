import { describe, expect, test } from "bun:test";
import { breakpointLines, placeLine, runPauseOf, stepsOn, unitLines } from "./debug-lines.ts";
import type { SourceUnit } from "./project-model.ts";
import type { WrenDebugPause } from "../types.ts";

// Base classes on lines 1–4, a module on 5–7, a form on 8–12.
const units: SourceUnit[] = [
  { id: "m_1", kind: "module", name: "Score", startLine: 5, lineCount: 3 },
  { id: "f_1", kind: "form", name: "Window1", startLine: 8, lineCount: 5 },
];

describe("debug-lines", () => {
  test("a file's line is a line of the program, and back", () => {
    expect(unitLines({ units }, "f_1", 2)).toEqual([9]);
    expect(unitLines({ units }, "f_1", 6)).toEqual([]);
    expect(unitLines({ units }, "t_1", 2)).toEqual([]);
    expect(placeLine({ units }, 9)).toEqual({ unit: "f_1", line: 2 });
    expect(placeLine({ units }, 3)).toBeNull();
  });

  test("a swap's lines count too, newest last; placing prefers the newest", () => {
    const lines = { units, swaps: [{ unit: "f_1", start: 20, end: 25 }] };
    expect(unitLines(lines, "f_1", 2)).toEqual([9, 21]);
    expect(placeLine(lines, 21)).toEqual({ unit: "f_1", line: 2 });
  });

  test("breakpoints skip files the program does not have", () => {
    const byUnit = new Map([
      ["f_1", [1, 3]],
      ["m_1", [2]],
      ["t_1", [4]],
    ]);
    expect(breakpointLines({ units }, byUnit, [99]).sort((a, b) => a - b)).toEqual([6, 8, 10, 99]);
  });

  test("a stop's frames are placed; a base-class line is library code that steps on", () => {
    const raw: WrenDebugPause = {
      reason: "step",
      line: 3,
      frames: [
        { function: "raise_(_)", module: "main", line: 3, library: false, variables: [] },
        { function: "go_Click()", module: "main", line: 10, library: false, variables: [] },
      ],
      globals: [],
    };
    const pause = runPauseOf({ units }, raw);
    expect(pause.unit).toBeNull();
    expect(pause.frames.map((f) => [f.unit, f.line, f.library])).toEqual([
      [null, 3, true],
      ["f_1", 3, false],
    ]);
    expect(stepsOn({ units }, raw, pause)).toBe(true);
    const inForm = runPauseOf({ units }, { ...raw, line: 10, frames: raw.frames.slice(1) });
    expect([inForm.unit, inForm.line]).toEqual(["f_1", 3]);
    expect(stepsOn({ units }, raw, inForm)).toBe(false);
  });
});
