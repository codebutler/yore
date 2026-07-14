// Post-fetch codemod for the vendored js-dos DOSBox glue (wdosbox.js).
//
// The stock emscripten glue hardcodes its SDL window-title hook to clobber
// the BROWSER tab's title:
//
//   setWindowTitle=function(title){document.title=title}
//
// That is wrong in pc's desktop-in-a-page: DOSBox calling SDL_WM_SetCaption
// (it emits a plain "DOSBox" caption at boot) would rename the whole browser
// tab. The window's OWN titlebar — the fake PC window — is what should reflect
// the engine, exactly like js/wasm-canvas.js `routeWindowTitle` does for
// DOOM/ScummVM. But wdosbox wraps everything in a `WDOSBOX` factory closure,
// so neither its `asmLibraryArg` import table nor this `setWindowTitle` local
// is reachable from globalThis — routeWindowTitle can't reach in. Instead we
// rewrite the hook in place to route through `Module["canvas"]` (the emulator
// canvas pc passes to `Dos()`) → its owning cb-window's `setTitle`, and never
// touch document.title. Self-contained: no cooperation from engine.js needed.
//
// This is a curl'd CDN snapshot with no build step, so a plain hand-edit would
// be silently undone by a re-fetch. Run this after fetching (see SOURCE.md).
// Idempotent: re-running on an already-patched file is a no-op.
//
// The owning window is found via `.closest(".tk-window")` — every window
// (including this one) mounts as a WindowSurface `.tk-window` div (the
// shell-migration epic deleted the old `<cb-window>` custom element
// entirely), so this matches unmodified.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const gluePath = join(dir, "wdosbox.js");

const NEEDLE = "setWindowTitle=function(title){document.title=title}";
// Route the SDL caption to the emulator canvas's owning window's titlebar;
// never write document.title (no owning window → no-op).
const REPLACEMENT =
  'setWindowTitle=function(title){try{var c=Module["canvas"];if(c){' +
  "var r=c.getRootNode&&c.getRootNode();var el=r&&r.host?r.host:c;" +
  'var w=el.closest&&el.closest(".tk-window");if(w&&w.setTitle){w.setTitle(title)}' +
  "}}catch(e){}}";

const src = readFileSync(gluePath, "utf8");

if (src.includes(REPLACEMENT)) {
  console.log("patch-glue: wdosbox.js already patched — nothing to do.");
  process.exit(0);
}

const count = src.split(NEEDLE).length - 1;
if (count !== 1) {
  console.error(
    `patch-glue: expected exactly 1 occurrence of the document.title hook, found ${count}. ` +
      "Upstream glue changed — re-check the setWindowTitle definition.",
  );
  process.exit(1);
}

writeFileSync(gluePath, src.replace(NEEDLE, REPLACEMENT));
console.log("patch-glue: routed wdosbox setWindowTitle → cb-window titlebar.");
