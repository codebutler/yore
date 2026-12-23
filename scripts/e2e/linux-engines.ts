// The engines' programs by themselves, with no window: each game that Yore
// ships runs on the system's own core, answers a button, keeps a state and
// takes it back, and ends when it is told to; one that crashes is named, and
// none reaches a file or another program. Doom starts a game, keeps its
// settings, and plays a match with another. WASM-4 draws what the browser's
// draws, and a cartridge that would do more than play is stopped.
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type {
  EnginePicture,
  EngineProcess,
} from "../../sdk/platform/native/linux/engine/contract.ts";
import { startEngine } from "../../sdk/platform/native/linux/engine/process.ts";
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
        seen.colours = new Set(new Uint32Array(data.slice().buffer)).size;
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
    const seen = run(
      "libretro",
      [`/usr/lib/libretro/${core}_libretro.so`, file, "/nowhere"],
      core,
    );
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

const ENTER = 40;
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
  const route = (async () => {
    while (going) {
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
  for (const player of players) await press(player, ENTER);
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
      ...(numbers as number[]).flatMap(number),
      ...[0x10, ...leb(imports.findIndex(([each]) => each === name))],
    ];
  });
  const body = [0, ...code, 0x0b];
  return Uint8Array.from([
    ...[0, 97, 115, 109, 1, 0, 0, 0],
    ...section(
      1,
      vector([
        [0x60, 0, 0],
        ...imports.map(([, takes]) => [0x60, ...vector(Array(takes).fill([0x7f])), 0]),
      ]),
    ),
    ...section(
      2,
      vector([
        ...imports.map(([name], at) => [...letters("env"), ...letters(name), 0, ...leb(at + 1)]),
        [...letters("env"), ...letters("memory"), 2, 0, 1],
      ]),
    ),
    ...section(3, vector([[0]])),
    ...(more.table ? section(4, vector([[0x70, 0, ...leb(more.table)]])) : []),
    // A variable of its own, which counts its turns.
    ...section(6, vector([[0x7f, 1, ...number(0), 0x0b]])),
    ...section(
      7,
      vector([
        [...letters("update"), 0, ...leb(imports.length)],
        [...letters("turns"), 3, 0],
      ]),
    ),
    ...section(10, vector([[...leb(body.length), ...body]])),
    ...(more.data
      ? section(11, vector([[0, ...number(more.data[0]), 0x0b, ...vector(more.data[1].map((byte) => [byte]))]]))
      : []),
  ]);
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
      ...Array.from({ length: 16 }, (_, at) =>
        ["blit", 0x6000, -4 + (at % 8) * 21, 50 + (at >> 3) * 20, 8, 16, at] as const,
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
    ["reads beyond its memory", cartridge([["blit", 6]], [["blit", 65530, 0, 0, 8, 160, 0]]), /bounds/],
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

if (existsSync("/usr/lib/libretro")) await consoles();
else console.log("no consoles: the libretro packages are not installed");
await doom();
await wasm4();
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${String(failed)} failed` : `all ${String(results.length)} held`);
process.exit(failed ? 1 : 0);
