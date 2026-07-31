// Plain-element factories for the taskbar's "elements" — these used to be
// custom elements (<yore-task-button>, <yore-tray-icon>, <yore-clock>, …) defined
// in js/components/yore-taskbar.js. They were deliberately DUMB SHELLS — all
// behavior/timers/events live in the consumer modules here in js/taskbar/ —
// so converting them to plain <div>s created via document.createElement and
// stamped by a factory function changes nothing observable: same tag name
// (so the taskbar CSS — sdk/gui/taskbar.ts, formerly css/yore-taskbar.css +
// css/yore-quick-launch.css — keeps matching), same classes/attributes, same
// inner structure, same expando methods
// (setLabel/setIcon/setTime/setDate). This mirrors how sdk/gui/window-surface.ts
// replaced <yore-window> with a plain div that keeps the classic tag/class names.
//
// Each factory returns the ELEMENT (not a wrapper) — callers keep doing
// `document.querySelector("yore-task-button")` / `el.dataset.target = …` /
// `el.setIcon(...)` exactly as before. Nothing else changes.

import { paintGlyph } from "../icon-glyph.ts";
import type { GlyphSpec } from "../icon-glyph.ts";

// Expando-carrying element types stamped by the factories below — shared by
// the consumer modules (task-buttons.ts, clock.ts, tray.ts).
export type TaskButtonEl = HTMLElement & {
  setLabel: (text: string) => void;
  setIcon: (glyph: GlyphSpec | null) => void;
};
export type ClockEl = HTMLElement & {
  setTime: (s: string) => void;
  setDate: (s: string) => void;
};

// yore-taskbar itself is a pure structural host — no factory needed. It's
// static markup in index.html; nothing ever calls createElement("yore-taskbar").

// yore-tray starts in the .is-empty state — collapsed strip with no border or
// padding. The first icon registered via tray.add removes the class and the
// container expands open. `.bootstrapping` suppresses transitions during
// initial boot (tray.flushPending clears it once the synchronous
// registrations have painted).
export function createTray() {
  const el = document.createElement("yore-tray");
  el.classList.add("is-empty");
  el.classList.add("bootstrapping");
  return el;
}

export function createStartButton() {
  const el = document.createElement("yore-start-button");
  // Apple command symbol — sourced from img/icons/hackernoon/regular/
  // command.svg via the .px-command mask class so it tints with
  // currentColor like every other icon.
  const inner = document.createElement("span");
  inner.className = "yore-start-label px-icon px-command";
  el.appendChild(inner);
  el.setAttribute("aria-label", "Start menu");
  el.dataset.tooltip = "Start menu";
  // Click handler is wired in taskbar/index.js so this stays structural
  // (no menu dependency here).
  return el;
}

// Show Desktop — Win-style toggle that minimizes every visible window
// (snapshotting them) and restores the same set on next click. Click
// behavior wired in taskbar/show-desktop.js.
export function createShowDesktop() {
  const el = document.createElement("yore-show-desktop");
  const inner = document.createElement("span");
  inner.className = "yore-show-desktop-glyph px-icon px-grid-2x2";
  el.appendChild(inner);
  el.setAttribute("aria-label", "Show desktop");
  el.dataset.tooltip = "Show desktop";
  return el;
}

// Pinned-app icon in the Quick Launch strip (lives between the start button
// and the task buttons). Glyph-only (no label) like a tray icon; click
// handler + tooltip wired in taskbar/quick-launch.js.
export function createQuickLaunchIcon() {
  const el = document.createElement("yore-quick-launch-icon");
  const inner = document.createElement("span");
  inner.className = "yore-glyph yore-ql-glyph";
  el.appendChild(inner);
  return el;
}

// `glyph` accepts any spec paintGlyph understands: a px-* class string, a
// { base, overlay? } composed spec, a { img } blueprint raster, or an
// { avatarImg } full-color raster (Buzz identicons). Null/empty clears the
// slot — it still occupies its reserved width for layout stability.
function setTaskButtonIcon(el: HTMLElement, glyph: GlyphSpec | null) {
  const glyphEl = el.querySelector<HTMLElement>(".yore-task-glyph");
  if (!glyphEl) return;
  glyphEl.className = "yore-task-glyph";
  glyphEl.replaceChildren();
  if (!glyph) return;
  if (typeof glyph === "string") {
    glyphEl.classList.add("px-icon", glyph);
    return;
  }
  paintGlyph(glyphEl, glyph);
}

export function createTaskButton(): TaskButtonEl {
  const el = document.createElement("yore-task-button") as TaskButtonEl;
  const glyph = document.createElement("span");
  glyph.className = "yore-task-glyph";
  el.appendChild(glyph);
  const inner = document.createElement("span");
  inner.className = "yore-task-label";
  el.appendChild(inner);
  el.setLabel = (text: string) => {
    const labelEl = el.querySelector(".yore-task-label");
    if (labelEl) labelEl.textContent = text;
  };
  el.setIcon = (spec: GlyphSpec | null) => setTaskButtonIcon(el, spec);
  return el;
}

export function createTrayIcon() {
  const el = document.createElement("yore-tray-icon");
  const inner = document.createElement("span");
  inner.className = "yore-tray-glyph";
  el.appendChild(inner);
  // Optional pulsing attention dot, hidden until attribute set.
  const dot = document.createElement("span");
  dot.className = "yore-tray-dot";
  el.appendChild(dot);
  // Optional Winamp-style EQ bars overlay (bottom-right corner), shown
  // while [playing]. Three independently-animated vertical bars.
  const eq = document.createElement("span");
  eq.className = "yore-tray-eq";
  eq.appendChild(document.createElement("i"));
  eq.appendChild(document.createElement("i"));
  eq.appendChild(document.createElement("i"));
  el.appendChild(eq);
  return el;
}

export function createClock(): ClockEl {
  const el = document.createElement("yore-clock") as ClockEl;
  const time = document.createElement("span");
  time.className = "yore-clock-time";
  const date = document.createElement("span");
  date.className = "yore-clock-date";
  el.appendChild(time);
  el.appendChild(date);
  el.setTime = (t: string) => {
    time.textContent = t;
  };
  el.setDate = (d: string) => {
    date.textContent = d;
  };
  return el;
}
