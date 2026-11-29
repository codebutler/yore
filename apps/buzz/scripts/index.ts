// Scripts registry for the Buzz app. Owns the set of loaded scripts,
// their VMs, and the lifecycle hooks the app calls (init on launch,
// dispose on quit), plus intercepts composer /alias lines via
// maybeRunAlias(). Inbound chat events don't pass through here — rooms.js
// emits them on the system bus (buzz.text / buzz.join / buzz.part) and
// each script VM's stdlib Bus bridge delivers them straight to the
// Chat.on handler closures.
//
// On init, ensures /Home/Library/buzz/Scripts/ exists and seeds it
// with starter scripts if empty; subsequent launches keep whatever
// the user has put there. reload() disposes every VM and re-scans —
// triggered by the menu in step 6 or programmatically.
//
// DOM-free: storage (localStorage-backed, disabled-script list) and the
// Chat.flash window-attention seam are both injected by the app at init
// time, decoupling this module from localStorage/window handles so it can
// live in tsconfig.nodom.json.

import * as vfs from "../../../sdk/system/files.ts";
import { loadScript } from "./runtime.ts";
import {
  append as consoleAppend,
  noteLoaded,
  noteUnloaded,
  resetForReload,
  disposeConsole,
  showConsole,
  setScriptVMs,
} from "./console.ts";
import { SEED_SCRIPTS } from "./seed.ts";
import { parseAlias } from "./parse-alias.ts";

export { showConsole };

/** Where the chat scripts live: Buzz's data folder. */
export function scriptsDir(): string {
  return `${vfs.appDataFolder("buzz")}/Scripts`;
}

// The disabled-script-list persistence contract this module needs — backed
// by localStorage in practice, but injected at init() so this module never
// names localStorage itself (apps/buzz/index.ts builds the real
// implementation over sdk/platform/storage.ts's capability).
export interface ScriptsStorage {
  getDisabled(): Set<unknown>;
  saveDisabled(set: Set<unknown>): void;
}

// vfs.list()'s entries, narrowed to the fields this module actually reads —
// vfs/index.js is untyped JS, so this is a local, honest interface for that
// boundary (same posture as surf/store.ts's own FileEntry).
interface WrenFileEntry {
  type: string;
  name: string;
  path: string;
}

// Injected at init time — allows this module to stay DOM-free.
let storage: ScriptsStorage;
let requestAttentionForChannel: (chan: string) => void;

function getDisabledSet() {
  return storage.getDisabled();
}

function saveDisabledSet(set: Set<unknown>) {
  storage.saveDisabled(set);
}

/** Lists every .wren file in the scripts dir with its loaded/enabled state. */
export async function listScripts() {
  const entries: WrenFileEntry[] = (await vfs.list(scriptsDir())) as WrenFileEntry[];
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
export async function setEnabled(name: unknown, enabled: boolean) {
  const set = getDisabledSet();
  if (enabled) set.delete(name);
  else set.add(name);
  saveDisabledSet(set);
  await reload();
}

const scripts = new Map<string, Awaited<ReturnType<typeof loadScript>>>(); // filename -> ScriptInstance

let initialized = false;

export async function init(
  scriptStorage: ScriptsStorage,
  requestAttentionForChannelCb: (chan: string) => void,
) {
  if (initialized) return;
  storage = scriptStorage;
  requestAttentionForChannel = requestAttentionForChannelCb;
  initialized = true;
  try {
    await ensureSeedScripts();
    await scan();
  } catch (e) {
    console.error("[Buzz] script init failed:", e);
  }
}

export async function dispose() {
  const retirements: Promise<void>[] = [];
  for (const s of scripts.values()) {
    try {
      retirements.push(s.dispose().catch(() => {}));
      noteUnloaded();
    } catch {
      /* ignore */
    }
  }
  scripts.clear();
  setScriptVMs(scripts);
  disposeConsole();
  resetForReload();
  initialized = false;
  await Promise.all(retirements);
}

export async function reload() {
  const retirements: Promise<void>[] = [];
  for (const s of scripts.values()) {
    try {
      retirements.push(s.dispose().catch(() => {}));
      noteUnloaded();
    } catch {
      /* ignore */
    }
  }
  scripts.clear();
  setScriptVMs(scripts);
  resetForReload();
  await Promise.all(retirements);
  try {
    await scan();
  } catch (e) {
    console.error("[Buzz] script reload failed:", e);
  }
}

async function ensureDirChain(path: string) {
  const parts = path.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    await vfs.mkdir(cur);
  }
}

async function ensureSeedScripts() {
  await ensureDirChain(scriptsDir());
  const existing = await vfs.list(scriptsDir());
  if (existing.length > 0) return;
  for (const [filename, source] of Object.entries(SEED_SCRIPTS)) {
    await vfs.write(`${scriptsDir()}/${filename}`, { type: "note", body: source });
  }
}

async function scan() {
  const entries: WrenFileEntry[] = (await vfs.list(scriptsDir())) as WrenFileEntry[];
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
      const inst = await loadScript(entry.name, source, requestAttentionForChannel);
      scripts.set(entry.name, inst);
      setScriptVMs(scripts);
      noteLoaded();
      consoleAppend(entry.name, "(loaded)");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      consoleAppend(entry.name, `load failed: ${msg}`, true);
    }
  }
}

/**
 * Composer pre-send hook for outgoing text. Runs every loaded script's
 * transform chain (in load order) over `text`; each script sees the prior
 * one's output. Returns the rewritten string, or null if any transform
 * cancelled the send (mIRC /halt). Only the local user's non-alias sends
 * pass through here — script-generated Chat.msg output is never transformed.
 */
export async function applyTransforms(chan: string, text: string) {
  let out = text;
  for (const s of scripts.values()) {
    if (!s.hasTransforms) continue;
    try {
      const transformed = await s.applyTransform(chan, out);
      if (transformed === null) return null;
      out = transformed;
    } catch (e) {
      console.error(`[Buzz] transform in ${s.name} failed:`, e);
      continue;
    }
  }
  return out;
}

/**
 * Composer pre-send hook. If `text` looks like `/foo args` and any loaded
 * script claims `foo` as an alias, the first matching script runs and we
 * return true so the caller can swallow the literal send. Otherwise
 * returns false and the caller sends normally.
 */
export async function maybeRunAlias(chan: string, text: string) {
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
  try {
    await script.runAlias(parsed.name, chan, parsed.args);
  } catch (e) {
    console.error(`[Buzz] alias /${parsed.name} failed:`, e);
  }
  return true;
}
