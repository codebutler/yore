// oxlint-disable-next-line typescript/triple-slash-reference -- these scripts sit outside every tsconfig, and wildcard module types must live in a non-module .d.ts.
/// <reference path="./assets.d.ts" />
// Shapes and draws text through yore-skia's paragraph ABI, so a statically
// linked Skia (bound to the system's libicucore) can be compared with the
// dylib build (its own ICU). Prints the layout numbers and a hash of the
// pixels; two builds that shape alike print the same lines.
//
//   bun text.ts                     YORE_SKIA_DYLIB names the dylib
//   ./text-exe                      Skia linked into the executable
// @ts-expect-error -- bun:ffi is provided only by the Bun runtime.
import { dlopen, ptr } from "bun:ffi";
import font from "../../../fonts/LiberationSans-Regular.ttf" with { type: "file" };

const library = process.env.YORE_SKIA_DYLIB || process.execPath;
const { symbols: s } = dlopen(library, {
  ys_error: { args: [], returns: "cstring" },
  ys_surface_raster: { args: ["i32", "i32"], returns: "u32" },
  ys_surface_canvas: { args: ["u32"], returns: "u32" },
  ys_canvas_clear: { args: ["u32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_canvas_read: {
    args: ["u32", "i32", "i32", "i32", "i32", "buffer", "buffer_length", "i32"],
    returns: "i32",
  },
  ys_fonts_create_system: { args: [], returns: "u32" },
  ys_fonts_register: { args: ["u32", "buffer", "buffer_length", "ptr"], returns: "i32" },
  ys_text_style: {
    args: ["buffer", "buffer_length", "buffer", "buffer_length", "ptr", "usize"],
    returns: "u32",
  },
  ys_builder_create: {
    args: ["u32", "u32", "buffer", "buffer_length", "buffer", "buffer_length", "ptr", "usize"],
    returns: "u32",
  },
  ys_builder_text: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_builder_build: { args: ["u32"], returns: "u32" },
  ys_paragraph_layout: { args: ["u32", "f32", "buffer", "buffer_length"], returns: "i32" },
  ys_paragraph_paint: { args: ["u32", "u32", "f32", "f32"], returns: "i32" },
});

function check(value: number, what: string): number {
  if (!value || value < 0) throw new Error(`${what}: ${String(s.ys_error())}`);
  return value;
}

const family = new TextEncoder().encode("Probe\0");
// CoreText fallback supplies the scripts the bundled face lacks (Hebrew,
// Arabic, Thai, CJK, emoji), so every sample resolves every code point.
const fonts = check(s.ys_fonts_create_system(), "fonts");
const bytes = new Uint8Array(await Bun.file(font).arrayBuffer());
check(s.ys_fonts_register(fonts, bytes, bytes, ptr(family)), "register");

// size, weight, width, slant, height (NaN = font's), halfLeading, letterSpacing,
// decoration, decorationStyle, thickness, hasBackground, colour rgba,
// decoration rgba, background rgba, baselineShift.
const styleRecord = new Float64Array([
  20,
  400,
  5,
  0,
  NaN,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0,
]);
const style = check(s.ys_text_style(styleRecord, styleRecord, family, family, null, 0), "style");
// disableHinting, rounding, maxLines, align, strut on, force strut, strut size,
// weight, width, slant, strut height, css height.
const paragraphRecord = new Float64Array([0, 0, -1, 0, 0, 0, 20, 400, 5, 0, NaN, NaN]);

const samples: [string, string][] = [
  ["latin", "Waffle office fjord, AVAST ff fi fl 0123456789"],
  ["bidi", "Shalom שלום עולם and مرحبا 42 in one line"],
  ["wrap", "The quick brown fox jumps over the lazy dog, then naps in the sun by the river."],
  // Thai and Japanese have no spaces: ICU's dictionary break data wraps them.
  ["thai", "ภาษาไทยไม่มีการเว้นวรรคระหว่างคำในประโยคเดียวกันเลย"],
  ["cjk", "日本語の文章は単語の間に空白がありませんが行末で改行できます"],
  ["clusters", "é ñ å — 👩‍👩‍👧 ok"],
];

const wrapped = new Set(["wrap", "thai", "cjk"]);
const width = 360;
const HEIGHT = 460;
const surface = check(s.ys_surface_raster(width, HEIGHT), "surface");
const canvas = check(s.ys_surface_canvas(surface), "canvas");
s.ys_canvas_clear(canvas, 1, 1, 1, 1);
let y = 4;
let unresolvedTotal = 0;
for (const [name, text] of samples) {
  const builder = check(
    s.ys_builder_create(fonts, style, paragraphRecord, paragraphRecord, family, family, null, 0),
    "builder",
  );
  const utf8 = new TextEncoder().encode(text);
  check(s.ys_builder_text(builder, utf8, utf8), "text");
  const paragraph = check(s.ys_builder_build(builder), "build");
  const out = new Float64Array(5);
  check(s.ys_paragraph_layout(paragraph, wrapped.has(name) ? 200 : width, out, out), "layout");
  check(s.ys_paragraph_paint(paragraph, canvas, 4, y), "paint");
  const [height = 0, baseline = 0, longest = 0, unresolved = 0, rects = 0] = out;
  console.log(
    `text.${name}: height ${height.toFixed(3)} baseline ${baseline.toFixed(3)} longest ${longest.toFixed(3)} unresolved ${unresolved.toFixed(0)} rects ${rects.toFixed(0)}`,
  );
  unresolvedTotal += unresolved;
  y += Math.ceil(height) + 4;
}
const pixels = new Uint8Array(width * HEIGHT * 4);
if (s.ys_canvas_read(canvas, 0, 0, width, HEIGHT, pixels, pixels, 3) !== 1) {
  throw new Error(`read: ${String(s.ys_error())}`);
}
let hash = 0x811c9dc5;
for (const byte of pixels) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
console.log(`text.rgba fnv1a: ${hash.toString(16).padStart(8, "0")}`);
if (process.argv[2]) await Bun.write(process.argv[2], pixels);
if (unresolvedTotal) {
  console.error(`text: ${unresolvedTotal.toFixed(0)} code points have no glyph`);
  process.exit(1);
}
