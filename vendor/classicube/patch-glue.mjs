// Post-build codemod for the MODULARIZE'd ClassiCube glue (run by build.sh
// after emcc). ClassiCube resolves its canvas through emscripten's
// findEventTarget("#canvas"), which normally does specialHTMLTargets[target] ||
// document.querySelector(target) — neither of which can see a canvas inside a
// cb-window's shadow root. Under MODULARIZE the internals live in the factory
// closure (not on window), so js/wasm-canvas.js's global specialHTMLTargets
// registration can't reach them. Instead — exactly like DOOM's off-thread glue
// patch — we teach findEventTarget to resolve the canvas selectors straight to
// Module.canvas (the app sets it from the config, so it's available before the
// first frame; timing-independent). The transform-free getBoundingClientRect
// fix is applied app-side in engine.js on the canvas element itself.
import { readFileSync, writeFileSync } from "node:fs";

const path = process.argv[2];
if (!path) {
  console.error("usage: node patch-glue.mjs <ClassiCube.js>");
  process.exit(1);
}
let src = readFileSync(path, "utf8");

const anchor =
  "var findEventTarget=target=>{target=maybeCStringToJsString(target);var domElement=specialHTMLTargets[target]||(typeof document!=\"undefined\"?document.querySelector(target):null);return domElement};";
const replacement =
  "var findEventTarget=target=>{target=maybeCStringToJsString(target);" +
  "var cc=Module[\"canvas\"];" +
  "if(cc&&(target===\"#canvas\"||target===\"canvas\"||target===cc.id||target===\"#\"+cc.id))return cc;" +
  "var domElement=specialHTMLTargets[target]||(typeof document!=\"undefined\"?document.querySelector(target):null);return domElement};";

if (!src.includes(anchor)) {
  console.error("patch-glue: findEventTarget anchor not found (build changed?)");
  process.exit(1);
}
src = src.replace(anchor, replacement);
writeFileSync(path, src);
console.log("patch-glue: findEventTarget → Module.canvas for shadow-DOM lookup");
