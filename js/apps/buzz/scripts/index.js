// Scripts registry for the Buddies app. Owns the set of loaded scripts,
// their VMs, and the lifecycle hooks the app calls (init on launch,
// dispose on quit).
//
// Step 1: a single hard-coded test script that proves the runtime + the
// prelude + the bridge all wire together end-to-end. Subsequent steps
// add event dispatch (text/join/part), alias interception, the VFS scan,
// the console window, and the Scripts menu.

import { loadScript } from "./runtime.js";

const scripts = new Map(); // name -> ScriptInstance

const TEST_SCRIPT = `Sys.print("scripting runtime: ok")`;

let initialized = false;

export async function init() {
  if (initialized) return;
  initialized = true;
  try {
    const inst = await loadScript("test.wren", TEST_SCRIPT);
    scripts.set("test.wren", inst);
  } catch (e) {
    console.error("[Buddies] script init failed:", e);
  }
}

export function dispose() {
  for (const s of scripts.values()) {
    try {
      s.dispose();
    } catch {
      /* ignore */
    }
  }
  scripts.clear();
  initialized = false;
}
