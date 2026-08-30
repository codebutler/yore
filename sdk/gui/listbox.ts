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
// foundation `openMenu`/`openPopover` use — so it shares z-banding and
// viewport-edge flipping.
//
// First two consumers: js/run-dialog.js's suggestion popup (icon+label+hint
// rows, anchored above the input) and buzz's @mention autocomplete
// (identicon+name rows). Both need the exact same controlled-highlight,
// update-in-place, no-focus-steal contract — proof this is a real engine
// primitive, not a run-dialog-shaped one-off. The file-picker's path-bar
// autocomplete (planned) is the third.
//
// sdk/gui stays decoupled from js/: nothing here imports a js/ module.

import { Box, Widget, accent, bgWindow, signal, type ClickInfo, type Signal } from "./toolkit.ts";
import { Z_BANDS, computePlacement, type Bounds, type Placement, type ZBand } from "./surface.ts";
import { viewport } from "../platform/dom.ts";

// Same sdk↔js decoupling seam menu.ts/surface.ts use: reached via runtime
// dynamic import() so the static module graph has no sdk→js edge.
interface AppStylesModule {
  layeredBaseSheets(): Promise<CSSStyleSheet[]>;
}
let appStylesPromise: Promise<AppStylesModule> | null = null;
function loadAppStyles(): Promise<AppStylesModule> {
  return (appStylesPromise ??= import("../../js/app-styles.ts") as Promise<AppStylesModule>);
}

class ListboxSurface extends Widget {
  private readonly contentRoot: ShadowRoot;

  constructor() {
    super("yore-surface");
    this.fixed().z(Z_BANDS.modal);
    this.contentRoot = this.node.attachShadow({ mode: "open" });
  }

  band(band: ZBand): this {
    return this.z(Z_BANDS[band]);
  }

  mount(): this {
    document.body.appendChild(this.node);
    return this;
  }

  mountContainer(container: ListboxContainer): this {
    container.mountIn(this.contentRoot);
    return this.own(() => container.dispose());
  }

  adoptStyles(sheets: CSSStyleSheet[]): void {
    this.contentRoot.adoptedStyleSheets = sheets;
  }

  layoutSize(): { width: number; height: number } {
    return { width: this.node.offsetWidth, height: this.node.offsetHeight };
  }

  ownOutsideDismissal(
    canDismiss: (point: { x: number; y: number }) => boolean,
    dismiss: () => void,
  ): this {
    const onDown = (event: PointerEvent) => {
      if (event.composedPath().includes(this.node)) return;
      const point = { x: event.clientX, y: event.clientY };
      if (canDismiss(point)) dismiss();
    };
    const timer = setTimeout(() => document.addEventListener("pointerdown", onDown, true), 0);
    return this.own(() => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, true);
    });
  }
}

class ListboxContainer extends Box {
  mountIn(root: ShadowRoot): void {
    root.appendChild(this.node);
  }

  appendRow(row: Widget): void {
    this.appendWidget(row);
  }
}

export interface ListboxDismissPoint {
  readonly x: number;
  readonly y: number;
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
  /** Value-only veto for outside dismissal. Defaults to allowing dismissal.
   *  Run uses the point to keep its suggestions open for clicks inside its
   *  own window and while a child dialog is active. */
  canDismissOutside?: (point: ListboxDismissPoint) => boolean;
  /** Called after Listbox dismisses itself because of an outside pointer.
   *  The caller clears its retained handle; explicit `close()` does not call
   *  this hook because the caller already owns that state transition. */
  onDismiss?: () => void;
}

export interface ListboxHandle<T> {
  /** Re-render rows in place — the SAME host element, so no open/close
   *  animation strobes on every keystroke. Repositions (the anchor gap +
   *  flip may change once the new content's size is known). Clears the
   *  highlight (caller re-applies via `setHighlight` if it wants one). */
  setItems(items: T[]): void;
  /** Apply the listbox highlight treatment to row `index` (or none, for -1). */
  setHighlight(index: number): void;
  close(): void;
}

function toBounds(a: ClickInfo | Bounds): Bounds {
  return { left: a.left, top: a.top, right: a.right, bottom: a.bottom };
}

/** Open an anchored, update-in-place typeahead listbox. */
export function openListbox<T>(opts: ListboxOpts<T>): ListboxHandle<T> {
  const gap = opts.gap ?? 4;
  const placement: Placement = opts.placement ?? "top-start";

  const surface = new ListboxSurface();
  surface.band(opts.band ?? "menu");
  // Every Surface-based floater stamps `yore-popup` — the hit-test contract
  // documented in sdk/gui/menu.ts's header comment.
  surface
    .transformOrigin(placement === "top-start" ? "bottom left" : "top left")
    .visibility("hidden");
  surface.mount();

  const maxHeight = opts.maxHeight ?? Math.round(viewport().height * 0.6);
  // Border/bg/shadow/font match the classic bordered-floater look every
  // context menu and popup in the OS shares (menu.ts's `mountLevel` container
  // is the identical recipe) — the visual language a listbox floater is
  // still part of, even though it's a different interaction shape.
  const container = new ListboxContainer()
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
  surface.mountContainer(container);

  let rowWidgets: Widget[] = [];
  let rowHighlights: Signal<boolean>[] = [];
  let sheetsReady = false;
  let pendingItems: T[] | null = null;
  let revealed = false;
  let closed = false;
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
    rowHighlights = [];
  }

  function applyHighlight(): void {
    rowHighlights.forEach((highlighted, i) => highlighted.set(i === highlightIndex));
    rowWidgets[highlightIndex]?.scrollIntoView();
  }

  function renderRows(items: T[]): void {
    disposeRows();
    items.forEach((item, i) => {
      const row = opts.renderRow(item, i);
      const highlighted = signal(false);
      row.selected(highlighted, (style) =>
        style
          .bg(accent(0.32))
          .outline(`1px solid ${accent(0.7)}`)
          .outlineOffset(-1),
      );
      row.onPointerPress((event) => {
        event.preventDefault();
        event.consume();
        opts.onActivate(item, i);
      });
      if (opts.onHover) {
        row.onHoverChange((hovered) => {
          if (hovered) opts.onHover!(item, i);
        });
      }
      // Appended directly (not container.child(row)) — this module owns each
      // row's lifecycle itself (disposeRows() below, called on every
      // update-in-place render), so it must not also register into
      // container's own disposer list, which would grow unboundedly across
      // keystrokes and re-dispose already-torn-down rows at final close.
      container.appendRow(row);
      rowWidgets.push(row);
      rowHighlights.push(highlighted);
    });
    applyHighlight();
  }

  function reposition(): void {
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
    const { width: w, height: h } = surface.layoutSize();
    const { left, top } = computePlacement(gapped, w, h, placement, viewport());
    surface.left(left).top(top);
    if (opts.matchWidth) surface.minW(anchor.right - anchor.left);
    surface.visibility("visible");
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

  function close(): void {
    if (closed) return;
    closed = true;
    disposeRows();
    surface.dispose();
  }

  surface.ownOutsideDismissal(opts.canDismissOutside ?? (() => true), () => {
    close();
    opts.onDismiss?.();
  });

  // Sheets are loaded once at open time (like openPopover/openMenu); until
  // they land the host stays hidden so nothing flashes unstyled.
  void loadAppStyles()
    .then((m) => m.layeredBaseSheets())
    .then((sheets) => {
      if (!surface.isConnected()) return; // closed before sheets resolved
      surface.adoptStyles(sheets);
      sheetsReady = true;
      if (pendingItems) {
        const items = pendingItems;
        pendingItems = null;
        setItems(items);
      }
    });

  return { setItems, setHighlight, close };
}
