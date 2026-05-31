// System tray API. Apps register icons here for ambient status / quick
// access (Egg attention dot, Amp play indicator, etc.).
//
//   tray.add({ id, label, icon, onClick, onContextMenu, attention, playing })
//   tray.update(id, { label?, icon?, attention?, playing? })
//   tray.remove(id)
//   tray.has(id) — query whether an icon is currently registered
//   tray.setStyleVars(id, { '--foo': '1.0', … }) — push CSS custom
//                 properties to the icon element (for realtime visual
//                 effects like Amp's EQ bars)
//
// `add` is idempotent — calling it on an existing id overwrites the spec
// and re-renders without duplicating the icon. Callers that just need
// "register if absent" should call add() directly; reach for has() only
// when the registration decision depends on prior state.
//
//   id            unique key
//   label         tooltip + aria-label
//   icon          Pixelarticon class (e.g. 'px-bug') OR a DOM node to
//                 use as the glyph (e.g. a small <canvas>)
//   attention     truthy → pulsing red dot overlay
//   playing       truthy → animated EQ-bars overlay (Amp uses this
//                 to signal background playback while windows are hidden)
//
// Icons render into <cb-tray> inside the taskbar. The tray container is
// looked up at call time so apps can register before/after the taskbar
// mounts (the registration is buffered until the container exists).

import { registerTrayIcon, unregisterTrayIcon } from "../app-registry.js";
import { refreshIfShowing as refreshTooltipIfShowing } from "../tooltip.js";
import { applyIconMaskStyle } from "../lib/pc-ui-recipes/icon.js";

const icons = new Map(); // id → { label, icon, attention, onClick, onContextMenu }

function trayEl() {
  return document.querySelector("cb-tray");
}

// Toggle the .is-empty class on the container so the strip itself
// (border-left + padding + opacity) animates away when the last icon
// leaves and animates back when one is added.
function syncEmptyState() {
  const tray = trayEl();
  if (!tray) return;
  const hasAny = tray.querySelector("cb-tray-icon:not(.leaving)");
  tray.classList.toggle("is-empty", !hasAny);
}

function setGlyph(node, icon) {
  // node is the inner cb-tray-glyph span. Replace its content.
  node.textContent = "";
  // Strip any previous mask before re-applying so the toggle is clean.
  applyIconMaskStyle(node, null);
  if (!icon) {
    node.className = "cb-tray-glyph";
    return;
  }
  if (typeof icon === "string") {
    node.className = "cb-tray-glyph";
    applyIconMaskStyle(node, icon);
  } else if (icon instanceof Node) {
    node.className = "cb-tray-glyph";
    node.appendChild(icon);
  }
}

function render(id) {
  const tray = trayEl();
  if (!tray) return;
  const spec = icons.get(id);
  if (!spec) return;
  let el = /** @type {HTMLElement & { _clickWired?: boolean, _ctxWired?: boolean }} */ (
    tray.querySelector(`cb-tray-icon[data-id="${id}"]`)
  );
  if (!el) {
    el = /** @type {HTMLElement & { _clickWired?: boolean, _ctxWired?: boolean }} */ (
      document.createElement("cb-tray-icon")
    );
    el.dataset.id = id;
    // Enter animation: starts collapsed (width 0, opacity 0) and
    // transitions to natural width on the next frame.
    el.classList.add("entering");
    tray.appendChild(el);
    registerTrayIcon(id, el);
    // Drop the is-empty class FIRST so the container re-expands in the
    // same frame the icon starts sliding in.
    syncEmptyState();
    requestAnimationFrame(() => el.classList.remove("entering"));
  }
  // data-tooltip drives the custom hover tooltip (see js/tooltip.js).
  // We deliberately do NOT set the `title` attribute — the browser's
  // native tooltip would race with ours.
  el.dataset.tooltip = spec.label || id;
  el.setAttribute("aria-label", spec.label || id);
  // If the tooltip is already visible for this icon, refresh its text
  // in place so updates (e.g. Amp's now-playing change) don't wait
  // for a re-hover.
  refreshTooltipIfShowing(el);
  if (spec.attention) el.setAttribute("attention", "");
  else el.removeAttribute("attention");
  if (spec.playing) el.setAttribute("playing", "");
  else el.removeAttribute("playing");

  const glyph = el.querySelector(".cb-tray-glyph");
  if (glyph) setGlyph(glyph, spec.icon);

  if (spec.onClick && !el._clickWired) {
    el._clickWired = true;
    el.addEventListener("click", (e) => {
      e.preventDefault();
      spec.onClick(e);
    });
  }
  if (spec.onContextMenu && !el._ctxWired) {
    el._ctxWired = true;
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      spec.onContextMenu(e);
    });
  }
}

export function add(spec) {
  if (!spec || !spec.id) throw new Error("tray.add: id required");
  icons.set(spec.id, { ...spec });
  render(spec.id);
}

export function has(id) {
  return icons.has(id);
}

// Restart the `.is-active` flash animation on a tray icon's inner glyph.
// Used by the network module to pulse the modem when WebRTC traffic
// arrives. Removes the class, forces a reflow, then re-adds — so the
// CSS keyframes restart even if the previous flash hasn't finished.
// No-ops when the icon isn't registered or hasn't rendered yet.
export function flashActivity(id) {
  const tray = trayEl();
  if (!tray) return;
  const el = /** @type {HTMLElement | null} */ (
    tray.querySelector(`cb-tray-icon[data-id="${id}"]`)
  );
  if (!el) return;
  const glyph = /** @type {HTMLElement | null} */ (el.querySelector(".cb-tray-glyph"));
  if (!glyph) return;
  glyph.classList.remove("is-active");
  void glyph.offsetWidth;
  glyph.classList.add("is-active");
}

// Set CSS custom properties on a tray icon's DOM element. Used by apps
// that drive realtime visual effects on their tray icon (Amp's EQ bars
// read `--eq-1`/`--eq-2`/`--eq-3` from CSS, fed from FFT analyser
// readings each frame). Pass an object of `{ '--prop-name': value }`.
// No-ops when the icon isn't registered or hasn't rendered yet, so
// callers can fire-and-forget on every animation tick.
export function setStyleVars(id, vars) {
  const tray = trayEl();
  if (!tray) return;
  const el = /** @type {HTMLElement | null} */ (
    tray.querySelector(`cb-tray-icon[data-id="${id}"]`)
  );
  if (!el) return;
  for (const prop in vars) {
    el.style.setProperty(prop, vars[prop]);
  }
}

export function update(id, patch) {
  const cur = icons.get(id);
  if (!cur) return;
  icons.set(id, { ...cur, ...patch });
  render(id);
}

export function remove(id) {
  icons.delete(id);
  const tray = trayEl();
  if (!tray) return;
  const el = tray.querySelector(`cb-tray-icon[data-id="${id}"]`);
  if (!el) return;
  // Unregister from the owning process record immediately — the icon
  // is logically gone now even though its DOM lingers for the
  // collapse-and-fade animation.
  unregisterTrayIcon(id, el);
  // Leave animation: collapse width + fade, then yank from the DOM.
  // syncEmptyState skips .leaving icons, so the strip collapse animates
  // in parallel with the last icon's slide-out.
  el.classList.add("leaving");
  syncEmptyState();
  setTimeout(() => el.remove(), 200);
}

// Called by initTaskbar after the tray container is mounted, so any
// icons registered before that point land in the DOM. The
// `.bootstrapping` class stays on the tray until finishBootstrap()
// fires (main.js calls it after eager apps have all mounted their
// icons) — that's what suppresses the strip-expand / icon-slide
// animations on initial load.
export function flushPending() {
  for (const id of icons.keys()) render(id);
  syncEmptyState();
}

// Drop `.bootstrapping` so subsequent add/remove operations animate
// normally. Caller must invoke this only after every eager app has
// had a chance to register its tray icon — otherwise the late
// registrations slide in (the bug this exists to prevent). Two RAFs:
// layout settles after the first, styles flush after the second.
export function finishBootstrap() {
  const tray = trayEl();
  if (!tray) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => tray.classList.remove("bootstrapping"));
  });
}
