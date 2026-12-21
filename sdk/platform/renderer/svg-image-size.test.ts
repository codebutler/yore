import { expect, test } from "bun:test";
import { svgImageSize } from "./svg-image-size.ts";

const bytes = (source: string) => new TextEncoder().encode(source);

test("a document's own size wins", () => {
  expect(svgImageSize(bytes('<svg viewBox="0 0 10 10"/>'), 24, 18)).toEqual({
    width: 24,
    height: 18,
  });
});

test("a sizeless document is the 300x150 default fitted to its viewBox's ratio", () => {
  expect(svgImageSize(bytes("<svg/>"), null, null)).toEqual({ width: 300, height: 150 });
  expect(svgImageSize(bytes('<svg viewBox="0 0 10 10"/>'), null, null)).toEqual({
    width: 300,
    height: 300,
  });
  expect(svgImageSize(bytes('<svg viewBox="0 0 40 10"/>'), null, 20)).toEqual({
    width: 80,
    height: 20,
  });
});

test("a document too large to draw is refused", () => {
  expect(() => svgImageSize(bytes("<svg/>"), 5000, 10)).toThrow("too large");
});
