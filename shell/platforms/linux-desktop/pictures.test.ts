import { expect, test } from "bun:test";
import { pictureDecoder, pictureOf } from "./pictures.ts";

const bytes = (words: string) => new TextEncoder().encode(words);
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as Error).message,
  );
const NONE = { width: 1, height: 1, data: new Uint8ClampedArray(4) };

test("an SVG picture is drawn here, all others by the reader", async () => {
  const asked: string[] = [];
  const large = { width: 300, height: 150, data: new Uint8ClampedArray(300 * 150 * 4).fill(255) };
  const decode = pictureDecoder(
    {
      read: (_bytes, size) => {
        asked.push(`read ${String(size)}`);
        return Promise.resolve(NONE);
      },
    },
    () => {
      asked.push("svg");
      return Promise.resolve(large);
    },
  );
  expect(await decode(bytes("\x89PNG"), 48)).toBe(NONE);
  const drawn = await decode(bytes('<?xml version="1.0"?><svg/>'), 48);
  expect([drawn.width, drawn.height]).toEqual([48, 24]);
  expect(asked).toEqual(["read 48", "svg"]);
  expect(await refusal(decode(bytes(`<svg>${" ".repeat(1 << 20)}</svg>`), 48))).toBe(
    "The SVG picture is too large",
  );
  expect(asked).toHaveLength(2);
});

test("pixels are none when they are fewer than they say, or too many", () => {
  const rows = (width: number, height: number, length: number) =>
    pictureOf(
      {
        width,
        height,
        data: new Uint8Array(length),
        row: width * 4,
        each: 4,
        red: 0,
        green: 1,
        blue: 2,
      },
      16,
    );
  expect(rows(4096, 1, 4096 * 4)?.width).toBe(16);
  expect(rows(4097, 1, 4097 * 4)).toBeNull();
  expect(rows(4, 4, 63)).toBeNull();
  expect(rows(0, 4, 64)).toBeNull();
  expect(rows(1.5, 1, 64)).toBeNull();
});
