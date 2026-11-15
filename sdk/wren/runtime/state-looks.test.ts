import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { lowerStateLook, lowerStateLooks, sameStateLooks } from "./state-looks.ts";
import { Color } from "../../std/color.ts";
import { colorThemeValue } from "../../platform/renderer/color-value.ts";

const paint = (text: string) =>
  colorThemeValue(
    requireFixture(Color.parse(text), "state-looks.test.ts:6: expected Color.parse(text)"),
  );

describe("lowerStateLook", () => {
  test("every field becomes its paint refinement", () => {
    expect(
      lowerStateLook({
        background: "accent@0.28",
        foreground: "#336699/#88aadd",
        border: "accent",
        shadow: "accent@0.5",
        opacity: 0.5,
        weight: "bold",
        underline: true,
        cursor: "pointer",
      }),
    ).toEqual({
      background: paint("accent@0.28"),
      foreground: paint("#336699/#88aadd"),
      border: { width: 1, pattern: "solid", color: paint("accent") },
      shadow: { offsetX: 0, offsetY: 2, blur: 8, spread: 0, color: paint("accent@0.5") },
      opacity: 0.5,
      weight: "bold",
      underline: true,
      cursor: "pointer",
    });
  });

  test("an unknown field, a misfit value and a bad colour are left out", () => {
    expect(
      lowerStateLook({ margin: 4, opacity: 2, weight: "heavy", background: "nope", border: null }),
    ).toEqual({});
  });

  test("an outline is one pixel round the box, drawn as Outline Style says", () => {
    const accent = colorThemeValue(
      requireFixture(Color.parse("accent@0.6"), 'expected Color.parse("accent@0.6")'),
    );
    expect(lowerStateLook({ outline: "accent@0.6", outlineStyle: "dashed" })).toEqual({
      outline: { width: 1, offset: 0, pattern: "dashed", color: accent },
    });
    expect(lowerStateLook({ outline: "accent@0.6" }).outline?.pattern).toBe("solid");
    expect(lowerStateLook({ outlineStyle: "dotted" })).toEqual({});
  });

  test("an unchecked underline stays false", () => {
    expect(lowerStateLook({ underline: false })).toEqual({ underline: false });
  });
});

describe("lowerStateLooks", () => {
  test("each state's look is lowered; an empty or missing one is left out", () => {
    expect(
      lowerStateLooks({ hover: { foreground: "accent" }, selected: {}, focus: { margin: 4 } }),
    ).toEqual({ hover: { foreground: paint("accent") } });
    expect(lowerStateLooks({})).toEqual({});
  });
});

describe("sameStateLooks", () => {
  test("equal looks are the same whatever their field order or identity", () => {
    expect(sameStateLooks({}, {})).toBe(true);
    expect(sameStateLooks({ hover: {} }, { hover: {} })).toBe(true);
    expect(
      sameStateLooks({ hover: { a: 1, b: true } as never }, { hover: { b: true, a: 1 } as never }),
    ).toBe(true);
  });

  test("a different state, field or value is a different look", () => {
    expect(sameStateLooks({}, { hover: {} })).toBe(false);
    expect(sameStateLooks({ hover: {} }, { pressed: {} })).toBe(false);
    expect(sameStateLooks({ hover: { opacity: 0.5 } }, { hover: { opacity: 0.6 } })).toBe(false);
    expect(sameStateLooks({ hover: { opacity: 0.5 } }, { hover: {} })).toBe(false);
    expect(sameStateLooks({ hover: { opacity: 0.5 } }, { hover: { underline: true } })).toBe(false);
  });
});
