import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import type { ScrollMetrics } from "../../platform/renderer/types.ts";
import {
  fullyInView,
  keyScrollIntent,
  planScroll,
  scrollPageStep,
  wheelScrollIntent,
  type ScrollCandidate,
} from "./scroll-policy.ts";

const plain = { shift: false, alt: false, ctrl: false, meta: false };

function scroller(
  id: number,
  metrics: Partial<ScrollMetrics>,
  axes: { x?: boolean; y?: boolean } = { y: true },
): ScrollCandidate {
  return {
    id,
    x: axes.x ?? false,
    y: axes.y ?? false,
    metrics: () => ({
      overflowX: "auto",
      overflowY: "auto",
      scrollLeft: 0,
      scrollTop: 0,
      clientWidth: 100,
      clientHeight: 200,
      scrollWidth: 100,
      scrollHeight: 1000,
      ...metrics,
    }),
  };
}

test("a page is the browser's: the larger of 87.5% and the viewport less 40px", () => {
  // Measured on Chromium: PageDown in a 499px Help article moved 459px, in a
  // 200px scroll view 175px.
  expect(scrollPageStep(499)).toBe(459);
  expect(scrollPageStep(200)).toBe(175);
  expect(scrollPageStep(0)).toBe(1);
});

test("scrolling keys map to lines, pages and edges; chords do not scroll", () => {
  const key = (k: string, mods: Partial<typeof plain> = {}) =>
    keyScrollIntent({ key: k, ...plain, ...mods });
  expect(key("ArrowDown")).toEqual({
    x: null,
    y: { unit: "line", delta: 1 },
    lineStep: 40,
  });
  expect(key("ArrowLeft")?.x).toEqual({ unit: "line", delta: -1 });
  expect(key("PageUp")?.y).toEqual({ unit: "page", delta: -1 });
  expect(key(" ")?.y).toEqual({ unit: "page", delta: 1 });
  expect(key(" ", { shift: true })?.y).toEqual({ unit: "page", delta: -1 });
  expect(key("End")?.y).toEqual({ unit: "edge", delta: 1 });
  expect(key("Home")?.y).toEqual({ unit: "edge", delta: -1 });
  for (const mods of [{ shift: true }, { ctrl: true }, { alt: true }, { meta: true }])
    expect(key("ArrowDown", mods)).toBeNull();
  expect(key("End", { ctrl: true })).toBeNull();
  expect(key("a")).toBeNull();
  expect(key("Tab")).toBeNull();
});

test("a wheel's units become pixels, and Shift turns a vertical wheel sideways", () => {
  expect(wheelScrollIntent({ deltaX: 0, deltaY: 3, unit: "pixel", shift: false })).toEqual({
    x: null,
    y: { unit: "pixel", delta: 3 },
    lineStep: 40,
  });
  expect(wheelScrollIntent({ deltaX: 0, deltaY: 3, unit: "pixel", shift: true })).toEqual({
    x: { unit: "pixel", delta: 3 },
    y: null,
    lineStep: 40,
  });
  expect(
    wheelScrollIntent({ deltaX: 2, deltaY: 3, unit: "line", lineStep: 16, shift: true }),
  ).toMatchObject({ x: { delta: 2 }, y: { delta: 3 }, lineStep: 16 });
  expect(() => wheelScrollIntent({ deltaX: 0, deltaY: 1, unit: "line", shift: false })).toThrow(
    "lineStep",
  );
  expect(() => wheelScrollIntent({ deltaX: NaN, deltaY: 1, unit: "pixel", shift: false })).toThrow(
    "finite",
  );
});

test("the nearest scroller that can move takes the input; at its edge the next one out does", () => {
  const down = requiredFixtureValue(
    keyScrollIntent({ key: "ArrowDown", ...plain }),
    'the nearest scroller that can move takes the input; at its edge the next one out does requires keyScrollIntent({ key: "ArrowDown", ...plain })',
  );
  expect(planScroll(down, [scroller(1, {}), scroller(2, {})])).toEqual([
    { id: 1, left: 0, top: 40 },
  ]);
  // The inner scroller is at its end: the outer one scrolls.
  expect(planScroll(down, [scroller(1, { scrollTop: 800 }), scroller(2, {})])).toEqual([
    { id: 2, left: 0, top: 40 },
  ]);
  // Clamped to the end.
  expect(planScroll(down, [scroller(1, { scrollTop: 790 })])).toEqual([
    { id: 1, left: 0, top: 800 },
  ]);
  // A scroller that only scrolls across is skipped for a vertical key.
  expect(planScroll(down, [scroller(1, {}, { x: true }), scroller(2, {})])).toEqual([
    { id: 2, left: 0, top: 40 },
  ]);
  const end = requiredFixtureValue(
    keyScrollIntent({ key: "End", ...plain }),
    'the nearest scroller that can move takes the input; at its edge the next one out does requires keyScrollIntent({ key: "End", ...plain })',
  );
  expect(planScroll(end, [scroller(1, { scrollTop: 100 })])).toEqual([
    { id: 1, left: 0, top: 800 },
  ]);
  const page = requiredFixtureValue(
    keyScrollIntent({ key: "PageDown", ...plain }),
    'the nearest scroller that can move takes the input; at its edge the next one out does requires keyScrollIntent({ key: "PageDown", ...plain })',
  );
  expect(planScroll(page, [scroller(1, {})])).toEqual([{ id: 1, left: 0, top: 175 }]);
  expect(planScroll(down, [scroller(1, { scrollHeight: 200 })])).toEqual([]);
});

test("each axis of a diagonal wheel finds its own scroller", () => {
  const intent = wheelScrollIntent({ deltaX: 10, deltaY: 20, unit: "pixel", shift: false });
  expect(
    planScroll(intent, [
      scroller(1, {}, { y: true }),
      scroller(2, { scrollWidth: 500 }, { x: true, y: true }),
    ]),
  ).toEqual([
    { id: 1, left: 0, top: 20 },
    { id: 2, left: 10, top: 0 },
  ]);
});

test("a rect is in view only when every viewport holds it whole", () => {
  const view = { left: 0, top: 0, right: 100, bottom: 100 };
  expect(fullyInView({ left: 10, top: 10, right: 90, bottom: 90 }, [view])).toBe(true);
  expect(fullyInView({ left: 10, top: 90, right: 90, bottom: 110 }, [view])).toBe(false);
  expect(
    fullyInView({ left: 10, top: 10, right: 90, bottom: 90 }, [
      view,
      { left: 0, top: 50, right: 100, bottom: 100 },
    ]),
  ).toBe(false);
});
