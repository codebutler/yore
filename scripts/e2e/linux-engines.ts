// The engines' programs by themselves, with no window: each game that Yore
// ships runs on the system's own core, answers a button, keeps a state and
// takes it back, and ends when it is told to; one that crashes is named, and
// none reaches a file or another program.
//   bun scripts/e2e/linux-engines.ts <folder of the engines> [<folder for the pictures>]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type {
  EnginePicture,
  EngineProcess,
} from "../../sdk/platform/native/linux/engine/contract.ts";
import { startEngine } from "../../sdk/platform/native/linux/engine/process.ts";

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
    pixels: 1024 * 1024,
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

await consoles();
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${String(failed)} failed` : `all ${String(results.length)} held`);
process.exit(failed ? 1 : 0);
