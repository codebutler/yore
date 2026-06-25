#!/usr/bin/env node
// patch-offthread-glue.mjs — post-build codemods applied to the MODULARIZE'd
// emscripten glue for the off-thread (PROXY_TO_PTHREAD) DOOM build. Run by
// vendor/doom/build.sh after emcc emits doom.js. These bake fixes into the glue
// that the app would otherwise have to apply at runtime — which is impossible
// under MODULARIZE (the glue internals live inside the factory closure, not on
// window). Usage: node patch-offthread-glue.mjs <path-to-doom.js>
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: patch-offthread-glue.mjs <doom.js>");
  process.exit(1);
}
let s = readFileSync(file, "utf8");

/** @param {string} name @param {string} from @param {string} to */
function replaceOne(name, from, to) {
  if (!s.includes(from)) {
    console.error(`patch-offthread-glue: PATTERN NOT FOUND for "${name}"`);
    process.exit(1);
  }
  s = s.replace(from, to);
  console.log(`patched: ${name}`);
}

// 1. Fake desktop size. SDL2 sizes the game window against the "desktop"
//    (emscripten_get_screen_size → screen.width/height). In a small/headless
//    browser that clamps the viewport to a quarter of the canvas. Report a
//    comfortably large fixed desktop so the full 640x480 window is used. (The
//    old main-thread build patched window.wasmImports at runtime; MODULARIZE
//    hides those, so bake it in.)
replaceOne(
  "emscripten_get_screen_size",
  "      HEAP32[((width)>>2)] = screen.width;\n      HEAP32[((height)>>2)] = screen.height;",
  "      HEAP32[((width)>>2)] = 1920;\n      HEAP32[((height)>>2)] = 1080;",
);

// 1b. Same fake desktop for the EM_ASM window.innerWidth/innerHeight thunks
//     (chocolate-doom's textscreen + SDL high-DPI/scale logic read these). A
//     small browser window otherwise scales the game viewport to a quarter of
//     the canvas.
replaceOne("innerWidth thunk", "() => { return window.innerWidth; },", "() => { return 1920; },");
replaceOne("innerHeight thunk", "() => { return window.innerHeight; },", "() => { return 1080; },");

// 1c. Resolve the canvas selector to Module.canvas. SDL's html5 helpers look
//     the canvas up via findEventTarget("#canvas") → document.querySelector,
//     which CANNOT see our canvas (it lives in the cb-window's shadow root). It
//     then can't read/set the canvas size, so the game renders at a default
//     small size in the corner. Short-circuit the canvas selectors to the
//     Module.canvas element. (Old build registered specialHTMLTargets at
//     runtime; MODULARIZE hides it.)
replaceOne(
  "findEventTarget canvas short-circuit",
  "  var findEventTarget = (target) => {\n      target = maybeCStringToJsString(target);\n      var domElement = specialHTMLTargets[target] || (typeof document != 'undefined' ? document.querySelector(target) : undefined);\n      return domElement;\n    };",
  "  var findEventTarget = (target) => {\n      target = maybeCStringToJsString(target);\n      if ((target === '#canvas' || target === 'canvas' || target === '#doom-canvas') && Module['canvas']) return Module['canvas'];\n      var domElement = specialHTMLTargets[target] || (typeof document != 'undefined' ? document.querySelector(target) : undefined);\n      return domElement;\n    };",
);

// 2. Ignore browser resizes. The game window is fixed; reacting to the desktop
//    resizing (the cb-window is not the browser) re-runs the clamp above and
//    shrinks the viewport. No-op the resize callback registration.
replaceOne(
  "emscripten_set_resize_callback_on_thread",
  '  return registerUiEventCallback(target, userData, useCapture, callbackfunc, 10, "resize", targetThread)',
  "  return 0; // pc: fixed game window — ignore browser resize",
);

// 3. Safe thread-crashed stub. During async pthread teardown a worker can run
//    one last queued op and hit this lazy stub after wasmExports is gone →
//    "is not a function". Make it a no-op when exports are unavailable.
replaceOne(
  "thread_crashed stub",
  "var __emscripten_thread_crashed = () => (__emscripten_thread_crashed = wasmExports['_emscripten_thread_crashed'])();",
  "var __emscripten_thread_crashed = () => { var f = (typeof wasmExports != 'undefined' && wasmExports) ? wasmExports['_emscripten_thread_crashed'] : null; if (f) { __emscripten_thread_crashed = f; return f(); } };",
);

// 4. Don't re-throw worker teardown exceptions. A worker terminated mid-flight
//    can throw while processing a queued message; re-throwing reaches the
//    worker's onerror and the desktop BSOD. thread_crashed (above) already did
//    emscripten's notification, so swallow.
replaceOne(
  "worker handleMessage catch",
  "    } catch(ex) {\n      __emscripten_thread_crashed();\n      throw ex;\n    }",
  "    } catch(ex) {\n      try { __emscripten_thread_crashed(); } catch {}\n      // pc: don't re-throw teardown stragglers (would trip the desktop BSOD)\n    }",
);

writeFileSync(file, s);
console.log("patch-offthread-glue: done");
