import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Film } from "../film.ts";
import { openLinuxFilm } from "./film.ts";

// It takes the built library (build-natives.sh media).
const filmTest = test.skipIf(!process.env["YORE_MEDIA_LIBRARY"]);
const folder = mkdtempSync(join(tmpdir(), "film-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** A GIF of one pixel: red for half a second, then blue. */
const picture = (color: number) =>
  [
    [0x21, 0xf9, 4, 0, 50, 0, 0, 0],
    [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
    [2, 2, color ? 0x4c : 0x44, 1, 0],
  ].flat();
const TWO_PICTURES = new Uint8Array(
  [
    new TextEncoder().encode("GIF89a"),
    [1, 0, 1, 0, 0x80, 0, 0],
    [255, 0, 0, 0, 0, 255],
    picture(0),
    picture(1),
    0x3b,
  ].flat(),
);
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as Error).message,
  );

/** The colour due at `clock`, once there is one. */
async function colorAt(film: Film, clock: number) {
  for (let tries = 0; tries < 2000; tries++) {
    const taken = film.take(clock);
    if (taken) return { at: taken.at, color: [...taken.pixels.subarray(0, 4)] };
    await Bun.sleep(5);
  }
  return null;
}

filmTest("a film's pictures come when they are due, and again after a jump", async () => {
  const film = openLinuxFilm(TWO_PICTURES);
  try {
    expect(await colorAt(film, 0)).toEqual({ at: 0, color: RED });
    expect(film.format()).toMatchObject({ width: 1, height: 1, sound: false });
    expect(film.take(0.2)).toBeNull();
    expect(await colorAt(film, 0.6)).toEqual({ at: 0.5, color: BLUE });
    film.seek(0);
    expect(await colorAt(film, 0)).toEqual({ at: 0, color: RED });
  } finally {
    film.close();
  }
  expect(() => film.take(0)).toThrow("closed");
});

filmTest("what is no film, or names others, is refused with a reason", async () => {
  const list = join(folder, "list.m3u8");
  writeFileSync(join(folder, "film.gif"), TWO_PICTURES);
  writeFileSync(list, "#EXTM3U\n#EXTINF:1,\nfilm.gif\n");
  for (const source of [list, join(folder, "none.mp4"), new TextEncoder().encode("a letter")]) {
    const film = openLinuxFilm(source);
    const opened = async () => {
      for (let tries = 0; tries < 2000 && !film.format(); tries++) await Bun.sleep(5);
    };
    expect(await refusal(opened())).toMatch(/^(Not a film|Open the film): /);
    film.close();
  }
  expect(() => openLinuxFilm("")).toThrow("empty");
});
