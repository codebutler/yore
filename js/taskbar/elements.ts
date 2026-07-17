// Plain-element factories for the taskbar's "elements" — these used to be
// custom elements (<cb-task-button>, <cb-tray-icon>, <cb-clock>, …) defined
// in js/components/cb-taskbar.js. They were deliberately DUMB SHELLS — all
// behavior/timers/events live in the consumer modules here in js/taskbar/ —
// so converting them to plain <div>s created via document.createElement and
// stamped by a factory function changes nothing observable: same tag name
// (so the taskbar CSS — sdk/gui/taskbar.ts, formerly css/cb-taskbar.css +
// css/cb-quick-launch.css — keeps matching), same classes/attributes, same
// inner structure, same expando methods
// (setLabel/setIcon/setTime/setDate). This mirrors how sdk/gui/window-surface.ts
// replaced <cb-window> with a plain div that keeps the classic tag/class names.
//
// Each factory returns the ELEMENT (not a wrapper) — callers keep doing
// `document.querySelector("cb-task-button")` / `el.dataset.target = …` /
// `el.setIcon(...)` exactly as before. Nothing else changes.

import { paintGlyph } from "../icon-glyph.ts";

// cb-taskbar itself is a pure structural host — no factory needed. It's
// static markup in index.html; nothing ever calls createElement("cb-taskbar").

// cb-tray starts in the .is-empty state — collapsed strip with no border or
// padding. The first icon registered via tray.add removes the class and the
// container expands open. `.bootstrapping` suppresses transitions during
// initial boot (tray.flushPending clears it once the synchronous
// registrations have painted).
export function createTray() {
  const el = document.createElement("cb-tray");
  el.classList.add("is-empty");
  el.classList.add("bootstrapping");
  return el;
}

export function createStartButton() {
  const el = document.createElement("cb-start-button");
  // Apple command symbol — sourced from img/icons/hackernoon/regular/
  // command.svg via the .px-command mask class so it tints with
  // currentColor like every other icon.
  const inner = document.createElement("span");
  inner.className = "cb-start-label px-icon px-command";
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
  const el = document.createElement("cb-show-desktop");
  const inner = document.createElement("span");
  inner.className = "cb-show-desktop-glyph px-icon px-grid-2x2";
  el.appendChild(inner);
  el.setAttribute("aria-label", "Show desktop");
  el.dataset.tooltip = "Show desktop";
  return el;
}

// Pinned-app icon in the Quick Launch strip (lives between the start button
// and the task buttons). Glyph-only (no label) like a tray icon; click
// handler + tooltip wired in taskbar/quick-launch.js.
export function createQuickLaunchIcon() {
  const el = document.createElement("cb-quick-launch-icon");
  const inner = document.createElement("span");
  inner.className = "cb-glyph cb-ql-glyph";
  el.appendChild(inner);
  return el;
}

/**
 * @param {string|Record<string, unknown>|null} glyph Accepts any spec
 *   paintGlyph understands: a px-* class string, a { base, overlay? }
 *   composed spec, a { img } blueprint raster, or an { avatarImg } full-color
 *   raster (Buzz identicons). Null/empty clears the slot — it still
 *   occupies its reserved width for layout stability.
 * @param {HTMLElement} el
 */
function setTaskButtonIcon(el: HTMLElement, glyph: string | Record<string, unknown> | null) {
  const glyphEl = el.querySelector(".cb-task-glyph");
  if (!glyphEl) return;
  glyphEl.className = "cb-task-glyph";
  glyphEl.replaceChildren();
  if (!glyph) return;
  if (typeof glyph === "string") {
    glyphEl.classList.add("px-icon", glyph);
    return;
  }
  paintGlyph(glyphEl, glyph);
}

/**
 * @returns {HTMLElement & { setLabel: (text: string) => void, setIcon: (glyph: unknown) => void }}
 */
export function createTaskButton(): HTMLElement & { setLabel: (text: string) => void; setIcon: (glyph: unknown) => void; } {
  const el = /** @type {any} */ (document.createElement("cb-task-button"));
  const glyph = document.createElement("span");
  glyph.className = "cb-task-glyph";
  el.appendChild(glyph);
  const inner = document.createElement("span");
  inner.className = "cb-task-label";
  el.appendChild(inner);
  el.setLabel = (text: string) => {
    const labelEl = el.querySelector(".cb-task-label");
    if (labelEl) labelEl.textContent = text;
  };
  el.setIcon = (spec: string | Record<string, unknown>) => setTaskButtonIcon(el, spec);
  return el;
}

export function createTrayIcon() {
  const el = document.createElement("cb-tray-icon");
  const inner = document.createElement("span");
  inner.className = "cb-tray-glyph";
  el.appendChild(inner);
  // Optional pulsing attention dot, hidden until attribute set.
  const dot = document.createElement("span");
  dot.className = "cb-tray-dot";
  el.appendChild(dot);
  // Optional Winamp-style EQ bars overlay (bottom-right corner), shown
  // while [playing]. Three independently-animated vertical bars.
  const eq = document.createElement("span");
  eq.className = "cb-tray-eq";
  eq.appendChild(document.createElement("i"));
  eq.appendChild(document.createElement("i"));
  eq.appendChild(document.createElement("i"));
  el.appendChild(eq);
  return el;
}

/**
 * @returns {HTMLElement & { setTime: (s: string) => void, setDate: (s: string) => void }}
 */
export function createClock(): HTMLElement & { setTime: (s: string) => void; setDate: (s: string) => void; } {
  const el = /** @type {any} */ (document.createElement("cb-clock"));
  const time = document.createElement("span");
  time.className = "cb-clock-time";
  const date = document.createElement("span");
  date.className = "cb-clock-date";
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
