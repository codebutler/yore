import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { SCALE_BAR_MAX_PX, createViews, scaleBar } from "./views.ts";

const place = { cx: 1.5, cy: -40, scale: 120 };

describe("saved views", () => {
  test("save, rename and delete", () => {
    const m = createViews();
    const a = m.save("Denver", place);
    const b = m.save("  ", { ...place, scale: 300 });
    expect(m.views.get().map((v) => v.name)).toEqual(["Denver", "View 2"]);
    expect(a).not.toBe(b);
    expect(m.rename(a, " Mile High ")).toBe(true);
    expect(m.rename(a, "   ")).toBe(false);
    expect(m.rename("nope", "x")).toBe(false);
    expect(m.get(a)?.name).toBe("Mile High");
    m.remove(b);
    expect(m.list()).toEqual([{ id: a, name: "Mile High", ...place }]);
  });

  test("load, save, rename, delete report labels", () => {
    let n = 0;
    const m = createViews({ newId: () => `v${String(++n)}` });
    const labels: string[] = [];
    m.onEdit((l) => labels.push(l));
    const stored = [{ id: "v1", name: "Home", ...place }];
    m.load(stored);
    expect(labels).toEqual([]);
    expect(m.list()).toEqual(stored);
    // The loaded id is taken, so the new view gets the next one.
    const id = m.save("Coast", { ...place, cx: 9 });
    expect(id).toBe("v2");
    m.rename(id, "West Coast");
    expect(m.rename(id, " West Coast ")).toBe(true); // unchanged: no edit
    m.remove("v1");
    m.remove("nope");
    expect(labels).toEqual(["Save View", "Rename View", "Delete View"]);
    expect(m.list()).toEqual([{ id: "v2", name: "West Coast", ...place, cx: 9 }]);
    // The list is a copy: changing it changes nothing in the model.
    requiredFixtureValue(m.list()[0], "m.list()[0]").name = "x";
    expect(m.get("v2")?.name).toBe("West Coast");
  });
});

test("a view id generator that only repeats taken ids throws", () => {
  const m = createViews({ newId: () => "v1" });
  m.save("A", place);
  expect(() => m.save("B", place)).toThrow();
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
