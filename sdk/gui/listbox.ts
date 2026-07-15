// listbox.ts — the toolkit's typeahead-listbox primitive (menu convergence
// #420 PR3, "the vocabulary closure").
//
// A DIFFERENT shape from sdk/gui/menu.ts's `openMenu`: a menu opens once,
// owns its own keyboard nav via a broker registration, and closes on
// activation. A listbox is anchored to a live text input that never gives up
// focus — rows re-render IN PLACE on every keystroke (no open/close strobe),
// the highlight index is CALLER-OWNED (the caller's own keydown handler on
// the input decides what "ArrowDown" means; this module never registers a
// keyboard broker handler), and row activation happens on `pointerdown` +
// `preventDefault()` so a mouse click never blurs the input first. Built on
// `Surface`/`computePlacement` (sdk/gui/surface.ts) — the same floating-layer
// foundation `openMenu`/`openPopover` use — so it shares z-banding, native-
// modal top-layer parenting, and viewport-edge flipping.
//
// First two consumers: js/run-dialog.js's suggestion popup (icon+label+hint
// rows, anchored above the input) and buzz's @mention autocomplete
// (identicon+name rows). Both need the exact same controlled-highlight,
// update-in-place, no-focus-steal contract — proof this is a real engine
// primitive, not a run-dialog-shaped one-off. The file-picker's path-bar
// autocomplete (planned) is the third.
//
// sdk/gui stays decoupled from js/: nothing here imports a js/ module.

import { Box, Widget, accent, bgWindow, type ClickInfo } from "./toolkit.ts";
import { Surface, computePlacement, type Bounds, type Placement, type ZBand } from "./surface.ts";

// Same sdk↔js decoupling seam menu.ts/surface.ts use: reached via runtime
// dynamic import() so the static module graph has no sdk→js edge.
interface AppStylesModule {
  layeredBaseSheets(): Promise<CSSStyleSheet[]>;
}
let appStylesPromise: Promise<AppStylesModule> | null = null;
function loadAppStyles(): Promise<AppStylesModule> {
  return (appStylesPromise ??= import("../../js/app-styles.js") as Promise<AppStylesModule>);
}

export interface ListboxOpts<T> {
  /** Anchor bounds — typically the input's `getBoundingClientRect()`. A
   *  function is re-invoked on every `setItems()` (the anchor is measured
   *  fresh each render, not captured once at open) — pass one when the
   *  anchor element can move while the listbox is open (a draggable window's
   *  input, run-dialog's reference case); a plain `Bounds`/`ClickInfo` is
   *  captured once, for a stationary anchor. */
  anchor: ClickInfo | Bounds | (() => ClickInfo | Bounds);
  /** Default `"top-start"` (the common case: a suggestions list growing
   *  upward from an input, like run-dialog's). */
  placement?: Placement;
  /** Min-width the anchor's width (dropdown convention). */
  matchWidth?: boolean;
  /** Extra px between the anchor edge and the listbox — e.g. clearing the
   *  input's focus ring / the listbox's own shadow. Default 4. Mirrors
   *  `openMenu`'s `cursorGap`: the anchor's near edge is pushed out by this
   *  amount before placement/flip math runs, so it applies symmetrically
   *  whichever side (`top`/`bottom`) the listbox ends up on. */
  gap?: number;
  /** Clamped scroll height. Default 60% of the viewport height (matches the
   *  classic run-dialog popup's `max-height: 60vh`). */
  maxHeight?: number;
  className?: string;
  /** Z-band (default `"menu"` — the same band `openMenu` uses, so a listbox
   *  always renders above ordinary window/dialog chrome). */
  band?: ZBand;
  /** Build one row's content. Called on open and on every `setItems()`. */
  renderRow: (item: T, index: number) => Widget;
  /** Row activated — pointerdown (mouse) or the caller's own Enter/click
   *  handling for keyboard. Never fires for a disabled/absent row. */
  onActivate: (item: T, index: number) => void;
  /** Pointer entered a row (hover-to-highlight, mousemove — NOT pointerenter,
   *  since a row re-render under a stationary cursor must not re-highlight;
   *  matches the classic run-dialog popup). Purely informational — this
   *  module does not change the highlight itself; call `setHighlight()` in
   *  response if the caller wants hover-follows-highlight behavior. */
  onHover?: (item: T, index: number) => void;
}

export interface ListboxHandle<T> {
  /** Re-render rows in place — the SAME host element, so no open/close
   *  animation strobes on every keystroke. Repositions (the anchor gap +
   *  flip may change once the new content's size is known). Clears the
   *  highlight (caller re-applies via `setHighlight` if it wants one). */
  setItems(items: T[]): void;
  /** Toggle the `is-highlighted` class on row `index` (or none, for -1). */
  setHighlight(index: number): void;
  /** Whether `node` is the listbox's host or lives inside its shadow content
   *  — for a caller that runs its OWN outside-pointerdown/dismissal logic
   *  (rather than relying on a built-in dismissOn) and needs to recognize
   *  "this click landed on my own listbox, not truly outside" (run-dialog's
   *  outside-click handler is the reference case — it dismisses the listbox
   *  without also closing the parent dialog, so it can't just delegate to a
   *  baked-in outside-dismiss). */
  contains(node: Node): boolean;
  close(): void;
}

const HIGHLIGHT_CLASS = "is-highlighted";

function toBounds(a: ClickInfo | Bounds): Bounds {
  return { left: a.left, top: a.top, right: a.right, bottom: a.bottom };
}

// The genuinely CSS-only residue — a hover-suppress-while-highlighted rule
// keyed on a sibling class, the same shape as menu.ts's safe-zone rule.
// Nothing indicator-mask here: rows are fully caller-rendered.
//
// Adopted DIRECTLY alongside the layered base sheets below (NOT via
// `Widget.rootCss()`'s ResizeObserver-driven auto-adoption) — rootCss adopts
// lazily, on the container's first resize after landing in a real root, by
// APPENDING to `shadow.adoptedStyleSheets`. That races this module's own
// `shadow.adoptedStyleSheets = sheets` assignment (below): rows only render
// once `sheetsReady` (i.e. strictly AFTER that assignment already ran), so
// the container's first-ever resize — and thus rootCss's adoption — always
// lands AFTER the assignment, which would silently REPLACE the array and
// drop it. (menu.ts's `mountLevel` gets away with `.rootCss()` because its
// rows are added synchronously, before the sheets promise settles, so its
// resize/adoption race the other way and usually win — not a foundation to
// build on here.) Building the sheet explicitly and folding it into the
// SAME assignment sidesteps the race entirely.
const LISTBOX_ROOT_SHEET = new CSSStyleSheet();
LISTBOX_ROOT_SHEET.replaceSync(`
.tk-listbox-row.${HIGHLIGHT_CLASS} {
  background: rgb(var(--c-accent) / 0.32);
  outline: 1px solid rgb(var(--c-accent) / 0.7);
  outline-offset: -1px;
}
`);

/** Open an anchored, update-in-place typeahead listbox. */
export function openListbox<T>(opts: ListboxOpts<T>): ListboxHandle<T> {
  const gap = opts.gap ?? 4;
  const placement: Placement = opts.placement ?? "top-start";

  const surface = new Surface();
  surface.band(opts.band ?? "menu");
  // Every Surface-based floater stamps `cb-popup` — the hit-test contract
  // documented in sdk/gui/menu.ts's header comment.
  surface.cls("cb-popup");
  if (opts.className) for (const n of opts.className.split(/\s+/).filter(Boolean)) surface.cls(n);
  surface.el.style.transformOrigin = placement === "top-start" ? "bottom left" : "top left";
  surface.el.style.visibility = "hidden";
  surface.mountToBody();

  const shadow = surface.el.attachShadow({ mode: "open" });
  const maxHeight = opts.maxHeight ?? Math.round(window.innerHeight * 0.6);
  // Border/bg/shadow/font match the classic bordered-floater look every
  // context menu and popup in the OS shares (menu.ts's `mountLevel` container
  // is the identical recipe) — the visual language a listbox floater is
  // still part of, even though it's a different interaction shape.
  const container = new Box()
    .flexCol()
    .minW(120)
    .boxBorder()
    .border(accent(0.55))
    .bg(bgWindow())
    .shadow(`2px 2px 0 ${accent(0.2)}`)
    .font("'VT323', monospace")
    .size(14)
    .padY(2)
    .maxH(maxHeight)
    .scrollY();
  shadow.appendChild(container.el);
  surface.own(() => container.dispose());

  let rowWidgets: Widget[] = [];
  let sheetsReady = false;
  let pendingItems: T[] | null = null;
  let revealed = false;
  // The caller's last-requested highlight, re-applied after EVERY row
  // render — not just when `setHighlight` is called directly. Needed because
  // `setItems()` before the sheets promise resolves only QUEUES the render
  // (see `setItems` below); a `setHighlight()` call made in the same tick
  // (the common "open + populate + highlight row 0" sequence) would
  // otherwise toggle a class on rows that don't exist yet and be silently
  // lost once they're actually built.
  let highlightIndex = -1;

  function disposeRows(): void {
    for (const w of rowWidgets) w.dispose();
    rowWidgets = [];
  }

  function applyHighlight(): void {
    rowWidgets.forEach((w, i) => w.el.classList.toggle(HIGHLIGHT_CLASS, i === highlightIndex));
    const el = rowWidgets[highlightIndex]?.el;
    el?.scrollIntoView({ block: "nearest" });
  }

  function renderRows(items: T[]): void {
    disposeRows();
    items.forEach((item, i) => {
      const row = opts.renderRow(item, i);
      row.cls("tk-listbox-row");
      row.on("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        opts.onActivate(item, i);
      });
      if (opts.onHover) {
        row.on("mousemove", () => opts.onHover!(item, i));
      }
      // Appended directly (not container.child(row)) — this module owns each
      // row's lifecycle itself (disposeRows() below, called on every
      // update-in-place render), so it must not also register into
      // container's own disposer list, which would grow unboundedly across
      // keystrokes and re-dispose already-torn-down rows at final close.
      container.el.appendChild(row.el);
      rowWidgets.push(row);
    });
    applyHighlight();
  }

  function reposition(): void {
    const host = surface.el;
    const rawAnchor = typeof opts.anchor === "function" ? opts.anchor() : opts.anchor;
    const anchor = toBounds(rawAnchor);
    const gapped: Bounds = {
      left: anchor.left,
      right: anchor.right,
      top: anchor.top - gap,
      bottom: anchor.bottom + gap,
    };
    // Transform-free measurement — see menu.ts/openPopover's identical note:
    // the host may start hidden/pre-layout, so offsetWidth/Height (not
    // getBoundingClientRect, which would report a stale/animated size).
    const w = host.offsetWidth;
    const h = host.offsetHeight;
    const { left, top } = computePlacement(gapped, w, h, placement, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    if (opts.matchWidth) host.style.minWidth = `${anchor.right - anchor.left}px`;
    host.style.visibility = "";
    // Match the classic run-dialog popup / openMenu / openPopover's open
    // feel — scale+fade in, ONCE (a re-render on every keystroke must not
    // re-fade — that would strobe). Repositioning on a later setItems() is
    // silent; only the very first paint animates.
    if (!revealed) {
      revealed = true;
      surface.enter({ opacity: "0", transform: "scale(0.94)" }, 100);
    }
  }

  function setItems(items: T[]): void {
    if (!sheetsReady) {
      pendingItems = items;
      return;
    }
    renderRows(items);
    reposition();
  }

  function setHighlight(index: number): void {
    highlightIndex = index;
    applyHighlight();
  }

  function contains(node: Node): boolean {
    return surface.el.contains(node);
  }

  function close(): void {
    disposeRows();
    surface.dispose();
  }

  // Sheets are loaded once at open time (like openPopover/openMenu); until
  // they land the host stays hidden so nothing flashes unstyled.
  void loadAppStyles()
    .then((m) => m.layeredBaseSheets())
    .then((sheets) => {
      if (!surface.el.isConnected) return; // closed before sheets resolved
      shadow.adoptedStyleSheets = [...sheets, LISTBOX_ROOT_SHEET];
      sheetsReady = true;
      if (pendingItems) {
        const items = pendingItems;
        pendingItems = null;
        setItems(items);
      }
    });

  return { setItems, setHighlight, contains, close };
}
