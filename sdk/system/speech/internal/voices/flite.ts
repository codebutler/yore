// Flite voice engine — Festival Lite (festvox/flite), a diphone/clustergen
// synth that sounds more natural than the formant synths. flite.wasm is a
// WASI command-line build; we run it in-browser via the pure-JS
// @bjorn3/browser_wasi_shim (vendor/wasi): set argv + a virtual FS, run,
// read the WAV it writes. ~21MB wasm (voices + lexicon compiled in), loaded
// once then fully offline. SLT = the 16kHz female clustergen voice (the
// nicest of the built-ins). BSD.

import { stripMarkup } from "./text.ts";
import { parseWav } from "./wav.ts";
import type * as WasiModule from "../../../../../vendor/wasi/wasi.mjs";

const VOICE = "slt";

// Type sibling for the vendored WASI shim — see vendor/wasi/wasi.d.mts.
type WasiShim = typeof WasiModule;

let shimP = null as Promise<WasiShim> | null;
let moduleP = null as Promise<WebAssembly.Module> | null;

function ensureShim() {
  return (shimP ||= import("../../../../../vendor/wasi/wasi.mjs"));
}
function ensureModule() {
  return (moduleP ||= (async () => {
    const url = new URL("../../../../../vendor/flite/flite.wasm", import.meta.url).href;
    return WebAssembly.compileStreaming(fetch(url));
  })());
}

export default {
  id: "flite",
  label: "Flite — diphone (SLT)",
  async load() {
    await Promise.all([ensureShim(), ensureModule()]);
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text: string): Promise<{ pcm: Float32Array; sampleRate: number } | null> {
    const clean = stripMarkup(text);
    if (!clean) return null;
    let shim, mod;
    try {
      [shim, mod] = await Promise.all([ensureShim(), ensureModule()]);
    } catch (e) {
      console.warn("[butler] Flite load failed", e);
      shimP = moduleP = null;
      return null;
    }
    try {
      const { WASI, WASIProcExit, File, OpenFile, PreopenDirectory, ConsoleStdout } = shim;
      // Fresh CLI run each time: argv + a virtual "." dir flite writes into.
      const root = new PreopenDirectory(".", new Map());
      const fds = [
        new OpenFile(new File([])), // stdin
        new ConsoleStdout(() => {}), // stdout (flite prints nothing we need)
        new ConsoleStdout(() => {}), // stderr
        root,
      ];
      const wasi = new WASI(["flite", "-voice", VOICE, ` ${clean} `, "out.wav"], [], fds, {
        debug: false,
      });
      const inst = await WebAssembly.instantiate(mod, {
        wasi_snapshot_preview1: wasi.wasiImport,
      });
      try {
        // wasi.start() wants a narrower exports shape (memory + _start) than
        // WebAssembly.Instance's generic index-signature `exports` type
        // exposes; the compiled flite.wasm genuinely has both (it's a WASI
        // command build), so this bridges the two real shapes.
        wasi.start(
          inst as unknown as { exports: { memory: WebAssembly.Memory; _start: () => unknown } },
        );
      } catch (e) {
        // proc_exit unwinds via WASIProcExit; a non-zero code means failure.
        if (!(e instanceof WASIProcExit)) throw e;
        const code = (e as { code?: number }).code;
        if (code) {
          console.warn("[butler] Flite exited", code);
          return null;
        }
      }
      const out = root.dir.contents.get("out.wav");
      if (!out || !(out instanceof File) || !out.data.length) return null;
      const d = out.data;
      // File.data's buffer is typed ArrayBufferLike (ArrayBuffer |
      // SharedArrayBuffer); it's always a plain ArrayBuffer here — File was
      // constructed from a fetched Uint8Array, never backed by a SAB.
      const ab = d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer;
      const { pcm, sampleRate } = parseWav(ab);
      return pcm.length ? { pcm, sampleRate } : null;
    } catch (e) {
      console.warn("[butler] Flite render failed", e);
      return null;
    }
  },
};
