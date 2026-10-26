import { expect, test } from "bun:test";
import {
  RICH_PARAGRAPH_CAPACITY,
  RICH_PARAGRAPH_EXCERPT,
  richParagraphOverCapacity,
} from "./rich-paragraph-capacity.ts";
import { TEXT_RASTER_NATIVE_UNIT_LIMIT } from "./skia-text-raster.ts";

test("both rich renderers refuse paragraphs before the native shaping allocation", () => {
  expect(RICH_PARAGRAPH_CAPACITY).toBe(TEXT_RASTER_NATIVE_UNIT_LIMIT - 65_536);
  expect(richParagraphOverCapacity(RICH_PARAGRAPH_CAPACITY - 1)).toBe(false);
  expect(richParagraphOverCapacity(RICH_PARAGRAPH_CAPACITY)).toBe(true);
  expect(RICH_PARAGRAPH_EXCERPT).toBeLessThan(RICH_PARAGRAPH_CAPACITY);
});
