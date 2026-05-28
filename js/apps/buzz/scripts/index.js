// Scripts registry for the Buzz app. Owns the set of loaded scripts,
// their VMs, and the lifecycle hooks the app calls (init on launch,
// dispose on quit). Subscribes to every joined room once via
// onAnyRoomEvent and fans inbound chat events out to every loaded
// script's Wren VM through runtime.fire(), plus intercepts composer
// /alias lines via maybeRunAlias().
//
// On init, ensures /Home/Library/Buzz/Scripts/ exists and seeds it
// with starter scripts if empty; subsequent launches keep whatever
// the user has put there. reload() disposes every VM and re-scans —
// triggered by the menu in step 6 or programmatically.

import * as vfs from "../../../vfs/index.js";
import { loadScript, setEvent, clearEvent, setAlias, clearAlias } from "./runtime.js";
import { onAnyRoomEvent } from "../rooms.js";
import { append as consoleAppend, noteLoaded, noteUnloaded, resetForReload, showConsole } from "./console.js";
import { SEED_SCRIPTS } from "./seed.js";

export { showConsole };

export const SCRIPTS_DIR = "/Home/Library/Buzz/Scripts";
const DISABLED_KEY = "cb.buzz.disabledScripts";

function getDisabledSet() {
  try {
    return new Set(JSON.parse(localStorage.getItem(DISABLED_KEY) || "[]"));
  } catch {
    return new Set();
  }
}

function saveDisabledSet(set) {
  try {
    localStorage.setItem(DISABLED_KEY, JSON.stringify([...set]));
  } catch {
    /* ignore — Safari private mode, quota, etc. */
  }
}

/** Lists every .wren file in the scripts dir with its loaded/enabled state. */
export async function listScripts() {
  const entries = await vfs.list(SCRIPTS_DIR);
  const disabled = getDisabledSet();
  return entries
    .filter((e) => e.type !== "folder" && e.name.endsWith(".wren"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({
      name: e.name,
      path: e.path,
      enabled: !disabled.has(e.name),
      loaded: scripts.has(e.name),
    }));
}

/** Flip enable/disable for a script. Persists across reloads and re-scans. */
export async function setEnabled(name, enabled) {
  const set = getDisabledSet();
  if (enabled) set.delete(name);
  else set.add(name);
  saveDisabledSet(set);
  await reload();
}

const scripts = new Map(); // filename -> ScriptInstance

let initialized = false;
let unsubRooms = null;

export async function init() {
  if (initialized) return;
  initialized = true;
  try {
    await ensureSeedScripts();
    await scan();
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

export async function reload() {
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
  try {
    await scan();
  } catch (e) {
    console.error("[Buzz] script reload failed:", e);
  }
}

async function ensureDirChain(path) {
  const parts = path.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    await vfs.mkdir(cur);
  }
}

async function ensureSeedScripts() {
  await ensureDirChain(SCRIPTS_DIR);
  const existing = await vfs.list(SCRIPTS_DIR);
  if (existing.length > 0) return;
  for (const [filename, source] of Object.entries(SEED_SCRIPTS)) {
    await vfs.write(`${SCRIPTS_DIR}/${filename}`, { type: "note", body: source });
  }
}

async function scan() {
  const entries = await vfs.list(SCRIPTS_DIR);
  const wrenFiles = entries
    .filter((e) => e.type !== "folder" && e.name.endsWith(".wren"))
    .sort((a, b) => a.name.localeCompare(b.name));
  const disabled = getDisabledSet();
  for (const entry of wrenFiles) {
    if (disabled.has(entry.name)) {
      consoleAppend(entry.name, "(disabled)");
      continue;
    }
    try {
      const blob = await vfs.readBlob(entry.path);
      const source = await blob.text();
      const inst = await loadScript(entry.name, source);
      scripts.set(entry.name, inst);
      noteLoaded();
      consoleAppend(entry.name, "(loaded)");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      consoleAppend(entry.name, `load failed: ${msg}`, true);
    }
  }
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
