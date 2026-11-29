import { required as requireFixture } from "../../std/testing/required.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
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
  requireFixture(pending.shift(), "skia-measure-cache.test.ts:69: expected pending.shift()")(exact);
  await Bun.sleep(0);
  expect(changes).toBe(1);
  expect(calls).toBe(2);
  expect(cache.measure(request)).toEqual(exact);
  requireFixture(
    pending.shift(),
    "skia-measure-cache.test.ts:74: expected pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  cache.measure({ ...request, style: { size: 30 } });
  await Bun.sleep(0);
  expect(calls).toBe(3);
  cache.dispose();
  requireFixture(
    pending.shift(),
    "skia-measure-cache.test.ts:80: expected pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  expect(changes).toBe(2);
});

test("background failures keep estimates, retry three times, and never poison layout", async () => {
  let changed = 0,
    calls = 0;
  const cache = new SkiaDeferredMeasure(
    () => metrics,
    () => {
      calls++;
      return Promise.reject(new Error("worker failed"));
    },
    () => changed++,
  );
  const estimate = cache.measure(request);
  for (let i = 0; i < 10; i++) {
    await Bun.sleep(0);
    expect(cache.measure(request)).toEqual(estimate);
  }
  expect(calls).toBe(3);
  expect(changed).toBe(3);
  cache.dispose();
  expect(() => cache.measure(request)).toThrow("disposed");
});

function queueFixture(limits = { entries: 4096, units: 8_388_608 }) {
  const calls: TextMeasureRequest[] = [];
  const pending: ((value: ParagraphMetrics) => void)[] = [];
  const cache = new SkiaDeferredMeasure(
    () => metrics,
    (request) => {
      calls.push(request);
      return new Promise((resolve) => pending.push(resolve));
    },
    () => {},
    limits,
  );
  return { calls, pending, cache };
}

test("full queue leaves the 65th waiting request estimated and permits later admission", async () => {
  const f = queueFixture();
  f.cache.measure(request);
  await Bun.sleep(0);
  for (let i = 1; i <= 65; i++) f.cache.measure({ ...request, width: i });
  for (let i = 0; i < 65; i++) {
    requireFixture(
      f.pending.shift(),
      "skia-measure-cache.test.ts:128: expected f.pending.shift()",
    )(metrics);
    await Bun.sleep(0);
  }
  expect(f.calls).toHaveLength(65); // running + 64 waiting
  expect(f.calls.some((r) => r.width === 65)).toBe(false);
  f.cache.measure({ ...request, width: 65 });
  await Bun.sleep(0);
  expect(f.calls.at(-1)?.width).toBe(65);
  f.cache.dispose();
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:137: expected f.pending.shift()",
  )(metrics);
});

test("evicted queued work is discarded before worker submission", async () => {
  const f = queueFixture({ entries: 2, units: 100_000 });
  f.cache.measure(request);
  await Bun.sleep(0);
  f.cache.measure({ ...request, text: "b".repeat(5000) });
  f.cache.measure({ ...request, text: "c".repeat(5000) });
  f.cache.measure({ ...request, text: "d".repeat(5000) });
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:147: expected f.pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  expect(f.calls[1].text[0]).toBe("c");
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:150: expected f.pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  expect(f.calls[2].text[0]).toBe("d");
  f.cache.dispose();
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:154: expected f.pending.shift()",
  )(metrics);
});

test("queue bounds retained input size, including the running request", async () => {
  const f = queueFixture({ entries: 4096, units: 11_000 });
  f.cache.measure(request);
  await Bun.sleep(0);
  f.cache.measure({ ...request, text: "b".repeat(5000) });
  f.cache.measure({ ...request, text: "c".repeat(5000) });
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:163: expected f.pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:165: expected f.pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  expect(f.calls).toHaveLength(2);
  f.cache.measure({ ...request, text: "c".repeat(5000) });
  await Bun.sleep(0);
  expect(f.calls).toHaveLength(3);
  f.cache.dispose();
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:172: expected f.pending.shift()",
  )(metrics);
});

test("superseded revisions drop queued work and only dependent live windows invalidate", async () => {
  const f = queueFixture();
  let version = 1,
    updates = 0,
    unrelated = 0;
  const owner = { version: () => version, active: () => true, changed: () => updates++ };
  const other = { version: () => 0, active: () => true, changed: () => unrelated++ };
  f.cache.measure(request, other);
  await Bun.sleep(0);
  f.cache.measure({ ...request, text: "old".repeat(2000) }, owner);
  version++;
  f.cache.measure({ ...request, text: "new".repeat(2000) }, owner);
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:187: expected f.pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  expect(unrelated).toBe(1);
  expect(updates).toBe(0);
  expect(f.calls[1].text.startsWith("new")).toBe(true);
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:192: expected f.pending.shift()",
  )(metrics);
  await Bun.sleep(0);
  expect(updates).toBe(1);
  expect(unrelated).toBe(1);
  f.cache.dispose();
});

test("styled long input clips the sample and snapshots ranges for worker measurement", async () => {
  const f = queueFixture();
  const samples: TextMeasureRequest[] = [];
  const cache = new SkiaDeferredMeasure(
    (r) => {
      samples.push(r);
      return metrics;
    },
    f.cache.async,
    () => {},
  );
  const styled = {
    state: {
      text: request.text,
      ranges: [
        { start: 200, end: 400, format: { scale: 2 } },
        { start: 1000, end: 2000, format: { weight: 700 } },
      ],
      links: [],
    },
  };
  cache.measure({ ...request, styled });
  styled.state.ranges[0].end = 300;
  await Bun.sleep(0);
  expect(samples[0].styled?.state.ranges).toEqual([{ start: 200, end: 256, format: { scale: 2 } }]);
  expect(f.calls[0].styled?.state.ranges[0].end).toBe(400);
  requireFixture(
    f.pending.shift(),
    "skia-measure-cache.test.ts:225: expected f.pending.shift()",
  )({ ...metrics, height: 987 });
  await Bun.sleep(0);
  cache.dispose();
  f.cache.dispose();
});

test("the estimate avoids fallback glyphs but preserves offsets and exact worker input", async () => {
  const samples: TextMeasureRequest[] = [],
    submitted: TextMeasureRequest[] = [];
  const cache = new SkiaDeferredMeasure(
    (r) => {
      samples.push(r);
      return metrics;
    },
    (r) => {
      submitted.push(r);
      return Promise.resolve(metrics);
    },
    () => {},
  );
  const original = { ...request, text: "漢🙂\u0000\n".repeat(1000) };
  cache.measure(original);
  await Bun.sleep(0);
  expect(samples[0].text.length).toBe(256);
  expect(samples[0].text.startsWith("xxxx\n")).toBe(true);
  expect(submitted[0].text).toBe(original.text);
  cache.dispose();
});

test("a recovered raster publishes exact size after measurement retries are exhausted", async () => {
  let attempts = 0;
  const cache = new SkiaDeferredMeasure(
    () => metrics,
    () => {
      return fixturePromise(() => {
        attempts++;
        throw new Error("load failed");
      });
    },
    () => {},
  );
  try {
    for (let i = 0; i < 4; i++) {
      cache.measure(request);
      await Bun.sleep(0);
    }
    expect(attempts).toBe(3);
    const exact = { ...metrics, height: 1234, lines: 50 };
    expect(cache.complete(request, exact)).toBe(true);
    expect(cache.measure(request)).toEqual(exact);
    expect(cache.complete(request, exact)).toBe(false);
    expect(attempts).toBe(3);
  } finally {
    cache.dispose();
  }
});

test("a late measurement failure cannot evict exact dimensions published by raster", async () => {
  let reject!: (error: unknown) => void;
  const cache = new SkiaDeferredMeasure(
    () => metrics,
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
    () => {},
  );
  try {
    cache.measure(request);
    await Bun.sleep(0);
    const exact = { ...metrics, height: 4321 };
    cache.complete(request, exact);
    reject(new Error("obsolete failure"));
    await Bun.sleep(0);
    expect(cache.measure(request)).toEqual(exact);
  } finally {
    cache.dispose();
  }
});
