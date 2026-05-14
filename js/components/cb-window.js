// <cb-window title="…" label="…" min-id="…" minimized no-resize label-suffix="…">
//
// Replaces <div class="schematic">. Stamps its own <cb-titlebar> (with
// <cb-close>, .cb-title text + optional .cb-title-suffix, <cb-collapse>),
// wraps the author-supplied children in <cb-body>, and (unless no-resize)
// appends a <cb-resize> handle. Owns drag (magnetic-ease via transform),
// resize, activation stack, and body collapse. Minimize/restore animation
// stays in dock.js because it bridges this element and <cb-dock-icon>.

import { CELL, setResizingWindow } from '../state.js';
import { pushHandler } from '../keyboard.js';

const SETTLE_MS = 200;

// How much of the titlebar must remain horizontally visible so the user
// can always grab it again. Vertically the entire titlebar must stay in
// the viewport — there's no point keeping a window if its drag handle
// can't be reached.
const MIN_TITLEBAR_VIS_X = 80;

// Clamp a window's { left, top } so its titlebar remains grabbable.
// Returns the clamped pair without mutating the DOM.
function clampWindowXY(win, left, top) {
  const titlebar = win.querySelector('cb-titlebar');
  const titlebarH = (titlebar && titlebar.offsetHeight) || 30;
  const winW = win.offsetWidth || 200;
  const minL = -(winW - MIN_TITLEBAR_VIS_X);
  const maxL = window.innerWidth - MIN_TITLEBAR_VIS_X;
  const minT = 0;
  const maxT = window.innerHeight - titlebarH;
  return {
    left: Math.max(minL, Math.min(maxL, left)),
    top:  Math.max(minT, Math.min(maxT, top)),
  };
}

// On viewport resize, snap any non-minimized window whose titlebar is
// now off-screen back into the visible area.
function clampAllWindowsToViewport() {
  for (const win of document.querySelectorAll('cb-window:not(.minimized)')) {
    const L = parseFloat(win.style.left);
    const T = parseFloat(win.style.top);
    if (Number.isNaN(L) || Number.isNaN(T)) continue; // not yet positioned
    const { left, top } = clampWindowXY(win, L, T);
    if (left !== L) win.style.left = left + 'px';
    if (top !== T)  win.style.top  = top  + 'px';
  }
}

window.addEventListener('resize', clampAllWindowsToViewport);

let topZ = 10;
let activeStack = [];

// Exactly one app-tier handler is on the broker stack at any time —
// belonging to the currently-active cb-window (or its group lead). The
// activation path pushes; minimize / removal pops. Apps set their handler
// via win.setKeyHandler(fn) once; they never have to touch the broker or
// check "am I visible / active" themselves.
let activeAppHandler = null; // { win, unregister } | null

function syncActiveAppHandler(win) {
  // Group windows share focus — the group lead owns the handler so a click
  // on a subordinate (e.g. the Player's Viz pane) still routes keys to the
  // lead's handler.
  const group = win && win.getAttribute && win.getAttribute('group');
  const lead = group
    ? document.querySelector(`cb-window[group="${group}"][group-lead]`) || win
    : win;
  if (activeAppHandler && activeAppHandler.win === lead) return;
  if (activeAppHandler) { activeAppHandler.unregister(); activeAppHandler = null; }
  const fn = lead && lead._keyHandler;
  if (typeof fn === 'function') {
    activeAppHandler = {
      win: lead,
      unregister: pushHandler('app:' + (lead.getAttribute('title') || 'window'), fn),
    };
  }
}

function clearAppHandlerIf(win) {
  if (activeAppHandler && activeAppHandler.win === win) {
    activeAppHandler.unregister();
    activeAppHandler = null;
  }
}

// Called by the minimize/hide path: if `win` (or any window in its group)
// owns the live handler, drop it. Without this hook, minimizing the last
// visible window would leave its keyHandler on the stack — the user could
// still trigger calc-key actions with no calculator on screen.
export function notifyWindowDeactivated(win) {
  if (!activeAppHandler) return;
  const lead = activeAppHandler.win;
  const group = lead && lead.getAttribute && lead.getAttribute('group');
  if (lead === win) clearAppHandlerIf(lead);
  else if (group && win.getAttribute && win.getAttribute('group') === group) {
    // A group member just hid; if the lead is also minimized, drop.
    if (lead.classList.contains('minimized')) clearAppHandlerIf(lead);
  }
}

function bringToFront(win) {
  // Group windows share focus: clicking any member raises the whole group
  // and marks them all .active so the active styling reads as one cluster.
  const group = win.getAttribute('group');
  const groupMembers = group
    ? [...document.querySelectorAll(`cb-window[group="${group}"]`)]
    : [win];

  document.querySelectorAll('cb-window.active').forEach(w => {
    if (!groupMembers.includes(w)) w.classList.remove('active');
  });

  // Assign sequential z-indices within the group so any group click brings
  // them all up. Order ascending by offsetTop so the bottom-most window
  // ends up on top of the stack — otherwise the box-shadow of an upper
  // docked window paints a visible strip over the next member below it.
  groupMembers.sort((a, b) => a.offsetTop - b.offsetTop);
  for (const m of groupMembers) {
    topZ++;
    m.style.zIndex = topZ;
    m.classList.add('active');
    activeStack = activeStack.filter(w => w !== m);
    activeStack.push(m);
  }
  syncActiveAppHandler(win);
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
  clearAppHandlerIf(win);
  // If the removed window was group-leading the active handler, the lead
  // resolves to the same group's lead — if the group itself is now gone,
  // syncActiveAppHandler(win) above already cleared it.
}

// Re-stack every attached member of `groupName` flush against each
// other in vertical order. The lead stays first; other members are
// sorted by their current `top` so dragging a subordinate above another
// reorders them within the cluster.
function reflowAttached(groupName) {
  if (!groupName) return;
  const members = [...document.querySelectorAll(`cb-window[group="${groupName}"]:not([data-detached])`)];
  if (members.length === 0) return;
  const lead = members.find(m => m.hasAttribute('group-lead'));
  if (!lead) return;
  members.sort((a, b) => {
    if (a === lead) return -1;
    if (b === lead) return 1;
    return (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0);
  });
  const x = parseFloat(lead.style.left) || 0;
  let y = parseFloat(lead.style.top) || 0;
  for (const m of members) {
    m.style.left = x + 'px';
    m.style.top = y + 'px';
    m.style.width = lead.style.width;
    y += m.offsetHeight;
  }
}

// Walk down from `start` collecting same-group windows whose top edge
// touches `start`'s bottom edge with any horizontal overlap. Used both
// for picking up a drag and for figuring out which detached cluster is
// re-attaching on drop. "Touching" allows a 2-cell vertical gap to forgive
// near-misses, and any horizontal overlap (not perfect alignment).
function collectDragChain(start) {
  const g = start.getAttribute('group');
  if (!g) return [start];
  const all = [...document.querySelectorAll(`cb-window[group="${g}"]`)];
  const tol = CELL * 2;
  const chain = [start];
  while (true) {
    const last = chain[chain.length - 1];
    const lastL = parseFloat(last.style.left) || 0;
    const lastR = lastL + last.offsetWidth;
    const lastB = (parseFloat(last.style.top) || 0) + last.offsetHeight;
    const next = all.find(c => {
      if (chain.includes(c)) return false;
      const cT = parseFloat(c.style.top) || 0;
      if (Math.abs(cT - lastB) > tol) return false;
      const cL = parseFloat(c.style.left) || 0;
      const cR = cL + c.offsetWidth;
      // Any horizontal overlap = attached
      return cR > lastL && cL < lastR;
    });
    if (!next) break;
    chain.push(next);
  }
  return chain;
}

// Public alias re-exported through windows.js for use by dock + midi-player.
export { bringToFront as activateWindow };

class CbWindow extends HTMLElement {
  // Apps declare their keyboard handler once and forget about it. The
  // window auto-pushes the handler onto the broker stack when it becomes
  // active and pops it when another window takes focus or this one is
  // minimized — apps never have to check "am I active / visible?" again.
  //
  // The handler signature is the same as a broker handler:
  //   (e: KeyboardEvent) => boolean   — return true to consume.
  setKeyHandler(fn) {
    this._keyHandler = fn;
    if (this.classList.contains('active')) syncActiveAppHandler(this);
  }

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
    titlebar.addEventListener('dblclick', (e) => {
      if (e.target.closest('cb-close, cb-collapse')) return;
      this.toggleCollapse();
    });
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
      // Drag chain: this window plus any same-group windows positionally
      // attached directly below it (recursively). For the lead this is the
      // whole attached cluster; for a non-lead member it's just this
      // window and whatever is hanging off its bottom. Dragging a non-lead
      // chain detaches every window in the chain so they break off as a
      // sub-cluster.
      const members = collectDragChain(this);
      if (!this.hasAttribute('group-lead') && this.hasAttribute('group')) {
        for (const m of members) {
          if (!m.hasAttribute('group-lead')) m.dataset.detached = '1';
        }
      }
      const starts = members.map(el => ({
        el,
        left: parseFloat(el.style.left) || 0,
        top: parseFloat(el.style.top) || 0,
      }));
      // Suppress all transitions on dragged members. The .fade-in class
      // adds `transform 0.5s` and a collapse can leave `top 0.15s` behind;
      // either would make per-frame drag updates tween visibly. Restored
      // on mouseup so the settling phase still animates.
      for (const s of starts) s.el.style.transition = 'none';
      setResizingWindow(this);
      const half = CELL / 2;
      // Snap the lead's position, then apply the SAME delta + overshoot
      // to every other chain member. If a subordinate's start position
      // isn't CELL-aligned (e.g. left over from a collapse-shift), having
      // each member snap independently makes them quantize on different
      // sub-cell rhythms and jitter against each other during drag.
      const leadStart = starts[0];
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const rawL = leadStart.left + dx;
        const rawT = leadStart.top + dy;
        // Clamp before snapping so the titlebar can't be dragged off-
        // screen. The chain follows the lead's delta, so clamping the
        // lead clamps the whole cluster.
        const { left: cL, top: cT } = clampWindowXY(this, rawL, rawT);
        const snapL = Math.round(cL / CELL) * CELL;
        const snapT = Math.round(cT / CELL) * CELL;
        const snapDx = snapL - leadStart.left;
        const snapDy = snapT - leadStart.top;
        // Sub-cell elastic — capped to [-half, half] so dragging past
        // the clamp limit doesn't fling the visual window via transform.
        const dL = Math.max(-half, Math.min(half, rawL - snapL));
        const dT = Math.max(-half, Math.min(half, rawT - snapT));
        const offX = dL * Math.abs(dL) / half;
        const offY = dT * Math.abs(dT) / half;
        for (const s of starts) {
          s.el.style.left = (s.left + snapDx) + 'px';
          s.el.style.top = (s.top + snapDy) + 'px';
          s.el.style.transform = `translate(${offX}px, ${offY}px)`;
        }
      };
      const onUp = () => {
        // Restore transitions so the .settling phase can ease back to zero.
        for (const s of starts) s.el.style.transition = '';
        for (const s of starts) {
          s.el.classList.add('settling');
          s.el.style.transform = 'translate(0, 0)';
        }
        setTimeout(() => {
          for (const s of starts) {
            s.el.classList.remove('settling');
            s.el.style.transform = '';
          }
        }, SETTLE_MS);
        setResizingWindow(null);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        // Re-attach: if the dragged chain's head landed flush against the
        // bottom of an attached same-group window, snap the head + shift
        // every other member by the same delta, and clear data-detached
        // across the whole chain.
        if (this.dataset.detached && this.hasAttribute('group')) {
          const g = this.getAttribute('group');
          const myL = parseFloat(this.style.left) || 0;
          const myT = parseFloat(this.style.top) || 0;
          const myR = myL + this.offsetWidth;
          const myB = myT + this.offsetHeight;
          const threshold = CELL * 2;
          const candidates = [...document.querySelectorAll(`cb-window[group="${g}"]`)]
            .filter(c => c !== this && !c.dataset.detached);
          let reattached = false;
          for (const c of candidates) {
            const cL = parseFloat(c.style.left) || 0;
            const cR = cL + c.offsetWidth;
            const cT = parseFloat(c.style.top) || 0;
            const cB = cT + c.offsetHeight;
            const overlaps = myR > cL && myL < cR;
            // Reattach if my top edge nearly touches c's bottom (drop below
            // c) or my bottom edge nearly touches c's top (drop above c).
            if (overlaps && (Math.abs(myT - cB) <= threshold || Math.abs(myB - cT) <= threshold)) {
              for (const m of members) {
                m.style.width = c.style.width;
                delete m.dataset.detached;
              }
              reattached = true;
              break;
            }
          }
          // After reattach, sort and stack the whole cluster flush so the
          // dropped window slots into the right slot — and the lead always
          // stays first.
          if (reattached) reflowAttached(g);
        }
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  // Resize --------------------------------------------------------------

  _wireResize(handle) {
    handle.addEventListener('mousedown', (e) => {
      // Don't allow resizing a collapsed window: the dragged height would
      // be stored as the new "restored" height, breaking the next expand.
      if (this.classList.contains('collapsed')) return;
      e.preventDefault();
      e.stopPropagation();
      const yOnly = this.hasAttribute('resize-y');
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = this.offsetWidth;
      const startH = this.offsetHeight;
      setResizingWindow(this);
      const half = CELL / 2;
      let pendingW = startW, pendingH = startH;

      // Attached windows below us (in the same group, chained by
      // edge-touching). They shift by the same dy as our bottom edge so
      // the cluster stays flush during the resize.
      const chainBelow = collectDragChain(this).filter(w => w !== this);
      const belowStarts = chainBelow.map(w => ({
        el: w,
        top: parseFloat(w.style.top) || 0,
      }));

      const titlebar = this.querySelector('cb-titlebar');
      const body = this.querySelector('cb-body');
      const setHeight = (h) => {
        if (yOnly) {
          // resize-y windows have no inner scroll target — drive the outer
          // height and cb-body directly so the contents (canvas, playlist)
          // can fill the new size.
          this.style.height = h + 'px';
          if (body && titlebar) {
            body.style.height = (h - titlebar.offsetHeight) + 'px';
          }
        } else {
          this.applyHeight(h);
        }
      };
      const shiftBelow = (dy) => {
        for (const s of belowStarts) {
          s.el.style.top = (s.top + dy) + 'px';
        }
      };
      const onMove = (ev) => {
        const rawW = yOnly ? startW : Math.max(220, startW + ev.clientX - startX);
        const rawH = Math.max(60, startH + ev.clientY - startY);
        const snapW = yOnly ? startW : Math.max(220, Math.round(rawW / CELL) * CELL);
        const snapH = Math.max(60, Math.round(rawH / CELL) * CELL);
        const dW = rawW - snapW;
        const dH = rawH - snapH;
        const easedW = snapW + dW * Math.abs(dW) / half;
        const easedH = snapH + dH * Math.abs(dH) / half;
        pendingW = snapW;
        pendingH = snapH;
        if (!yOnly) this.style.width = easedW + 'px';
        setHeight(easedH);
        shiftBelow(easedH - startH);
      };
      const onUp = () => {
        this.classList.add('settling');
        if (!yOnly) this.style.width = pendingW + 'px';
        setHeight(pendingH);
        shiftBelow(pendingH - startH);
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
      return;
    }
    // Fallback for flex-based apps (Talk's chat/IM/buddy-list windows)
    // whose body fills its parent with `height: 100%` rather than via
    // an inner scroll/grid element. Size the outer cb-window directly
    // and let cb-body's `flex: 1 1 auto` carry the new height down.
    this.style.height = h + 'px';
    const body = this.querySelector('cb-body');
    if (body && titlebar) body.style.height = (h - titlebar.offsetHeight) + 'px';
  }

  // Public API used by cb-close, cb-collapse, archive toggle ------------

  activate() { bringToFront(this); }

  toggleCollapse() {
    const body = this.querySelector('cb-body');
    const titlebar = this.querySelector('cb-titlebar');
    const isCollapsed = this.classList.contains('collapsed');
    setResizingWindow(this);
    const clearFlag = () => setResizingWindow(null);

    // If a prior collapse/expand transition is still in flight, its
    // transitionend listener is still attached to cb-body. Interrupting
    // it by toggling again means the listener fires on our NEW transition
    // and runs its (stale) cleanup — which clears body.style.height,
    // reverting the window to its natural height. Strip any leftover.
    if (this._collapseHandler) {
      body.removeEventListener('transitionend', this._collapseHandler);
      this._collapseHandler = null;
    }

    const group = this.getAttribute('group');
    const myBottom = this.offsetTop + this.offsetHeight;
    const below = group
      ? [...document.querySelectorAll(`cb-window[group="${group}"]:not([data-detached])`)]
          .filter(m => m !== this && m.offsetTop >= myBottom - 1)
      : [];
    const shiftMembers = (dy) => {
      below.forEach(m => {
        const top0 = parseFloat(m.style.top) || 0;
        m.style.transition = 'top 0.15s ease';
        m.style.top = (top0 + dy) + 'px';
      });
    };
    const clearMemberTransition = () => {
      below.forEach(m => { m.style.transition = ''; });
    };
    // Outer window height tracks the body. If the window had an explicit
    // height set (Player trio + resized windows), we mirror the body
    // collapse on the cb-window itself so the outer box shrinks.
    const hadHeight = !!this.style.height;
    const fullOuterH = this.offsetHeight;
    const titlebarH = titlebar?.offsetHeight || 0;
    // offsetHeight - clientHeight gives the window's own vertical borders
    // (top + bottom). With our current chrome it's 1px for stand-alone
    // windows (top border only) and 0 for docked group subordinates (no
    // top border either). Without this term, the collapsed height was
    // `titlebarH` exactly — 1px short on stand-alone windows, which
    // clipped the titlebar's bottom border via overflow:hidden.
    const bordersV = this.offsetHeight - this.clientHeight;
    const collapsedH = titlebarH + bordersV;

    if (isCollapsed) {
      this.classList.remove('collapsed');
      // Prefer the stored pre-collapse outer height — scrollHeight is
      // unreliable here because content with `height:100%` collapses to
      // zero when its parent is zero, which would leave members below
      // at the collapsed position and visually detached.
      const stored = parseFloat(this.dataset.collapsedFromHeight || '');
      const target = stored ? Math.max(0, stored - collapsedH) : body.scrollHeight;
      body.style.height = '0px';
      body.offsetHeight;
      body.style.height = target + 'px';
      shiftMembers(target);
      if (hadHeight) {
        this.style.transition = 'height 0.15s ease';
        this.style.height = (stored || (collapsedH + target)) + 'px';
        delete this.dataset.collapsedFromHeight;
      }
      const self = this;
      this._collapseHandler = function onEnd(e) {
        if (e.propertyName !== 'height') return;
        body.style.height = '';
        body.removeEventListener('transitionend', onEnd);
        self._collapseHandler = null;
        self.style.transition = '';
        clearMemberTransition();
        clearFlag();
      };
      body.addEventListener('transitionend', this._collapseHandler);
    } else {
      const oldH = body.offsetHeight;
      // Shift below-cluster members by the OUTER window's height change.
      const delta = fullOuterH - collapsedH;
      body.style.height = oldH + 'px';
      body.offsetHeight;
      this.classList.add('collapsed');
      body.style.height = '0px';
      shiftMembers(-delta);
      if (hadHeight) {
        this.dataset.collapsedFromHeight = fullOuterH + '';
        this.style.transition = 'height 0.15s ease';
        this.style.height = collapsedH + 'px';
      }
      const self = this;
      this._collapseHandler = function onEnd(e) {
        if (e.propertyName !== 'height') return;
        body.removeEventListener('transitionend', onEnd);
        self._collapseHandler = null;
        self.style.transition = '';
        clearMemberTransition();
        clearFlag();
      };
      body.addEventListener('transitionend', this._collapseHandler);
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
