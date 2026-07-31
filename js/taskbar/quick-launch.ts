// Quick Launch strip — Win98-style pinned-app launchers between the
// start button and the task buttons.
//
// Pins live in /Home/Library/Launcher as regular alias entries; their
// `ordinal` field is the left-to-right sort key (gap = 100). Same VFS
// subscription / re-render model as js/desktop/index.js.

import {
  list as vfsList,
  stat as vfsStat,
  patch as vfsPatch,
  remove as vfsRemove,
  resolveAlias,
  mkAlias as vfsMkAlias,
  subscribe as vfsSubscribe,
} from "../vfs/index.ts";
import { APPS, loadAppModule, openApp } from "../app-registry.ts";
import { openEntry, type OpenableEntry } from "../file-opener.ts";
import { paintGlyph, glyphForEntry, glyphForApp } from "../icon-glyph.ts";
import type { GlyphSpec } from "../icon-glyph.ts";

import { wireDragReorder } from "./drag-reorder.ts";
import { createQuickLaunchIcon } from "./elements.ts";
import type { MenuItem } from "../../sdk/gui/menu.ts";

// Dynamic import: this module is statically imported by main.js (via
// js/taskbar/index.js — part of the pre-swControlled boot graph), so a
// static import of the .ts engine would break the first uncontrolled page
// load — see main.js's `swControlled` comment.
function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

const PIN_DIR = "/Home/Library/Launcher";
const REORDER_MIME = "application/x-yore-ql-reorder";

let stripEl: Element | null = null;

// The slice of a Launcher-dir VFS entry this module reads (vfs list/stat
// return loosely-typed records — this is the structural shape we rely on).
interface PinEntry {
  type?: string;
  name?: string;
  label?: string;
  path: string;
  // (A stored pin icon may be a literal null at runtime — every read here is
  // truthiness-guarded, so the narrower optional type keeps glyphForEntry's
  // GlyphEntry shape satisfied.)
  icon?: GlyphSpec;
  target?: string;
  appId?: string;
  ordinal?: number;
}

// A quick-launch icon element, with the leave-animation guard expando.
type QlIconEl = HTMLElement & { _leaving?: boolean };

// Structural view over the app registry for string indexing (APPS is a huge
// literal union — same pattern as glyphForApp in js/icon-glyph.ts).
const appsById = APPS as Record<string, { label?: string } | undefined>;

// Resolve a pin's alias chain once to figure out what to launch and
// which glyph to draw. Returns { entry, glyph, appId } or null when
// the chain is broken (target was deleted).
async function resolvePin(pinEntry: PinEntry) {
  try {
    const target = (await resolveAlias(pinEntry.path)) as PinEntry | null;
    if (!target) return null;
    // Pin can override the inherited icon explicitly; otherwise prefer
    // the target's own icon, then its launcher icon (apps), then the
    // shared cascade. Same precedence the desktop uses for aliases.
    const glyph = pinEntry.icon || glyphForApp(target.appId ?? "") || glyphForEntry(target);
    return { entry: target, glyph, appId: target.appId || null };
  } catch {
    return null;
  }
}

function tooltipFor(pinEntry: PinEntry) {
  // Strip trailing extensions like ".app" so the tooltip reads as the
  // human name, not "Notes.app".
  const name = pinEntry.label || pinEntry.name || "";
  return name.replace(/\.(app|wp|sav)$/, "");
}

async function rebuild() {
  if (!stripEl) return;
  const strip = stripEl;
  const entries = (await vfsList(PIN_DIR)) as PinEntry[];
  entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));

  const resolved = [];
  for (const e of entries) {
    const r = await resolvePin(e);
    resolved.push({ pin: e, resolved: r });
  }

  // Toggle the empty-state class so the strip collapses to zero width
  // (matches <yore-tray>'s .is-empty behavior).
  strip.classList.toggle("is-empty", resolved.length === 0);

  // Diff: existing icons keyed by pin path.
  const have = new Map<string | undefined, QlIconEl>();
  for (const el of strip.querySelectorAll<QlIconEl>("yore-quick-launch-icon")) {
    have.set(el.dataset.pinPath, el);
  }
  const want = new Set<string>();
  for (const { pin, resolved: r } of resolved) {
    want.add(pin.path);
    let el = have.get(pin.path);
    if (!el) {
      const fresh: QlIconEl = createQuickLaunchIcon();
      el = fresh;
      el.dataset.pinPath = pin.path;
      // Skip the .entering slide-in during the initial bootstrap render
      // so seeded pins paint in place. tray.js takes the same approach
      // via .bootstrapping + finishBootstrap's double-rAF.
      const animate = !strip.classList.contains("bootstrapping");
      if (animate) {
        el.classList.add("entering");
        requestAnimationFrame(() => fresh.classList.remove("entering"));
      }
      strip.appendChild(el);
      wireIcon(el);
    } else {
      // Keep DOM order in sync with ordinal order (drag-reorder rewrites
      // ordinals; we re-append in iteration order here).
      strip.appendChild(el);
    }
    el.dataset.tooltip = tooltipFor(pin);
    el.classList.toggle("is-broken", !r);

    const glyphHost = el.querySelector<HTMLElement>(".yore-ql-glyph");
    if (!glyphHost) continue;
    glyphHost.replaceChildren();
    if (r && r.glyph) {
      paintGlyph(glyphHost, r.glyph);
    } else {
      const ph = document.createElement("div");
      ph.className = "yore-ql-broken";
      glyphHost.appendChild(ph);
    }
  }
  // Leave animation: shrink to zero width + fade, then yank the DOM.
  // _leaving flag guards against the diff retriggering mid-transition.
  for (const [path, el] of have) {
    if (path !== undefined && want.has(path)) continue;
    if (el._leaving) continue;
    el._leaving = true;
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 200);
  }
}

function wireIcon(el: HTMLElement) {
  el.addEventListener("click", async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    // If the icon was clicked while hosted inside the Start menu (mobile),
    // dismiss the menu so the launched window has the foreground.
    if (el.closest("yore-start-menu, .yore-start-menu")?.classList.contains("open")) {
      document.dispatchEvent(new CustomEvent("yore-start:close"));
    }
    const pinPath = el.dataset.pinPath;
    if (!pinPath) return;
    const pin = (await vfsStat(pinPath)) as PinEntry | null;
    if (!pin) return;
    const r = await resolvePin(pin);
    if (!r) return; // broken — silent for now
    // Quick Launch is a pure launcher — show only, never toggle. Clicking
    // a pinned app whose window is already open is a no-op (or a focus,
    // depending on the app's show() impl), never a close.
    if (r.appId && appsById[r.appId]) {
      const mod = await loadAppModule(r.appId);
      mod.show?.();
      return;
    }
    openEntry(r.entry as OpenableEntry);
  });

  el.addEventListener("contextmenu", async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const pinPath = el.dataset.pinPath;
    if (!pinPath) return;
    const pin = (await vfsStat(pinPath)) as PinEntry | null;
    if (!pin) return;
    const r = await resolvePin(pin);
    const items: MenuItem[] = [];
    if (r) {
      items.push({
        label: "Open",
        action: () => {
          if (r.appId && appsById[r.appId]) openApp(r.appId);
          else openEntry(r.entry as OpenableEntry);
        },
      });
      items.push({ separator: true });
    }
    items.push({ label: "Unpin from Taskbar", action: () => unpinFromQuickLaunch(pinPath) });
    openContextMenu(ev.clientX, ev.clientY, items);
  });

  // Drag-reorder within the strip — shared taskbar helper (js/taskbar/
  // drag-reorder.js), the same vertical drop-indicator + half-of-target
  // after-semantics the task-button strip uses.
  wireDragReorder(el, {
    strip: () => stripEl,
    mime: REORDER_MIME,
    itemSelector: "yore-quick-launch-icon",
    getId: (node) => node.dataset.pinPath ?? "",
    onReorder: (srcPath, refPath, after) => {
      reorder(srcPath, refPath, after);
    },
  });
}

// Move `srcPath` so it lands before (or after) `refPath`, then give it an
// ordinal between its new neighbors. The `after` flag (from which half of
// `refPath` the pointer was over) is what lets a pin move rightward or to
// the very end — the old before-only logic couldn't. Renumbers the whole
// strip with a 100-gap when neighbors are too close to fit a fresh value.
async function reorder(srcPath: string, refPath: string, after: boolean) {
  if (srcPath === refPath) return;
  const entries = (await vfsList(PIN_DIR)) as PinEntry[];
  entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  const srcIdx = entries.findIndex((e) => e.path === srcPath);
  if (srcIdx < 0) return;
  // Index space excluding the dragged pin — `insertIdx` is where it lands.
  const others = entries.filter((e) => e.path !== srcPath);
  const refIdx = others.findIndex((e) => e.path === refPath);
  if (refIdx < 0) return;
  const insertIdx = after ? refIdx + 1 : refIdx;
  // No-op: the pin already occupies that slot (its gap index in the
  // src-excluded list equals its current index in the full list).
  if (insertIdx === srcIdx) return;
  const leftN = others[insertIdx - 1];
  const rightN = others[insertIdx];
  const leftOrd = leftN ? (leftN.ordinal ?? 0) : 0;
  const rightOrd = rightN ? (rightN.ordinal ?? leftOrd + 200) : leftOrd + 200;
  const newOrd = (leftOrd + rightOrd) / 2;
  if (newOrd - leftOrd < 1 || rightOrd - newOrd < 1) {
    // Collision — renumber the whole strip with a 100-gap, in target order.
    const order = others.slice();
    order.splice(insertIdx, 0, entries[srcIdx]);
    let n = 100;
    for (const e of order) {
      await vfsPatch(e.path, { ordinal: n });
      n += 100;
    }
    return;
  }
  await vfsPatch(srcPath, { ordinal: newOrd });
}

// ── Public API ───────────────────────────────────────────────────────

// Check whether any pin already resolves to (or directly aliases) the
// given target path. Used to gate the menu label between "Pin to
// Taskbar" and "Unpin from Taskbar".
export async function isPinned(targetPath: string) {
  if (!targetPath) return false;
  const entries = (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
  for (const e of entries) {
    if (e.type !== "alias") continue;
    if (e.target === targetPath) return true;
    try {
      const resolved = await resolveAlias(e.path);
      if (resolved && resolved.path === targetPath) return true;
    } catch {
      /* broken — ignore */
    }
  }
  return false;
}

// Pin a launchable entry. Accepts either a VFS entry object (uses
// `entry.path` as the alias target) or a `{ name, target, icon }`
// object for callers that already have a target path in hand (e.g. the
// task-button menu, which resolves the running app's .app path).
export async function pinToQuickLaunch(spec: {
  name?: string | null;
  target?: string | null;
  icon?: GlyphSpec | null;
  path?: string | null;
  label?: string | null;
}) {
  const target = spec.target || spec.path;
  if (!target) return;
  const baseName = (spec.name || spec.label || "Pin").replace(/\.(app|wp|sav)$/, "");
  const entries = (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
  const names = new Set(entries.map((e) => e.name));
  let name = baseName;
  let n = 2;
  while (names.has(name)) {
    name = baseName + " " + n;
    n++;
  }
  const maxOrd = entries.reduce((m, e) => Math.max(m, e.ordinal ?? 0), 0);
  const icon = spec.icon || null;
  try {
    await vfsMkAlias(PIN_DIR + "/" + name, target, { ordinal: maxOrd + 100, icon });
  } catch (err) {
    console.error("[quick-launch] pin failed:", err);
  }
}

// Remove a pin by its alias path inside /Home/Library/Launcher.
export async function unpinFromQuickLaunch(pinPath: string) {
  try {
    await vfsRemove(pinPath);
  } catch (err) {
    console.error("[quick-launch] unpin failed:", err);
  }
}

// Find the pin path (inside /Home/Library/Launcher) that resolves to the
// given target, or null. Used by Unpin actions invoked from places
// that don't already know the pin's own path (desktop / start menu).
export async function findPinByTarget(targetPath: string) {
  if (!targetPath) return null;
  const entries = (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
  for (const e of entries) {
    if (e.type !== "alias") continue;
    if (e.target === targetPath) return e.path;
    try {
      const resolved = await resolveAlias(e.path);
      if (resolved && resolved.path === targetPath) return e.path;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function initQuickLaunch() {
  stripEl = document.querySelector(".yore-quick-launch");
  if (!stripEl) return;
  const strip = stripEl;
  // .bootstrapping suppresses transitions on the strip and its children
  // during the initial render so seeded pins land in their final state
  // without sliding in. Two RAFs match tray.js's finishBootstrap: the
  // first lets layout settle, the second gives styles a frame to flush
  // before transitions are re-enabled.
  strip.classList.add("bootstrapping");
  rebuild().then(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => strip.classList.remove("bootstrapping"));
    });
  });
  vfsSubscribe(PIN_DIR, rebuild);
}
