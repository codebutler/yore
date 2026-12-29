import { expect, test } from "bun:test";
import type { GlyphSpec } from "../../../sdk/system/icons.ts";
import { namedPicture, noticePictures, sentPicture, squared } from "./notice-pictures.ts";
import type { StatusPicture } from "./status-items.ts";

/** An `image-data` hint of one colour. */
const sent = (width: number, height: number, channels: 3 | 4, colour: readonly number[]) => {
  const row = width * channels + 2;
  const data = new Uint8Array(row * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(colour.slice(0, channels), y * row + x * channels);
  return [width, height, row, channels === 4, 8, channels, data];
};

test("a picture sent as pixels is read, and made no larger than it is shown", () => {
  const small = sentPicture(sent(2, 1, 3, [10, 20, 30]), 96);
  expect([small?.width, small?.height]).toEqual([2, 1]);
  expect([...(small?.data ?? [])]).toEqual([10, 20, 30, 255, 10, 20, 30, 255]);
  const large = sentPicture(sent(300, 150, 4, [200, 100, 50, 128]), 96);
  expect([large?.width, large?.height]).toEqual([96, 48]);
  expect([...(large?.data.slice(0, 4) ?? [])]).toEqual([200, 100, 50, 128]);
});

test("what says it is a picture and is none is not read past its end", () => {
  const [w, h, row, alpha, bits, channels, data] = sent(8, 8, 4, [1, 2, 3, 4]);
  if (!(data instanceof Uint8Array)) throw new Error("no pixels");
  expect(sentPicture([w, h, row, alpha, bits, channels, data.subarray(0, 40)], 96)).toBeNull();
  expect(sentPicture([100_000, 100_000, 400_000, alpha, bits, channels, data], 96)).toBeNull();
  expect(sentPicture([w, h, 4, alpha, bits, channels, data], 96)).toBeNull();
  expect(sentPicture([w, h, row, alpha, 16, channels, data], 96)).toBeNull();
  expect(sentPicture("no picture", 96)).toBeNull();
});

test("a picture that is not square keeps its shape", () => {
  const wide = squared({ width: 2, height: 1, data: new Uint8ClampedArray(8).fill(9) });
  expect([wide.width, wide.height]).toEqual([2, 2]);
  expect([...wide.data]).toEqual([9, 9, 9, 9, 9, 9, 9, 9, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("a file is named by its path or its address, on this computer only", () => {
  expect(namedPicture("file:///home/a%20b.png")).toBe("/home/a b.png");
  expect(namedPicture("file://elsewhere/a.png")).toBe("");
  expect(namedPicture("mail-unread")).toBe("mail-unread");
});

test("the sender's icon and the picture are told apart", async () => {
  const asked: string[] = [];
  const pictures = {
    ofProgram: (entry: string): GlyphSpec | null => (entry === "known" ? "px-mail" : null),
    named: (_program: string, name: string): Promise<StatusPicture | null> => {
      asked.push(name);
      return Promise.resolve({ mask: name });
    },
  };
  const of = (entry: string, icon: string, about = {}) =>
    noticePictures(about, { program: "p", entry, icon }, pictures);
  // Known: a theme's name is its icon once more, a file is who wrote.
  const known = of("known", "mail-unread");
  expect([known.icon, await known.laterIcon, await known.picture]).toEqual(["px-mail", null, null]);
  expect(await of("known", "/tmp/face.png").picture).toEqual({ mask: "/tmp/face.png" });
  const other = of("", "mail-unread");
  expect([other.icon, await other.laterIcon, await other.picture]).toEqual([
    null,
    { mask: "mail-unread" },
    null,
  ]);
  asked.length = 0;
  // Pixels go before a file, and then nothing is read.
  const both = { "image-data": sent(1, 1, 3, [1, 2, 3]), "image-path": "/tmp/cover.png" };
  expect(await of("known", "", both).picture).toHaveProperty("pixels");
  expect(asked).toEqual([]);
});
