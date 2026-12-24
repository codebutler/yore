import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerReader, openApartFilm, openApartSound } from "./apart.ts";

// Each helper is a program that has to start first, on a busy computer too.
setDefaultTimeout(60_000);
const folder = mkdtempSync(join(tmpdir(), "apart-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as Error).message,
  );

/** A helper that runs `code`: `tell(what, values, bytes)` answers, and
 *  `asked(question)` hears what is asked. */
function helper(name: string, code: string) {
  const file = join(folder, `${name}.js`);
  writeFileSync(
    file,
    `
    const { readSync, writeSync } = require("node:fs");
    const tell = (what, values = [], bytes = new Uint8Array(0), said = bytes.length) => {
      const head = new Float64Array(8);
      head.set([what, ...values]);
      head[7] = said;
      writeSync(1, new Uint8Array(head.buffer));
      if (bytes.length) writeSync(1, bytes);
    };
    const answer = (asked) => {
      const question = new Uint8Array(32);
      for (;;) {
        let read = 0;
        while (read < 32) {
          const count = readSync(0, question, read, 32 - read);
          if (!count) process.exit();
          read += count;
        }
        asked(Array.from(new Float64Array(question.buffer)));
      }
    };
    ${code}`,
  );
  return { helper: [process.execPath, file] as const, folder };
}

// With the program itself (build-natives.sh media).
const realTest = test.skipIf(!process.env["YORE_MEDIA_HELPER"]);

/** A GIF of one pixel: red for half a second, then blue. */
const pixel = (color: number) =>
  [
    [0x21, 0xf9, 4, 0, 50, 0, 0, 0],
    [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
    [2, 2, color ? 0x4c : 0x44, 1, 0],
  ].flat();
const TWO_PICTURES = new Uint8Array(
  [
    [...new TextEncoder().encode("GIF89a")],
    [1, 0, 1, 0, 0x80, 0, 0],
    [255, 0, 0, 0, 0, 255],
    pixel(0),
    pixel(1),
    0x3b,
  ].flat(),
);

realTest("a film's pictures come when they are due, and again after a jump", async () => {
  const film = openApartFilm(TWO_PICTURES, { folder });
  const colorAt = async (clock: number) => {
    for (let tries = 0; tries < 200; tries++) {
      const taken = film.take(clock);
      if (taken) return { at: taken.at, color: [...taken.pixels.subarray(0, 4)] };
      await Bun.sleep(5);
    }
    return null;
  };
  const red = { at: 0, color: [255, 0, 0, 255] };
  try {
    expect(await colorAt(0)).toEqual(red);
    expect(film.format()).toMatchObject({ width: 1, height: 1, sound: false });
    expect(film.take(0.2)).toBeNull();
    expect(await colorAt(0.6)).toEqual({ at: 0.5, color: [0, 0, 255, 255] });
    film.seek(0);
    expect(await colorAt(0)).toEqual(red);
  } finally {
    film.close();
  }
});

realTest("what is no film, or names others, is refused with a reason", async () => {
  const list = join(folder, "list.m3u8");
  writeFileSync(join(folder, "film.gif"), TWO_PICTURES);
  writeFileSync(list, "#EXTM3U\n#EXTINF:1,\nfilm.gif\n");
  for (const source of [list, new TextEncoder().encode("a letter")]) {
    const film = openApartFilm(source, { folder });
    expect(await refusal(film.made(20_000))).toStartWith("Not a film: ");
    film.close();
  }
});

realTest("a jump in a sound lands on the frame asked for", async () => {
  const sound = openApartSound(
    fileURLToPath(
      new URL("../../../../blog/assets/2026-10-05-one-speech-pipeline/sam.wav", import.meta.url),
    ),
  );
  try {
    const { sampleRate, channels } = await sound.ready;
    expect({ sampleRate, channels }).toEqual({ sampleRate: 22050, channels: 1 });
    const [whole] = await sound.read(8192);
    await sound.seek(3000 / sampleRate);
    const [after] = await sound.read(1024);
    expect(after).toEqual(whole?.slice(3000, 4024));
  } finally {
    await sound.dispose();
  }
});

/** Whether a process runs, or is stopped. */
function isThere(pid: number): boolean {
  try {
    // What nobody asked after yet is a "zombie": it ended.
    return !/\) [ZX] /.test(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
  } catch {
    return false;
  }
}

realTest("a decoder that does not listen ends with who started it", async () => {
  const film = join(folder, "two.gif");
  writeFileSync(film, TWO_PICTURES);
  const asks = join(folder, "asks.js");
  writeFileSync(
    asks,
    `
    const { spawn } = require("node:child_process");
    const { openSync } = require("node:fs");
    const file = openSync(${JSON.stringify(film)}, "r");
    const { pid, stdin, stdout } = spawn(process.env.YORE_MEDIA_HELPER, ["film"], {
      env: {},
      stdio: ["pipe", "pipe", "ignore", file],
    });
    stdin.write(new Uint8Array(new Float64Array([1, 1, 0, 0]).buffer));
    stdout.once("data", () => console.log(pid));
    `,
  );
  const parent = spawn(process.execPath, [asks], { stdio: ["ignore", "pipe", "inherit"] });
  const pid = await new Promise<number>((resolve, reject) => {
    parent.stdout.once("data", (said: Uint8Array) => {
      resolve(Number(new TextDecoder().decode(said)));
    });
    parent.once("close", () => {
      reject(new Error("Nobody asked"));
    });
  });
  try {
    // As in the middle of a long step: it hears nothing from here on.
    process.kill(pid, "SIGSTOP");
    parent.kill("SIGKILL");
    for (let tries = 0; tries < 200 && isThere(pid); tries++) await Bun.sleep(10);
    expect(isThere(pid)).toBe(false);
  } finally {
    if (isThere(pid)) process.kill(pid, "SIGKILL");
  }
});

const picture = (tone: number) => `new Uint8Array(4).fill(${String(tone)})`;
const FILM = new Uint8Array([1]);

test("answers are put together from whatever pieces they come in", () => {
  const whole = new Uint8Array(64 + 3 + 64);
  whole.set(new Uint8Array(new Float64Array([2, 7, 0, 0, 0, 0, 0, 3]).buffer));
  whole.set([1, 2, 3], 64);
  whole.set(new Uint8Array(new Float64Array([6, 0, 0, 0, 0, 0, 0, 0]).buffer), 67);
  for (const size of [1, 5, 64, 66, 67, 131]) {
    const heard: unknown[] = [];
    const read = answerReader(
      (_what, _values, bytes) => new Uint8Array(bytes),
      ({ what, values, bytes }) => heard.push([what, values[0], [...bytes]]),
    );
    for (let at = 0; at < whole.length; at += size) read(whole.subarray(at, at + size));
    expect(heard).toEqual([
      [2, 7, [1, 2, 3]],
      [6, 0, []],
    ]);
  }
});

test("a film's pictures are kept until they are due, and those before a jump are not shown", async () => {
  const film = openApartFilm(
    FILM,
    helper(
      "film",
      `
      tell(1, [1, 1, 9, 0]);
      tell(2, [1, 1, 4, 0, 1, 0], ${picture(1)});
      tell(2, [1, 1, 4, 1, 0, 0], ${picture(2)});
      tell(2, [1, 1, 4, 2, 0, 0], ${picture(3)});
      answer(([what, to]) => {
        if (what === 2) {
          tell(2, [1, 1, 4, to, 1, 1], ${picture(9)});
          tell(3, [1]);
        }
      });`,
    ),
  );
  try {
    expect(await film.made(20_000)).toBe(true);
    expect(film.format()).toEqual({ width: 1, height: 1, duration: 9, sound: false });
    expect(film.take(0)?.pixels[0]).toBe(1);
    while (film.next() === null) await Bun.sleep(5);
    expect(film.take(0.5)).toBeNull();
    expect(film.next()).toBe(1);
    film.seek(5);
    expect(await film.made(20_000)).toBe(true);
    expect(film.take(5)).toMatchObject({ at: 5, width: 1 });
    while (!film.over()) await Bun.sleep(5);
  } finally {
    film.close();
  }
  expect(() => film.take(0)).toThrow("closed");
});

test("a decoder that dies, or says what cannot be, is the end of the film and no more", async () => {
  for (const [name, code, why] of [
    ["dies", "process.exit(3);", "stopped"],
    ["fails", 'tell(4, [], new TextEncoder().encode("Not a film: no"));', "Not a film: no"],
    ["lies", `tell(2, [100000, 100000, 4, 0, 1, 0], ${picture(1)});`, "no possible size"],
    ["promises", "tell(1, [1, 1, 0, 0], undefined, 1e12);", "no sense"],
    ["floods", `for (let i = 0; i < 9; i++) tell(2, [1, 1, 4, 0, 1, 0], ${picture(1)});`, "nobody"],
  ] as const) {
    const film = openApartFilm(FILM, helper(name, `${code}\nanswer(() => {});`));
    // Pictures that came before it said too much are still there.
    const end = async () => {
      for (;;) {
        await film.made(20_000);
        await Bun.sleep(5);
      }
    };
    expect(await refusal(end()), name).toContain(why);
    film.close();
  }
  const none = openApartFilm(join(folder, "none.mp4"), helper("none", ""));
  expect(await refusal(none.made(20_000))).toContain("ENOENT");
});

test("a decoder that is gone is noticed by who wants a picture, not by who shows the last", async () => {
  const film = openApartFilm(
    FILM,
    helper(
      "goes",
      `tell(1, [1, 1, 9, 0]); tell(2, [1, 1, 4, 0, 1, 0], ${picture(1)}); process.exit(3);`,
    ),
  );
  expect(await film.made(20_000).catch(() => false)).toBeBoolean();
  const gone = () => {
    try {
      film.over();
      return false;
    } catch {
      return true;
    }
  };
  for (const end = Date.now() + 20_000; !gone() && Date.now() < end; ) await Bun.sleep(5);
  film.fit(40, 20, false);
  film.seek(3);
  expect(() => film.take(3)).toThrow("stopped");
  film.close();
  expect(() => {
    film.fit(40, 20, false);
  }).toThrow("closed");
});

test("a sound is read in the order it was asked for", async () => {
  const sound = openApartSound(
    new Uint8Array([1]).buffer,
    helper(
      "sound",
      `
      tell(1, [44100, 2, 3]);
      answer(([what, a]) => {
        if (what === 4) tell(5, [2], new Uint8Array(new Float32Array([1, 2, 3, 4]).buffer));
        else if (a > 2) tell(4, [], new TextEncoder().encode("Jump in the sound: no"));
        else tell(6);
      });`,
    ),
  );
  expect(await sound.ready).toEqual({ sampleRate: 44100, channels: 2, duration: 3 });
  const [read, sought, refused] = await Promise.all([
    sound.read(4096),
    sound.seek(1),
    refusal(sound.seek(99)),
  ]);
  expect(read.map((channel) => [...channel])).toEqual([
    [1, 3],
    [2, 4],
  ]);
  expect(sought).toBeUndefined();
  expect(refused).toBe("Jump in the sound: no");
  await sound.dispose();
  expect(await refusal(sound.read(1))).toContain("closed");
});
