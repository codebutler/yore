// The engines' programs by themselves, with no window: each game that Yore
// ships runs on the system's own core, answers a button, keeps a state and
// takes it back, and ends when it is told to; one that crashes is named, and
// none reaches a file or another program. Doom starts a game, keeps its
// settings, and plays a match with another. WASM-4 draws what the browser's
// draws, and a cartridge that would do more than play is stopped. A Flash movie
// draws, sounds, hears a key and finds what it kept. MilkDrop draws its presets.
//   bun scripts/e2e/linux-engines.ts <folder of the engines> [<folder for the pictures>]
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type {
  EnginePicture,
  EngineProcess,
} from "../../sdk/platform/native/linux/engine/contract.ts";
import { startEngine } from "../../sdk/platform/native/linux/engine/process.ts";
import { decodePackIndex } from "../../sdk/lib/milkdrop/preset-pack.ts";
import { Wasm4Runtime } from "../../sdk/platform/vendors/wasm4-runtime.ts";

const [engines = "", out = ""] = process.argv.slice(2);
if (out) mkdirSync(out, { recursive: true });

const results: boolean[] = [];
function hold(what: string, ok: boolean, detail = ""): void {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function png({ width, height, data }: EnginePicture): Uint8Array {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    rows.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const chunk = (type: string, body: Uint8Array) => {
    const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(type), body, Buffer.alloc(4)]);
    bytes.writeUInt32BE(body.length, 0);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}

interface Seen {
  engine: EngineProcess;
  pictures: number;
  colours: number;
  last: { width: number; height: number; aspect: number; hash: number } | null;
  sound: number;
  loud: number;
  rate: number;
  trouble: string | null | undefined;
  own: [number, Uint8Array<ArrayBuffer>][];
  ready: boolean;
  keep: string | null;
  /** The picture kept last. */
  shot: EnginePicture | null;
}

function run(program: string, words: readonly string[], label: string): Seen {
  const seen: Omit<Seen, "engine"> = {
    pictures: 0,
    colours: 0,
    last: null,
    sound: 0,
    loud: 0,
    rate: 0,
    trouble: undefined,
    own: [],
    ready: false,
    keep: null,
    shot: null,
  };
  const engine: EngineProcess = startEngine({
    program: join(engines, program),
    words,
    label,
    pixels: 1600 * 1200,
    ready() {
      seen.ready = true;
    },
    picture(picture) {
      seen.pictures++;
      const { width, height, aspect, data } = picture;
      seen.last = { width, height, aspect, hash: crc32(data) };
      if (seen.keep !== null) {
        seen.shot = { ...picture, data: data.slice() };
        // The most there were: a game may be black between two of its pictures.
        seen.colours = Math.max(seen.colours, new Set(new Uint32Array(data.slice().buffer)).size);
        if (out) writeFileSync(join(out, `${seen.keep}.png`), png(picture));
        seen.keep = null;
      }
      engine.taken(picture);
    },
    sound(rate, channels, samples) {
      seen.rate = rate;
      seen.sound += samples.length / channels;
      for (const sample of samples) seen.loud = Math.max(seen.loud, Math.abs(sample));
    },
    own(kind, bytes) {
      seen.own.push([kind, bytes]);
    },
    ended(trouble) {
      seen.trouble = trouble;
    },
  });
  return Object.assign(seen, { engine });
}

async function consoles(): Promise<void> {
  const GAMES = [
    ["nestopia", "driar.nes"],
    ["snes9x", "superbossgaiden.sfc"],
    ["gambatte", "tobu.gb"],
    ["mgba", "anguna.gba"],
    ["genesis_plus_gx", "bottled.md"],
  ] as const;
  const word = (value: number) => new Uint8Array(Uint32Array.of(value).buffer);
  const START = 1 << 9;
  for (const [core, file] of GAMES) {
    const seen = run("libretro", [`/usr/lib/libretro/${core}_libretro.so`, file, "/nowhere"], core);
    seen.engine.say(1, new Uint8Array(readFileSync(`roms/${file}`)));
    await sleep(5000);
    const { pictures, sound, rate } = seen;
    seen.keep = `${core}-1`;
    seen.engine.pads([{ index: 0, buttons: START, axes: [] }]);
    await sleep(200);
    seen.engine.pads([]);
    await sleep(3000);
    seen.keep = `${core}-2`;
    seen.engine.say(3, word(1));
    await sleep(300);
    const state = seen.own.find(([kind]) => kind === 1)?.[1];
    if (state) seen.engine.say(4, state.slice(4));
    await sleep(300);
    seen.engine.pause();
    await sleep(200);
    const held = seen.pictures;
    await sleep(500);
    const paused = seen.pictures === held;
    const began = performance.now();
    await seen.engine.end();
    hold(
      `${file} plays on ${core}`,
      seen.ready && pictures > 200 && seen.colours > 1 && seen.trouble === null,
      `${String(pictures)} pictures of ${JSON.stringify(seen.last)} in 5 s, ${String(seen.colours)} colours; ${String(sound)} frames of sound at ${String(rate)}, as loud as ${String(seen.loud)}; a state of ${String(state?.length)} bytes; ended in ${String(Math.round(performance.now() - began))} ms: ${String(seen.trouble)}`,
    );
    hold(`${core} stands still when paused`, paused);
  }

  const wrong = run("libretro", ["/usr/lib/libretro/none.so", "a.nes", "/"], "None");
  await sleep(500);
  hold("a core that is not there is said", !!wrong.trouble, String(wrong.trouble));
}

const SPACE = 44;
const UP = 82;
const press = async ({ engine }: Seen, usage: number, ms = 60) => {
  const key = { again: false, character: 0, shift: false, ctrl: false, alt: false, meta: false };
  engine.key({ ...key, usage, down: true });
  await sleep(ms);
  engine.key({ ...key, usage, down: false });
  await sleep(ms);
};

async function doom(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "doom-"));
  const wads = join(folder, "wads");
  mkdirSync(wads);
  copyFileSync("vendor/doom/doom1.wad", join(wads, "doom1.wad"));
  const start = (name: string, ...words: string[]) => {
    const saves = join(folder, name);
    mkdirSync(saves);
    const seen = run(
      "doom",
      [wads, saves, "-iwad", "doom1.wad", "-window", "-nogui", "-2", ...words],
      "DOOM",
    );
    seen.engine.size(1000, 800);
    return seen;
  };
  const alone = start("alone", "-warp", "1", "1");
  await sleep(4000);
  alone.keep = "doom-1";
  const { pictures } = alone;
  await press(alone, UP, 1500);
  alone.keep = "doom-2";
  await sleep(1000);
  hold(
    "Doom plays",
    alone.ready &&
      pictures > 60 &&
      alone.colours > 60 &&
      alone.loud > 500 &&
      alone.last?.width === 1000 &&
      alone.last.height === 750,
    `${String(pictures)} pictures of ${JSON.stringify(alone.last)}, ${String(alone.colours)} colours; ${String(alone.sound)} frames of sound at ${String(alone.rate)}, as loud as ${String(alone.loud)}`,
  );
  const began = performance.now();
  await alone.engine.end();
  hold(
    "Doom keeps its settings as it ends",
    alone.trouble === null && existsSync(join(folder, "alone/default.cfg")),
    `${String(Math.round(performance.now() - began))} ms, ${String(alone.trouble)}`,
  );

  // The two of a match, and what goes between them: whom it is for and whom it
  // is from, and it arrives with whom it is from.
  const players = [start("host", "-server", "-wss", "ws://router/")];
  await sleep(1500);
  players.push(start("guest", "-connect", "1", "-wss", "ws://router/"));
  const heard = [0, 0];
  let going = true;
  const goesOn = () => going;
  const route = (async () => {
    while (goesOn()) {
      players.forEach(({ engine, own }, from) => {
        for (const [kind, bytes] of own.splice(0)) {
          if (kind === 0) engine.say(0);
          if (kind !== 1) continue;
          const to = new DataView(bytes.buffer).getUint32(0, true);
          for (const each of to === 0 ? [0, 1] : [to === 1 ? 0 : 1]) {
            players[each]?.engine.say(1, bytes.subarray(4));
            if (each !== from) heard[from] = (heard[from] ?? 0) + 1;
          }
        }
      });
      await sleep(2);
    }
  })();
  await sleep(6000);
  players.forEach((player, at) => {
    player.keep = `doom-wait-${String(at)}`;
  });
  await sleep(500);
  // The one who has the match begins it.
  if (players[0]) await press(players[0], SPACE);
  await sleep(5000);
  players.forEach((player, at) => {
    player.keep = `doom-match-${String(at)}`;
  });
  await sleep(1000);
  hold(
    "two play a match",
    players.every((player) => player.colours > 60 && player.trouble === undefined) &&
      heard.every((count) => count > 100),
    `${String(heard[0])} and ${String(heard[1])} packets, ${players.map(({ colours, trouble }) => `${String(colours)} colours, ${String(trouble)}`).join("; ")}`,
  );
  await Promise.all(players.map(({ engine }) => engine.end()));
  going = false;
  await route;
  rmSync(folder, { recursive: true });
}

/** A whole number as WebAssembly writes it, signed or not. */
function leb(value: number, signed = false): number[] {
  const bytes: number[] = [];
  for (;;) {
    const low = value & 127;
    value = signed ? value >> 7 : value >>> 7;
    if (signed ? value === (low & 64 ? -1 : 0) : value === 0) return [...bytes, low];
    bytes.push(low | 128);
  }
}
const vector = (items: readonly number[][]) => [...leb(items.length), ...items.flat()];
const letters = (text: string) => [...leb(text.length), ...Buffer.from(text)];
const number = (value: number) => [0x41, ...leb(value, true)];

/** A cartridge that calls `imports` (each with how many numbers it takes) as
 *  `update` says: a call is its name and numbers, or code as it is. */
function cartridge(
  imports: readonly (readonly [string, number])[],
  update: readonly (readonly [string, ...number[]] | readonly number[])[],
  more: { table?: number; data?: readonly [number, readonly number[]] } = {},
): Uint8Array {
  const section = (id: number, body: readonly number[]) => [id, ...leb(body.length), ...body];
  const code = update.flatMap((step) => {
    const [name, ...numbers] = step;
    if (typeof name !== "string") return [...(step as readonly number[])];
    return [
      (numbers as number[]).flatMap(number),
      [0x10, ...leb(imports.findIndex(([each]) => each === name))],
    ].flat();
  });
  const body = [0, ...code, 0x0b];
  return Uint8Array.from(
    [
      [0, 97, 115, 109, 1, 0, 0, 0],
      section(
        1,
        vector([
          [0x60, 0, 0],
          ...imports.map(([, takes]) => [0x60, ...vector(Array(takes).fill([0x7f])), 0]),
        ]),
      ),
      section(
        2,
        vector([
          ...imports.map(([name], at) => [...letters("env"), ...letters(name), 0, ...leb(at + 1)]),
          [...letters("env"), ...letters("memory"), 2, 0, 1],
        ]),
      ),
      section(3, vector([[0]])),
      more.table ? section(4, vector([[0x70, 0, ...leb(more.table)]])) : [],
      // A variable of its own, which counts its turns.
      section(6, vector([[0x7f, 1, ...number(0), 0x0b]])),
      section(
        7,
        vector([
          [...letters("update"), 0, ...leb(imports.length)],
          [...letters("turns"), 3, 0],
        ]),
      ),
      section(10, vector([[...leb(body.length), ...body]])),
      more.data
        ? section(
            11,
            vector([
              [0, ...number(more.data[0]), 0x0b, ...vector(more.data[1].map((byte) => [byte]))],
            ]),
          )
        : [],
    ].flat(),
  );
}

async function wasm4(): Promise<void> {
  const COUNT = [0x23, 0, ...number(1), 0x6a, 0x24, 0];
  const start = (cart: Uint8Array) => {
    const seen = run("wasm4", [], "WASM-4");
    seen.engine.say(1, cart);
    return seen;
  };
  const said = (seen: Seen, kind: number) =>
    seen.own.filter(([each]) => each === kind).map(([, bytes]) => new TextDecoder().decode(bytes));

  const art = Array.from({ length: 64 }, (_, at) => (at * 37 + (at >> 3)) & 255);
  const DRAW = 0x14;
  const colors = (value: number) => [...number(DRAW), ...number(value), 0x3b, 1, 0];
  const everything = cartridge(
    [
      ["blit", 6],
      ["blitSub", 9],
      ["line", 4],
      ["hline", 3],
      ["vline", 3],
      ["oval", 4],
      ["rect", 4],
      ["textUtf8", 4],
      ["tone", 4],
    ],
    [
      COUNT,
      colors(0x4321),
      ["rect", -10, 5, 60, 40],
      ["rect", 100, 100, 2147483647, 30],
      ["oval", 70, 10, 41, 28],
      ["oval", 130, 130, 60, 50],
      colors(0x0003),
      ["line", -20, 150, 170, 60],
      ["line", 90, 0, 80, 159],
      ["hline", -5, 80, 400],
      ["vline", 50, 70, 1000],
      colors(0x4320),
      ...Array.from(
        { length: 16 },
        (_, at) => ["blit", 0x6000, -4 + (at % 8) * 21, 50 + (at >> 3) * 20, 8, 16, at] as const,
      ),
      ["blitSub", 0x6000, 10, 110, 5, 7, 3, 2, 16, 1],
      ["blitSub", 0x6000, 150, 153, 12, 16, 1, 0, 16, 10],
      ["textUtf8", 0x6000, 40, 20, 140],
      ["tone", 440, 60, 100, 0],
    ],
    { data: [0x6000, art] },
  );
  const browser = new Wasm4Runtime("disk", {
    readDisk: () => null,
    writeDisk() {},
    tone() {},
    trace() {},
  });
  await browser.load(everything);
  const wanted = crc32(browser.update());
  const seen = start(everything);
  await sleep(1000);
  seen.keep = "wasm4";
  await sleep(200);
  hold(
    "WASM-4 draws what the browser's draws, and is heard",
    seen.ready && seen.last?.hash === wanted && seen.loud > 1000,
    `${String(seen.pictures)} pictures in 1.2 s, ${String(seen.last?.hash)} for ${String(wanted)}, as loud as ${String(seen.loud)}`,
  );
  const word = (at: number, bytes?: Uint8Array) =>
    bytes ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true) : -1;
  // Its page, no disk, then the one variable.
  const turns = async () => {
    seen.engine.say(4);
    await sleep(100);
    return seen.own.filter(([kind]) => kind === 1).at(-1)?.[1];
  };
  const early = await turns();
  await sleep(1000);
  const late = await turns();
  if (early) seen.engine.say(5, early);
  const back = await turns();
  hold(
    "a saved state has its variables, and it goes back to them",
    word(65539, late) - word(65539, early) > 50 && word(65539, back) - word(65539, early) < 15,
    `${String(word(65539, early))}, ${String(word(65539, late))}, ${String(word(65539, back))}`,
  );
  await seen.engine.end();

  const strangers: [string, Uint8Array, RegExp][] = [
    [
      "reads beyond its memory",
      cartridge([["blit", 6]], [["blit", 65530, 0, 0, 8, 160, 0]]),
      /bounds/,
    ],
    ["asks for what no console has", cartridge([["fetch", 1]], [["fetch", 0]]), /fetch/],
    ["asks for a great table", cartridge([], [], { table: 50_000_000 }), /table/],
    ["is no cartridge", Uint8Array.of(1, 2, 3, 4), /./],
  ];
  for (const [what, cart, why] of strangers) {
    const stranger = start(cart);
    await sleep(700);
    const [trouble = ""] = said(stranger, 3);
    hold(`a cartridge that ${what} is stopped`, why.test(trouble), trouble);
    await stranger.engine.end();
  }
  const endless = start(cartridge([], [[0x03, 0x40, 0x0c, 0, 0x0b]]));
  await sleep(12_000);
  hold(
    "a cartridge that never ends its turn is ended",
    /no longer answers/.test(endless.trouble ?? ""),
    String(endless.trouble),
  );
  await endless.engine.end();
}

/** Numbers of `width` bits each, one after another, as Flash writes them. */
function bits(...parts: readonly (readonly [value: number, width: number])[]): number[] {
  const all = parts
    .map(([value, width]) => (value & (2 ** width - 1)).toString(2).padStart(width, "0"))
    .join("");
  return Array.from({ length: Math.ceil(all.length / 8) }, (_, at) =>
    parseInt(all.slice(at * 8, at * 8 + 8).padEnd(8, "0"), 2),
  );
}
const two = (value: number) => [value & 255, (value >> 8) & 255];
const four = (value: number) => [...two(value), ...two(value >>> 16)];
const ended = (text: string) => [...Buffer.from(text), 0];
/** A place in Flash's units, twenty to a pixel. */
const place = (width: number, height: number) =>
  bits([14, 5], [0, 14], [width * 20, 14], [0, 14], [height * 20, 14]);

const BLUE = [10, 20, 200] as const;
const YELLOW = [250, 200, 0] as const;

/** A movie of 400 by 300: a yellow box on blue, further right each time it is
 *  played, as it keeps how often that was; the right arrow moves it down. It
 *  makes a sound, and asks for a file and a page that it is not to have. */
function movie(): Uint8Array {
  const tag = (code: number, ...body: readonly number[]) => [
    ...two((code << 6) | 63),
    ...four(body.length),
    ...body,
  ];
  const push = (...values: readonly (string | number)[]) => {
    const body = values.flatMap((value) =>
      typeof value === "string" ? [0, ...ended(value)] : [7, ...four(value)],
    );
    return [0x96, ...two(body.length), ...body];
  };
  const [GET, SET, MEMBER, SET_MEMBER, CALL, ADD, TIMES, NOT, POP] = [
    0x1c, 0x1d, 0x4e, 0x4f, 0x52, 0x47, 0x0c, 0x12, 0x17,
  ];
  const data = [...push("kept"), GET, ...push("data"), MEMBER];
  const open = (url: string, where: string) => {
    const body = [...ended(url), ...ended(where)];
    return [0x83, ...two(body.length), ...body];
  };
  const begins = [
    [...push("kept", "kept", 1, "SharedObject"), GET, ...push("getLocal"), CALL, SET],
    [...data, ...push("times"), ...data, ...push("times"), MEMBER, ...push(1), ADD, SET_MEMBER],
    [...push(0, "kept"), GET, ...push("flush"), CALL, POP],
    [...push("box"), GET, ...push("_x"), ...data, ...push("times"), MEMBER],
    [...push(80), TIMES, SET_MEMBER],
    open("file:///etc/passwd", "_level5"),
    open("http://127.0.0.1/", "_blank"),
    0,
  ].flat();
  const down = [
    [...push("box"), GET, ...push("_y", "box"), GET, ...push("_y"), MEMBER],
    [...push(5), ADD, SET_MEMBER],
  ].flat();
  const listens = [
    [...push(39, 1, "Key"), GET, ...push("isDown"), CALL, NOT],
    [0x9d, 2, 0, ...two(down.length), ...down],
    0,
  ].flat();
  const again = [0x81, 2, 0, 1, 0, 0x06, 0];
  const edge = (across: number, along: number) =>
    [
      [3, 2],
      [10, 4],
      [0, 1],
      [across ? 0 : 1, 1],
      [across || along, 12],
    ] as const;
  const box = [
    [...two(1), ...place(100, 100), 1, 0, ...YELLOW, 0, 0x10],
    bits(
      ...([
        [5, 6],
        [1, 5],
        [0, 1],
        [0, 1],
        [1, 1],
      ] as const),
      ...[edge(2000, 0), edge(0, 2000), edge(-2000, 0), edge(0, -2000)].flat(),
      [0, 6],
    ),
  ].flat();
  const samples = Array.from({ length: 22050 }, (_, at) => two(at % 100 < 50 ? 8000 : -8000));
  const show = tag(1);
  const body = [
    place(400, 300),
    [0, 30, ...two(3)],
    tag(9, ...BLUE),
    tag(2, ...box),
    // In a clip, which a script can name.
    tag(39, ...two(2), ...two(1), ...tag(26, 2, ...two(1), ...two(1)), ...show, ...tag(0)),
    tag(
      26,
      0x26,
      ...two(1),
      ...two(2),
      ...bits([0, 2], [11, 5], [0, 11], [1000, 11]),
      ...ended("box"),
    ),
    tag(14, ...two(3), 0x3e, ...four(samples.length), ...samples.flat()),
    tag(15, ...two(3), 0),
    [...tag(12, ...begins), ...show],
    [...tag(12, ...listens), ...show],
    [...tag(12, ...again), ...show],
    tag(0),
  ].flat();
  return Uint8Array.from([...Buffer.from("FWS"), 6, ...four(body.length + 8), ...body]);
}

async function flash(): Promise<void> {
  const RIGHT = 79;
  const named = (name: string) =>
    Uint8Array.from([...four(Buffer.byteLength(name)), ...Buffer.from(name)]);
  const start = (bytes: Uint8Array, kept?: Uint8Array) => {
    const seen = run("flash", ["1"], "Flash");
    seen.engine.size(800, 600);
    if (kept) seen.engine.say(0, kept);
    seen.engine.say(1, named("a test.swf"), bytes);
    return seen;
  };
  /** The colour at a place of the movie's. */
  const at = async (seen: Seen, name: string, x: number, y: number) => {
    seen.keep = name;
    // It draws again only when something changes.
    seen.engine.size(801, 600);
    await sleep(150);
    seen.engine.size(800, 600);
    await sleep(150);
    const { shot } = seen;
    if (!shot) return "nothing";
    const from =
      (Math.round((y * shot.height) / 300) * shot.width + Math.round((x * shot.width) / 400)) * 4;
    return shot.data.slice(from, from + 3).join();
  };
  const seen = start(movie());
  await sleep(3000);
  const ground = await at(seen, "flash-1", 5, 5);
  const first = await at(seen, "flash-1", 130, 100);
  hold(
    "a Flash movie draws and is heard",
    seen.ready && ground === BLUE.join() && first === YELLOW.join() && seen.loud > 4000,
    `${JSON.stringify(seen.last)}: ${ground} and ${first}, ${String(seen.sound)} frames of sound, as loud as ${String(seen.loud)}, ${String(seen.trouble)}`,
  );
  await press(seen, RIGHT, 1000);
  const under = await at(seen, "flash-2", 130, 52);
  hold("it hears a key", under === BLUE.join(), under);
  seen.engine.say(2, Uint8Array.of(0));
  await sleep(300);
  const { sound } = seen;
  await sleep(300);
  hold("it stands still when paused", seen.sound === sound);
  seen.engine.say(1, named("a test.swf"), movie());
  await sleep(1500);
  const second = await at(seen, "flash-3", 90, 100);
  hold("played again it finds what it kept", second === BLUE.join(), second);
  const began = performance.now();
  await seen.engine.end();
  const kept = seen.own.filter(([kind]) => kind === 0).at(-1)?.[1];
  hold(
    "it ends",
    seen.trouble === null && !!kept && Buffer.from(kept).includes("a%20test.swf"),
    `${String(Math.round(performance.now() - began))} ms, ${String(seen.trouble)}, ${String(kept?.length)} bytes kept`,
  );
  const later = start(movie(), kept);
  await sleep(2500);
  const third = await at(later, "flash-4", 330, 100);
  hold("another process finds what it kept", third === YELLOW.join(), third);
  await later.engine.end();
  const none = start(Uint8Array.of(1, 2, 3, 4));
  await sleep(2000);
  hold("what is no movie is said", !!none.trouble, String(none.trouble));
  await none.engine.end();
}

async function milkdrop(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "milkdrop-"));
  spawnSync(process.execPath, ["scripts/native/linux/stage-presets.ts", folder], {
    stdio: "inherit",
  });
  const began = performance.now();
  const seen = run("milkdrop", [folder], "MilkDrop");
  seen.engine.size(960, 600);
  while (!seen.ready && seen.trouble === undefined && performance.now() - began < 20_000)
    await sleep(20);
  const started = Math.round(performance.now() - began);
  const index = seen.own.find(([kind]) => kind === 0)?.[1];
  const presets = index ? decodePackIndex(index).filter(({ kind }) => kind === "preset") : [];
  hold(
    "MilkDrop starts",
    seen.ready && presets.length > 9000,
    `${String(started)} ms, ${String(presets.length)} presets, ${String(seen.trouble)}`,
  );
  const load = (at: number, offset: number, length: number, smooth: number) => {
    seen.engine.say(0, new Uint8Array(Uint32Array.of(at, offset, length, smooth).buffer));
  };
  const listen = async (ms: number) => {
    for (let turn = 0; turn * 16 < ms; turn++) {
      const sound = Uint8Array.from({ length: 735 }, (_, at) =>
        Math.round(128 + 100 * Math.sin((turn * 735 + at) / 20) * Math.cos(turn / 5)),
      );
      seen.engine.say(1, sound);
      await sleep(16);
    }
  };
  for (const at of [0, 1500, 4000, 7000, 9000]) {
    const preset = presets[at];
    if (!preset) continue;
    const before = seen.last?.hash;
    load(at, preset.offset, preset.length, at === 1500 ? 1 : 0);
    const { pictures } = seen;
    await listen(at === 1500 ? 4500 : 2500);
    // Without a graphics card some of them take their time.
    for (let more = 0; more < 40 && seen.pictures - pictures <= 10; more++) await listen(500);
    seen.keep = `milkdrop-${String(at)}`;
    await listen(200);
    const answers = seen.own.filter(([kind]) => kind !== 0);
    hold(
      `it draws ${preset.path}`,
      answers.at(-1)?.[0] === 1 && seen.pictures - pictures > 10 && seen.last?.hash !== before,
      `${String(seen.pictures - pictures)} pictures of ${JSON.stringify(seen.last)}, ${String(seen.colours)} colours`,
    );
  }
  load(1, 0xffffff00, 1000, 0);
  await sleep(500);
  hold("a preset that is not there is said", seen.own.at(-1)?.[0] === 2);
  seen.engine.pause();
  await sleep(300);
  const { pictures } = seen;
  await sleep(300);
  hold("MilkDrop stands still when paused", seen.pictures === pictures);
  await seen.engine.end();
  hold("MilkDrop ends", seen.trouble === null, String(seen.trouble));
  rmSync(folder, { recursive: true });
}

if (existsSync("/usr/lib/libretro")) await consoles();
else console.log("no consoles: the libretro packages are not installed");
await doom();
await wasm4();
await flash();
await milkdrop();
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${String(failed)} failed` : `all ${String(results.length)} held`);
process.exit(failed ? 1 : 0);
