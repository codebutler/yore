import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CURSOR_IMAGES } from "../../cursor-images.ts";

test("cursors.css's light cursors are exactly CURSOR_IMAGES", () => {
  const css = readFileSync(new URL("./styles/cursors.css", import.meta.url), "utf8");
  const darkAt = css.search(/@media\s*\(prefers-color-scheme:\s*dark\)/);
  const light = darkAt < 0 ? css : css.slice(0, darkAt);
  const fromCss: Record<string, { file: string; hotspot: [number, number] }> = {};
  for (const match of light.matchAll(
    /--cursor-([\w-]+):\s*url\('[^']*\/svg-cursor\/([\w-]+\.svg)'\)\s+(\d+)\s+(\d+)/g,
  ))
    fromCss[match[1]] ??= { file: match[2], hotspot: [Number(match[3]), Number(match[4])] };
  expect(fromCss).toEqual(CURSOR_IMAGES as typeof fromCss);
});
