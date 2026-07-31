// Shared icon-tile behaviors. Both the desktop and Filer paint their
// own tile DOM (because the class trees + sizes differ) but the
// interactive contract is identical: click selects, double-click opens,
// right-click selects + opens the context menu.
//
// Selection is single-selection within `container`: clicking a tile
// clears `.selected` on its siblings under that container, then adds
// it to the clicked tile.
//
// ── TILE_CSS / iconTileSheet() / adoptIconTileStyles() ──
// Shell-migration epic #420, desktop phase D2. These paint the two DOM
// nodes this module creates itself — the rubber-band `.yore-marquee` div
// (wireMarquee) and the `.yore-tile-rename` input (startInlineRename) — on
// THREE different surfaces: the desktop (light DOM), and Filer's + the
// file picker's shadow-DOM tile grids. That fan-out is why the rules moved
// HERE instead of staying in the desktop-only sheet (sdk/gui/desktop.ts) —
// a document-adopted sheet can never reach into a shadow root, so Filer/
// the picker need their OWN copy of this CSS adopted into their own shadow
// root, exactly as they used to adopt css/yore-desktop-icon.css.
//   - `iconTileSheet()` — lazily constructs (on first call only) and
//     returns ONE shared CSSStyleSheet instance, for a caller to drop into
//     its own `styles: [...]` array (Filer's filer-window.ts, the file
//     picker's pickerSheets). Never called at module scope: this module
//     must stay importable headless (the bun-test rule — no DOM at module
//     load), and `CSSStyleSheet` doesn't exist outside a browser.
//   - `adoptIconTileStyles()` — idempotent, pushes that SAME sheet
//     instance onto `document.adoptedStyleSheets` (via `iconTileSheet()`,
//     so it's the identical parsed sheet, not a second parse). This is
//     what the desktop actually needs (its marquee/rename nodes are
//     light-DOM); called from the top of wireMarquee() and
//     startInlineRename() below so BOTH call sites are covered regardless
//     of which one a given surface exercises first. It's a harmless no-op
//     for Filer/picker callers (a document-level sheet never leaks into a
//     shadow root, so this adds nothing there beyond their own
//     iconTileSheet() adoption) — cheap enough not to bother gating it to
//     "desktop callers only".

import { CELL } from "./state.ts";
import { isMobile } from "./mobile.ts";

const TILE_CSS = `
/* Drag-select marquee. position: absolute relative to its appendTo
   container — the painter (icon-tile.js) converts viewport clientX/Y
   into container-local coords. pointer-events:none so it doesn't
   interfere with the underlying pointermove flow. Shared by the
   desktop and any other icon grid that wires wireMarquee(). Stacking
   is the caller's problem — pick an appendTo whose stacking context
   confines the marquee correctly (e.g. yore-desktop for the desktop, so
   the marquee can't paint over windows inside the sibling #content
   layer). The appendTo MUST be a positioning context (non-static
   position) so the marquee uses it as offsetParent. */
.yore-marquee {
  position: absolute;
  z-index: 1;
  pointer-events: none;
  border: 1px dashed rgb(var(--c-accent) / 0.7);
  background: rgb(var(--c-accent) / 0.12);
}

/* Inline rename input — replaces the name label in-place. The renamer
   copies the label's classes + measured width/height onto the input so
   they occupy the same box. We zero padding/border, use OUTLINE for
   the focus ring (sits on top of the box, doesn't push text), and
   inherit font/color/align so the text doesn't shift on activate. */
.yore-tile-rename {
  font: inherit;
  color: inherit;
  background: var(--bg-window);
  border: 0;
  outline: 1px solid rgb(var(--c-accent) / 0.7);
  outline-offset: 0;
  padding: 0;
  margin: 0;
  box-sizing: border-box;
  display: block;
  text-align: inherit;
}
.yore-tile-rename:focus {
  outline-color: rgb(var(--c-accent) / 1);
}
`;

let tileSheet: CSSStyleSheet | null = null;

// Lazily constructs (once) and returns the shared CSSStyleSheet — for a
// shadow-DOM caller to include in its own `styles: [...]` array. Never
// invoked at module scope (see the header note above).
export function iconTileSheet() {
  if (!tileSheet) {
    tileSheet = new CSSStyleSheet();
    tileSheet.replaceSync(TILE_CSS);
  }
  return tileSheet;
}

let adopted = false;

// Idempotent — pushes iconTileSheet() onto document.adoptedStyleSheets
// (for light-DOM callers, i.e. the desktop). Safe to call repeatedly.
export function adoptIconTileStyles() {
  if (adopted) return;
  adopted = true;
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, iconTileSheet()];
}

// A tile root element carries a stashed open callback so keyboard handlers
// (Enter on the selected tile) can trigger the same open path.
type TileEl = HTMLElement & { _tileOpen?: (e?: Event) => void };

export function wireTileBehaviors(
  tileEl: TileEl,
  container: Element | null,
  {
    onOpen,
    onContextMenu,
    onPointerDown,
  }: {
    onOpen?: (e?: Event) => void;
    onContextMenu?: (e: MouseEvent) => void;
    onPointerDown?: (e: PointerEvent) => void;
  } = {},
) {
  function select() {
    if (!container) return;
    container.querySelectorAll(".is-selected").forEach((el) => {
      if (el !== tileEl) el.classList.remove("is-selected");
    });
    tileEl.classList.add("is-selected");
  }

  tileEl.addEventListener("click", (e) => {
    e.stopPropagation();
    select();
    // Mobile: single tap opens. No double-click on touch. (long-press.js
    // synthesizes contextmenu, so right-click parity is preserved.)
    if (isMobile()) onOpen?.(e);
  });
  tileEl.addEventListener("dblclick", (e) => {
    e.preventDefault();
    select();
    onOpen?.(e);
  });
  // Stashed so keyboard handlers (Enter on the selected tile) can
  // trigger the same open path without resynthesizing a dblclick event.
  tileEl._tileOpen = onOpen;
  tileEl.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    select();
    onContextMenu?.(e);
  });
  if (onPointerDown) {
    tileEl.addEventListener("pointerdown", onPointerDown);
  }
}

// Call once per icon-grid container. Clicks on the empty area of the
// container (not on a tile) clear the selection.
export function wireGridDeselect(container: HTMLElement, tileSelector: string) {
  if (!container) return;
  container.addEventListener("click", (e) => {
    if ((e.target as Element).closest(tileSelector)) return;
    container.querySelectorAll(".is-selected").forEach((el) => el.classList.remove("is-selected"));
  });
}

// Marquee (rubber-band) drag-selection. Pointerdown on `trigger` starts
// a fixed-position rectangle that follows the cursor; every tile from
// `getTiles()` whose bounding rect intersects the marquee is toggled
// `.selected` accordingly. Plain (non-modifier) drag — replaces any
// previous selection.
//
//   trigger          — element to listen for pointerdown on. Use
//                      `document` for containers that are pointer-events:
//                      none (the desktop), the grid element otherwise.
//   getTiles         — () => Array<Element>. Re-queried on every move
//                      so newly rendered tiles get picked up.
//   shouldStart      — (e) => boolean. Return false to suppress
//                      (e.g. when the pointerdown landed on a tile /
//                      window / menu).
//   containment      — optional Element OR () => rect. The marquee
//                      rect is clamped to these bounds — used by Filer
//                      so the rubber-band stays inside the grid even
//                      when the cursor leaves the window.
//   scrollContainer  — optional Element. While dragging near its
//                      edge, scroll it. The marquee re-evaluates
//                      tile intersection after each scroll tick so
//                      newly-revealed tiles enter the selection.
//   appendTo         — optional Element. Where to mount the marquee
//                      div. Defaults to document.body. Pass a host
//                      that creates a stacking context (yore-desktop,
//                      a filer panel, …) when you need the marquee
//                      trapped in that context so it can't paint
//                      over sibling stacking-context layers above it
//                      (e.g. windows inside #content).
//
// The marquee div is position: fixed (clientX/Y coords), snapped to
// the system 10px cell grid. Returns an unwire function.
const DRAG_THRESHOLD_PX = 3;
const AUTOSCROLL_MARGIN_PX = 28;
const AUTOSCROLL_SPEED_PX = 10;

// Snap relative to an origin so the marquee aligns with the container's
// LOCAL grid (the filer's background grid lines are drawn from the
// padding-box top-left, not from the viewport's 0,0). Origin defaults to
// 0 — the system-wide viewport grid — for unbounded marquees (desktop).
function snap(v: number, origin = 0) {
  return Math.round((v - origin) / CELL) * CELL + origin;
}

type MarqueeBounds = { left: number; top: number; right: number; bottom: number };
type MarqueeContainment = Element | MarqueeBounds | (() => MarqueeBounds) | null | undefined;

function boundsOf(b: MarqueeContainment): MarqueeBounds | null {
  if (!b) return null;
  if (typeof b === "function") return b();
  if ((b as Element).getBoundingClientRect) {
    const el = b as Element;
    const r = el.getBoundingClientRect();
    // clientWidth/Height exclude any vertical/horizontal scrollbar
    // drawn inside the element's border box — so the marquee stops at
    // the content edge instead of overlapping the scrollbar.
    return {
      left: r.left,
      top: r.top,
      right: r.left + el.clientWidth,
      bottom: r.top + el.clientHeight,
    };
  }
  return b as MarqueeBounds;
}

export function wireMarquee({
  trigger,
  getTiles,
  shouldStart,
  containment,
  scrollContainer,
  appendTo,
}: {
  trigger: Document | HTMLElement | null;
  getTiles: () => Element[];
  shouldStart?: (e: PointerEvent) => boolean;
  containment?: MarqueeContainment;
  scrollContainer?: Element | null;
  appendTo?: Element | null;
}) {
  adoptIconTileStyles();
  if (!trigger) return () => {};
  function onDown(ev: Event) {
    // Registered on a `Document | HTMLElement` union, so typed as the base
    // Event listener; every pointerdown delivered here is a PointerEvent.
    const e = ev as PointerEvent;
    if (e.button !== 0) return;
    if (shouldStart && !shouldStart(e)) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let marquee: HTMLDivElement | null = null;
    let lastEv: { clientX: number; clientY: number } = e;
    let scrollRaf: number | null = null;

    function rect(ev: { clientX: number; clientY: number }) {
      let x1 = Math.min(startX, ev.clientX);
      let y1 = Math.min(startY, ev.clientY);
      let x2 = Math.max(startX, ev.clientX);
      let y2 = Math.max(startY, ev.clientY);
      const b = boundsOf(containment);
      if (b) {
        x1 = Math.max(b.left, x1);
        y1 = Math.max(b.top, y1);
        x2 = Math.min(b.right, x2);
        y2 = Math.min(b.bottom, y2);
      }
      // Snap relative to the container's top-left so the marquee lands
      // on the container's local grid lines. Without a container,
      // origin = 0 (system viewport grid).
      const ox = b ? b.left : 0;
      const oy = b ? b.top : 0;
      x1 = snap(x1, ox);
      y1 = snap(y1, oy);
      x2 = snap(x2, ox);
      y2 = snap(y2, oy);
      // Re-clamp post-snap. Math.round can push outward by up to half
      // a cell — the marquee mustn't extend past the scrollbar / next
      // sibling. The re-clamp uses the exact (possibly fractional)
      // bound so the marquee fits snug at the container's content
      // edge, even when clientWidth/Height isn't cell-aligned.
      if (b) {
        x1 = Math.max(b.left, x1);
        y1 = Math.max(b.top, y1);
        x2 = Math.min(b.right, x2);
        y2 = Math.min(b.bottom, y2);
      }
      return { x1, y1, x2, y2 };
    }

    function paint() {
      const m = marquee!; // only invoked while dragging (marquee mounted)
      const { x1, y1, x2, y2 } = rect(lastEv);
      const w = Math.max(0, x2 - x1);
      const h = Math.max(0, y2 - y1);
      // Convert from viewport coords to coords relative to the marquee's
      // offsetParent (its appendTo container). Avoids the silent-failure
      // case where position:fixed got captured by some ancestor's
      // containing block (transform/filter/contain) and painted the
      // box in the wrong place.
      const host = m.offsetParent || document.body;
      const hostRect = host.getBoundingClientRect();
      m.style.left = x1 - hostRect.left + host.scrollLeft + "px";
      m.style.top = y1 - hostRect.top + host.scrollTop + "px";
      m.style.width = w + "px";
      m.style.height = h + "px";
      for (const tile of getTiles()) {
        const r = tile.getBoundingClientRect();
        const hit = r.left < x2 && r.right > x1 && r.top < y2 && r.bottom > y1;
        tile.classList.toggle("is-selected", hit);
      }
    }

    function autoScroll() {
      if (!dragging) {
        scrollRaf = null;
        return;
      }
      if (scrollContainer) {
        const r = scrollContainer.getBoundingClientRect();
        let dx = 0,
          dy = 0;
        if (lastEv.clientY < r.top + AUTOSCROLL_MARGIN_PX) dy = -AUTOSCROLL_SPEED_PX;
        else if (lastEv.clientY > r.bottom - AUTOSCROLL_MARGIN_PX) dy = AUTOSCROLL_SPEED_PX;
        if (lastEv.clientX < r.left + AUTOSCROLL_MARGIN_PX) dx = -AUTOSCROLL_SPEED_PX;
        else if (lastEv.clientX > r.right - AUTOSCROLL_MARGIN_PX) dx = AUTOSCROLL_SPEED_PX;
        if (dx || dy) {
          scrollContainer.scrollBy(dx, dy);
          paint(); // re-evaluate intersection with newly-visible tiles
        }
      }
      scrollRaf = requestAnimationFrame(autoScroll);
    }

    function onMove(ev: PointerEvent) {
      lastEv = ev;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      if (!dragging) {
        dragging = true;
        marquee = document.createElement("div");
        marquee.className = "yore-marquee";
        (appendTo || document.body).appendChild(marquee);
        document.body.classList.add("yore-marquee-active");
        if (scrollContainer) scrollRaf = requestAnimationFrame(autoScroll);
      }
      paint();
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = null;
      }
      if (marquee) {
        marquee.remove();
        marquee = null;
      }
      if (dragging) {
        document.body.classList.remove("yore-marquee-active");
        // Browsers fire a synthetic `click` after pointerup, which
        // wireGridDeselect interprets as "click on empty area → clear
        // selection" and wipes the marquee result. Swallow that one click.
        window.addEventListener(
          "click",
          (ev) => {
            ev.stopPropagation();
          },
          { capture: true, once: true },
        );
      }
      dragging = false;
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  trigger.addEventListener("pointerdown", onDown);
  return () => trigger.removeEventListener("pointerdown", onDown);
}

// Returns a key handler that maps Arrow{Left,Right,Up,Down} to a
// spatial-nearest-neighbor selection move. The distance metric favors
// tiles in the same row (for horizontal arrows) or column (for
// vertical) so navigation reads as "move one tile" in the user's
// intuitive direction, even when the grid layout isn't perfectly
// rectilinear (e.g. desktop icons placed at arbitrary x/y).
//
//   getTiles — () => Array<Element>. Queried each invocation so the
//              latest tile DOM is what's navigated.
//
// Returns true (consumed) when the key was handled, false otherwise —
// matches the pushHandler / setKeyHandler contract.
export function arrowKeyTileNav({ getTiles }: { getTiles: () => Element[] }) {
  return function (e: {
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    key: string;
  }) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
    const dir = ARROW_DIRS[e.key];
    if (!dir) return false;
    const tiles = getTiles();
    if (!tiles.length) return false;
    const current = tiles.find((t) => t.classList.contains("is-selected"));
    let next;
    if (!current) {
      next = tiles[0];
    } else {
      next = nearestInDirection(current, tiles, dir);
    }
    if (!next) return true; // consumed but nothing to move to
    for (const t of tiles) t.classList.toggle("is-selected", t === next);
    if (typeof next.scrollIntoView === "function") {
      next.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    return true;
  };
}

const ARROW_DIRS: Record<string, string | undefined> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

function centerOf(el: Element) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function nearestInDirection(current: Element, tiles: Element[], dir: string) {
  const cur = centerOf(current);
  let best: Element | null = null;
  let bestScore = Infinity;
  for (const t of tiles) {
    if (t === current) continue;
    const c = centerOf(t);
    const dx = c.x - cur.x;
    const dy = c.y - cur.y;
    let score;
    // Score: distance along the primary axis + 3× the perpendicular
    // offset. The 3× weight keeps "next row" / "next column" picks in
    // the same lane even when a stray tile is geometrically closer.
    if (dir === "right" && dx > 0) score = dx + 3 * Math.abs(dy);
    else if (dir === "left" && dx < 0) score = -dx + 3 * Math.abs(dy);
    else if (dir === "down" && dy > 0) score = dy + 3 * Math.abs(dx);
    else if (dir === "up" && dy < 0) score = -dy + 3 * Math.abs(dx);
    else continue;
    if (score < bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

// Inline rename. Replaces the tile's name label with a text input;
// committing fires `onCommit(newName)`, Escape reverts. Lookup is by
// data-path on the tile root; each tile renderer also tags its label
// element with data-role="name" so this helper finds it regardless of
// surface-specific class names (.yore-desktop-name vs .yore-filer-name).
export function startInlineRename(
  entryPath: string,
  { onCommit, root }: { onCommit?: (next: string) => void; root?: Document | ShadowRoot } = {},
) {
  adoptIconTileStyles();
  // `root` is the tile's root node — a ShadowRoot for isolated app windows
  // (where document.querySelector can't reach the tile) or document for
  // light-DOM surfaces like the desktop. Both expose querySelector.
  const tile = (root || document).querySelector(`[data-path="${cssEscape(entryPath)}"]`);
  if (!tile) return;
  const label = tile.querySelector('[data-role="name"]');
  if (!label) return;
  // textContent is typed `string | null` for a Node; an Element always
  // yields a string, so `?? ""` is a type-guard, not a behavior change.
  const original = label.textContent ?? "";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "yore-tile-rename";
  // Match the label class so the input inherits the same font/size/
  // wrap behavior as the label it replaces.
  input.classList.add(...label.classList);
  input.value = original;
  // Lock the input's box so text doesn't shift when the label flips
  // to edit mode. Height = label's measured rect; width = the label's
  // max-width (labels shrink to text width inside flex column tiles,
  // so using rect.width directly would give a tiny strip). Falls back
  // to the parent tile's content width when no max-width is set.
  const rect = label.getBoundingClientRect();
  const computed = getComputedStyle(label);
  const maxW = parseFloat(computed.maxWidth);
  const w = Number.isFinite(maxW) ? maxW : label.parentElement?.clientWidth || rect.width;
  input.style.width = w + "px";
  input.style.height = rect.height + "px";
  input.style.lineHeight = rect.height + "px";
  label.replaceWith(input);
  // Defer focus a tick — pointerdown that opened the menu may still
  // be settling and could blur the input.
  setTimeout(() => {
    input.focus();
    input.select();
  }, 0);

  let done = false;
  function finish(commit: boolean) {
    if (done) return;
    done = true;
    const next = (input.value || "").trim();
    label!.textContent = commit && next ? next : original;
    input.replaceWith(label!);
    if (commit && next && next !== original) {
      try {
        onCommit?.(next);
      } catch (err) {
        console.error("[icon-tile] rename commit:", err);
      }
    }
  }
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  });
}

function cssEscape(s: string) {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"');
}
