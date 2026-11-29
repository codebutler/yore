// SVOX Pico voice engine — the early-Android TTS, noticeably more natural
// than the formant synths. Single-threaded WebAssembly (vendor/pico) — no
// SharedArrayBuffer required; invoked inside the shared speech worker. The ~930KB
// wasm + ~1.4MB en-US lingware load once (lingware is fetched into the
// wasm FS) and it's offline thereafter. Renders 16-bit PCM at 16000 Hz.
//
// Drives Pico's multi-step C API directly (init → load 2 resources →
// build a voice → new engine → putText/getData loop), modelled on
// echogarden's SvoxPicoTTS wrapper but with hand-rolled heap access (the
// build exports _malloc/_free + the HEAP views + FS, but no string
// helpers). Apache-2.0.

import { stripMarkup } from "./text.ts";

const SAMPLE_RATE = 16000;
const TA_FILE = "en-US_ta.bin"; // text analysis
const SG_FILE = "en-US_lh0_sg.bin"; // signal generation
const PICO_MEM = 2_500_000;
const OUT_BUF = 16384;
const STEP_IDLE = 200; // pico_getData: utterance done
const STEP_BUSY = 201; // pico_getData: more to pull

// Structural shape of the Pico emscripten module — vendor/pico/pico.d.mts
// types ModuleFactory's resolved value as Record<string, any> (no real
// upstream types), so this is the seam that gives its surface real types
// here. Only the members this file actually calls.
interface PicoModule {
  HEAPU32: Uint32Array;
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  HEAP16: Int16Array;
  FS: { writeFile(path: string, data: Uint8Array): void };
  _malloc(size: number): number;
  _free(ptr: number): void;
  _pico_initialize(memArea: number, memSize: number, sysPP: number): number;
  _pico_loadResource(sys: number, pathP: number, resPP: number): number;
  _pico_getResourceName(sys: number, res: number, nameP: number): number;
  _pico_createVoiceDefinition(sys: number, voiceP: number): number;
  _pico_addResourceToVoiceDefinition(sys: number, voiceP: number, nameP: number): number;
  _pico_newEngine(sys: number, voiceP: number, engPP: number): number;
  _pico_putTextUtf8(engine: number, textP: number, textLen: number, writtenP: number): number;
  _pico_getData(
    engine: number,
    outBuf: number,
    outBufSize: number,
    outCountP: number,
    outTypeP: number,
  ): number;
}

let ready: Promise<{ m: PicoModule; engine: number }> | null = null;

async function fetchBin(name: string) {
  const url = new URL(`../../../../../vendor/pico/${name}`, import.meta.url).href;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`pico lingware ${name}: HTTP ${String(res.status)}`);
  return new Uint8Array(await res.arrayBuffer());
}

function init() {
  if (ready) return ready;
  ready = (async () => {
    const { ModuleFactory } = await import("../../../../../vendor/pico/pico.mjs");
    const wasmUrl = new URL("../../../../../vendor/pico/svoxpico.wasm", import.meta.url).href;
    const m = (await ModuleFactory({
      wasmBinary: await fetchBin("svoxpico.wasm"),
      locateFile: (p) => (p.endsWith(".wasm") ? wasmUrl : p),
    })) as PicoModule;

    const u32 = (p: number) => {
      const value = m.HEAPU32[p >>> 2];
      if (value === undefined) throw new RangeError("Pico pointer is outside the wasm heap");
      return value;
    };
    const writeCStr = (s: string) => {
      const b = new TextEncoder().encode(s);
      const p = m._malloc(b.length + 1);
      m.HEAPU8.set(b, p);
      m.HEAPU8[p + b.length] = 0;
      return p;
    };

    const memArea = m._malloc(PICO_MEM);
    const sysPP = m._malloc(4);
    if (m._pico_initialize(memArea, PICO_MEM, sysPP) !== 0) {
      throw new Error("pico_initialize failed");
    }
    const sys = u32(sysPP);

    // Load a lingware resource: stage the bytes in the wasm FS, then
    // pico_loadResource, then fetch its registered name (needed to build
    // the voice). Returns the pointer to that name string.
    const loadResource = async (name: string) => {
      m.FS.writeFile(name, await fetchBin(name));
      const pathP = writeCStr(name);
      const resPP = m._malloc(4);
      if (m._pico_loadResource(sys, pathP, resPP) !== 0) {
        throw new Error(`pico_loadResource ${name} failed`);
      }
      const nameP = m._malloc(32);
      if (m._pico_getResourceName(sys, u32(resPP), nameP) !== 0) {
        throw new Error(`pico_getResourceName ${name} failed`);
      }
      return nameP;
    };
    const taNameP = await loadResource(TA_FILE);
    const sgNameP = await loadResource(SG_FILE);

    const voiceP = writeCStr("PicoVoice");
    m._pico_createVoiceDefinition(sys, voiceP);
    m._pico_addResourceToVoiceDefinition(sys, voiceP, taNameP);
    m._pico_addResourceToVoiceDefinition(sys, voiceP, sgNameP);

    const engPP = m._malloc(4);
    if (m._pico_newEngine(sys, voiceP, engPP) !== 0) {
      throw new Error("pico_newEngine failed");
    }
    return { m, engine: u32(engPP) };
  })();
  return ready;
}

export default {
  id: "pico",
  label: "SVOX Pico — early Android",
  async load() {
    await init();
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text: string): Promise<{ pcm: Float32Array; sampleRate: number } | null> {
    const clean = stripMarkup(text);
    if (!clean) return null;
    let m: PicoModule, engine: number;
    try {
      ({ m, engine } = await init());
    } catch (e) {
      ready = null; // let a later attempt retry
      throw e;
    }

    const bytes = new TextEncoder().encode(clean);
    const textLen = bytes.length + 1; // Pico counts the NUL terminator
    const textP = m._malloc(textLen);
    m.HEAPU8.set(bytes, textP);
    m.HEAPU8[textP + bytes.length] = 0;
    const writtenP = m._malloc(4);
    const outBuf = m._malloc(OUT_BUF);
    const outCountP = m._malloc(2);
    const outTypeP = m._malloc(2);

    const chunks = [];
    for (let off = 0; off < textLen; ) {
      m.HEAP32[writtenP >>> 2] = 0;
      const put = m._pico_putTextUtf8(engine, textP + off, textLen - off, writtenP);
      if (put !== 0) throw new Error(`Pico text input failed: ${String(put)}`);
      // Pull synthesized PCM until the engine reports idle.
      for (;;) {
        const code = m._pico_getData(engine, outBuf, OUT_BUF, outCountP, outTypeP);
        const count = m.HEAP16[outCountP >>> 1]; // bytes written this step
        if (count === undefined)
          throw new RangeError("Pico output counter is outside the wasm heap");
        if (count > 0) chunks.push(m.HEAPU8.slice(outBuf, outBuf + count));
        if (code === STEP_IDLE) break;
        if (code !== STEP_BUSY) throw new Error(`Pico synthesis failed: ${String(code)}`);
      }
      const written = m.HEAP32[writtenP >>> 2];
      if (written === undefined)
        throw new RangeError("Pico input counter is outside the wasm heap");
      if (written <= 0) throw new Error("Pico made no text progress");
      off += written;
    }
    m._free(textP);
    m._free(writtenP);
    m._free(outBuf);
    m._free(outCountP);
    m._free(outTypeP);

    let total = 0;
    for (const c of chunks) total += c.length;
    if (!total) return null;
    const u8 = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      u8.set(c, o);
      o += c.length;
    }
    const i16 = new Int16Array(u8.buffer, 0, total >> 1);
    const pcm = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) {
      const sample = i16[i];
      if (sample === undefined) throw new RangeError("Pico PCM buffer ended unexpectedly");
      pcm[i] = sample / 32768;
    }
    return pcm.length ? { pcm, sampleRate: SAMPLE_RATE } : null;
  },
};
