import { expect, test } from "bun:test";
import { RICH_PARAGRAPH_EXCERPT, richParagraphOverCapacity } from "./rich-paragraph-capacity.ts";
import {
  DOM_RICH_PARAGRAPH_CAPACITY,
  DOM_RICH_UNBROKEN_CAPACITY,
} from "./dom/rich-text-projection.ts";
import { TEXT_RASTER_NATIVE_UNIT_LIMIT } from "./skia-text-raster.ts";

test("rich capacity applies each renderer's measured budget to one shared excerpt", () => {
  const skiaCapacity = TEXT_RASTER_NATIVE_UNIT_LIMIT - 65_536;
  expect(DOM_RICH_PARAGRAPH_CAPACITY).toBe(131_072);
  expect(DOM_RICH_UNBROKEN_CAPACITY).toBe(4_096);
  expect(
    richParagraphOverCapacity(DOM_RICH_PARAGRAPH_CAPACITY - 1, DOM_RICH_PARAGRAPH_CAPACITY),
  ).toBe(false);
  expect(richParagraphOverCapacity(DOM_RICH_PARAGRAPH_CAPACITY, DOM_RICH_PARAGRAPH_CAPACITY)).toBe(
    true,
  );
  expect(richParagraphOverCapacity(skiaCapacity - 1, skiaCapacity)).toBe(false);
  expect(richParagraphOverCapacity(skiaCapacity, skiaCapacity)).toBe(true);
  expect(RICH_PARAGRAPH_EXCERPT).toBeLessThan(DOM_RICH_PARAGRAPH_CAPACITY);
});
