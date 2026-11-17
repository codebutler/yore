import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { SCALE_BAR_MAX_PX, createViews, loadViews, scaleBar, type ViewStore } from "./views.ts";

function memoryStore(initial: JsonValue | null = null): ViewStore & { value: JsonValue | null } {
  const s = {
    value: initial,
    get: () => s.value,
    set: (v: JsonValue) => {
      s.value = v;
    },
  };
  return s;
}

const place = { cx: 1.5, cy: -40, scale: 120 };

describe("saved views", () => {
  test("save, rename, delete and persist", () => {
    const store = memoryStore();
    const m = createViews(store);
    const a = m.save("Denver", place);
    const b = m.save("  ", { ...place, scale: 300 });
    expect(m.views.get().map((v) => v.name)).toEqual(["Denver", "View 2"]);
    expect(a).not.toBe(b);
    expect(m.rename(a, " Mile High ")).toBe(true);
    expect(m.rename(a, "   ")).toBe(false);
    expect(m.rename("nope", "x")).toBe(false);
    expect(m.get(a)?.name).toBe("Mile High");
    m.remove(b);
    expect(m.views.get().map((v) => v.name)).toEqual(["Mile High"]);
    // A fresh model over the same store sees the saved list.
    expect(createViews(store).views.get()).toEqual([{ id: a, name: "Mile High", ...place }]);
  });

  test("loading drops damaged and duplicate entries", () => {
    const good = { id: "a", name: "A", cx: 1, cy: 2, scale: 3 };
    const store = memoryStore([
      good,
      { ...good, name: "dup" },
      { id: "b", name: "B", cx: "x", cy: 2, scale: 3 },
      { id: "c", name: "C", cx: 1, cy: 2, scale: 0 },
      42,
      null,
    ] as JsonValue);
    expect(loadViews(store)).toEqual([good]);
    expect(loadViews(memoryStore("junk"))).toEqual([]);
    expect(loadViews(memoryStore())).toEqual([]);
  });
});

describe("scale bar", () => {
  test("picks 1/2/5×10ⁿ miles ≤ 120 px", () => {
    for (const scale of [2, 7, 30, 85, 220, 1000, 5000, 60000]) {
      const bar = requiredFixtureValue(scaleBar(scale), "expected scaleBar(scale)");
      expect(bar.px).toBeLessThanOrEqual(SCALE_BAR_MAX_PX + 1e-9);
      // It is the largest such length: the next one up does not fit.
      const pxPerMile = bar.px / bar.miles;
      const mant = Number((bar.miles / 10 ** Math.floor(Math.log10(bar.miles))).toPrecision(6));
      expect([1, 2, 5]).toContain(mant);
      const next = mant === 1 ? 2 : mant === 2 ? 5 : 10;
      expect(next * 10 ** Math.floor(Math.log10(bar.miles)) * pxPerMile).toBeGreaterThan(
        SCALE_BAR_MAX_PX,
      );
    }
  });

  test("known values and labels", () => {
    // 69.09 px per degree = 1 px per mile: 120 px fits 100 mi.
    expect(scaleBar(69.09)).toMatchObject({ miles: 100, label: "100 mi" });
    expect(requiredFixtureValue(scaleBar(69.09), "expected scaleBar(69.09)").px).toBeCloseTo(
      100,
      6,
    );
    expect(scaleBar(69.09 * 6)).toMatchObject({ miles: 20, label: "20 mi" });
    expect(scaleBar(69.09 * 500)).toMatchObject({ miles: 0.2, label: "0.2 mi" });
    expect(scaleBar(0)).toBeNull();
    expect(scaleBar(Number.NaN)).toBeNull();
  });
});
