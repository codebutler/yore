// node test: boot the wasm MacinTalk, speak with two voices, write WAVs.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import createMacinTalk from "./macintalk.js";

const here = dirname(fileURLToPath(import.meta.url));
const resDir = join(here, "..", "res");

const m = await createMacinTalk({ print: () => {}, printErr: (t) => console.error(t) });

// Seed MEMFS: manifest + every res file the engine/voices need.
m.FS.mkdir("/res");
for (const f of readdirSync(resDir)) {
  m.FS.writeFile("/res/" + f, readFileSync(join(resDir, f)));
}

const boot = m.cwrap("mt_boot", "number", []);
const useVoice = m.cwrap("mt_use_voice", "number", ["string", "string"]);
const speak = m.cwrap("mt_speak", "number", ["string"]);
const pcmPtr = m.cwrap("mt_pcm", "number", []);
const pcmLen = m.cwrap("mt_pcm_len", "number", []);
const rate = m.cwrap("mt_rate", "number", []);

function writeWav(path) {
  const n = pcmLen(), sr = rate();
  const pcm = m.HEAPU8.subarray(pcmPtr(), pcmPtr() + n);
  const buf = Buffer.alloc(44 + n);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr, 28); buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34); buf.write("data", 36); buf.writeUInt32LE(n, 40);
  Buffer.from(pcm).copy(buf, 44);
  writeFileSync(path, buf);
  console.log(`${path}: ${n} samples @ ${sr} Hz`);
}

console.time("boot");
if (boot() !== 0) throw new Error("boot failed");
console.timeEnd("boot");

console.time("zarvox");
if (useVoice("res/zarvox_ttvd_8.bin", "") !== 0) throw new Error("useVoice zarvox");
if (speak("Hello from Web Assembly. That looks like a peaceful planet.") <= 0) throw new Error("speak");
console.timeEnd("zarvox");
writeWav(join(here, "wasm-zarvox.wav"));

console.time("cellos");
if (useVoice("res/cellos_ttvd_35.bin", "res/cellos_ttvw_9.bin") !== 0) throw new Error("useVoice cellos");
if (speak("Doo da doo da dum dee dee.") <= 0) throw new Error("speak");
console.timeEnd("cellos");
writeWav(join(here, "wasm-cellos.wav"));

console.log("OK");
