import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pngBytesFromRgba } from "../../pixels-png.ts";
import { createPictureReader, readPictureFile, type PictureReader } from "./pictures-apart.ts";

const folder = mkdtempSync(join(tmpdir(), "pictures-"));
const readers: PictureReader[] = [];
afterAll(() => {
  for (const reader of readers) reader.close();
  rmSync(folder, { recursive: true, force: true });
});

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as Error).message,
  );

/** A reader whose helper does what the first byte of a picture says, and says
 *  which process it is: 1 draws one pixel, 2 fails, 3 falls over, 4 is silent,
 *  5 makes a picture that is larger than was asked for, 6 draws one and falls
 *  over after it. */
function reader(name: string, options: { limitMs?: number; idleMs?: number } = {}) {
  const file = join(folder, `${name}.js`);
  writeFileSync(
    file,
    `
    const { readSync, writeSync } = require("node:fs");
    const take = (length) => {
      const bytes = new Uint8Array(length);
      for (let read = 0; read < length; ) {
        const count = readSync(0, bytes, read, length - read);
        if (!count) process.exit();
        read += count;
      }
      return bytes;
    };
    const tell = (what, values, bytes) => {
      writeSync(1, new Uint8Array(new Float64Array([what, ...values, 0, 0, 0, 0, bytes.length]).buffer));
      writeSync(1, bytes);
    };
    const { pid } = process;
    for (;;) {
      const [what, length] = new Float64Array(take(32).buffer);
      const [kind] = take(length);
      if (what !== 5 || kind === 3) process.exit(1);
      if (kind === 1 || kind === 6) tell(2, [1, 1], new Uint8Array([pid & 255, (pid >> 8) & 255, (pid >> 16) & 255, 255]));
      if (kind === 2) tell(4, [0, 0], new TextEncoder().encode("none"));
      if (kind === 5) tell(2, [9, 1], new Uint8Array(36));
      if (kind === 6) process.exit(1);
    }`,
  );
  const made = createPictureReader({ helper: [process.execPath, file], ...options });
  readers.push(made);
  const drawn = async (kind: number) => {
    const { data } = await made.read(new Uint8Array([kind, 0]), 8);
    return data.join();
  };
  return { made, drawn };
}

test("one helper reads one picture after another", async () => {
  const { drawn } = reader("many");
  const [first, second] = await Promise.all([drawn(1), drawn(1)]);
  expect(first).toBe(second);
  // One that cannot be read is no reason to start anew.
  expect(await refusal(drawn(2))).toBe("none");
  expect(await drawn(1)).toBe(first);
});

test("a picture that brings the helper down is the only one that is lost", async () => {
  const { drawn } = reader("falls");
  const [before, fallen, after] = await Promise.all([drawn(1), refusal(drawn(3)), drawn(1)]);
  expect(fallen).toBe("The decoder stopped");
  expect(after).not.toBe(before);
  expect(await refusal(drawn(5))).toBe("The decoder made a picture of no possible size");
  expect(await refusal(drawn(1))).toBe("");
});

test("a picture that comes after the one that broke the helper is asked for again", async () => {
  const { drawn } = reader("breaks");
  const [first, second] = await Promise.all([drawn(6), drawn(1)]);
  expect(second).not.toBe(first);
});

test("no more pictures wait than there is memory for", async () => {
  const { made, drawn } = reader("waiting", { limitMs: 300 });
  const large = new Uint8Array(16 << 20).fill(4);
  const all = Array.from({ length: 5 }, () => refusal(made.read(large, 8)));
  expect(await all[4]).toBe("Too many pictures are waiting");
  made.close();
  await Promise.all(all);
  expect(await refusal(drawn(1))).toBe("No pictures are read any more");
});

test("a picture that takes too long is not waited for", async () => {
  const { drawn } = reader("silent", { limitMs: 500 });
  expect(await refusal(drawn(4))).toBe("The picture took too long");
});

test("the helper ends when nothing is asked for", async () => {
  const { made, drawn } = reader("idle", { idleMs: 20 });
  const first = await drawn(1);
  // Each picture asked for gives it its while again.
  do await Bun.sleep(100);
  while ((await drawn(1)) === first);
  made.close();
  expect(await refusal(drawn(1))).toBe("No pictures are read any more");
});

test("only a file of a picture's size is read", async () => {
  const file = join(folder, "icon");
  writeFileSync(file, "abc");
  expect([...(await readPictureFile(file))]).toEqual([97, 98, 99]);
  expect(await refusal(readPictureFile("/dev/zero"))).toBe("That is no file");
  expect(await refusal(readPictureFile(folder))).not.toBe("");
  writeFileSync(file, new Uint8Array((16 << 20) + 1));
  expect(await refusal(readPictureFile(file))).toBe("The file is too large for a picture");
});

// With the program itself (build-natives.sh media).
const realTest = test.skipIf(!process.env["YORE_MEDIA_HELPER"]);

realTest("a picture is made no larger than it is shown, and a huge one is refused", async () => {
  const made = createPictureReader();
  readers.push(made);
  // Red on the left, green that is not seen on the right.
  const pixels = new Uint8Array(200 * 100 * 4);
  for (let at = 0; at < pixels.length; at += 4)
    pixels.set((at / 4) % 200 < 100 ? [255, 0, 0, 255] : [0, 255, 0, 0], at);
  const png = pngBytesFromRgba(200, 100, pixels);
  const small = await made.read(png, 20);
  expect([small.width, small.height]).toEqual([20, 10]);
  expect([...small.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
  expect(small.data[19 * 4 + 3]).toBe(0);
  const same = await made.read(png, 400);
  expect([same.width, same.height]).toEqual([200, 100]);
  // One of 5000 by 1 is whole, and wider than any that is read.
  const wide = pngBytesFromRgba(5000, 1, new Uint8Array(20_000));
  expect(await refusal(made.read(wide, 20))).not.toBe("");
  expect(await refusal(made.read(new Uint8Array(64).fill(7), 20))).not.toBe("");
  expect((await made.read(png, 20)).width).toBe(20);
});
