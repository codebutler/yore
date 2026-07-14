// patch-es6-glue.mjs — post-build codemod for the emitted qemu-system-*.js
// emscripten glue (same pattern as vendor/doom/patch-offthread-glue.mjs).
//
// The engine is loaded from a Blob object-URL inside a module worker (the
// Machines qemu backend reads it off a mounted disc package — there is no
// served http URL for it). Emscripten 3.1.50's EXPORT_ES6 glue computes the
// wasm fallback URL with `new URL("<name>.wasm", import.meta.url)` at factory
// evaluation time; with a blob: base that constructor THROWS ("Invalid URL"),
// killing the pthread-side factory run even though the pthread never fetches
// the wasm (it receives the compiled module via postMessage). Wrap the
// construction in a try/catch falling back to the bare filename (resolved by
// Module.locateFile when it matters, never used on the pthread path).
//
//   node vendor/qemu/patch-es6-glue.mjs <path-to-emitted.js>
import { readFileSync, writeFileSync } from "node:fs";

const path = process.argv[2];
if (!path) {
  console.error("usage: node patch-es6-glue.mjs <qemu-system-*.js>");
  process.exit(2);
}
const src = readFileSync(path, "utf8");
const re = /wasmBinaryFile=new URL\("([^"]+\.wasm)",import\.meta\.url\)\.href/;
const m = src.match(re);
if (!m) {
  if (src.includes("/* es6-glue patched */")) {
    console.log("already patched:", path);
    process.exit(0);
  }
  console.error("anchor not found — emscripten output changed; update this codemod");
  process.exit(1);
}
const patched = src.replace(
  re,
  `wasmBinaryFile=/* es6-glue patched */(()=>{try{return new URL("${m[1]}",import.meta.url).href}catch(e){return "${m[1]}"}})()`,
);
writeFileSync(path, patched);
console.log("patched", path);
