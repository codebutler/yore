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

import { YoreError } from "../../../sdk/std/errors.ts";
import { alertDialog, type DialogParent } from "../../../sdk/system/dialog.ts";
import * as vfs from "../../../sdk/system/files.ts";
import { checkMayStart, mayStart, programDigest } from "../../../sdk/system/scripting.ts";
import { loadScript } from "./runtime.ts";
import {
  append as consoleAppend,
  noteLoaded,
  noteUnloaded,
  noteWaiting,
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

// The disabled-script-list (file names and text digests) persistence contract this module needs — backed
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

/** A script file and what it may do: "on" runs, "off" the user switched off,
 *  "waiting" was not written here and nobody has allowed it yet, "never" has
 *  the user's saved Never. */
interface ScriptFile {
  readonly name: string;
  readonly path: string;
  readonly source: string;
  readonly digest: string;
  readonly state: "on" | "off" | "waiting" | "never";
}

/** The texts allowed Once, for as long as Buzz runs. */
const allowedOnce = new Set<string>();

/** Whether `source` may run without a question. The starter scripts are ours,
 *  whatever file they are in. */
async function stateOf(source: string, digest: string): Promise<"on" | "waiting" | "never"> {
  if (allowedOnce.has(digest) || Object.values(SEED_SCRIPTS).includes(source)) return "on";
  const answer = await mayStart({ text: source });
  return answer === "yes" ? "on" : answer === "ask" ? "waiting" : "never";
}

/** Every .wren file in the scripts folder, with the text it has now. A script
 *  is known by its text and not by its name: one that another file was put in
 *  the place of is a new one. Switched off holds for both. */
async function scriptFiles(): Promise<ScriptFile[]> {
  const entries: WrenFileEntry[] = (await vfs.list(scriptsDir())) as WrenFileEntry[];
  const files = entries
    .filter((e) => e.type !== "folder" && e.name.endsWith(".wren"))
    .sort((a, b) => a.name.localeCompare(b.name));
  const texts = await vfs.readTexts(files.map((file) => file.path));
  const off = getDisabledSet();
  return Promise.all(
    files.map(async ({ name, path }, i) => {
      const source = texts[i] ?? "";
      const digest = await programDigest(source);
      const state = off.has(name) || off.has(digest) ? "off" : await stateOf(source, digest);
      return { name, path, source, digest, state };
    }),
  );
}

/** Lists every script with whether it runs. */
export async function listScripts() {
  return (await scriptFiles()).map(({ name, path, state }) => ({
    name,
    path,
    enabled: state === "on",
    loaded: scripts.has(name),
  }));
}

/** Switch a script on or off. Kept across reloads. Switching on one that was
 *  not written here asks the user first, in `parent`; it stays waiting unless
 *  they agree. */
export async function setEnabled(name: string, enabled: boolean, parent: DialogParent = null) {
  const file = (await scriptFiles()).find((f) => f.name === name);
  if (!file) return;
  const off = getDisabledSet();
  if (enabled) {
    if ((await stateOf(file.source, file.digest)) !== "on") {
      try {
        await checkMayStart({ kind: "script", name, path: file.path, text: file.source, parent });
      } catch (error) {
        // Their own answer just now needs no message; an earlier Never does.
        if (!(error instanceof YoreError && error.code === "CANCELLED"))
          await alertDialog(error instanceof Error ? error.message : String(error), {
            title: "Run Script",
            parent,
          });
        return;
      }
      allowedOnce.add(file.digest);
    }
    off.delete(name);
    off.delete(file.digest);
  } else {
    off.add(name);
    off.add(file.digest);
  }
  saveDisabledSet(off);
  await reload();
}

const scripts = new Map<string, Awaited<ReturnType<typeof loadScript>>>(); // filename -> ScriptInstance

let initialized = false;
/** Grows when the scripts are let go: a scan under way then stops. */
let generation = 0;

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
  generation++;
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
  allowedOnce.clear();
  setScriptVMs(scripts);
  disposeConsole();
  resetForReload();
  initialized = false;
  await Promise.all(retirements);
}

export async function reload() {
  const mine = ++generation;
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
  // Another reload, or Buzz quitting, came meanwhile.
  if (mine !== generation) return;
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
  const mine = generation;
  for (const { name, path, source, state } of await scriptFiles()) {
    if (mine !== generation) return;
    if (state === "off") {
      consoleAppend(name, "(disabled)");
      continue;
    }
    if (state === "waiting") {
      noteWaiting();
      consoleAppend(name, "(waiting: tick it in the Scripts menu to run it)");
      continue;
    }
    if (state === "never") {
      consoleAppend(name, "(not run: Settings ▸ Security says never)");
      continue;
    }
    try {
      const folder = path.slice(0, path.lastIndexOf("/"));
      const inst = await loadScript(name, source, requestAttentionForChannel, folder);
      if (mine !== generation) {
        await inst.dispose();
        return;
      }
      scripts.set(name, inst);
      setScriptVMs(scripts);
      noteLoaded();
      // Not waited for: one that loops here does not hold up the next.
      void inst.loaded.then(
        () => {
          if (scripts.get(name) === inst) consoleAppend(name, "(loaded)");
        },
        () => {}, // Its VM ended first, which has been said.
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      consoleAppend(name, `load failed: ${msg}`, true);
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
