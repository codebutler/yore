// "Triangle trick" — when a flyout submenu is open and the user is
// moving the cursor diagonally toward it, hovering an adjacent parent
// row should NOT immediately yank the open submenu away. This module
// gives menus a shared way to wire that.
//
// Algorithm:
//   - When a submenu opens, record (cursorX, cursorY) and the submenu's
//     "near edge" (left edge for right-side flyouts). The triangle is
//     formed by those three points.
//   - When the cursor sits over a sibling parent row, ask the helper
//     whether to switch submenus immediately or defer:
//       - Outside the triangle → switch now.
//       - Inside the triangle  → defer ~300ms. If the cursor leaves
//         the row before the timer fires, cancel; otherwise switch.
//
// API:
//   beginSafeZone({ submenuEl, cursorX, cursorY, side? })
//   endSafeZone()
//   safeOpen(cursorX, cursorY, action, { delay? })   // call from sibling pointerenter
//   cancelPending()                                  // call from sibling pointerleave
//
// `side` defaults to 'right' (submenu opens to the right of the parent
// menu); pass 'left' if the flyout opens to the left.

let active = null;
let pendingTimer = null;

function pointInTriangle(p, a, b, c) {
  const sign = (p1, p2, p3) => (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const d1 = sign(p, a, b);
  const d2 = sign(p, b, c);
  const d3 = sign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

export function beginSafeZone({ submenuEl, parentMenuEl, cursorX, cursorY, side = "right" }) {
  endSafeZone();
  if (!submenuEl) return;
  const rect = submenuEl.getBoundingClientRect();
  const edgeX = side === "right" ? rect.left : rect.right;
  active = {
    origin: { x: cursorX, y: cursorY },
    a: { x: edgeX, y: rect.top },
    b: { x: edgeX, y: rect.bottom },
    parentMenuEl,
  };
  // Mark the parent menu so CSS can suppress :hover highlights on
  // sibling rows while the cursor sweeps toward the submenu.
  parentMenuEl?.classList.add("safe-zone-active");
}

export function endSafeZone() {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  active?.parentMenuEl?.classList.remove("safe-zone-active");
  active = null;
}

// Called by sibling parent rows on pointerenter.
//   - If no safe zone is active OR the cursor is already outside it,
//     `action` runs immediately.
//   - Otherwise, `action` is deferred by `delay` ms. Caller is expected
//     to call cancelPending() on pointerleave to abort the deferred run.
export function safeOpen(cursorX, cursorY, action, { delay = 300 } = {}) {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  const inside =
    active && pointInTriangle({ x: cursorX, y: cursorY }, active.origin, active.a, active.b);
  if (!inside) {
    action();
    return;
  }
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    action();
  }, delay);
}

export function cancelPending() {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}
