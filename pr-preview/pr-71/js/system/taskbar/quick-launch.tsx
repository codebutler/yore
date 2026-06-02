// Quick-launch icon strip — pinned-app glyph row between the Start button
// and the task strip.
//
// Exports:
//   QuickLaunchStrip(): ElementSpec              — initial (empty) slot spec.
//   startQuickLaunch(el, launch): () => void     — VFS-driven rebuild; returns teardown.
//   pinToQuickLaunch(spec): Promise<void>        — add a VFS alias pin.
//   unpinFromQuickLaunch(pinPath): Promise<void> — remove a VFS alias pin.
//   isPinned(targetPath): Promise<boolean>       — check if a path is already pinned.
//   findPinByTarget(targetPath): Promise<string|null> — pin path for a target.
//
// Pins live in /Home/Library/Launcher as alias entries with an `ordinal` field
// (sort key; gap = 100). On first run, the directory is seeded with v1's three
// system defaults (Surf / Text / Calc) using a localStorage version gate.
//
// HOST-REALM (js/system/**) — imports v1 VFS directly; does NOT run in the SES
// compartment. All VFS side-effects (list/stat/patch/remove/mkAlias/subscribe)
// go through js/vfs/index.js, matching how js/system/desktop.ts drives VFS.

import { Box } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";
import { realize } from "/js/lib/pc-ui-dom/renderer.ts";
import { withActiveCss } from "/js/lib/pc-ui-dom/active-emotion.ts";
import { globalCss } from "/js/lib/pc-ui-dom/global-emotion.ts";
import { openMenuAt } from "/js/lib/pc-ui-dom/menu-host.ts";
import type { MenuItem, MenuSeparator } from "/js/lib/pc-ui-dom/menu-host.ts";
import {
  list as vfsList,
  patch as vfsPatch,
  remove as vfsRemove,
  subscribe as vfsSubscribe,
  mkAlias as vfsMkAlias,
  resolveAlias,
} from "/js/vfs/index.js";
import { APPS } from "/js/system/app-registry.ts";

// ── Constants ─────────────────────────────────────────────────────────────────

const PIN_DIR = "/Home/Library/Launcher";
const REORDER_MIME = "application/x-cb-ql-reorder";
const SEED_VERSION = 10; // matches v1 system-defaults QUICKLAUNCH_SEED_VERSION
const SEED_VERSION_KEY = "cb.quicklaunch-seed-version";

/** v1 system-defaults.js QUICKLAUNCH_PINS — three default aliases. */
const DEFAULT_SEED: ReadonlyArray<{ name: string; target: string; icon: string; ordinal: number }> = [
  { name: "Surf",  target: "/Apps/Internet/Surf.app", icon: "px-globe",       ordinal: 100 },
  { name: "Text",  target: "/Apps/Tools/Text.app",    icon: "px-file-text",   ordinal: 200 },
  { name: "Calc",  target: "/Apps/Tools/Calc.app",    icon: "px-calculator",  ordinal: 300 },
];

// ── VFS record shape (narrowest needed — vfs/index.js is untyped) ─────────────

/** Narrowest VFS record shape needed by the quick-launch strip. */
interface PinEntry {
  path: string;
  name?: string;
  label?: string;
  type?: string;
  target?: string;
  icon?: string;
  ordinal?: number;
}

// ── Styles ────────────────────────────────────────────────────────────────────

// v1 .cb-quick-launch: display:inline-flex, gap:2px, padding:0 6px, border-right,
// overflow:hidden, flex-shrink:0.
const STRIP_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  flexShrink: "0",
  gap: "2px",
  padding: "0 6px",
  borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
  overflow: "hidden",
  transition: "padding-left 180ms ease-out, padding-right 180ms ease-out, border-right-width 180ms ease-out, opacity 180ms ease-out",
};

// v1 cb-quick-launch-icon: 18×18px, pointer cursor, box-sizing:border-box,
// overflow:hidden, enter/leave width transitions.
const ICON_CSS_BASE = `
  display:inline-flex;
  align-items:center;
  justify-content:center;
  width:18px;
  height:18px;
  box-sizing:border-box;
  overflow:hidden;
  cursor:var(--cursor-pointer);
  color:rgb(var(--c-fg)/0.85);
  flex:0 0 auto;
  transition:width 180ms ease-out,opacity 180ms ease-out,margin-right 180ms ease-out;
`;

// ── Seed ──────────────────────────────────────────────────────────────────────

/**
 * Seed /Home/Library/Launcher on first run with the v1 system-defaults pins.
 * Version-gated via localStorage (matches v1's seedQuickLaunch logic).
 */
async function seedQuickLaunchIfNeeded(): Promise<void> {
  try {
    const stored = parseInt(localStorage.getItem(SEED_VERSION_KEY) ?? "0", 10);
    if (stored >= SEED_VERSION) return;
    for (const p of DEFAULT_SEED) {
      await vfsMkAlias(PIN_DIR + "/" + p.name, p.target, {
        ordinal: p.ordinal,
        icon: p.icon,
      }).catch(() => {
        // Target path may not exist in v2 (/Apps tree may differ); skip broken seeds.
      });
    }
    localStorage.setItem(SEED_VERSION_KEY, String(SEED_VERSION));
  } catch {
    // Private mode or VFS not ready — continue without seeding.
  }
}

// ── Pin resolution ────────────────────────────────────────────────────────────

interface ResolvedPin {
  /** App id when the target is a registered v2 app. */
  appId: string | null;
  /** Glyph name to render. */
  icon: string;
}

/**
 * Resolve a pin's alias chain to determine which icon to paint and what to
 * launch on click. Returns null when the chain is broken (target deleted).
 *
 * Icon precedence (mirrors v1 resolvePin):
 *   1. pin.icon (explicit override on the alias record)
 *   2. registered app icon for appId
 *   3. empty string — caller renders the broken-pin placeholder
 */
async function resolvePin(pin: PinEntry): Promise<ResolvedPin | null> {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const target = await resolveAlias(pin.path) as PinEntry | null;
    if (!target) return null;
    const appId: string | null = (target.type === "app" ? target.name : null) ??
      // The resolved target may carry .appId on its record (v1 app aliases do).
      // oxlint-disable-next-line typescript/consistent-type-assertions
      ((target as PinEntry & { appId?: string }).appId ?? null);
    const appEntry = appId ? APPS.find((a) => a.id === appId) : undefined;
    const appGlyph = appEntry
      ? (appEntry.icon.startsWith("px-") ? appEntry.icon : "px-" + appEntry.icon)
      : "";
    const icon: string = pin.icon ?? appGlyph;
    return { appId, icon };
  } catch {
    return null;
  }
}

/**
 * Strip trailing .app / .wp / .sav extensions for display in the tooltip.
 * Matches v1's tooltipFor(pinEntry).
 */
function tooltipFor(pin: PinEntry): string {
  const name = pin.label ?? pin.name ?? "";
  return name.replace(/\.(app|wp|sav)$/, "");
}

// ── List helpers with typed casts ─────────────────────────────────────────────

async function listPins(): Promise<PinEntry[]> {
  // vfs.list() returns an untyped JS array; PinEntry is the narrowest shape needed.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Check whether any pin inside /Home/Library/Launcher already resolves to
 * the given target path. Used to toggle "Pin / Unpin" labels.
 */
export async function isPinned(targetPath: string): Promise<boolean> {
  if (!targetPath) return false;
  const entries = await listPins();
  for (const e of entries) {
    if (e.type !== "alias") continue;
    if (e.target === targetPath) return true;
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const resolved = await resolveAlias(e.path) as PinEntry | null;
      if (resolved?.path === targetPath) return true;
    } catch {
      // broken — ignore
    }
  }
  return false;
}

/**
 * Pin a launchable entry to /Home/Library/Launcher. Accepts either a VFS
 * entry object or a `{ name, target, icon }` bag (the shape task-button passes).
 */
export async function pinToQuickLaunch(spec: {
  name?: string;
  label?: string;
  path?: string;
  target?: string;
  icon?: string;
}): Promise<void> {
  const target = spec.target ?? spec.path;
  if (!target) return;
  const baseName = (spec.name ?? spec.label ?? "Pin").replace(/\.(app|wp|sav)$/, "");
  const entries = await listPins();
  const names = new Set(entries.map((e) => e.name ?? ""));
  let name = baseName;
  let n = 2;
  while (names.has(name)) {
    name = baseName + " " + n;
    n++;
  }
  const maxOrd = entries.reduce((m, e) => Math.max(m, e.ordinal ?? 0), 0);
  const icon = spec.icon ?? null;
  await vfsMkAlias(PIN_DIR + "/" + name, target, {
    ordinal: maxOrd + 100,
    ...(icon ? { icon } : {}),
  });
}

/**
 * Remove a pin by its alias path inside /Home/Library/Launcher. The VFS
 * subscriber fires and the strip rebuilds — the pin stays gone after reload.
 */
export async function unpinFromQuickLaunch(pinPath: string): Promise<void> {
  await vfsRemove(pinPath);
}

/**
 * Find the pin path for the first alias that resolves to targetPath. Used by
 * callers (desktop, start menu) that know the target but not the pin path.
 */
export async function findPinByTarget(targetPath: string): Promise<string | null> {
  if (!targetPath) return null;
  const entries = await listPins();
  for (const e of entries) {
    if (e.type !== "alias") continue;
    if (e.target === targetPath) return e.path;
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const resolved = await resolveAlias(e.path) as PinEntry | null;
      if (resolved?.path === targetPath) return e.path;
    } catch {
      // broken — ignore
    }
  }
  return null;
}

// ── Initial spec ──────────────────────────────────────────────────────────────

/**
 * Inert spec for the quick-launch slot. Renders empty — startQuickLaunch()
 * populates it live from VFS once the bar is in the DOM.
 */
export function QuickLaunchStrip(): ElementSpec {
  return (
    <Box style={STRIP_STYLE} data-quick-launch-strip="" />
  );
}

// ── Live wiring ───────────────────────────────────────────────────────────────

// Augmentation for the _leaving guard added at runtime to icon elements.
interface LeavingEl extends HTMLElement {
  _leaving?: boolean;
}

/**
 * Wire the quick-launch strip to the VFS. Seeds /Home/Library/Launcher on
 * first run, subscribes for live rebuild, and handles drag-reorder + click-launch.
 *
 * @param stripEl  The realized quick-launch container element.
 * @param launch   boot's launchApp(id) — opens an app window.
 * @returns        Teardown function (unsubscribes from VFS).
 */
export function startQuickLaunch(
  stripEl: HTMLElement,
  launch: (id: string) => void,
): () => void {
  let bootstrapping = true;
  let destroyed = false;

  // ── Icon element factory ─────────────────────────────────────────────────

  function buildIconEl(pin: PinEntry, resolved: ResolvedPin | null): HTMLElement {
    const el = document.createElement("div");
    el.setAttribute("role", "button");
    el.setAttribute("data-quick-launch", pin.path);
    // data-tooltip drives the global tooltip manager (host-realm, not shadow).
    el.setAttribute("data-tooltip", tooltipFor(pin));
    el.dataset.pinPath = pin.path;
    el.style.cssText = ICON_CSS_BASE;
    if (bootstrapping) el.style.transition = "none";

    el.classList.toggle("is-broken", !resolved);

    // Hover styling (v1: accent/0.08 bg + accent/0.95 fg).
    el.addEventListener("mouseenter", () => {
      el.style.background = "rgb(var(--c-accent) / 0.08)";
      el.style.color = "rgb(var(--c-accent) / 0.95)";
    });
    el.addEventListener("mouseleave", () => {
      el.style.background = "";
      el.style.color = "";
    });

    // Click-launch (show-only, never toggle — matches v1 quick-launch semantics).
    el.addEventListener("click", (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      // Dismiss the open Start menu before launching (v1: quick-launch.js:123-125).
      if (document.querySelector("[data-start-menu]")) {
        document.dispatchEvent(new CustomEvent("cb-start:close"));
      }
      if (!resolved) return; // broken pin — silent
      if (resolved.appId && APPS.some((a) => a.id === resolved.appId)) {
        // resolved.appId is non-null and tested truthy above.
        launch(resolved.appId);
      }
      // File→openEntry deferred: the v2 host has no openEntry seam yet
      // (the file-opener module is v1-only and not yet ported to host-realm).
    });

    // Right-click context menu (v1: quick-launch.js:142-162).
    el.addEventListener("contextmenu", (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const canOpen = Boolean(resolved?.appId && APPS.some((a) => a.id === resolved.appId));
      const appId = resolved?.appId ?? null;
      const items: (MenuItem | MenuSeparator)[] = [
        canOpen && appId
          ? { label: "Open", onSelect: () => launch(appId) }
          : { label: "Open", disabled: true, onSelect: () => {} },
        { separator: true } satisfies MenuSeparator,
        {
          label: "Unpin from Taskbar",
          onSelect: () => {
            void unpinFromQuickLaunch(pin.path).catch((err: unknown) => {
              console.error("[quick-launch] unpin failed:", err);
            });
          },
        },
      ];
      openMenuAt({ x: ev.clientX, y: ev.clientY, kind: "contextmenu", items });
    });

    // Drag-reorder (v1: quick-launch.js:164-184).
    el.draggable = true;
    el.addEventListener("dragstart", (ev: DragEvent) => {
      if (!ev.dataTransfer) return;
      ev.dataTransfer.setData(REORDER_MIME, pin.path);
      ev.dataTransfer.effectAllowed = "move";
      el.style.opacity = "0.4";
    });
    el.addEventListener("dragend", () => {
      el.style.opacity = "";
    });
    el.addEventListener("dragover", (ev: DragEvent) => {
      if (!ev.dataTransfer?.types.includes(REORDER_MIME)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = "move";
    });
    el.addEventListener("drop", (ev: DragEvent) => {
      if (!ev.dataTransfer?.types.includes(REORDER_MIME)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const srcPath = ev.dataTransfer.getData(REORDER_MIME);
      if (!srcPath || srcPath === pin.path) return;
      void reorder(srcPath, pin.path).catch((err: unknown) => {
        console.error("[quick-launch] reorder failed:", err);
      });
    });

    // Glyph.
    if (resolved?.icon) {
      const glyphSpec = <Icon name={resolved.icon} size={16} />;
      const glyph = withActiveCss(globalCss, () => realize(glyphSpec));
      if (glyph instanceof HTMLElement) el.appendChild(glyph);
    } else {
      // Broken pin — dashed placeholder (v1: .cb-ql-broken).
      const ph = document.createElement("div");
      ph.style.cssText = "width:12px;height:12px;border:1px dashed rgb(var(--c-fg)/0.3);";
      el.appendChild(ph);
    }

    return el;
  }

  // ── Empty-state collapse ─────────────────────────────────────────────────

  function updateEmptyState(): void {
    const count = stripEl.querySelectorAll("[data-quick-launch]").length;
    if (count === 0) {
      stripEl.style.paddingLeft = "0";
      stripEl.style.paddingRight = "0";
      stripEl.style.borderRightWidth = "0";
      stripEl.style.opacity = "0";
    } else {
      stripEl.style.paddingLeft = "";
      stripEl.style.paddingRight = "";
      stripEl.style.borderRightWidth = "";
      stripEl.style.opacity = "";
    }
  }

  // ── Leave animation ──────────────────────────────────────────────────────

  function animateLeave(el: HTMLElement): void {
    // Guard against the diff retriggering mid-transition (_leaving matches v1).
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const leavingEl = el as LeavingEl;
    if (leavingEl._leaving) return;
    leavingEl._leaving = true;
    el.style.transition = "width 180ms ease-out, opacity 180ms ease-out, margin-right 180ms ease-out";
    el.style.width = "0";
    el.style.opacity = "0";
    el.style.marginRight = "-2px";
    setTimeout(() => {
      el.remove();
      updateEmptyState();
    }, 200);
  }

  // ── Rebuild from VFS ─────────────────────────────────────────────────────

  async function rebuild(): Promise<void> {
    if (destroyed) return;
    const entries = await listPins();
    entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));

    // Resolve alias chains in order.
    const resolved: Array<{ pin: PinEntry; r: ResolvedPin | null }> = [];
    for (const pin of entries) {
      const r = await resolvePin(pin);
      resolved.push({ pin, r });
    }

    if (destroyed) return;

    // Diff against existing icons keyed by pin path.
    const have = new Map<string, HTMLElement>();
    for (const el of Array.from(stripEl.querySelectorAll<HTMLElement>("[data-pin-path]"))) {
      if (el.dataset.pinPath) have.set(el.dataset.pinPath, el);
    }
    const want = new Set<string>();

    for (const { pin, r } of resolved) {
      want.add(pin.path);
      let el = have.get(pin.path);
      if (!el) {
        el = buildIconEl(pin, r);
        // Enter animation: slide in from 0 width (v1: .entering rAF remove).
        if (!bootstrapping) {
          el.style.width = "0";
          el.style.opacity = "0";
          // Use the ICON_CSS_BASE transition string directly.
          el.style.transition = "width 180ms ease-out,opacity 180ms ease-out,margin-right 180ms ease-out";
          const captured = el;
          requestAnimationFrame(() => {
            captured.style.width = "18px";
            captured.style.opacity = "";
          });
        }
        stripEl.appendChild(el);
      } else {
        // Re-append to keep DOM order in sync with ordinal order.
        stripEl.appendChild(el);
        // Update tooltip in case name changed.
        el.setAttribute("data-tooltip", tooltipFor(pin));
      }
    }

    // Leave animation for removed pins.
    for (const [path, el] of have) {
      if (!want.has(path)) animateLeave(el);
    }

    updateEmptyState();
  }

  // ── Reorder (midpoint-insert + +100 renumber on collision) ───────────────

  async function reorder(srcPath: string, beforePath: string): Promise<void> {
    const entries = await listPins();
    entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
    const targetIdx = entries.findIndex((e) => e.path === beforePath);
    if (targetIdx < 0) return;
    const prev = entries[targetIdx - 1];
    const target = entries[targetIdx];
    // No-op if src is already the item just before target.
    if (prev?.path === srcPath) return;
    const prevOrd = prev ? (prev.ordinal ?? 0) : 0;
    const targetOrd = target.ordinal ?? prevOrd + 200;
    const newOrd = (prevOrd + targetOrd) / 2;
    if (Math.abs(newOrd - prevOrd) < 1 || Math.abs(newOrd - targetOrd) < 1) {
      // Collision — renumber all with a 100-gap, inserting src before beforePath.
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

  // ── Boot ─────────────────────────────────────────────────────────────────

  // Mark bootstrapping so the initial set lands without slide-in transitions.
  // Double-rAF clears it (same pattern as v1's finishBootstrap).
  const init = async (): Promise<void> => {
    await seedQuickLaunchIfNeeded();
    await rebuild();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        bootstrapping = false;
        for (const el of Array.from(stripEl.querySelectorAll<HTMLElement>("[data-pin-path]"))) {
          el.style.transition = "";
        }
      });
    });
  };

  void init().catch((err: unknown) => {
    console.error("[quick-launch] init failed:", err);
  });

  // Subscribe for live rebuild on any change under PIN_DIR.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const unsubscribe = vfsSubscribe(PIN_DIR, () => {
    void rebuild().catch((err: unknown) => {
      console.error("[quick-launch] rebuild failed:", err);
    });
  }) as () => void;

  return (): void => {
    destroyed = true;
    unsubscribe();
  };
}
