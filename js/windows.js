// Schematic window behavior: activate/focus stack, drag (magnetic-ease via
// transform), resize, layout, body collapse, archive toggle, and click-to-
// open from minimized state. Dock + minimize/restore live in dock.js.

import { CELL, setResizingWindow } from './state.js';

// Activation stack ----------------------------------------------------------

let topZ = 10;
let activeStack = [];

export function activateWindow(win) {
  topZ++;
  win.style.zIndex = topZ;
  document.querySelectorAll('.schematic.active').forEach(w => {
    if (w !== win) w.classList.remove('active');
  });
  win.classList.add('active');
  activeStack = activeStack.filter(w => w !== win);
  activeStack.push(win);
}

export function focusPrevious() {
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const w = activeStack[i];
    if (!w.classList.contains('minimized') && document.body.contains(w)) {
      activateWindow(w);
      return;
    }
  }
  const visible = [...document.querySelectorAll('.schematic:not(.minimized)')];
  if (visible.length) {
    visible.sort((a, b) => (parseInt(b.style.zIndex) || 0) - (parseInt(a.style.zIndex) || 0));
    activateWindow(visible[0]);
  }
}

export function removeFromActiveStack(win) {
  activeStack = activeStack.filter(w => w !== win);
}

// Inner content height management ------------------------------------------

export function applyHeight(win, h) {
  const scroll = win.querySelector('.schematic-scroll');
  const titlebar = win.querySelector('.schematic-titlebar');
  const toolbar = win.querySelector('.schematic-toolbar');
  const statusbar = win.querySelector('.schematic-statusbar');
  const chrome = (titlebar?.offsetHeight || 0) + (toolbar?.offsetHeight || 0) + (statusbar?.offsetHeight || 0) + 2;
  const innerH = Math.max(80, h - chrome);
  if (scroll) {
    scroll.style.height = innerH + 'px';
  } else {
    const grids = win.querySelectorAll('.file-grid');
    if (grids.length) {
      grids.forEach(g => g.style.height = innerH + 'px');
    } else {
      const inner = win.querySelector('.schematic-body-inner');
      if (inner) {
        inner.style.height = innerH + 'px';
        inner.style.overflowY = 'auto';
      }
    }
  }
}

// Activation & deactivation event wiring -----------------------------------

function wireActivation() {
  document.querySelectorAll('.schematic').forEach(win => {
    win.addEventListener('mousedown', (e) => {
      const wasInactive = !win.classList.contains('active');
      activateWindow(win);
      if (wasInactive && !e.target.closest('.schematic-titlebar')) {
        win.__swallowClick = true;
      }
    });
    win.addEventListener('click', (e) => {
      if (win.__swallowClick) {
        e.preventDefault();
        e.stopPropagation();
        win.__swallowClick = false;
      }
    }, true);
  });
  const firstWin = document.querySelector('.schematic:not(.minimized)');
  if (firstWin) firstWin.classList.add('active');
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.schematic, .dock-icon')) {
      document.querySelectorAll('.schematic.active').forEach(w => w.classList.remove('active'));
    }
  });
}

// Drag windows by titlebar -------------------------------------------------

function wireDrag() {
  document.querySelectorAll('.schematic-titlebar').forEach(bar => {
    bar.addEventListener('mousedown', (e) => {
      if (e.target.closest('.schematic-close, .schematic-collapse')) return;
      const win = bar.closest('.schematic');
      if (!win) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const startLeft = parseFloat(win.style.left) || 0;
      const startTop = parseFloat(win.style.top) || 0;
      setResizingWindow(win);
      const half = CELL / 2;
      function onMove(ev) {
        const rawL = startLeft + ev.clientX - startX;
        const rawT = startTop + ev.clientY - startY;
        const snapL = Math.round(rawL / CELL) * CELL;
        const snapT = Math.round(rawT / CELL) * CELL;
        const dL = rawL - snapL;
        const dT = rawT - snapT;
        const offX = dL * Math.abs(dL) / half;
        const offY = dT * Math.abs(dT) / half;
        win.style.left = snapL + 'px';
        win.style.top = snapT + 'px';
        win.style.transform = `translate(${offX}px, ${offY}px)`;
      }
      function onUp() {
        win.classList.add('settling');
        win.style.transform = 'translate(0, 0)';
        setTimeout(() => {
          win.classList.remove('settling');
          win.style.transform = '';
        }, 200);
        setResizingWindow(null);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  });
}

// Resize handle ------------------------------------------------------------

function wireResize() {
  document.querySelectorAll('.schematic').forEach(win => {
    if (win.querySelector('.schematic-resize')) return;
    if (win.title === 'Player') return;
    const handle = document.createElement('div');
    handle.className = 'schematic-resize';
    win.appendChild(handle);

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = win.offsetWidth;
      const startH = win.offsetHeight;
      setResizingWindow(win);
      const half = CELL / 2;
      let pendingW = startW, pendingH = startH;

      function onMove(ev) {
        const rawW = Math.max(220, startW + ev.clientX - startX);
        const rawH = Math.max(120, startH + ev.clientY - startY);
        const snapW = Math.max(220, Math.round(rawW / CELL) * CELL);
        const snapH = Math.max(120, Math.round(rawH / CELL) * CELL);
        const dW = rawW - snapW;
        const dH = rawH - snapH;
        const easedW = snapW + dW * Math.abs(dW) / half;
        const easedH = snapH + dH * Math.abs(dH) / half;
        pendingW = snapW;
        pendingH = snapH;
        win.style.width = easedW + 'px';
        applyHeight(win, easedH);
      }
      function onUp() {
        win.classList.add('settling');
        win.style.width = pendingW + 'px';
        applyHeight(win, pendingH);
        setTimeout(() => win.classList.remove('settling'), 200);
        setResizingWindow(null);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  });
}

// Archive toggle (Work / Projects switching between current and archive) ---

export function toggleArchive(btn, show) {
  const win = btn.closest('.schematic');
  if (!win) return;
  const currentH = win.offsetHeight;
  win.classList.toggle('show-archive', show);
  applyHeight(win, currentH);
}
export function showArchive(btn) { toggleArchive(btn, true); }
export function hideArchive(btn) { toggleArchive(btn, false); }

// Collapse a window's body --------------------------------------------------

export function toggleCollapse(btn) {
  const schematic = btn.closest('.schematic');
  const body = schematic.querySelector('.schematic-body');
  const isCollapsed = schematic.classList.contains('collapsed');
  setResizingWindow(schematic);
  const clearFlag = () => {
    setResizingWindow(null);
  };
  if (isCollapsed) {
    schematic.classList.remove('collapsed');
    const target = body.scrollHeight;
    body.style.height = '0px';
    body.offsetHeight;
    body.style.height = target + 'px';
    body.addEventListener('transitionend', function h() {
      body.style.height = '';
      body.removeEventListener('transitionend', h);
      clearFlag();
    });
  } else {
    body.style.height = body.scrollHeight + 'px';
    body.offsetHeight;
    schematic.classList.add('collapsed');
    body.style.height = '0px';
    body.addEventListener('transitionend', function h() {
      body.removeEventListener('transitionend', h);
      clearFlag();
    });
  }
}

// Layout --------------------------------------------------------------------

export const RESERVED_BOTTOM = 110;

export function layoutWindows() {
  const snap = v => Math.round(v / CELL) * CELL;
  const RESERVED_RIGHT = 100;
  const W = window.innerWidth - RESERVED_RIGHT;
  const P = 30;
  const gap = 20;

  const availW = W - P * 2;
  const leftWidth = 360;
  let rightWidth = snap(Math.min(560, availW - leftWidth - gap));
  if (rightWidth < 320) rightWidth = 320;

  const leftLeft = P;
  const rightLeft = snap(W - rightWidth - P);

  function set(title, opts) {
    const el = document.querySelector(`.schematic[title="${title}"]`);
    if (!el) return;
    if (opts.left != null) el.style.left = snap(opts.left) + 'px';
    if (opts.top != null) el.style.top = snap(opts.top) + 'px';
    if (opts.width != null) el.style.width = snap(opts.width) + 'px';
  }

  const midWidth = 340;
  const sideWidth = 340;
  const midLeft = snap(leftLeft + sideWidth + gap);
  const tlWidth = snap(Math.min(560, W - sideWidth - gap - midWidth - gap - P * 2));
  const tlLeft = snap(W - tlWidth - P);

  set('About', { left: leftLeft, top: P, width: sideWidth });
  set('Work', { left: midLeft, top: P + 20, width: midWidth });
  set('Projects', { left: leftLeft, width: sideWidth });
  set('Timeline', { left: tlLeft, top: P, width: tlWidth });

  requestAnimationFrame(() => {
    const get = (title) => document.querySelector(`.schematic[title="${title}"]`);
    const aboutEl = get('About');
    const projectsEl = get('Projects');
    if (aboutEl && projectsEl) {
      projectsEl.style.top = snap(P + aboutEl.offsetHeight + 30) + 'px';
    }
  });

  set('Contact', { left: leftLeft + 20, top: P + 80, width: leftWidth });
  set('Work / Archive', { left: leftLeft + 80, top: P + 340, width: leftWidth });
  set('Projects / Archive', { left: leftLeft + 130, top: P + 620, width: leftWidth });
  set('Music', { left: leftLeft, top: P + 40, width: 360 });
  set('Player', { left: midLeft, top: P + 280, width: 360 });
}

// Open a minimized window directly (e.g. from a folder click) --------------

export function openWindow(targetId) {
  const win = document.querySelector('.schematic[data-min-id="' + targetId + '"]');
  if (!win) return;
  win.classList.remove('minimized');
  delete win.dataset.minId;
  const icon = document.querySelector('.dock-icon[data-target="' + targetId + '"]');
  if (icon) icon.remove();
  activateWindow(win);
}

// One-shot wiring entrypoint ------------------------------------------------

export function initWindows() {
  wireActivation();
  wireDrag();
  wireResize();
  layoutWindows();
  window.addEventListener('resize', layoutWindows);
}
