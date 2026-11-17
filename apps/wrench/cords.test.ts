import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Cords (F16 § 8): which cords a form has, where their ends sit, the
// catenary a static cord hangs in, and where its label rides.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import {
  anchorsOf,
  catenary,
  cordTooltip,
  cordsFor,
  labelPoint,
  polylineLength,
  restLength,
  segmentsFor,
  staleCords,
  type CordSpec,
} from "./cords.ts";

const SAMPLES = new URL("../../test-fixtures/wrench/", import.meta.url);
const form = (file: string) => parseProject(readFileSync(new URL(file, SAMPLES), "utf8")).forms[0];

describe("cordsFor", () => {
  test("Todo (Form): one cord per source a bound row names; item and index are no sources", () => {
    const f = form("todo-form.wrench");
    const cords = cordsFor(f.id, f.doc);
    expect(cords.map((c) => [c.id, c.label, c.source.kind])).toEqual([
      ["c_list.items.todos", "Items ← todos", "tray"],
      [
        "c_status.text.left",
        'Text ← left.value == 1 ? "1 thing left" : "%(left.value) things left"',
        "tray",
      ],
      ["c_clear.enabled.left", "Enabled ← left.value < todos.value.count", "tray"],
      ["c_clear.enabled.todos", "Enabled ← left.value < todos.value.count", "tray"],
      ["t_left.formula.todos", "left ← todos.value.where {|t| !t.done.value }.count", "tray"],
    ]);
    expect(cords[0].unit).toBe("formula:f_1/c_list/items");
    expect(cords[4].target).toEqual({ kind: "tray", id: "t_left" });
  });

  test("Rolodex: a two-way row reads ↔; a Store chip is the source of the Repeater and the detail boxes", () => {
    const f = form("rolodex.wrench");
    const cords = cordsFor(f.id, f.doc);
    const selected = requiredFixtureValue(
      cords.find((c) => c.id === "c_list.selected.rolodex"),
      'Rolodex: a two-way row reads ↔; a Store chip is the source of the Repeater and the detail boxes requires cords.find((c) => c.id === "c_list.selected.rolodex")',
    );
    expect(selected.label).toBe("Selected ↔ rolodex.selection");
    expect(selected.twoWay).toBe(true);
    expect(
      requiredFixtureValue(
        cords.find((c) => c.id === "c_nameBox.value.rolodex"),
        'Rolodex: a two-way row reads ↔; a Store chip is the source of the Repeater and the detail boxes requires cords.find((c) => c.id === "c_nameBox.value.rolodex")',
      ).label,
    ).toBe("Value ↔ rolodex.selection.value.name");
    expect(cords.every((c) => c.source.id === "t_rolodex")).toBe(true);
    expect(cords.length).toBe(12);
  });
});

describe("anchorsOf", () => {
  test("the ends sit on the edges facing each other; a chip's end is its top centre", () => {
    const target = { x: 100, y: 100, width: 80, height: 20 };
    const right = { x: 300, y: 90, width: 40, height: 40 };
    expect(anchorsOf(target, right, false)).toEqual({
      from: { x: 300, y: 110 },
      to: { x: 180, y: 110 },
    });
    const below = { x: 110, y: 300, width: 60, height: 24 };
    expect(anchorsOf(target, below, true)).toEqual({
      from: { x: 140, y: 300 },
      to: { x: 140, y: 120 },
    });
  });
});

describe("catenary", () => {
  test("hangs between its anchors with the rest length, sagging down", () => {
    const from = { x: 0, y: 0 };
    const to = { x: 200, y: 50 };
    const points = catenary(from, to, 0.12, 24);
    expect(points.length).toBe(25);
    expect(points[0]).toEqual(from);
    expect(points[24]).toEqual(to);
    const chord = Math.hypot(200, 50);
    expect(Math.abs(polylineLength(points) - restLength(chord))).toBeLessThan(chord * 0.01);
    // Every inner point hangs below the chord.
    for (let i = 1; i < 24; i++) {
      const t = i / 24;
      expect(points[i].y).toBeGreaterThan(from.y + (to.y - from.y) * t);
    }
    // Right-to-left keeps `from` first.
    const back = catenary(to, from, 0.12, 8);
    expect(back[0]).toEqual(to);
    expect(back[8]).toEqual(from);
  });

  test("a vertical chord hangs straight; segments and rest length follow § 8.3", () => {
    const points = catenary({ x: 10, y: 0 }, { x: 10, y: 100 }, 0.12, 4);
    expect(points.map((p) => p.x)).toEqual([10, 10, 10, 10, 10]);
    expect(segmentsFor(50)).toBe(8);
    expect(segmentsFor(210)).toBe(15);
    expect(segmentsFor(900)).toBe(24);
    expect(restLength(100)).toBe(120);
    expect(restLength(400)).toBeCloseTo(448);
  });
});

test("labelPoint is half way along the cord", () => {
  const mid = labelPoint([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ]);
  expect(mid).toEqual({ x: 10, y: 0 });
  expect(labelPoint([])).toEqual({ x: 0, y: 0 });
});

describe("staleCords: a row the design preview could not read", () => {
  const cord = (id: string, target: string, key: string): CordSpec => ({
    id,
    target: { kind: "control", id: target },
    key,
    label: "Text ← left",
    formula: "left.text",
    twoWay: false,
    source: { kind: "control", id: "c_left" },
    sourceName: "left",
    unit: `${id}:formula`,
  });
  test("marks the cords whose control row failed, with the error", () => {
    const cords = [cord("a", "c_1", "text"), cord("b", "c_1", "visible"), cord("c", "c_2", "text")];
    const stale = staleCords(cords, new Map([["c_1", { text: "status.Text: kaboom" }]]));
    expect([...stale]).toEqual([["a", "status.Text: kaboom"]]);
    expect(staleCords(cords, new Map()).size).toBe(0);
  });
  test("the label's tooltip names the error and says the value is the last one", () => {
    expect(cordTooltip("Text ← left", { cycle: false, failed: false, stale: "x: boom" })).toBe(
      "Text ← left — the design preview could not read it (x: boom); the canvas shows its last value",
    );
    expect(cordTooltip("Text ← left", { cycle: false, failed: true, stale: "x" })).toBe(
      "Text ← left — failed in the last run",
    );
    expect(cordTooltip("Text ← left", { cycle: false, failed: false, stale: null })).toBe(
      "Text ← left",
    );
  });
});
