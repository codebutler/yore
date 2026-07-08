// MacinTalk 3 voice engine — the REAL classic-Mac novelty voices (Zarvox,
// Trinoids, Cellos, Pipe Organ, …, PlainTalk 1.2, Apple/SoftVoice 1994),
// spoken by the original 68k synthesizer running under a Musashi CPU
// emulator compiled to wasm (vendor/macintalk/ — our harness, see its
// SOURCE.md; the synthesizer resources + 19 voice files ride along under
// vendor/macintalk/res + /voices). Bit-exact output, fully offline once the
// ~1.3MB of wasm+resources lazy-loads on first selection. Renders 8-bit
// mono PCM at 22254 Hz (the Mac's classic 22kHz rate).

import { stripMarkup } from "./text.js";

const VENDOR = new URL("../../../../vendor/macintalk/", import.meta.url);
const SAMPLE_RATE_FALLBACK = 22254;

let modulePromise = /** @type {Promise<any> | null} */ (null);
let voicesPromise = /** @type {Promise<any> | null} */ (null);
let currentVoice = ""; // voice id currently applied via mt_use_voice
let opts = /** @type {{ voice?: string }} */ ({});

function loadVoicesJson() {
  if (!voicesPromise) {
    voicesPromise = fetch(new URL("voices/voices.json", VENDOR)).then((r) => {
      if (!r.ok) throw new Error(`voices.json ${r.status}`);
      return r.json();
    });
  }
  return voicesPromise;
}

async function fetchInto(m, url, memfsPath) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  m.FS.writeFile(memfsPath, new Uint8Array(await r.arrayBuffer()));
}

function loadModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const { default: createMacinTalk } =
        await import("../../../../vendor/macintalk/macintalk.mjs");
      const m = await createMacinTalk({
        locateFile: (p) => (p.endsWith(".wasm") ? new URL(p, VENDOR).href : p),
        print: () => {}, // the harness narrates every Toolbox trap; drop it
        printErr: (t) => console.warn("[macintalk]", t),
      });
      // Seed MEMFS with the engine resources: the manifest is the
      // authoritative file list (TYPE\tID\tres/<file> rows).
      const manifest = await (await fetch(new URL("res/manifest_mt3.txt", VENDOR))).text();
      m.FS.mkdir("/res");
      m.FS.writeFile("/res/manifest_mt3.txt", new TextEncoder().encode(manifest));
      const files = [
        ...new Set(
          manifest
            .split("\n")
            .map((l) => l.split("\t")[2])
            .filter(Boolean),
        ),
      ];
      await Promise.all(files.map((f) => fetchInto(m, new URL(f, VENDOR), "/" + f)));
      const boot = m.cwrap("mt_boot", "number", []);
      if (boot() !== 0) throw new Error("MacinTalk boot failed");
      m.FS.mkdir("/voices");
      return m;
    })();
  }
  return modulePromise;
}

async function applyVoice(m) {
  const want = opts.voice || "fred";
  if (currentVoice === want) return;
  const { voices } = await loadVoicesJson();
  const v = voices.find((x) => x.id === want) || voices[0];
  const ttvd = `/voices/${v.id}.ttvd`;
  await fetchInto(m, new URL(v.ttvd, VENDOR), ttvd);
  let ttvw = "";
  if (v.ttvw) {
    ttvw = `/voices/${v.id}.ttvw`;
    await fetchInto(m, new URL(v.ttvw, VENDOR), ttvw);
  }
  const useVoice = m.cwrap("mt_use_voice", "number", ["string", "string"]);
  if (useVoice(ttvd.slice(1), ttvw.slice(1)) !== 0) throw new Error(`UseVoice ${v.id} failed`);
  currentVoice = v.id;
}

export default {
  id: "macintalk",
  label: "MacinTalk 3",
  configure(cfg) {
    opts = cfg || {};
  },
  async load() {
    await loadModule();
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text) {
    const clean = stripMarkup(text);
    if (!clean) return null;
    let m;
    try {
      m = await loadModule();
      await applyVoice(m);
    } catch (e) {
      console.warn("[butler] MacinTalk load failed", e);
      return null;
    }
    try {
      const speak = m.cwrap("mt_speak", "number", ["string"]);
      const n = speak(clean);
      if (n <= 0) return null;
      const ptr = m.ccall("mt_pcm", "number", [], []);
      const rate = m.ccall("mt_rate", "number", [], []) || SAMPLE_RATE_FALLBACK;
      // Copy out of the wasm heap (later calls reuse the buffer) and
      // convert unsigned 8-bit → Float32.
      const u8 = m.HEAPU8.subarray(ptr, ptr + n);
      const pcm = new Float32Array(n);
      for (let i = 0; i < n; i++) pcm[i] = (u8[i] - 128) / 128;
      return { pcm, sampleRate: rate };
    } catch (e) {
      console.warn("[butler] MacinTalk render failed", e);
      return null;
    }
  },
};
