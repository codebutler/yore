import { describe, expect, test } from "bun:test";
import { composeStates, lowerStateLook, sameStateLooks } from "./state-looks.ts";
import { Color } from "../../std/color.ts";
import { colorThemeValue } from "../../platform/renderer/color-value.ts";

const paint = (text: string) => colorThemeValue(Color.parse(text)!);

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

  test("an unchecked underline stays false", () => {
    expect(lowerStateLook({ underline: false })).toEqual({ underline: false });
  });
});

describe("composeStates", () => {
  const wash = { token: "foreground", opacity: 0.08 } as const;

  test("a look goes over the widget's own state; a state without one keeps it", () => {
    const base = { hover: { overlay: wash }, pressed: { opacity: 0.7 } };
    const next = composeStates(base, { hover: { foreground: "accent" } });
    expect(next.hover).toEqual({ overlay: wash, foreground: paint("accent") });
    expect(next.pressed).toBe(base.pressed);
  });

  test("a look's background replaces the widget's wash", () => {
    const next = composeStates({ hover: { overlay: wash } }, { hover: { background: "accent" } });
    expect(next.hover).toEqual({ background: paint("accent") });
  });

  test("a look not yet given a field changes nothing", () => {
    const base = { hover: { overlay: wash } };
    expect(composeStates(base, { hover: {}, selected: {} })).toEqual(base);
  });

  test("no looks is the widget's own states", () => {
    const base = { focus: { opacity: 0.9 } };
    expect(composeStates(base, {})).toEqual(base);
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
