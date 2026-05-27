// Tiny floating-popover primitive. Owns positioning, dismiss-on-outside-
// click, dismiss-on-Escape, and the single-active-popover invariant.
// Callers supply the content (built however they like) and an anchor —
// either a point (e.g. cursor coords from a contextmenu event) or a DOM
// element to position relative to.
//
// Used for both the right-click context menus in the buddy list /
// chat-room views and the smiley picker in the composer toolbar.

let active = null; // { root, onDismiss } | null

// Public: close whatever popover is open. Safe to call when none is open.
export function closePopover() {
  if (!active) return;
  const { root, onDismiss } = active;
  active = null;
  root.remove();
  document.removeEventListener("click", onDocClick, true);
  document.removeEventListener("keydown", onKey, true);
  if (onDismiss)
    try {
      onDismiss();
    } catch (e) {
      console.error("[popover] onDismiss:", e);
    }
}

function onDocClick(e) {
  if (!active) return;
  // The anchor (smiley button, composer textarea) usually lives inside a
  // window's shadow root, so e.target retargets to the shadow host at the
  // document level and a plain contains(e.target) misses it. Walk the
  // composed path, which crosses the boundary, to test for clicks on the
  // popover itself or its anchor. The popover root is body-mounted light
  // DOM, so it appears in the path directly.
  const path = e.composedPath();
  if (path.includes(active.root)) return;
  if (active.anchorEl && path.includes(active.anchorEl)) return;
  closePopover();
}
function onKey(e) {
  if (e.key === "Escape" && active) {
    e.stopPropagation();
    closePopover();
  }
}

// Open a popover. Options:
//   content     — HTMLElement (required). Mounted directly into <body>.
//   at          — { x, y } cursor coordinates (point-positioned popover).
//   anchor      — DOM element to position relative to (mutually
//                 exclusive with `at`). The element's bounding rect is
//                 read once on open.
//   placement   — for `anchor` mode, 'above' (default) or 'below'.
//   className   — appended to the popover root for styling.
//   onDismiss   — optional callback when the popover closes (any cause).
//
// Returns { close } so callers can dismiss programmatically (e.g. after
// the user picks an item).
export function openPopover({
  content = null,
  at = null,
  anchor = null,
  placement = "above",
  className = "",
  onDismiss = null,
} = {}) {
  if (!content) throw new Error("openPopover: content required");
  closePopover();

  const root = document.createElement("div");
  // Base class flags this element to the window manager's chrome guard so
  // clicking it doesn't deactivate the underlying cb-window.
  root.className = "cb-popup" + (className ? " " + className : "");
  root.style.position = "fixed";
  root.style.zIndex = "10000";
  root.appendChild(content);

  if (at) {
    root.style.left = at.x + "px";
    root.style.top = at.y + "px";
  } else if (anchor) {
    const r = anchor.getBoundingClientRect();
    root.style.left = Math.max(8, r.left) + "px";
    if (placement === "below") {
      root.style.top = r.bottom + 4 + "px";
    } else {
      root.style.bottom = window.innerHeight - r.top + 4 + "px";
    }
  } else {
    throw new Error("openPopover: provide `at` or `anchor`");
  }

  document.body.appendChild(root);
  active = { root, anchorEl: anchor, onDismiss };

  // Defer the listener attach so the click event that opened this
  // popover doesn't immediately match the outside-click handler.
  setTimeout(() => {
    if (!active) return;
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onKey, true);
  }, 0);

  return { close: closePopover };
}
