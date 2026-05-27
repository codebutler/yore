// SVOX Pico (the early-Android voice) as a single-threaded WebAssembly
// build via @echogarden/svoxpico-wasm. The default export is the
// emscripten module factory; svoxpico.wasm + the en-US lingware (.bin)
// sit beside this bundle and are loaded at runtime (the engine passes
// locateFile + fetches the lingware into the wasm FS). No worker / no
// SharedArrayBuffer — runs on a plain static host. Renders 16-bit PCM
// at 16000 Hz. SVOX Pico is Apache-2.0.
export { default as ModuleFactory } from "@echogarden/svoxpico-wasm";
