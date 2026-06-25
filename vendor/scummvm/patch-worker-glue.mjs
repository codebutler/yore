#!/usr/bin/env node
// Glue codemod for the ASYNCIFY-single-worker ScummVM build (#280). The module
// runs ENTIRELY inside a Web Worker (no PROXY_TO_PTHREAD), where there is no
// `document`, `window`, or `screen`. Three patches make SDL's emscripten glue
// worker-safe:
//   1. findEventTarget("#canvas") → Module.canvas (the transferred
//      OffscreenCanvas; we set `.id="canvas"` so the by-id size lookup
//      round-trips). No document in a worker.
//   2/3. emscripten_get_screen_size + the innerWidth/innerHeight EM_ASM thunks
//      read `screen.*` / `window.*`, which don't exist in a worker → fake a
//      fixed large desktop. (The game window follows the CANVAS, not the
//      desktop, so the value only bounds fullscreen.)
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2];
if (!file) { console.error("usage: codemod <scummvm.js>"); process.exit(1); }
let s = readFileSync(file, "utf8");
function one(name, from, to) {
  if (!s.includes(from)) { console.error("PATTERN NOT FOUND: " + name); process.exit(1); }
  s = s.replace(from, to);
  console.log("patched: " + name);
}
one("findEventTarget",
  "  var findEventTarget = (target) => {\n      target = maybeCStringToJsString(target);\n      var domElement = specialHTMLTargets[target] || (typeof document != 'undefined' ? document.querySelector(target) : undefined);\n      return domElement;\n    };",
  "  var findEventTarget = (target) => {\n      target = maybeCStringToJsString(target);\n      if ((target === '#canvas' || target === 'canvas') && Module['canvas']) return Module['canvas'];\n      var domElement = specialHTMLTargets[target] || (typeof document != 'undefined' ? document.querySelector(target) : undefined);\n      return domElement;\n    };");
one("emscripten_get_screen_size",
  "      HEAP32[((width)>>2)] = screen.width;\n      HEAP32[((height)>>2)] = screen.height;",
  "      HEAP32[((width)>>2)] = 1920;\n      HEAP32[((height)>>2)] = 1080;");
one("innerWidth thunk", "() => { return window.innerWidth; },", "() => { return 1920; },");
one("innerHeight thunk", "() => { return window.innerHeight; },", "() => { return 1080; },");
writeFileSync(file, s);
console.log("codemod: done");
