// DECtalk — the classic '90s Klatt voice ("Perfect Paul", the Hawking
// voice) as a single-threaded WebAssembly build via @dectalk/dectalk.
// ttsapi.js is the emscripten module factory; DECtalkMini.wasm sits beside
// this bundle and is fetched at runtime (the engine passes an explicit
// locateFile). No worker / no SharedArrayBuffer, so it runs on a plain
// static host, and is fully offline once the wasm has loaded.
import ModuleFactory from "@dectalk/dectalk/ttsapi.js";
export { ModuleFactory };
