// System tray API. Apps register icons here for ambient status / quick
// access (Egg attention dot, Player play indicator, etc.).
//
//   tray.add({ id, label, icon, onClick, onContextMenu, attention, playing })
//   tray.update(id, { label?, icon?, attention?, playing? })
//   tray.remove(id)
//
//   id            unique key
//   label         tooltip + aria-label
//   icon          Pixelarticon class (e.g. 'px-bug') OR a DOM node to
//                 use as the glyph (e.g. a small <canvas>)
//   attention     truthy → pulsing red dot overlay
//   playing       truthy → animated EQ-bars overlay (Player uses this
//                 to signal background playback while windows are hidden)
//
// Icons render into <cb-tray> inside the taskbar. The tray container is
// looked up at call time so apps can register before/after the taskbar
// mounts (the registration is buffered until the container exists).

import { registerTrayIcon, unregisterTrayIcon } from '../app-registry.js';

const icons = new Map();   // id → { label, icon, attention, onClick, onContextMenu }

function trayEl() {
  return document.querySelector('cb-tray');
}

// Toggle the .is-empty class on the container so the strip itself
// (border-left + padding + opacity) animates away when the last icon
// leaves and animates back when one is added.
function syncEmptyState() {
  const tray = trayEl();
  if (!tray) return;
  const hasAny = tray.querySelector('cb-tray-icon:not(.leaving)');
  tray.classList.toggle('is-empty', !hasAny);
}

function setGlyph(node, icon) {
  // node is the inner cb-tray-glyph span. Replace its content.
  node.textContent = '';
  if (!icon) return;
  if (typeof icon === 'string') {
    // Pixelarticon class
    node.className = 'cb-tray-glyph px-icon ' + icon;
  } else if (icon instanceof Node) {
    node.className = 'cb-tray-glyph';
    node.appendChild(icon);
  }
}

function render(id) {
  const tray = trayEl();
  if (!tray) return;
  const spec = icons.get(id);
  if (!spec) return;
  let el = /** @type {HTMLElement & { _clickWired?: boolean, _ctxWired?: boolean }} */ (tray.querySelector(`cb-tray-icon[data-id="${id}"]`));
  if (!el) {
    el = /** @type {HTMLElement & { _clickWired?: boolean, _ctxWired?: boolean }} */ (document.createElement('cb-tray-icon'));
    el.dataset.id = id;
    // Enter animation: starts collapsed (width 0, opacity 0) and
    // transitions to natural width on the next frame.
    el.classList.add('entering');
    tray.appendChild(el);
    registerTrayIcon(id, el);
    // Drop the is-empty class FIRST so the container re-expands in the
    // same frame the icon starts sliding in.
    syncEmptyState();
    requestAnimationFrame(() => el.classList.remove('entering'));
  }
  // data-tooltip drives the custom hover tooltip (see installTooltipManager).
  // We deliberately do NOT set the `title` attribute — the browser's native
  // tooltip would race with ours.
  el.dataset.tooltip = spec.label || id;
  el.setAttribute('aria-label', spec.label || id);
  // If the tooltip is already visible for this icon, refresh its text in
  // place so updates (e.g. Player's now-playing change) don't wait for a
  // re-hover.
  if (currentTooltipTarget === el && tooltipEl && tooltipEl.classList.contains('open')) {
    tooltipEl.textContent = el.dataset.tooltip;
  }
  if (spec.attention) el.setAttribute('attention', '');
  else el.removeAttribute('attention');
  if (spec.playing) el.setAttribute('playing', '');
  else el.removeAttribute('playing');

  const glyph = el.querySelector('.cb-tray-glyph');
  if (glyph) setGlyph(glyph, spec.icon);

  if (spec.onClick && !el._clickWired) {
    el._clickWired = true;
    el.addEventListener('click', (e) => {
      e.preventDefault();
      spec.onClick(e);
    });
  }
  if (spec.onContextMenu && !el._ctxWired) {
    el._ctxWired = true;
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      spec.onContextMenu(e);
    });
  }
}

export function add(spec) {
  if (!spec || !spec.id) throw new Error('tray.add: id required');
  icons.set(spec.id, { ...spec });
  render(spec.id);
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
  el.classList.add('leaving');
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
    requestAnimationFrame(() => tray.classList.remove('bootstrapping'));
  });
}

// ── Custom hover tooltip ───────────────────────────────────────────────
// Replaces the native browser tooltip (which we suppress by not setting
// `title`). Single shared <div> appended to <body>, positioned above the
// hovered tray icon after a small delay. Hides instantly on leave.

let tooltipEl = null;
let tooltipShowTimer = 0;
let currentTooltipTarget = null;
const TOOLTIP_DELAY_MS = 350;
const TOOLTIP_GAP_PX = 6;

function ensureTooltipEl() {
  if (tooltipEl) return tooltipEl;
  tooltipEl = document.createElement('div');
  tooltipEl.className = 'cb-tray-tooltip';
  document.body.appendChild(tooltipEl);
  return tooltipEl;
}

function placeTooltip(target) {
  if (!target.isConnected) return hideTooltipNow();
  const el = ensureTooltipEl();
  const text = target.dataset.tooltip;
  if (!text) return hideTooltipNow();
  el.textContent = text;
  // Measure invisibly, then snap to position above the target, horizontally
  // centered and clamped to the viewport so long now-playing titles don't
  // run off the right edge near the system tray.
  el.classList.add('measuring');
  el.classList.add('open');
  const r = target.getBoundingClientRect();
  const tw = el.offsetWidth;
  const th = el.offsetHeight;
  let left = r.left + r.width / 2 - tw / 2;
  left = Math.max(4, Math.min(window.innerWidth - tw - 4, left));
  const top = r.top - th - TOOLTIP_GAP_PX;
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  el.classList.remove('measuring');
}

function hideTooltipNow() {
  if (tooltipShowTimer) { clearTimeout(tooltipShowTimer); tooltipShowTimer = 0; }
  if (tooltipEl) tooltipEl.classList.remove('open');
  currentTooltipTarget = null;
}

let tooltipInstalled = false;
function installTooltipManager() {
  if (tooltipInstalled) return;
  tooltipInstalled = true;
  document.addEventListener('pointerover', (e) => {
    const tgt = /** @type {HTMLElement | null} */ (e.target);
    const t = tgt && tgt.closest
      ? tgt.closest('cb-tray-icon[data-tooltip], cb-quick-launch-icon[data-tooltip]')
      : null;
    if (!t) return;
    if (t === currentTooltipTarget) return;
    hideTooltipNow();
    currentTooltipTarget = t;
    tooltipShowTimer = setTimeout(() => placeTooltip(t), TOOLTIP_DELAY_MS);
  });
  document.addEventListener('pointerout', (e) => {
    const tgt = /** @type {HTMLElement | null} */ (e.target);
    const t = tgt && tgt.closest
      ? tgt.closest('cb-tray-icon[data-tooltip], cb-quick-launch-icon[data-tooltip]')
      : null;
    if (!t || t !== currentTooltipTarget) return;
    // Suppress flicker when the pointer crosses between children of the
    // same tray icon (relatedTarget stays inside).
    if (e.relatedTarget && t.contains(/** @type {Node} */ (e.relatedTarget))) return;
    hideTooltipNow();
  });
  // Any click that dismisses the icon (drag, menu open, app launch) should
  // also drop the tooltip.
  document.addEventListener('pointerdown', hideTooltipNow, true);
}

installTooltipManager();
