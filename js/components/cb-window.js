// <cb-window title="…" label="…" min-id="…" minimized no-resize label-suffix="…">
//
// Replaces <div class="schematic">. Stamps its own <cb-titlebar> (with
// <cb-close>, .cb-title text + optional .cb-title-suffix, <cb-collapse>),
// wraps the author-supplied children in <cb-body>, and (unless no-resize)
// appends a <cb-resize> handle. Owns drag (magnetic-ease via transform),
// resize, activation stack, and body collapse. Minimize/restore animation
// stays in dock.js because it bridges this element and <cb-dock-icon>.

import { CELL, setResizingWindow } from '../state.js';

const SETTLE_MS = 200;

let topZ = 10;
let activeStack = [];

function bringToFront(win) {
  topZ++;
  win.style.zIndex = topZ;
  document.querySelectorAll('cb-window.active').forEach(w => {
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
      bringToFront(w);
      return;
    }
  }
  const visible = [...document.querySelectorAll('cb-window:not(.minimized)')];
  if (visible.length) {
    visible.sort((a, b) => (parseInt(b.style.zIndex) || 0) - (parseInt(a.style.zIndex) || 0));
    bringToFront(visible[0]);
  }
}

export function removeFromActiveStack(win) {
  activeStack = activeStack.filter(w => w !== win);
}

// Public alias re-exported through windows.js for use by dock + midi-player.
export { bringToFront as activateWindow };

class CbWindow extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;

    const label = this.getAttribute('label') ||
                  (this.getAttribute('title') || '').toUpperCase();
    const labelSuffix = this.getAttribute('label-suffix') || '';

    this.classList.add('fade-in', 'grid-highlight');
    if (this.hasAttribute('minimized')) {
      this.classList.add('minimized');
      const minId = this.getAttribute('min-id');
      if (minId) this.dataset.minId = minId;
    }

    // Capture author-supplied children before we replace them.
    const bodyChildren = [...this.childNodes];
    while (this.firstChild) this.removeChild(this.firstChild);

    // Titlebar -----------------------------------------------------------
    const titlebar = document.createElement('cb-titlebar');
    titlebar.appendChild(document.createElement('cb-close'));

    const titleSpan = document.createElement('span');
    titleSpan.className = 'cb-title';
    titleSpan.appendChild(document.createTextNode(label));
    if (labelSuffix) {
      const sfx = document.createElement('span');
      sfx.className = 'cb-title-suffix';
      sfx.textContent = labelSuffix;
      titleSpan.appendChild(sfx);
    }
    titlebar.appendChild(titleSpan);

    titlebar.appendChild(document.createElement('cb-collapse'));
    this.appendChild(titlebar);

    // Body ----------------------------------------------------------------
    const body = document.createElement('cb-body');
    for (const c of bodyChildren) body.appendChild(c);
    this.appendChild(body);

    // Resize handle (unless suppressed) ----------------------------------
    if (!this.hasAttribute('no-resize')) {
      this._resize = document.createElement('cb-resize');
      this.appendChild(this._resize);
      this._wireResize(this._resize);
    }

    // Listeners -----------------------------------------------------------
    this._wireActivation();
    this._wireDrag(titlebar);
  }

  // Activation ----------------------------------------------------------

  _wireActivation() {
    this.addEventListener('mousedown', (e) => {
      const wasInactive = !this.classList.contains('active');
      bringToFront(this);
      if (wasInactive && !e.target.closest('cb-titlebar')) {
        this.__swallowClick = true;
      }
    });
    this.addEventListener('click', (e) => {
      if (this.__swallowClick) {
        e.preventDefault();
        e.stopPropagation();
        this.__swallowClick = false;
      }
    }, true);
  }

  // Drag ----------------------------------------------------------------

  _wireDrag(titlebar) {
    titlebar.addEventListener('mousedown', (e) => {
      if (e.target.closest('cb-close, cb-collapse')) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const startLeft = parseFloat(this.style.left) || 0;
      const startTop = parseFloat(this.style.top) || 0;
      setResizingWindow(this);
      const half = CELL / 2;
      const onMove = (ev) => {
        const rawL = startLeft + ev.clientX - startX;
        const rawT = startTop + ev.clientY - startY;
        const snapL = Math.round(rawL / CELL) * CELL;
        const snapT = Math.round(rawT / CELL) * CELL;
        const dL = rawL - snapL;
        const dT = rawT - snapT;
        const offX = dL * Math.abs(dL) / half;
        const offY = dT * Math.abs(dT) / half;
        this.style.left = snapL + 'px';
        this.style.top = snapT + 'px';
        this.style.transform = `translate(${offX}px, ${offY}px)`;
      };
      const onUp = () => {
        this.classList.add('settling');
        this.style.transform = 'translate(0, 0)';
        setTimeout(() => {
          this.classList.remove('settling');
          this.style.transform = '';
        }, SETTLE_MS);
        setResizingWindow(null);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  // Resize --------------------------------------------------------------

  _wireResize(handle) {
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = this.offsetWidth;
      const startH = this.offsetHeight;
      setResizingWindow(this);
      const half = CELL / 2;
      let pendingW = startW, pendingH = startH;

      const onMove = (ev) => {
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
        this.style.width = easedW + 'px';
        this.applyHeight(easedH);
      };
      const onUp = () => {
        this.classList.add('settling');
        this.style.width = pendingW + 'px';
        this.applyHeight(pendingH);
        setTimeout(() => this.classList.remove('settling'), SETTLE_MS);
        setResizingWindow(null);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  // Inner content height ------------------------------------------------

  applyHeight(h) {
    const scroll = this.querySelector('.cb-scroll');
    const titlebar = this.querySelector('cb-titlebar');
    const toolbar = this.querySelector('cb-toolbar');
    const statusbar = this.querySelector('cb-statusbar');
    const chrome = (titlebar?.offsetHeight || 0) + (toolbar?.offsetHeight || 0) + (statusbar?.offsetHeight || 0) + 2;
    const innerH = Math.max(80, h - chrome);
    if (scroll) {
      scroll.style.height = innerH + 'px';
      return;
    }
    const grids = this.querySelectorAll('.file-grid');
    if (grids.length) {
      grids.forEach(g => g.style.height = innerH + 'px');
      return;
    }
    const inner = this.querySelector('.cb-body-inner');
    if (inner) {
      inner.style.height = innerH + 'px';
      inner.style.overflowY = 'auto';
    }
  }

  // Public API used by cb-close, cb-collapse, archive toggle ------------

  activate() { bringToFront(this); }

  toggleCollapse() {
    const body = this.querySelector('cb-body');
    const isCollapsed = this.classList.contains('collapsed');
    setResizingWindow(this);
    const clearFlag = () => setResizingWindow(null);
    if (isCollapsed) {
      this.classList.remove('collapsed');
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
      this.classList.add('collapsed');
      body.style.height = '0px';
      body.addEventListener('transitionend', function h() {
        body.removeEventListener('transitionend', h);
        clearFlag();
      });
    }
  }

  toggleArchive(show) {
    const currentH = this.offsetHeight;
    this.classList.toggle('show-archive', show);
    this.applyHeight(currentH);
  }
}

customElements.define('cb-window', CbWindow);

// Pure structural elements: no behavior, just need a tag binding so the
// browser upgrades them properly and CSS tag selectors target known names.
class Inert extends HTMLElement {}
customElements.define('cb-titlebar', class extends Inert {});
customElements.define('cb-body', class extends Inert {});
customElements.define('cb-toolbar', class extends Inert {});
customElements.define('cb-statusbar', class extends Inert {});
customElements.define('cb-resize', class extends Inert {});

// Click delegators: walk up to closest cb-window and call a method on it.
class CbClose extends HTMLElement {
  connectedCallback() {
    if (this._wired) return;
    this._wired = true;
    this.addEventListener('click', () => {
      const win = this.closest('cb-window');
      if (win) {
        // Dock module owns the minimize animation; access via the global
        // re-export wired by main.js to avoid a circular import here.
        window.minimizeWindow?.(win);
      }
    });
  }
}
customElements.define('cb-close', CbClose);

class CbCollapse extends HTMLElement {
  connectedCallback() {
    if (this._wired) return;
    this._wired = true;
    this.addEventListener('click', () => {
      this.closest('cb-window')?.toggleCollapse();
    });
  }
}
customElements.define('cb-collapse', CbCollapse);

// Activation: clicking the desktop (anywhere outside a window/dock-icon)
// deactivates all windows. Single document listener.
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('cb-window, cb-dock-icon')) {
    document.querySelectorAll('cb-window.active').forEach(w => w.classList.remove('active'));
  }
});
