// Faux bold (font-assets.ts FAUX_BOLD_ROLES): which faces draw bold as the
// glyph doubled one pixel right, and what the DOM renderer hands down for it.
// The Skia half is drawn and measured in skia-styled-text.test.ts.

import { expect, test } from "bun:test";
import { fauxBold, isBoldWeight } from "../../font-assets.ts";
import { fauxBoldFaceCss } from "./dom-fonts.ts";
import { rangeCss } from "./dom-styled-text.ts";

test("faces with no bold cut are faux bold; faces with one are not", () => {
  // Mono and code follow the system face: Spleen, the default, is a pixel face.
  for (const role of [
    undefined,
    "ui",
    "display",
    "workbench",
    "technical",
    "serif",
    "mono",
    "code",
  ])
    expect([role, fauxBold(role)]).toEqual([role, true]);
  for (const role of ["chat", "prose", "handwriting", "classic-mono"])
    expect([role, fauxBold(role)]).toEqual([role, false]);
  expect([isBoldWeight("bold"), isBoldWeight(600), isBoldWeight(700)]).toEqual([true, true, true]);
  expect([isBoldWeight("medium"), isBoldWeight(500), isBoldWeight(undefined)]).toEqual([
    false,
    false,
    false,
  ]);
});

test("a font role hands its faux-bold switch down; no role inherits", () => {
  expect(fauxBoldFaceCss("ui")).toEqual([
    ["--yore-faux-bold", "1"],
    ["--yore-font-synthesis", "none"],
  ]);
  // Mono follows the system monospace face live: a pixel face has no bold cut.
  expect(fauxBoldFaceCss("mono")).toEqual([
    ["--yore-faux-bold", "var(--mono-faux-bold, 0)"],
    ["--yore-font-synthesis", "var(--mono-font-synthesis, auto)"],
  ]);
  expect(fauxBoldFaceCss(undefined)).toEqual([]);
  // A run in code inside a VT323 label: its own bold is the monospace face's.
  expect(rangeCss({ family: "code", weight: "bold" })).toContainEqual([
    "--yore-faux-bold",
    "var(--mono-faux-bold, 0)",
  ]);
});
