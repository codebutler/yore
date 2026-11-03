import { describe, expect, test } from "bun:test";
import { composeStateLayers, layerRefinement } from "./state-layers.ts";

const wash = { token: "foreground", opacity: 0.08 } as const;
const accent = { token: "accent" } as const;

describe("composeStateLayers", () => {
  test("an override goes over the widget's own state; a state without one keeps it", () => {
    const own = { hover: { overlay: wash }, pressed: { opacity: 0.7 } };
    const next = composeStateLayers(own, { hover: { foreground: accent } });
    expect(next?.hover).toEqual({ overlay: wash, foreground: accent });
    expect(next?.pressed).toBe(own.pressed);
  });

  test("an override's background replaces the widget's wash", () => {
    const next = composeStateLayers(
      { hover: { overlay: wash } },
      { hover: { background: accent } },
    );
    expect(next?.hover).toEqual({ background: accent });
  });

  test("an override with a wash of its own keeps both fill choices", () => {
    expect(layerRefinement({ overlay: wash }, { background: accent, overlay: accent })).toEqual({
      background: accent,
      overlay: accent,
    });
  });

  test("no overrides, or empty ones, are the widget's own states exactly", () => {
    const own = { focus: { opacity: 0.9 } };
    expect(composeStateLayers(own, {})).toBe(own);
    expect(composeStateLayers(own, { hover: {}, selected: {} })).toBe(own);
    expect(composeStateLayers(undefined, {})).toBeUndefined();
  });

  test("an override needs no state of the widget's own", () => {
    expect(composeStateLayers(undefined, { selected: { opacity: 0.5 } })).toEqual({
      selected: { opacity: 0.5 },
    });
  });
});
