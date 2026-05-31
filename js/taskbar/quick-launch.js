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
} from "../vfs/index.js";
import { APPS, loadAppModule, openApp } from "../app-registry.js";
import { openEntry } from "../file-opener.js";
import { paintGlyph, glyphForEntry, glyphForApp } from "../icon-glyph.js";
import { openContextMenu } from "../context-menu.js";
import { QuickLaunchIcon } from "../lib/pc-ui-dom/widgets/taskbar.js";

const PIN_DIR = "/Home/Library/Launcher";
const REORDER_MIME = "application/x-cb-ql-reorder";

let stripEl = null;

// Resolve a pin's alias chain once to figure out what to launch and
// which glyph to draw. Returns { entry, glyph, appId } or null when
// the chain is broken (target was deleted).
async function resolvePin(pinEntry) {
  try {
    const target = await resolveAlias(pinEntry.path);
    if (!target) return null;
    // Pin can override the inherited icon explicitly; otherwise prefer
    // the target's own icon, then its launcher icon (apps), then the
    // shared cascade. Same precedence the desktop uses for aliases.
    const glyph = pinEntry.icon || glyphForApp(target.appId) || glyphForEntry(target);
    return { entry: target, glyph, appId: target.appId || null };
  } catch {
    return null;
  }
}

function tooltipFor(pinEntry) {
  // Strip trailing extensions like ".app" so the tooltip reads as the
  // human name, not "Notes.app".
  const name = pinEntry.label || pinEntry.name || "";
  return name.replace(/\.(app|wp|sav)$/, "");
}

async function rebuild() {
  if (!stripEl) return;
  const entries = await vfsList(PIN_DIR);
  entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));

  const resolved = [];
  for (const e of entries) {
    const r = await resolvePin(e);
    resolved.push({ pin: e, resolved: r });
  }

  // Toggle the empty-state class so the strip collapses to zero width
  // (matches <cb-tray>'s .is-empty behavior).
  stripEl.classList.toggle("is-empty", resolved.length === 0);

  // Diff: existing icons keyed by pin path.
  const have = new Map();
  for (const el of stripEl.querySelectorAll("cb-quick-launch-icon")) {
    have.set(el.dataset.pinPath, el);
  }
  const want = new Set();
  for (const { pin, resolved: r } of resolved) {
    want.add(pin.path);
    let el = have.get(pin.path);
    if (!el) {
      el = QuickLaunchIcon({ pinPath: pin.path });
      // Skip the .entering slide-in during the initial bootstrap render
      // so seeded pins paint in place. tray.js takes the same approach
      // via .bootstrapping + finishBootstrap's double-rAF.
      const animate = !stripEl.classList.contains("bootstrapping");
      if (animate) {
        el.classList.add("entering");
        requestAnimationFrame(() => el.classList.remove("entering"));
      }
      stripEl.appendChild(el);
      wireIcon(el);
    } else {
      // Keep DOM order in sync with ordinal order (drag-reorder rewrites
      // ordinals; we re-append in iteration order here).
      stripEl.appendChild(el);
    }
    el.dataset.tooltip = tooltipFor(pin);
    el.classList.toggle("is-broken", !r);

    const glyphHost = el.querySelector(".cb-ql-glyph");
    glyphHost.replaceChildren();
    if (r && r.glyph) {
      paintGlyph(glyphHost, r.glyph);
    } else {
      const ph = document.createElement("div");
      ph.className = "cb-ql-broken";
      glyphHost.appendChild(ph);
    }
  }
  // Leave animation: shrink to zero width + fade, then yank the DOM.
  // _leaving flag guards against the diff retriggering mid-transition.
  for (const [path, el] of have) {
    if (want.has(path)) continue;
    if (el._leaving) continue;
    el._leaving = true;
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 200);
  }
}

function wireIcon(el) {
  el.addEventListener("click", async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    // If the icon was clicked while hosted inside the Start menu (mobile),
    // dismiss the menu so the launched window has the foreground.
    if (el.closest("cb-start-menu, .cb-start-menu")?.classList.contains("open")) {
      document.dispatchEvent(new CustomEvent("cb-start:close"));
    }
    const pinPath = el.dataset.pinPath;
    const pin = await vfsStat(pinPath);
    if (!pin) return;
    const r = await resolvePin(pin);
    if (!r) return; // broken — silent for now
    // Quick Launch is a pure launcher — show only, never toggle. Clicking
    // a pinned app whose window is already open is a no-op (or a focus,
    // depending on the app's show() impl), never a close.
    if (r.appId && APPS[r.appId]) {
      const mod = await loadAppModule(r.appId);
      mod.show?.();
      return;
    }
    openEntry(r.entry);
  });

  el.addEventListener("contextmenu", async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const pinPath = el.dataset.pinPath;
    const pin = await vfsStat(pinPath);
    if (!pin) return;
    const r = await resolvePin(pin);
    const items = [];
    if (r) {
      items.push({
        label: "Open",
        action: () => {
          if (r.appId && APPS[r.appId]) openApp(r.appId);
          else openEntry(r.entry);
        },
      });
      items.push({ separator: true });
    }
    items.push({ label: "Unpin from Taskbar", action: () => unpinFromQuickLaunch(pinPath) });
    openContextMenu(ev.clientX, ev.clientY, items);
  });

  // Drag-reorder within the strip.
  el.draggable = true;
  el.addEventListener("dragstart", (ev) => {
    ev.dataTransfer.setData(REORDER_MIME, el.dataset.pinPath);
    ev.dataTransfer.effectAllowed = "move";
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => el.classList.remove("dragging"));
  el.addEventListener("dragover", (ev) => {
    if (!ev.dataTransfer.types.includes(REORDER_MIME)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
  });
  el.addEventListener("drop", async (ev) => {
    if (!ev.dataTransfer.types.includes(REORDER_MIME)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const srcPath = ev.dataTransfer.getData(REORDER_MIME);
    if (!srcPath || srcPath === el.dataset.pinPath) return;
    await reorder(srcPath, el.dataset.pinPath);
  });
}

// Compute a new ordinal for the dragged pin so it lands just before the
// drop-target pin. Renumber neighbors to keep gaps >= 1.
async function reorder(srcPath, beforePath) {
  const entries = await vfsList(PIN_DIR);
  entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  const targetIdx = entries.findIndex((e) => e.path === beforePath);
  if (targetIdx < 0) return;
  const prev = entries[targetIdx - 1];
  const target = entries[targetIdx];
  // Skip if dragging onto an adjacent neighbor that's already to the left
  // of the target.
  if (prev && prev.path === srcPath) return;
  const prevOrd = prev ? (prev.ordinal ?? 0) : 0;
  const targetOrd = target.ordinal ?? prevOrd + 200;
  let newOrd = (prevOrd + targetOrd) / 2;
  if (Math.abs(newOrd - prevOrd) < 1 || Math.abs(newOrd - targetOrd) < 1) {
    // Collision — renumber everything with a 100-gap.
    let n = 100;
    for (const e of entries) {
      if (e.path === srcPath) continue;
      if (e.path === beforePath) {
        await vfsPatch(srcPath, { ordinal: n });
        n += 100;
      }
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
export async function isPinned(targetPath) {
  if (!targetPath) return false;
  const entries = await vfsList(PIN_DIR).catch(() => []);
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
export async function pinToQuickLaunch(spec) {
  const target = spec.target || spec.path;
  if (!target) return;
  const baseName = (spec.name || spec.label || "Pin").replace(/\.(app|wp|sav)$/, "");
  const entries = await vfsList(PIN_DIR).catch(() => []);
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
export async function unpinFromQuickLaunch(pinPath) {
  try {
    await vfsRemove(pinPath);
  } catch (err) {
    console.error("[quick-launch] unpin failed:", err);
  }
}

// Find the pin path (inside /Home/Library/Launcher) that resolves to the
// given target, or null. Used by Unpin actions invoked from places
// that don't already know the pin's own path (desktop / start menu).
export async function findPinByTarget(targetPath) {
  if (!targetPath) return null;
  const entries = await vfsList(PIN_DIR).catch(() => []);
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
  stripEl = document.querySelector(".cb-quick-launch");
  if (!stripEl) return;
  // .bootstrapping suppresses transitions on the strip and its children
  // during the initial render so seeded pins land in their final state
  // without sliding in. Two RAFs match tray.js's finishBootstrap: the
  // first lets layout settle, the second gives styles a frame to flush
  // before transitions are re-enabled.
  stripEl.classList.add("bootstrapping");
  rebuild().then(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => stripEl.classList.remove("bootstrapping"));
    });
  });
  vfsSubscribe(PIN_DIR, rebuild);
}
