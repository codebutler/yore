// Scripts registry for the Buzz app. Owns the set of loaded scripts,
// their VMs, and the lifecycle hooks the app calls (init on launch,
// dispose on quit). Subscribes to every joined room once via
// onAnyRoomEvent and fans inbound chat events out to every loaded
// script's Wren VM through runtime.fire().
//
// Step 2: events (text + join). The test script registers handlers
// that print on incoming text and joins; subsequent steps add alias
// interception, the VFS scan, the console window, and the menu.

import { loadScript, setEvent, clearEvent, setAlias, clearAlias } from "./runtime.js";
import { onAnyRoomEvent } from "../rooms.js";
import { noteLoaded, noteUnloaded, resetForReload, showConsole } from "./console.js";

export { showConsole };

const scripts = new Map(); // name -> ScriptInstance

const TEST_SCRIPT = `
Chat.on("text") {
  Sys.print("text in " + Chat.chan + " from " + Chat.nick + ": " + Chat.text)
}
Chat.on("join") {
  Sys.print(Chat.nick + " joined " + Chat.chan)
}
Chat.alias("echo") {
  Sys.print("ECHO " + Chat.chan + " arg0=" + Chat.arg(0) + " count=" + Chat.argCount.toString)
}
Sys.print("scripting runtime: ok (step 3)")
`;

let initialized = false;
let unsubRooms = null;

export async function init() {
  if (initialized) return;
  initialized = true;
  try {
    const inst = await loadScript("test.wren", TEST_SCRIPT);
    scripts.set("test.wren", inst);
    noteLoaded();
  } catch (e) {
    console.error("[Buzz] script init failed:", e);
  }
  unsubRooms = onAnyRoomEvent(handleRoomEvent);
}

export function dispose() {
  if (unsubRooms) {
    unsubRooms();
    unsubRooms = null;
  }
  for (const s of scripts.values()) {
    try {
      s.dispose();
      noteUnloaded();
    } catch {
      /* ignore */
    }
  }
  scripts.clear();
  resetForReload();
  initialized = false;
}

// Map a rooms.js event onto a script event name. Returns null if the
// event should not fire (own messages, non-join system events, etc.).
function mapEvent(slug, event, data) {
  if (event === "message") {
    // Outbound own messages also emit "message" with fromSelf: true —
    // skip those so a "Chat.on('text') { Chat.msg(...) }" handler can't
    // trivially infinite-loop on itself. Matches mIRC convention.
    if (data?.fromSelf) return null;
    return {
      kind: "text",
      chan: slug,
      nick: data?.screenName ?? "",
      text: data?.body?.text ?? "",
    };
  }
  if (event === "system" && data?.kind === "joined") {
    return {
      kind: "join",
      chan: slug,
      nick: data?.screenName ?? "",
      text: "",
    };
  }
  if (event === "system" && data?.kind === "left") {
    return {
      kind: "part",
      chan: slug,
      nick: data?.screenName ?? "",
      text: "",
    };
  }
  return null;
}

async function handleRoomEvent(slug, event, data) {
  const evt = mapEvent(slug, event, data);
  if (!evt) return;
  setEvent(evt);
  try {
    for (const s of scripts.values()) {
      try {
        await s.fire(evt.kind);
      } catch (e) {
        console.error(`[Buzz] script ${s.name} fire(${evt.kind}) failed:`, e);
      }
    }
  } finally {
    clearEvent();
  }
}

// Parse `/name arg1 arg2 ...` from a composer line. Whitespace split for
// step 3; quoted-string handling can layer on later if scripts need it.
function parseAlias(text) {
  if (!text.startsWith("/")) return null;
  const trimmed = text.slice(1).trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  return { name: parts[0], args: parts.slice(1) };
}

/**
 * Composer pre-send hook. If `text` looks like `/foo args` and any loaded
 * script claims `foo` as an alias, the first matching script runs and we
 * return true so the caller can swallow the literal send. Otherwise
 * returns false and the caller sends normally.
 */
export async function maybeRunAlias(chan, text) {
  const parsed = parseAlias(text);
  if (!parsed) return false;
  let script = null;
  for (const s of scripts.values()) {
    if (s.aliases.has(parsed.name)) {
      script = s;
      break;
    }
  }
  if (!script) return false;
  setAlias({ chan, args: parsed.args });
  try {
    await script.runAlias(parsed.name);
  } catch (e) {
    console.error(`[Buzz] alias /${parsed.name} failed:`, e);
  } finally {
    clearAlias();
  }
  return true;
}
