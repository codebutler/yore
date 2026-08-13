// @ts-nocheck
// Tests for the dynamic-color state machine (term-colors.js): XParseColor
// spec parsing, 256-palette math, and the OSC 10/11/12/4/104/110-112
// set/query/reset flows with OS-base vs program-override layering.
// Leaf module — no DOM/IDB at import.
import { test, expect } from "bun:test";
import { parseColorSpec, toRgbSpec, paletteColor, createDynamicColors } from "./term-colors.ts";

const BASE = {
  background: "#14161a",
  foreground: "#d6dae0",
  cursor: "#7fd1b9",
  black: "#101010",
  red: "#e06c75",
};

function make(base = BASE) {
  const applied = [];
  const responses = [];
  const dc = createDynamicColors({
    getBase: () => base,
    apply: (t) => applied.push(t),
    respond: (s) => responses.push(s),
  });
  return { dc, applied, responses };
}

test("parseColorSpec accepts #rrggbb, #rgb, #rrrrggggbbbb", () => {
  expect(parseColorSpec("#ff8000")).toBe("#ff8000");
  expect(parseColorSpec("#f80")).toBe("#ff8800");
  expect(parseColorSpec("#ffff80000000")).toBe("#ff8000");
});

test("parseColorSpec accepts rgb:R/G/B with 1-4 digit components", () => {
  expect(parseColorSpec("rgb:ff/80/00")).toBe("#ff8000");
  expect(parseColorSpec("rgb:f/8/0")).toBe("#ff8800");
  expect(parseColorSpec("rgb:ffff/8000/0000")).toBe("#ff8000");
});

test("parseColorSpec rejects junk", () => {
  expect(parseColorSpec("red")).toBeNull(); // named colors unsupported
  expect(parseColorSpec("#xyz")).toBeNull();
  expect(parseColorSpec("rgb:ff/80")).toBeNull();
  expect(parseColorSpec("")).toBeNull();
});

test("toRgbSpec doubles each byte to 16 bits", () => {
  expect(toRgbSpec("#ff8000")).toBe("rgb:ffff/8080/0000");
});

test("paletteColor: ANSI slots, color cube, gray ramp", () => {
  expect(paletteColor(BASE, 1)).toBe("#e06c75");
  expect(paletteColor(BASE, 16)).toBe("#000000"); // cube origin
  expect(paletteColor(BASE, 196)).toBe("#ff0000"); // cube pure red
  expect(paletteColor(BASE, 231)).toBe("#ffffff"); // cube max
  expect(paletteColor(BASE, 232)).toBe("#080808"); // gray ramp start
  expect(paletteColor(BASE, 255)).toBe("#eeeeee"); // gray ramp end
  expect(paletteColor(BASE, 256)).toBeNull();
});

test("OSC 11 set applies a merged theme with the override", () => {
  const { dc, applied } = make();
  expect(dc.handle("11", "#ff0000")).toBe(true);
  expect(applied.at(-1).background).toBe("#ff0000");
  expect(applied.at(-1).foreground).toBe("#d6dae0"); // base untouched
  expect(dc.hasOverrides()).toBe(true);
});

test("OSC 10 multi-part payload advances through 10→11→12", () => {
  const { dc, applied } = make();
  dc.handle("10", "#111111;#222222;#333333");
  const t = applied.at(-1);
  expect(t.foreground).toBe("#111111");
  expect(t.background).toBe("#222222");
  expect(t.cursor).toBe("#333333");
});

test("OSC 10/11/12 query answers with the current color and the request's terminator", () => {
  const { dc, responses } = make();
  dc.handle("11", "?", "\x07");
  expect(responses).toEqual(["\x1b]11;rgb:1414/1616/1a1a\x07"]);
  dc.handle("11", "#ff0000");
  dc.handle("11", "?", "\x1b\\");
  expect(responses.at(-1)).toBe("\x1b]11;rgb:ffff/0000/0000\x1b\\");
});

test("OSC 4 sets and queries palette entries", () => {
  const { dc, applied, responses } = make();
  dc.handle("4", "1;#00ff00;1;?", "\x07");
  expect(applied.at(-1).red).toBe("#00ff00");
  expect(responses).toEqual(["\x1b]4;1;rgb:0000/ffff/0000\x07"]);
  // cube index answers from the computed palette, but doesn't enter the theme
  dc.handle("4", "196;?", "\x07");
  expect(responses.at(-1)).toBe("\x1b]4;196;rgb:ffff/0000/0000\x07");
});

test("OSC 104 resets palette overrides (empty payload = all)", () => {
  const { dc, applied } = make();
  dc.handle("4", "1;#00ff00");
  dc.handle("104", "1");
  expect(applied.at(-1).red).toBe("#e06c75");
  dc.handle("4", "0;#222222;1;#00ff00");
  dc.handle("104", "");
  expect(applied.at(-1).black).toBe("#101010");
  expect(applied.at(-1).red).toBe("#e06c75");
});

test("OSC 110/111/112 reset fg/bg/cursor", () => {
  const { dc, applied } = make();
  dc.handle("10", "#111111;#222222;#333333");
  dc.handle("111", "");
  expect(applied.at(-1).background).toBe("#14161a");
  expect(applied.at(-1).foreground).toBe("#111111"); // others keep override
  dc.handle("110", "");
  dc.handle("112", "");
  expect(applied.at(-1).foreground).toBe("#d6dae0");
  expect(applied.at(-1).cursor).toBe("#7fd1b9");
  expect(dc.hasOverrides()).toBe(false);
});

test("reapply re-merges overrides over a swapped base (light/dark flip)", () => {
  let base = BASE;
  const applied = [];
  const dc = createDynamicColors({
    getBase: () => base,
    apply: (t) => applied.push(t),
    respond: () => {},
  });
  dc.handle("11", "#ff0000");
  base = { ...BASE, foreground: "#000000" };
  dc.reapply();
  expect(applied.at(-1).background).toBe("#ff0000"); // override survives
  expect(applied.at(-1).foreground).toBe("#000000"); // new base shows through
});

test("non-color OSCs are not consumed", () => {
  const { dc, applied } = make();
  expect(dc.handle("0", "title")).toBe(false);
  expect(dc.handle("133", "A")).toBe(false);
  expect(applied).toHaveLength(0);
});
