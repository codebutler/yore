// Task buttons. One button per "open" cb-window — specifically: any
// registered window that is either solo (no group) or is its group's
// lead. Subscribes to wm.onWindowsChange and re-renders the strip on
// any add/remove/visibility/activation change.
//
// Click behavior (Windows convention):
//   visible + active  → minimize
//   visible + !active → bring to front (activate)
//   minimized         → restore (and activate)
//
// Minimize / restore go through window.minimizeWindow + dock.restoreWindow
// today (those still belong to dock.js until step 7 swaps them out for
// the WM lifecycle ops and the FLIP morph targets these buttons).

import { listWindows, onWindowsChange, bringToFront } from '../window-manager/index.js';

let stripEl = null;

function isLead(win) {
  const group = win.getAttribute('group');
  return !group || win.hasAttribute('group-lead');
}

function titleFor(win) {
  return win.getAttribute('label') || win.getAttribute('title') || 'Window';
}

function targetIdFor(win) {
  // Stable id for the FLIP morph to point at later. Prefer the explicit
  // dock id (set today by the old dock; will be removed in step 7) and
  // fall back to a generated id stashed on the element.
  if (win.dataset.dockId) return win.dataset.dockId;
  if (!win.dataset.taskId) {
    win.dataset.taskId = 'task-' + (titleFor(win).toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  }
  return win.dataset.taskId;
}

function rebuild() {
  if (!stripEl) return;
  const wins = listWindows().filter(isLead);
  // Stable order: by insertion (window registry preserves insertion).
  // Future: persist user-ordered preference here.
  const have = new Map();
  for (const btn of stripEl.querySelectorAll('cb-task-button')) {
    have.set(btn.dataset.target, btn);
  }
  const want = new Set();
  for (const win of wins) {
    const id = targetIdFor(win);
    want.add(id);
    let btn = have.get(id);
    if (!btn) {
      btn = document.createElement('cb-task-button');
      btn.dataset.target = id;
      btn.setAttribute('label', titleFor(win));
      stripEl.appendChild(btn);
      btn.addEventListener('click', () => clickButton(win));
    } else {
      btn.setLabel?.(titleFor(win));
    }
    // State classes mirror window state so CSS can style:
    //   .pressed  → window is visible+active
    //   .min      → window is minimized
    const minimized = win.classList.contains('minimized');
    const active = win.classList.contains('active');
    btn.classList.toggle('pressed', !minimized && active);
    btn.classList.toggle('min', minimized);
  }
  for (const [id, btn] of have) {
    if (!want.has(id)) btn.remove();
  }
}

function clickButton(win) {
  const minimized = win.classList.contains('minimized');
  const active = win.classList.contains('active');
  if (minimized) {
    // Restore: dock.js still owns the FLIP morph for now. If the window
    // has a min-id (dock-set), restoreWindow handles fade-in. Otherwise
    // strip .minimized + activate directly.
    const id = win.dataset.minId;
    if (id && window.restoreWindow) {
      window.restoreWindow(id);
    } else {
      win.classList.remove('minimized');
      bringToFront(win);
    }
  } else if (active) {
    // Minimize: same path as cb-close clicks (window.minimizeWindow,
    // set by main.js → dock.js).
    if (window.minimizeWindow) window.minimizeWindow(win);
    else win.classList.add('minimized');
  } else {
    bringToFront(win);
  }
}

export function initTaskButtons() {
  stripEl = document.querySelector('.cb-tasks');
  if (!stripEl) return;
  onWindowsChange(rebuild);
  rebuild();
}
