import { expect, test } from "bun:test";
import { DOM_RICH_UNBROKEN_CAPACITY, measureRichUnbrokenRun } from "./rich-text-projection.ts";

const measure = (text: string, initialRun = 0) =>
  measureRichUnbrokenRun(text, initialRun, async () => {});

test("CJK and Thai paragraphs without spaces have line-break opportunities", async () => {
  for (const text of [
    "漢字".repeat(2_500),
    "日本語の文章です".repeat(625),
    "ภาษาไทยไม่มีช่องว่าง".repeat(300),
  ]) {
    expect(text.length).toBeGreaterThan(DOM_RICH_UNBROKEN_CAPACITY);
    expect((await measure(text)).longRun).toBe(false);
  }
});

test("a genuinely unbroken run reaches the limit across inline nodes", async () => {
  const before = await measure("x".repeat(3_000));
  expect(before).toEqual({ run: 3_000, longRun: false });
  expect(await measure("x".repeat(1_095), before.run)).toEqual({
    run: DOM_RICH_UNBROKEN_CAPACITY - 1,
    longRun: false,
  });
  expect(await measure("x".repeat(1_096), before.run)).toEqual({
    run: DOM_RICH_UNBROKEN_CAPACITY,
    longRun: true,
  });
});
