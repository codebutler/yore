import { expect, test } from "bun:test";
import { SkiaMeasureCache } from "./skia-measure-cache.ts";
import { SkiaDeferredMeasure, type TextMeasureRequest } from "./skia-deferred-measure.ts";
import type { ParagraphMetrics } from "./skia-paragraph.ts";

const metrics: ParagraphMetrics = {
  width: 2560,
  height: 20,
  baseline: 15,
  minContentWidth: 10,
  maxContentWidth: 2560,
  lines: 1,
};
const request: TextMeasureRequest = {
  text: "word ".repeat(1000),
  style: { size: 20 },
  width: 100,
  styled: null,
  wrap: null,
};

test("measurement identity separates text, style and width and retains repeated widths", () => {
  const cache = new SkiaMeasureCache<number>();
  cache.set("hello", "plain", "100", 1);
  cache.set("hello", "plain", "200", 2);
  cache.set("hello", "bold", "100", 3);
  cache.set("other", "plain", "100", 4);
  expect(cache.get("hello", "plain", "100")).toBe(1);
  expect(cache.get("hello", "plain", "200")).toBe(2);
  expect(cache.get("hello", "bold", "100")).toBe(3);
  expect(cache.get("other", "plain", "100")).toBe(4);
  cache.clear();
  expect(cache.get("hello", "plain", "100")).toBeUndefined();
});

test("LRU bounds entries and charges shared text only once", () => {
  const cache = new SkiaMeasureCache<number>(3, 8);
  cache.set("12345678", "style", "1", 1);
  cache.set("12345678", "style", "2", 2);
  expect(cache.get("12345678", "style", "1")).toBe(1);
  cache.set("a", "style", "1", 3);
  expect(cache.get("12345678", "style", "1")).toBeUndefined();
  expect(cache.get("a", "style", "1")).toBe(3);
  cache.set("123456789", "style", "1", 4);
  expect(cache.get("123456789", "style", "1")).toBe(4);
  expect(cache.get("a", "style", "1")).toBeUndefined();
});

test("long text estimates immediately, shapes once per width, then publishes exact metrics", async () => {
  const pending: ((value: ParagraphMetrics) => void)[] = [];
  let calls = 0,
    changes = 0;
  const cache = new SkiaDeferredMeasure(
    () => metrics,
    () => {
      calls++;
      return new Promise((resolve) => pending.push(resolve));
    },
    () => changes++,
  );
  const estimate = cache.measure(request);
  expect(estimate.height).toBe(10000);
  expect(cache.measure({ ...request })).toBe(estimate);
  cache.measure({ ...request, width: 200 });
  await Bun.sleep(0);
  expect(calls).toBe(1);
  const exact = { ...metrics, width: 98, height: 900 };
  pending.shift()!(exact);
  await Bun.sleep(0);
  expect(changes).toBe(1);
  expect(calls).toBe(2);
  expect(cache.measure(request)).toEqual(exact);
  pending.shift()!(metrics);
  await Bun.sleep(0);
  cache.measure({ ...request, style: { size: 30 } });
  await Bun.sleep(0);
  expect(calls).toBe(3);
  cache.dispose();
  pending.shift()!(metrics);
  await Bun.sleep(0);
  expect(changes).toBe(2);
});

test("background failure surfaces on the next measure and disposal rejects new work", async () => {
  const failure = new Error("worker failed");
  let changed = 0;
  const cache = new SkiaDeferredMeasure(
    () => metrics,
    () => Promise.reject(failure),
    () => changed++,
  );
  cache.measure(request);
  await Bun.sleep(0);
  expect(changed).toBe(1);
  expect(() => cache.measure(request)).toThrow(failure);
  cache.dispose();
  expect(() => cache.measure(request)).toThrow("disposed");
});
