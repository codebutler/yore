import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { imageSize } from "./image-size.ts";
import { decodedSize } from "./picture-structure.ts";
import { unpacksSmall } from "./unpacks-small.ts";

const latin = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const be = (value: number, count = 2) =>
  Uint8Array.from({ length: count }, (_, i) => (value >>> (8 * (count - 1 - i))) & 255);
const le = (value: number, count = 2) => be(value, count).reverse();
const join = (...parts: (Uint8Array | number[] | string)[]) =>
  Uint8Array.from(parts.flatMap((part) => [...(typeof part === "string" ? latin(part) : part)]));

const segment = (marker: number, body: Uint8Array) =>
  join([0xff, marker], be(body.length + 2), body);
const sof = (width: number, height: number) =>
  segment(0xc0, join([8], be(height), be(width), [1, 1, 0x11, 0]));
const scan = join(segment(0xda, join([1, 1, 0, 0, 0x3f, 0])), "scan", [0xff, 0xd9]);
const jpeg = (...parts: Uint8Array[]) => join([0xff, 0xd8], ...parts, scan);

const frame = (left: number, top: number, width: number, height: number) =>
  join([0x2c], le(left), le(top), le(width), le(height), [0], [2, 2, 0x4c, 1, 0]);
const gif = (width: number, height: number, ...frames: Uint8Array[]) =>
  join("GIF89a", le(width), le(height), [0x80, 0, 0], new Uint8Array(6), ...frames, ";");

const chunk = (type: string, data: Uint8Array) =>
  join(be(data.length, 4), type, data, new Uint8Array(4));
const ihdr = (width: number, height: number) =>
  chunk("IHDR", join(be(width, 4), be(height, 4), [8, 6, 0, 0, 0]));
const png = (...chunks: Uint8Array[]) => join([0x89], "PNG\r\n\x1a\n", ...chunks);
const idat = chunk("IDAT", latin("data"));
const iend = chunk("IEND", latin(""));

const part = (type: string, data: Uint8Array) =>
  join(type, le(data.length, 4), data, new Uint8Array(data.length % 2));
const vp8 = (width: number, height: number) =>
  part("VP8 ", join([0, 0, 0, 0x9d, 1, 0x2a], le(width), le(height)));
const vp8l = (width: number, height: number) =>
  part("VP8L", join([0x2f], le((width - 1) | ((height - 1) << 14), 4)));
const vp8x = (width: number, height: number) =>
  part("VP8X", join(new Uint8Array(4), le(width - 1, 3), le(height - 1, 3)));
const anmf = (width: number, height: number, inside: Uint8Array) =>
  part("ANMF", join(new Uint8Array(6), le(width - 1, 3), le(height - 1, 3), le(0, 4), inside));
const webp = (...parts: Uint8Array[]) => {
  const body = join("WEBP", ...parts);
  return join("RIFF", le(body.length, 4), body);
};
const size = (width: number, height: number) => ({ width, height });

test("honest pictures have their size", () => {
  const read = (path: string) =>
    new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url)));
  for (const path of [
    "blog/assets/2026-07-08-resurrecting-macintalk/voice-picker.png",
    "blog/assets/2026-10-26-real-milkdrop-in-amp/native.jpg",
    "img/level.webp",
    "img/comity.webp",
  ]) {
    const whole = read(path);
    expect(decodedSize(whole)).toEqual(imageSize(whole));
    expect(decodedSize(whole)?.width).toBeGreaterThan(0);
    expect(decodedSize(whole.subarray(0, 40))).toBeNull();
  }
  expect(decodedSize(jpeg(sof(30, 20)))).toEqual(size(30, 20));
  // Bytes that only fill the space before a marker are allowed.
  expect(decodedSize(jpeg(join([0xff, 0xff]), sof(30, 20)))).toEqual(size(30, 20));
  expect(decodedSize(gif(9, 8, frame(0, 0, 9, 8), frame(3, 3, 2, 2)))).toEqual(size(9, 8));
  expect(decodedSize(png(ihdr(7, 6), idat, iend))).toEqual(size(7, 6));
  expect(decodedSize(webp(vp8(5, 4)))).toEqual(size(5, 4));
  expect(decodedSize(webp(vp8l(5, 4)))).toEqual(size(5, 4));
  expect(decodedSize(webp(vp8x(5, 4), vp8(5, 4)))).toEqual(size(5, 4));
  expect(decodedSize(webp(vp8x(5, 4), anmf(5, 4, vp8(5, 4)), anmf(2, 2, vp8l(2, 2))))).toEqual(
    size(5, 4),
  );
});

test("a JPEG that shows a quick reader a small size and a decoder a large one is refused", () => {
  // A fill byte makes the marker read as FF, and the size's own bytes as a
  // length, which leads into a comment that holds a small size.
  const real = join([0xff], sof(9000, 9000));
  const comment = new Uint8Array(0xc000 + 40);
  comment.set(sof(60, 60), 0xc000 + 2 - real.length - 4);
  const made = jpeg(real, segment(0xfe, comment));
  expect(decodedSize(made)).toEqual(size(9000, 9000));
  expect(imageSize(made)).toEqual(size(9000, 9000));
  for (const odd of [
    jpeg(sof(60, 60), sof(9000, 9000)),
    jpeg(join([0xff, 0x01]), sof(60, 60)), // a marker with no length
    jpeg(join([0xff, 0xd0]), sof(60, 60)),
    jpeg(latin("junk"), sof(60, 60)),
    jpeg(sof(60, 60), segment(0xdc, be(9000))), // the height, told later
    jpeg(sof(60, 0)),
    jpeg(),
  ])
    expect(decodedSize(odd)).toBeNull();
});

test("a GIF whose frame is larger than its screen is refused", () => {
  expect(decodedSize(gif(1, 1, frame(0, 0, 9000, 9000)))).toBeNull();
  expect(decodedSize(gif(9, 9, frame(0, 0, 9, 9), frame(5, 0, 9, 9)))).toBeNull();
  expect(decodedSize(gif(9, 9))).toBeNull();
  expect(decodedSize(gif(9, 9, latin("junk")))).toBeNull();
});

test("a PNG or a WebP that says two sizes is refused", () => {
  expect(decodedSize(png(ihdr(7, 6), ihdr(9000, 9000), idat, iend))).toBeNull();
  const control = chunk("fcTL", join(be(0, 4), be(9000, 4), be(6, 4), new Uint8Array(14)));
  expect(decodedSize(png(ihdr(7, 6), control, idat, iend))).toBeNull();
  expect(decodedSize(png(ihdr(7, 6), iend))).toBeNull();
  for (const odd of [
    webp(vp8x(5, 4), vp8(9000, 9000)),
    webp(vp8x(5, 4)),
    webp(vp8x(5, 4), vp8x(9000, 9000), vp8(5, 4)),
    webp(vp8x(5, 4), anmf(5, 4, vp8(9000, 9000))),
    webp(vp8x(5, 4), anmf(9000, 4, vp8(9000, 4))),
    webp(vp8(5, 4), vp8(9000, 9000)),
  ])
    expect(decodedSize(odd)).toBeNull();
});

test("other kinds have no size, and nothing made up of noise throws", () => {
  for (const text of ["", "BM6", "II*\0", "\0\0\x01\0", "\0\0\0\x20ftypavif", "<svg/>"])
    expect(decodedSize(latin(text.padEnd(64, "\0")))).toBeNull();
  const whole = [
    jpeg(sof(30, 20)),
    gif(9, 8, frame(0, 0, 9, 8)),
    png(ihdr(7, 6), idat, iend),
    webp(vp8x(5, 4), anmf(5, 4, vp8(5, 4))),
  ];
  for (const one of whole)
    for (let at = 0; at < one.length; at++) {
      decodedSize(one.subarray(0, at));
      const odd = one.slice();
      odd[at] = (odd[at] ?? 0) ^ 0xff;
      decodedSize(odd);
    }
});

test("the user's own large scan is unpacked, a stranger's is not", async () => {
  const may = (bytes: Uint8Array, untrusted: boolean) =>
    unpacksSmall(new Blob([bytes.slice()]), untrusted);
  const large = jpeg(sof(9504, 6336));
  expect(await may(large, false)).toBe(true);
  expect(await may(large, true)).toBe(false);
  expect(await may(jpeg(sof(6000, 4000)), true)).toBe(true);
  expect(await may(jpeg(sof(60_000, 60_000)), false)).toBe(false);
  // A kind that is not measured is the user's to look at only.
  expect(await may(latin("BM6 and so on"), false)).toBe(true);
  expect(await may(latin("BM6 and so on"), true)).toBe(false);
  expect(await may(latin("\x89PNG"), false)).toBe(true);
});
