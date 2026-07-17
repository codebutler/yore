// Pure droplet helpers — naming, id mapping, and handler detection for
// Wren droplets (a `.wren` file in /Home/Library/Scripts/Droplets/ that
// the registry surfaces as a launchable pseudo-app — see issue #60 and
// docs/cross-app-scripting.md §17).
//
// LEAF MODULE: no vfs/registry/DOM imports, so it loads headless under
// `bun test`. The runtime side (registration, VM, console window) lives
// in js/scripting/droplets.js.

export const DROPLETS_DIR = "/Home/Library/Scripts/Droplets";

export const DROPLET_ID_PREFIX = "droplet:";

// "AutoOrganize.wren" → "AutoOrganize". Non-.wren names pass through
// unchanged (callers filter on extension before registering).
export function dropletStem(name: unknown) {
  const base = String(name || "");
  return base.toLowerCase().endsWith(".wren") ? base.slice(0, -5) : base;
}

// Registry id for a droplet. The colon can't collide with regular app
// ids (manifest ids are bare words) and never matches a URL scheme
// (RFC 3986 schemes can't contain ":"), so the implicit scheme claim in
// url-schemes.js is inert for these ids.
export function dropletIdForStem(stem: string) {
  return DROPLET_ID_PREFIX + stem;
}

export function isDropletId(id: string) {
  return typeof id === "string" && id.startsWith(DROPLET_ID_PREFIX);
}

// True for a VFS entry that should ROUTE to the droplet runner on
// open/drop: either the registry's synthesized .app entry for a droplet,
// or a .wren record whose creator was stamped to its droplet id by
// "Save as Droplet". A plain .wren with creator "scribe" stays an
// editor document (double-click → Scribe) even inside the Droplets dir.
interface DropletEntry {
  path?: string;
  type?: string;
  label?: string;
  name?: string;
  appId?: string;
  creator?: string;
}

export function isDropletEntry(entry: DropletEntry) {
  if (!entry) return false;
  if (entry.appId && isDropletId(entry.appId)) return true;
  if (entry.type === "wren" && entry.creator && isDropletId(entry.creator)) return true;
  return false;
}

// The droplet id an entry routes to, or null.
export function dropletIdForEntry(entry: DropletEntry) {
  if (!entry) return null;
  if (entry.appId && isDropletId(entry.appId)) return entry.appId;
  if (entry.type === "wren" && entry.creator && isDropletId(entry.creator)) return entry.creator;
  return null;
}

// Scan the script source for the standard event handlers the runner
// dispatches to — `class Main` statics. Static source analysis (not VM
// reflection — Wren has no respondsTo for statics) keeps detection
// cheap and lets the manifest be generated without booting a VM.
const HANDLER_RE = {
  onRun: /^\s*static\s+onRun\s*\(\s*\)/m,
  onOpen: /^\s*static\s+onOpen\s*\(\s*[A-Za-z_][A-Za-z0-9_]*\s*\)/m,
  onIdle: /^\s*static\s+onIdle\s*\(\s*\)/m,
  onQuit: /^\s*static\s+onQuit\s*\(\s*\)/m,
};

export function detectHandlers(source: unknown) {
  const src = String(source || "");
  const hasMain = /^\s*class\s+Main\b/m.test(src);
  return {
    onRun: hasMain && HANDLER_RE.onRun.test(src),
    onOpen: hasMain && HANDLER_RE.onOpen.test(src),
    onIdle: hasMain && HANDLER_RE.onIdle.test(src),
    onQuit: hasMain && HANDLER_RE.onQuit.test(src),
  };
}
