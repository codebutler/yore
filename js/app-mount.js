// mountApp(manifest) — creates a <cb-window> from JS and inserts it into
// the desktop. Replaces the per-app <cb-window> blocks that used to live
// in index.html: apps now own their own markup top-to-bottom.
//
// Manifest fields mirror the old HTML attributes:
//   app           — stable app id (e.g. 'notes', 'cards'). Set as the
//                   `app=""` attribute on cb-window so per-app CSS can
//                   target it via @scope (cb-window[app="<id>"])
//                   instead of relying on title (titles can vary —
//                   Notes uses the file path as its title, chat opens
//                   per-room/per-buddy windows, etc.).
//   title         — window title (required)
//   label         — optional title-bar label override
//   labelSuffix   — optional " / ARCHIVE"-style suffix
//   minId         — id for the matching task button (default: derived from title)
//   minimized     — start minimized (boolean)
//   noResize      — suppress the resize handle (boolean)
//   resizeY       — y-axis-only resize handle (boolean)
//   noClose       — hide the close (×) titlebar button (boolean)
//   noMinimize    — hide the minimize (_) titlebar button (boolean)
//   noMaximize    — hide the maximize (□) titlebar button (boolean)
//   noTaskButton  — skip the taskbar task-button entirely (boolean).
//                   Pair with trayId for tray-only apps whose
//                   minimize FLIP morphs into a tray icon instead.
//   utility       — mark as a utility window (boolean). Renders with a
//                   compact titlebar via the `utility` attribute, used
//                   by short-lived dialogs (Info, Preferences,
//                   connection prompts) where the full chrome reads as
//                   too heavy.
//   trayId        — tray icon id this window animates toward when
//                   minimized (used when noTaskButton is set).
//   minWidth      — px floor for user resize (default 220).
//   minHeight     — px floor for user resize (default 60). Apps with
//                   mandatory chrome (toolbar + statusbar) bump this.
//   startClosed   — mount the window populated + hidden, with the
//                   "closed" state set. Eager apps that need to exist
//                   for layout but shouldn't appear in the taskbar
//                   until the user launches them use this.
//   group         — group name (for clustered windows like the Amp cluster)
//   groupLead     — mark as the lead of a group (boolean)
//   dockTo        — title of the cluster member this window docks against
//                   (sets data-dock-to so the dock topology knows the
//                    parent; subordinates without it get assigned a
//                    bottom-chain default on first interaction).
//   dockSide      — top | bottom | left | right — which edge of dockTo we
//                   sit against. Default: bottom.
//   userClosed    — start hidden, surviving cluster show/restore (i.e.
//                   the panel is "off by default", revealable via an
//                   explicit toggle but not by the lead being shown).
//   onClose       — optional (win) => void override for the X button.
//                   When set, replaces the default hide flow — closeWindow
//                   still runs the dirty-check + TOPIC_BEFORE_CLOSE emit,
//                   then calls this instead of hideWindowGroup. Use for
//                   apps where × means "quit" rather than "hide" (Amp).
//   body          — Node or () => Node — the window body. Required.
//
// Returns the mounted cb-window element. Apps typically capture it to call
// .setKeyHandler(...) or to query for inner elements.

import './components/cb-window.js';
import './components/cb-toolbar.js';
import './components/cb-select.js';
import { CELL } from './state.js';
import { isMobile } from './mobile.js';
import { maximizeWindow } from './window-actions.js';
import { workingArea } from './window-manager/index.js';
import { registerWindow } from './app-registry.js';

function setAttr(el, name, value) {
  if (value == null || value === false || value === '') return;
  if (value === true) el.setAttribute(name, '');
  else el.setAttribute(name, value);
}

// Cascade tracker for lazy-mounted windows. Each new window without an
// explicit position lands a step down-right from the previous one, so
// they don't pile up at 0,0. Wraps back near the start after a few so
// the cascade never marches off-screen. Eager apps with positions set by
// layoutWindows() override this on the next layout pass.
let cascadeIdx = 0;
const CASCADE_STEP = 30;
const CASCADE_WRAP = 8;
const CASCADE_BASE_X = 120;
const CASCADE_BASE_Y = 80;
function snap(v) { return Math.round(v / CELL) * CELL; }
function cascadePosition() {
  const i = cascadeIdx++ % CASCADE_WRAP;
  return {
    left: snap(CASCADE_BASE_X + i * CASCADE_STEP),
    top:  snap(CASCADE_BASE_Y + i * CASCADE_STEP),
  };
}

export async function mountApp(manifest) {
  if (!manifest.app) {
    throw new Error('mountApp: `app` is required (drives taskbar icon, CSS @scope, and process registration)');
  }
  const win = document.createElement('cb-window');
  setAttr(win, 'app', manifest.app);
  setAttr(win, 'title', manifest.title);
  setAttr(win, 'label', manifest.label);
  setAttr(win, 'label-suffix', manifest.labelSuffix);
  setAttr(win, 'min-id', manifest.minId);
  setAttr(win, 'minimized', manifest.minimized);
  setAttr(win, 'no-resize', manifest.noResize);
  setAttr(win, 'resize-y', manifest.resizeY);
  setAttr(win, 'no-close', manifest.noClose);
  setAttr(win, 'no-minimize', manifest.noMinimize);
  setAttr(win, 'no-maximize', manifest.noMaximize);
  setAttr(win, 'no-task-button', manifest.noTaskButton);
  setAttr(win, 'utility', manifest.utility);
  setAttr(win, 'min-width',  manifest.minWidth);
  setAttr(win, 'min-height', manifest.minHeight);
  if (manifest.trayId) win.dataset.trayId = manifest.trayId;
  // startClosed: mount the window populated but hidden from the taskbar
  // and as if the user had clicked X. Used by eager-mounted shells that
  // need to exist for layout/render but shouldn't show up in the
  // taskbar until the user actually launches them.
  if (manifest.startClosed) win.dataset.closed = '1';
  setAttr(win, 'group', manifest.group);
  setAttr(win, 'group-lead', manifest.groupLead);
  if (manifest.dockTo) win.dataset.dockTo = manifest.dockTo;
  if (manifest.dockSide) win.dataset.dockSide = manifest.dockSide;
  if (manifest.userClosed) win.dataset.userClosed = '1';
  if (typeof manifest.onClose === 'function') win._closeAction = manifest.onClose;

  // Resolve the body before connecting to the DOM so cb-window's
  // connectedCallback sees the children and wraps them in a <cb-body>.
  // body can be: a Node, an array of Nodes, a function returning either,
  // or a Promise of either (template loaders are async).
  let bodyNode = typeof manifest.body === 'function' ? manifest.body() : manifest.body;
  if (bodyNode && typeof bodyNode.then === 'function') bodyNode = await bodyNode;
  if (Array.isArray(bodyNode)) {
    for (const n of bodyNode) if (n) win.appendChild(n);
  } else if (bodyNode) {
    win.appendChild(bodyNode);
  }

  const host = document.getElementById('content');
  if (!host) throw new Error('mountApp: #content not found');
  host.appendChild(win);

  // Register this window with the owning process record so killApp()
  // can forcibly remove it. Windows are never removed from the DOM in
  // normal flow (close just sets data-closed) — the only path that
  // actually el.remove()s a cb-window is the kill walk, which also
  // clears the entry from the record.
  if (manifest.app) registerWindow(manifest.app, win);

  // Initial placement fallback. layoutWindows() positions a few known
  // titles by name on load + resize, but lazy-mounted windows (Calculator,
  // Notes, Talk's various windows, etc.) aren't in that list. Without a
  // fallback they all stack at the top-left corner. Apply a cascade so
  // each successive new window lands offset from the last.
  if (!win.style.left && !win.style.top) {
    const { left, top } = cascadePosition();
    win.style.left = left + 'px';
    win.style.top = top + 'px';
  }

  // Windows mount with .fade-in (opacity:0) and only become visible
  // when .visible is added. The boot path adds .visible to all eager
  // windows after fonts load. Post-boot mounts (Filer, lazy app
  // launches) never get that batch add — flip .visible on now if the
  // boot has already finished, otherwise leave it to the boot path.
  // Force a reflow first so the .fade-in starting state (opacity:0,
  // scale 0.98) is committed before .visible flips us to the end
  // state — otherwise the synchronous class adds get coalesced and
  // the browser skips the fade-in transition entirely. showWindowGroup
  // does the same dance for re-shown windows.
  const contentEl = document.getElementById('content');
  if (contentEl && contentEl.classList.contains('fonts-loaded')) {
    void win.offsetWidth;
    win.classList.add('visible');
  }
  // Mobile: every window opens maximized — regular apps and utility
  // dialogs alike. CE-style chrome assumes the foreground window owns
  // the screen, and floating utility popovers on a phone read as broken
  // (small, off-center, no way to dismiss without precision tapping).
  if (isMobile()) {
    maximizeWindow(win);
  }
  return win;
}

// Set (or clear) a custom raster icon for a window. Used by apps whose
// individual windows need per-window glyphs that aren't the app's
// launcher icon — Buddies IM windows use the buddy's identicon so each
// task button carries the buddy's avatar.
//
// Task-buttons (and any future window-list renderer) read this via a
// MutationObserver on the `data-icon-img` attribute, so the taskbar
// refreshes on every change. Pass null/undefined to clear.
export function setWindowIcon(win, imageUrl) {
  if (!win) return;
  if (imageUrl) win.dataset.iconImg = imageUrl;
  else delete win.dataset.iconImg;
}
