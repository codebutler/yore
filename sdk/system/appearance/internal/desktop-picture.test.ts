import { expect, test } from "bun:test";
import { parseDesktopPicture, parseFit, pictureFor } from "./desktop-picture.ts";
import { BUNDLED_PICTURES, bundledPictureEntries } from "./bundled-pictures.ts";
import { statSync } from "node:fs";

test("a stored picture parses to its path and fit", () => {
  expect(parseDesktopPicture('{"path":"/Home/Pictures/a.png","fit":"stretch"}')).toEqual({
    path: "/Home/Pictures/a.png",
    fit: "stretch",
  });
});

test("an unknown or missing fit is fill", () => {
  expect(parseDesktopPicture('{"path":"/System/Pictures/Neptune.webp"}')?.fit).toBe("fill");
  expect(parseFit("tile")).toBe("fill");
});

test("anything that is not a stored picture is no picture", () => {
  for (const raw of [
    null,
    "",
    "not json",
    "42",
    "null",
    '{"fit":"fit"}',
    '{"path":"relative.png"}',
  ])
    expect(parseDesktopPicture(raw)).toBeNull();
});

test("every bundled picture's file exists at its recorded size", () => {
  for (const picture of BUNDLED_PICTURES) expect(statSync(picture.file).size).toBe(picture.size);
});

test("/System/Pictures lists each bundled picture as an image file", () => {
  const entries = bundledPictureEntries();
  expect(entries.map((e) => e.path)).toContain("/System/Pictures/Neptune.webp");
  for (const entry of entries) expect(entry).toMatchObject({ type: "file", mime: "image/webp" });
});

test("a stored dark-mode picture parses alongside the light one", () => {
  expect(
    parseDesktopPicture(
      '{"path":"/System/Pictures/Neptune.webp","dark":"/Home/night.png","fit":"fit"}',
    ),
  ).toEqual({ path: "/System/Pictures/Neptune.webp", dark: "/Home/night.png", fit: "fit" });
  expect(parseDesktopPicture('{"path":"/a.png","dark":42}')).toEqual({
    path: "/a.png",
    fit: "fill",
  });
});

test("dark mode shows the dark picture when there is one, else the same picture", () => {
  const both = { path: "/day.png", dark: "/night.png", fit: "fill" } as const;
  expect(pictureFor(both, "light")).toBe("/day.png");
  expect(pictureFor(both, "dark")).toBe("/night.png");
  expect(pictureFor({ path: "/day.png", fit: "fill" }, "dark")).toBe("/day.png");
});
