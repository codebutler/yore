// Shared types and pure helpers for the v2 taskbar units.
//
// HOST-REALM, zero DOM imports — this module is bun-testable. Every taskbar
// sub-file imports shared types + helpers from here instead of re-importing
// window-manager + app-registry piecemeal, keeping the dependency graph clean
// and avoiding circular references between sibling taskbar files.
//
// Re-exports WindowEntry from the window-manager so callers never need to
// reach two levels up for the type. Adds WindowTaskEntry — the per-button
// snapshot the task strip renders — and the three pure title-lookup helpers
// extracted from desktop-shell.ts (norm / appForTitle / iconForWindow).
// SCANLINE is also lifted here since the bar, task-strip, and start-menu
// all produce the same repeating-gradient string.

import type { WindowEntry } from "/js/runtime/chrome-host/window-manager/index.ts";
import type { AppEntry } from "/js/runtime/boot/app-registry.ts";
import { APPS } from "/js/runtime/boot/app-registry.ts";

export type { WindowEntry };
export type { AppEntry };

/** Snapshot of a single window for rendering a task button. */
export interface WindowTaskEntry {
  instanceKey: string;
  title: string;
  icon: string;
  minimized: boolean;
  attention: boolean;
  /** data-icon-img raster avatar URL (e.g. Buddies IM windows). */
  iconImg?: string;
  /** Override label for the button text (win.getAttribute('task-label')). */
  taskLabel?: string;
}

// ── Scanline gradient helper ──────────────────────────────────────────────────

/**
 * Repeating 2px scanline gradient used on the bar, task buttons, and start
 * menu. Pure string — no DOM. Alpha is the gradient's opacity (0–1).
 */
export const SCANLINE = (alpha: number): string =>
  `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / ${alpha}) 1px, rgb(var(--c-accent) / ${alpha}) 2px)`;

// ── Title → AppEntry lookup helpers ──────────────────────────────────────────

/**
 * Normalize a title/label for matching: lowercase, alphanumerics only.
 * "Calc" → "calc", "Text Editor" → "texteditor", etc.
 */
export function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Resolve an AppEntry from a window title. Exact match first; prefix-match
 * fallback (so "Calc" finds "Calculator" and vice-versa). Returns undefined
 * when no app matches.
 */
export function appForTitle(title: string | undefined): AppEntry | undefined {
  if (!title) return undefined;
  const t = norm(title);
  if (!t) return undefined;
  let prefixHit: AppEntry | undefined;
  for (const a of APPS) {
    const names = [norm(a.title), norm(a.label ?? "")].filter(Boolean);
    if (names.includes(t)) return a;
    if (!prefixHit && names.some((n) => n.startsWith(t) || t.startsWith(n))) prefixHit = a;
  }
  return prefixHit;
}

/**
 * Resolve the glyph name for a task button:
 *   1. The window's own explicit `icon` prop (set at mount; undefined when omitted).
 *   2. The owning app's registry icon, matched by title (e.g. "Calc" → "calculator",
 *      "Filer" → "px-computer", "Text" → "file-text"). This is the normal path —
 *      most apps mount `<Window title="X"/>` with no icon prop, relying on the
 *      registry lookup to supply the correct existing SVG asset.
 *   3. `"window-frame"` fallback so every button always carries a glyph.
 */
export function iconForWindow(entry: WindowEntry): string {
  if (entry.icon) return entry.icon;
  const app = appForTitle(entry.title);
  return app?.icon ?? "window-frame";
}

/**
 * Resolve the display label for a task button.
 * Checks `task-label` attribute first (Amp shows the playing track, not "Amp");
 * falls back to `title`; finally "Window".
 */
export function titleFor(entry: WindowEntry & { el: HTMLElement }): string {
  const taskLabel = entry.el.getAttribute("task-label");
  if (taskLabel) return taskLabel;
  return entry.title ?? "Window";
}
