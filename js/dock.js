// Dock build + the FLIP-style minimize/restore animation that morphs a
// <cb-window> into and out of its <cb-dock-icon>.

import { activateWindow, focusPrevious, removeFromActiveStack, notifyWindowDeactivated } from './components/cb-window.js';
import { clearHoverIf } from './canvas-grid.js';

const FADE_MS = 150;
const SHRINK_MS = 300;

// Apps can subscribe to "I'm being minimized / hidden" so they can pause
// audio, stop rAF loops, etc. without dock.js needing to know about them.
// The player uses this; nothing else does yet. Lets us keep dock.js free
// of static dependencies on app modules — the dependency now flows the
// other direction (apps register with the dock when they boot).
const minimizeHooks = new Set();
export function onBeforeMinimize(fn) {
  minimizeHooks.add(fn);
  return () => minimizeHooks.delete(fn);
}
function fireBeforeMinimize(win) {
  for (const fn of minimizeHooks) {
    try { fn(win); } catch (e) { console.error('[dock] minimize hook threw:', e); }
  }
}

// Elements inside the window that fade in/out during the animation. The
// `cb-body` includes the bulk of the contents; titlebar children animate
// alongside so the morph looks like one motion.
function getFadeEls(win) {
  return win.querySelectorAll('.cb-title, cb-close, cb-collapse, cb-body');
}

// Animate one window's FLIP morph toward the dock icon at iconRect. The
// caller pre-resolves iconRect so multiple group members can share a
// single dock target.
function animateMinimize(win, iconRect, id, opts = {}) {
  const winRect = win.getBoundingClientRect();
  const dx = iconRect.left + iconRect.width/2 - (winRect.left + winRect.width/2);
  const dy = iconRect.top + iconRect.height/2 - (winRect.top + winRect.height/2);
  const scale = iconRect.width / winRect.width;

  win.dataset.animating = '1';
  clearHoverIf(win);

  const fadeEls = getFadeEls(win);
  fadeEls.forEach(el => {
    el.style.transition = `opacity ${FADE_MS}ms ease`;
    el.style.opacity = '0';
  });

  setTimeout(() => {
    win.style.transformOrigin = 'center';
    win.style.transition = `transform ${SHRINK_MS}ms ease`;
    win.offsetHeight;
    win.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;

    setTimeout(() => {
      win.classList.add('minimized');
      win.style.transform = '';
      win.style.transition = '';
      win.style.transformOrigin = '';
      fadeEls.forEach(el => {
        el.style.opacity = '';
        el.style.transition = '';
      });
      delete win.dataset.animating;
      if (opts.setMinId) win.dataset.minId = id;
      win.classList.remove('active');
      removeFromActiveStack(win);
      notifyWindowDeactivated(win);
      if (opts.onComplete) opts.onComplete();
    }, SHRINK_MS);
  }, FADE_MS);
}

export function minimizeWindow(winOrBtn) {
  // Accept either the window itself or anything inside it (cb-close click).
  const win = winOrBtn.tagName === 'CB-WINDOW'
    ? winOrBtn
    : winOrBtn.closest('cb-window');
  if (!win || win.dataset.animating) return;
  const id = win.dataset.dockId;
  const icon = id ? document.querySelector(`cb-dock-icon[data-target="${id}"]`) : null;
  // No dock icon — close means "hide". Used by the Player cluster, which
  // is launched from the desktop toys menu and has no dock entry.
  if (!icon) { hideWindowGroup(win); return; }

  // Apps that need to pause work on minimize register a hook (see
  // onBeforeMinimize). Player uses this to stop its viz rAF + pause audio.
  fireBeforeMinimize(win);

  // Briefly show the icon (no transition) so we can measure where each
  // window needs to fly to. The icon then goes back to its "morphing"
  // state for the rest of the animation.
  icon.style.transition = 'none';
  icon.removeAttribute('empty');
  const iconRect = icon.querySelector('cb-dock-icon-window').getBoundingClientRect();
  icon.setAttribute('empty', '');
  icon.offsetHeight;
  icon.style.transition = '';
  icon.setAttribute('morphing', '');
  icon.removeAttribute('empty');

  // Collect every group member (attached or detached) so the whole cluster
  // flies into the dock together.
  const group = win.hasAttribute('group-lead') ? win.getAttribute('group') : null;
  const cluster = group
    ? [...document.querySelectorAll(`cb-window[group="${group}"]`)]
    : [win];

  let pending = cluster.length;
  for (const member of cluster) {
    animateMinimize(member, iconRect, id, {
      setMinId: member === win,
      onComplete: () => {
        if (--pending === 0) {
          icon.removeAttribute('morphing');
          focusPrevious();
        }
      },
    });
  }
}

function animateRestore(win, iconRect, opts = {}) {
  const winRect = win.getBoundingClientRect();
  const dx = iconRect.left + iconRect.width/2 - (winRect.left + winRect.width/2);
  const dy = iconRect.top + iconRect.height/2 - (winRect.top + winRect.height/2);
  const scale = iconRect.width / winRect.width;

  const fadeEls = getFadeEls(win);
  fadeEls.forEach(el => {
    el.style.transition = 'none';
    el.style.opacity = '0';
  });
  win.style.transformOrigin = 'center';
  win.style.transition = 'none';
  win.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  win.offsetHeight;

  win.style.transition = `transform ${SHRINK_MS}ms ease`;
  win.style.transform = '';

  setTimeout(() => {
    fadeEls.forEach(el => {
      el.style.transition = `opacity ${FADE_MS}ms ease`;
      el.style.opacity = '';
    });
    setTimeout(() => {
      win.style.transition = '';
      win.style.transform = '';
      win.style.transformOrigin = '';
      fadeEls.forEach(el => { el.style.transition = ''; });
      delete win.dataset.animating;
      if (opts.clearMinId) delete win.dataset.minId;
      if (opts.onComplete) opts.onComplete();
    }, FADE_MS);
  }, SHRINK_MS);
}

// Show / hide a window cluster with the same fade/scale transition used
// when windows first appear on load. Achieved by toggling .visible on
// the .fade-in class (see css/base.css). Used by toys-menu launched
// windows (e.g. the Player) that don't live in the dock.
// Must match the opacity/transform transition durations in base.css's
// .fade-in rule — otherwise we add .minimized before the fade finishes.
const SHOW_HIDE_MS = 500;

function clusterMembers(win) {
  const group = win.getAttribute('group');
  return group
    ? [...document.querySelectorAll(`cb-window[group="${group}"]`)]
    : [win];
}

export function showWindowGroup(lead) {
  const members = clusterMembers(lead);
  for (const m of members) {
    if (m._hideTimer) { clearTimeout(m._hideTimer); m._hideTimer = null; }
    // Strip .visible first so the upcoming add re-triggers the transition
    // from opacity 0 / scale 0.98. Removing .minimized makes the window
    // render at opacity 0 (no .visible), then the reflow + .visible add
    // animates it back in.
    m.classList.remove('visible');
    m.classList.remove('minimized');
  }
  // Force reflow so the browser commits the opacity-0 state before .visible
  // re-adds opacity-1 — otherwise the class toggle is coalesced and no
  // transition fires.
  members.forEach(m => void m.offsetWidth);
  for (const m of members) m.classList.add('visible');
  activateWindow(lead);
}

export function hideWindowGroup(win) {
  const members = clusterMembers(win);
  fireBeforeMinimize(win);
  for (const m of members) {
    if (m._hideTimer) { clearTimeout(m._hideTimer); m._hideTimer = null; }
    m.classList.remove('visible');
    m.classList.remove('active');
    removeFromActiveStack(m);
    notifyWindowDeactivated(m);
    // Add .minimized (display:none) only AFTER the fade-out completes,
    // so the window doesn't snap away mid-transition.
    m._hideTimer = setTimeout(() => {
      m.classList.add('minimized');
      m._hideTimer = null;
    }, SHOW_HIDE_MS);
  }
  focusPrevious();
}

export function restoreWindow(id) {
  const win = document.querySelector(`cb-window[data-min-id="${id}"]`);
  const icon = document.querySelector(`cb-dock-icon[data-target="${id}"]`);
  if (!win || !icon || win.dataset.animating) return;

  const group = win.hasAttribute('group-lead') ? win.getAttribute('group') : null;
  const cluster = group
    ? [...document.querySelectorAll(`cb-window[group="${group}"]`)]
    : [win];

  for (const m of cluster) {
    m.dataset.animating = '1';
    m.classList.remove('minimized');
  }
  activateWindow(win);

  const iconRect = icon.querySelector('cb-dock-icon-window').getBoundingClientRect();
  icon.setAttribute('morphing', '');
  icon.setAttribute('empty', '');

  let pending = cluster.length;
  for (const member of cluster) {
    animateRestore(member, iconRect, {
      clearMinId: member === win,
      onComplete: () => {
        if (--pending === 0) icon.removeAttribute('morphing');
      },
    });
  }
}

// Build the dock once, with a permanent slot for every titled window in a
// fixed order. Windows that start minimized retain their data-min-id so the
// icon is initially visible; windows that start open get the `empty` slot.
// 'Player' deliberately absent — the Player cluster is launched from the
// desktop right-click toys menu and managed via show/hideWindowGroup.
const DOCK_ORDER = ['About', 'Work', 'Projects', 'Timeline', 'Contact'];

export function initDock() {
  const dockEl = document.querySelector('cb-dock');
  if (!dockEl) return;
  DOCK_ORDER.forEach(title => {
    const win = document.querySelector(`cb-window[title="${title}"]`);
    if (!win) return;
    const id = 'dock-' + title.toLowerCase().replace(/\s+/g, '-');
    win.dataset.dockId = id;
    if (win.classList.contains('minimized')) {
      win.dataset.minId = id;
    }
    const label = (win.getAttribute('label') ||
                   (win.getAttribute('title') || '').toUpperCase()).split(/\s/)[0];
    const icon = document.createElement('cb-dock-icon');
    icon.dataset.target = id;
    icon.setAttribute('label', label);
    if (!win.classList.contains('minimized')) {
      icon.setAttribute('empty', '');
    }
    dockEl.appendChild(icon);
  });
}
