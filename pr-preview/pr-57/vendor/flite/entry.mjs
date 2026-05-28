// Flite (Festival Lite) diphone/clustergen voice for Butler. flite.wasm is
// a WASI command-line build (festvox/flite, BSD); we run it in-browser via
// the pure-JS @bjorn3/browser_wasi_shim — set argv + a virtual FS, run, and
// read the WAV it writes. This bundle re-exports the WASI shim; flite.wasm
// sits beside it and is fetched + compiled by the engine. ~21MB wasm
// (voices + lexicon are compiled in), loaded once then fully offline.
export {
  WASI, WASIProcExit, File, OpenFile, PreopenDirectory, ConsoleStdout, Directory,
} from "@bjorn3/browser_wasi_shim";
