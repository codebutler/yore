// Retained SplitView widget (#950).

import type { Color } from "../../../std/color.ts";
import type { LayoutState } from "../../../platform/renderer/types.ts";
import { initializeMobileShell } from "../../../platform/mobile.ts";
import { widgetStateIn, type WidgetStateStore } from "../host-services.ts";
import { effect, signal, untrack, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { createSplitDivider, type SplitDivider, type SplitDividerKey } from "../split-divider.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import {
  Widget,
  percent,
  px,
  accentColor,
  buttonColor,
  foregroundColor,
  windowColor,
} from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Window } from "./window.ts";
import type { Command } from "../../commands.ts";

/** How a horizontal split adapts when narrower than `compactBelowPx`. */
export type SplitViewMobileBehavior = "drawer" | "drill" | "stack" | "none";

/** Below this width (px) a split, and a DockLayout, take their phone layout. */
export const PHONE_BELOW_PX = 520;
const DEFAULT_COMPACT_BELOW_PX = PHONE_BELOW_PX;

/**
 * Whether a widget `width` pixels wide takes its phone layout: narrower than
 * `below`. Before it is measured (`width` null) a phone shell answers from
 * the screen's width, so the first frame is already the phone's. One rule for
 * SplitView and DockLayout, so a layout and the split inside it agree.
 */
export function phoneLayoutAt(
  width: number | null,
  screenWidth: () => number,
  below: number = PHONE_BELOW_PX,
): boolean {
  let measured = width;
  if (measured === null && initializeMobileShell()) {
    const screen = screenWidth();
    measured = screen > 0 ? screen : below - 1;
  }
  return measured !== null && measured > 0 && measured < below;
}
const COMPACT_BAR_PX = 38;

type PaneLayoutSnapshot = Pick<
  LayoutState,
  | "grow"
  | "shrink"
  | "basis"
  | "width"
  | "height"
  | "minWidth"
  | "position"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "zIndex"
>;

function snapshotPaneLayout(widget: Widget): PaneLayoutSnapshot {
  const l = widgetKernel(widget).state.layout;
  return {
    grow: l.grow,
    shrink: l.shrink,
    basis: l.basis,
    width: l.width,
    height: l.height,
    minWidth: l.minWidth,
    position: l.position,
    top: l.top,
    bottom: l.bottom,
    left: l.left,
    right: l.right,
    zIndex: l.zIndex,
  };
}

/** How a split sizes its panes, what it remembers, and how its divider looks. */
export interface SplitViewOptions {
  /** "px" (the default): one pane keeps a fixed size; "ratio": both share by a fraction. */
  readonly mode?: "px" | "ratio";
  /** "x" (the default): side by side; "y": one above the other. */
  readonly axis?: "x" | "y";
  /** Remembers the divider's place (and, with `persistShown`, which panes show) under this name. */
  readonly persistKey?: string;
  /** Also remember each pane's shown/hidden state under `persistKey`; read it back with `storedShown`. */
  readonly persistShown?: boolean;
  /** The fixed pane's (or, in ratio mode, pane A's fraction's) least size. */
  readonly min?: number;
  /** The fixed pane's (or pane A's fraction's) greatest size. */
  readonly max?: number;
  /** Pane A's initial fraction in ratio mode (0.5 by default). */
  readonly defaultRatio?: number;
  /** The fixed pane's own initial width/height, in px. */
  readonly defaultPx?: number;
  /** The fixed pane's initial size expressed as the whole SLOT it occupies —
   *  pane plus divider. Six call sites were porting a classic fixed grid
   *  track or a bordered rail, where the divider replaces a `border-right`
   *  rather than adding to it, and each re-derived "N − 1" by hand on the
   *  pane. Say the classic track width here instead and the widget subtracts
   *  its own divider. Ignored when `defaultPx` is given. */
  readonly slotPx?: number;
  /** The divider's rule thickness in pixels (1 by default). */
  readonly dividerPx?: number;
  /** The divider's colour. */
  readonly dividerColor?: Color;
  /** The divider's colour while hovered or dragged. */
  readonly dividerHoverColor?: Color;
  /** Which pane keeps its size in px mode: "a" (the default) or "b". */
  readonly fixedPane?: "a" | "b";
  /** How a narrow split adapts below `compactBelowPx`: `"drawer"` (default for
   *  horizontal splits), `"drill"` (master → detail with back bar, default for
   *  `ListDetail`), `"stack"` (vertical stack), or `"none"` (always side by side). */
  readonly mobileBehavior?: SplitViewMobileBehavior;
  /** Container width threshold (px) below which compact mode engages (520 by default). */
  readonly compactBelowPx?: number;
  /** Label shown on the compact drawer toggle button (defaults to the pane's
   *  accessible label, `"Sidebar"`, or `"Panel"`). */
  readonly secondaryLabel?: string;
  /** Label shown on the compact `"drill"` back button (`"Back"` by default). */
  readonly backLabel?: string;
}

export type SplitViewOpts = SplitViewOptions;

/** A renderer-neutral, keyboard-accessible two-pane split. The divider is the
 * shared separator (`../split-divider.ts`): a 1px rule inside a 9px hit target.
 * Pixel widths keep the legacy `yore-splitter.*` persistence namespace while
 * ratio splits keep their historical raw key.
 *
 * A split **self-grows**: it claims the flexible remainder of its parent and
 * resets both automatic minimums, because a split whose panes scroll must be
 * free to shrink below their content. Every call site used to chain that by
 * hand (`.grow().minW(0).minH(0)`); overriding it afterwards still works
 * (`file-picker.ts` wants `growAuto()`).
 *
 * `showA`/`showB` hide a pane (and the divider with it). With
 * `persistShown`, the split remembers them; `storedShown` reads the
 * remembered state back so the app can start its own toggle from it.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * import "gui/layout" for SplitView
 * var split = SplitView.new(Text.new("Outline"), Text.new("Body"), {"defaultPx": 180})
 * split.showA = false
 * System.print(split.showA) //> false
 * ```
 *
 * @wren-control icon=blocks size=320x200 min=60x40
 * @wren-category Layout
 */
export class SplitView extends Widget {
  /** The first pane (left, or top). */
  readonly paneA: Widget;
  /** The second pane (right, or bottom). */
  readonly paneB: Widget;

  readonly #mode: "px" | "ratio";
  #axis: "x" | "y";
  readonly #opts: SplitViewOptions;
  #separator: SplitDivider;
  readonly #shownA: Signal<boolean> = signal(true);
  readonly #shownB: Signal<boolean> = signal(true);
  readonly #compact: Signal<boolean> = signal(false);
  readonly #drawerOpen: Signal<boolean> = signal(false);
  readonly #drillPane: Signal<"a" | "b"> = signal("a");
  #hostWidth: number | null = null;
  /** `mobileBehavior()` and `backLabel()` given after construction (they win over the options). */
  #behaviorSet: SplitViewMobileBehavior | null = null;
  #backLabelSet: string | null = null;
  /** The commands the drill's back bar offers, by name (`phoneCommands`). */
  #phoneCommands: readonly string[] = [];
  /** The tool buttons made for them, kept while their command is. */
  readonly #commandButtons = new Map<
    string,
    { readonly command: Command; readonly button: Button }
  >();
  /** A forward bar over the first pane, to the second (`_forwardLabel`). */
  #forwardLabel = "";
  /** Compact whatever the width (a DockLayout's phone layout decides it). */
  #forced = false;
  #compactChrome: {
    readonly bar: Box;
    readonly toggle: Button;
    readonly glyph: Icon;
    readonly caption: Text;
    readonly commands: Box;
    readonly backdrop: Box;
    readonly backing: Box;
  } | null = null;
  #savedDesktop: {
    readonly paneA: PaneLayoutSnapshot;
    readonly paneB: PaneLayoutSnapshot;
    readonly selfPosition: LayoutState["position"];
  } | null = null;
  #releaseCompactEscape: (() => void) | null = null;
  #dragStartSize = 0;
  #cancelPx: number | null = null;
  #cancelRatio = 0.5;
  #currentPx: number | null = null;
  #currentRatio = 0.5;
  /** `position()` was called before the split was shown: the caller's
   *  place wins over a stored one. */
  #positioned = false;

  /**
   * Makes a split of two panes (empty boxes when none are given).
   *
   * @wren-slot paneA a First pane
   * @wren-slot paneB b Second pane
   */
  constructor(paneA: Widget = new Box(), paneB: Widget = new Box(), opts: SplitViewOptions = {}) {
    super("box");
    this.paneA = paneA;
    this.paneB = paneB;
    this.#mode = opts.mode ?? "px";
    this.#axis = opts.axis ?? "x";
    this.#opts = opts;

    this.grow().minW(0).minH(0);
    if (this.#axis === "x") this.flexRow().items("stretch");
    else this.flexCol().items("stretch");

    this.#separator = this.#makeSeparator();

    if (this.#mode === "ratio") {
      widgetKernel(paneA).layout({ grow: 1, shrink: 1, basis: px(0) });
      this.#applyRatio(this.#storedRatio(null));
    } else {
      this.#applyPx(this.#storedPx(null));
    }
    // What the split remembers lives where it is shown: restored before its
    // first frame there.
    this.whenHostServices((services) => {
      this.#restore(widgetStateIn(services, "SplitView"));
    });
    this.children([paneA, this.divider, paneB]);
    // Watched whatever the phone layout is now: `mobileBehavior()` may change it.
    this.onResize((event) => {
      if (event.id !== this.id || !(event.width > 0)) return;
      this.#hostWidth = event.width;
      this.#syncCompact();
      if (untrack(() => this.#compact.get() && this.#drawerOpen.get())) {
        this.#applyCompactState();
      }
    });
    this.afterMount(() => {
      this.#syncCompact();
    });
    this.own(() => {
      this.#releaseCompactEscape?.();
      this.#releaseCompactEscape = null;
      for (const { button } of this.#commandButtons.values()) button.dispose();
      this.#commandButtons.clear();
    });
    this.own(
      effect(() => {
        const showA = this.#shownA.get();
        const showB = this.#shownB.get();
        const compact = this.#compact.get();
        this.#drawerOpen.get();
        this.#drillPane.get();
        if (compact) {
          this.#applyCompactState();
        } else {
          this.#restoreDesktopState(showA, showB);
        }
        untrack(() => {
          this.#refreshAncestors();
        });
      }),
    );
    // A ratio split gives pane B its share back when it reappears.
    let wasB = true;
    this.own(
      effect(() => {
        const showB = this.#shownB.get();
        if (this.#mode !== "ratio" || showB === wasB) return;
        wasB = showB;
        if (showB) this.#applyRatio(this.#storedRatio(this.#store()));
        else this.#clearRatio();
      }),
    );
  }

  /** The draggable divider between the panes. */
  get divider(): Box {
    return this.#separator.handle;
  }

  #makeSeparator(): SplitDivider {
    return createSplitDivider({
      axis: this.#axis,
      dividerPx: this.#opts.dividerPx,
      color: this.#opts.dividerColor ?? accentColor(0.3),
      hoverColor: this.#opts.dividerHoverColor ?? accentColor(0.6),
      onDragStart: () => {
        this.#dragStartSize = this.#axisSize(this.#mode === "px" ? this.#fixedPane() : this.paneA);
        this.#cancelPx = this.#currentPx;
        this.#cancelRatio = this.#currentRatio;
      },
      onDragMove: (delta) => {
        this.#onDividerDrag(delta);
      },
      onDragCancel: () => {
        if (this.#mode === "px") this.#applyPx(this.#cancelPx ?? this.#dragStartSize);
        else this.#applyRatio(this.#cancelRatio);
      },
      onKey: (key, big) => {
        this.#onDividerKey(key, big);
      },
      onCommit: () => {
        this.#persistCurrent();
      },
    });
  }

  /**
   * Lays the panes out side by side ("horizontal", the first on the left)
   * or one above the other ("vertical", the first on top). The fixed pane
   * keeps its size along the new direction.
   *
   * @wren-design label=Orientation
   * @wren-default horizontal
   * @example
   * ```wren
   * import "gui/layout" for SplitView
   * var split = SplitView.new()
   * split.orientation("vertical")
   * System.print(split.getOrientation()) //> vertical
   * ```
   */
  orientation(value: "horizontal" | "vertical"): this {
    const axis = value === "vertical" ? "y" : "x";
    if (axis === this.#axis) return this;
    // The fixed pane's size along the old direction goes; the new one gets it.
    widgetKernel(this.#mode === "px" ? this.#fixedPane() : this.paneA).layout(
      this.#axis === "x" ? { width: undefined } : { height: undefined },
    );
    const old = this.#separator.handle;
    this.#axis = axis;
    if (axis === "x") this.flexRow().items("stretch");
    else this.flexCol().items("stretch");
    this.#separator = this.#makeSeparator();
    this.divider.hidden(!(this.#shownA.get() && this.#shownB.get()));
    if (old.parent === this) this.remove(old);
    old.dispose();
    this.insert(this.divider, 1);
    if (this.#mode === "px") this.#applyPx(this.#currentPx);
    else this.#applyRatio(this.#currentRatio);
    return this;
  }

  /** How the panes are laid out: "horizontal" (side by side) or "vertical". */
  getOrientation(): "horizontal" | "vertical" {
    return this.#axis === "y" ? "vertical" : "horizontal";
  }

  /**
   * How the split adapts on a phone (narrower than 520 pixels): "drawer"
   * (the first pane slides over the second from a button), "drill" (one
   * pane at a time: the first, then the second under a back bar), "stack"
   * (one above the other) or "none" (as on the desktop). A horizontal
   * split uses a drawer and a vertical one stays as it is unless told.
   *
   * @wren-design label=Phone_Layout
   * @wren-default auto
   * @example
   * ```wren
   * import "gui/layout" for SplitView
   * var split = SplitView.new()
   * System.print(split.getMobileBehavior()) //> drawer
   * split.mobileBehavior("drill")
   * System.print(split.getMobileBehavior()) //> drill
   * ```
   */
  mobileBehavior(value: SplitViewMobileBehavior): this {
    if (value === this.#behavior()) return this;
    this.#behaviorSet = value;
    // Leave the old phone layout, then take the new one if the split is narrow.
    if (untrack(() => this.#compact.get())) {
      this.#setDrawerOpen(false);
      this.#compact.set(false);
    }
    this.#syncCompact();
    return this;
  }

  /** How the split adapts on a phone: "drawer", "drill", "stack" or "none". */
  getMobileBehavior(): SplitViewMobileBehavior {
    return this.#behavior();
  }

  /**
   * The text of the back bar over the second pane when a phone shows one
   * pane at a time (the "drill" layout).
   *
   * @wren-design label=Back_Label
   * @wren-default Back
   */
  backLabel(text: string): this {
    this.#backLabelSet = text;
    untrack(() => {
      if (this.#compact.get()) this.#applyCompactState();
    });
    return this;
  }

  /** The back bar's text on a phone. */
  getBackLabel(): string {
    return this.#backLabelSet ?? this.#opts.backLabel ?? "Back";
  }

  /** `backLabel()` that follows a signal (the folder a list shows). */
  bindBackLabel(text: ReadSignal<string>): this {
    return this.own(effect(() => this.backLabel(text.get())));
  }

  /**
   * Which pane a phone shows when it shows one at a time (the "drill"
   * layout): "first", or "second" under its back bar. The user moves
   * between them: a back bar goes to the first, and a list split
   * (`ListDetail`) goes to the second when a row is picked.
   *
   * @wren-design label=Phone_Pane
   * @wren-default first
   * @example
   * ```wren
   * import "gui/layout" for SplitView
   * var split = SplitView.new()
   * split.phonePane("second")
   * System.print(split.getPhonePane()) //> second
   * ```
   */
  phonePane(pane: "first" | "second"): this {
    // Untracked: a binding follows its own signal, never the pane it moves.
    untrack(() => {
      this._setCompactPane(pane === "second" ? "b" : "a");
    });
    return this;
  }

  /** `phonePane()` that follows a signal: each change moves a phone to that
   *  pane (a New Post shows its editor), and the user still moves between
   *  them until the signal changes again. */
  bindPhonePane(pane: ReadSignal<"first" | "second">): this {
    return this.own(effect(() => this.phonePane(pane.get())));
  }

  /** The pane a phone shows when it shows one at a time: "first" or "second". */
  getPhonePane(): "first" | "second" {
    return this.#drillPane.get() === "b" ? "second" : "first";
  }

  /**
   * Commands the back bar offers while a phone shows the second pane (the
   * "drill" layout), by name: a reader's Reply and Delete beside its Back.
   * Each is a tool button that follows its command; a name the window has no
   * command for shows nothing.
   *
   * @wren-design row=list label=Phone_Commands
   */
  phoneCommands(names: readonly string[]): this {
    this.#phoneCommands = names.filter((name) => name.trim() !== "");
    untrack(() => {
      if (this.#compact.get()) this.#applyCompactState();
    });
    return this;
  }

  /** The commands the phone's back bar offers, by name. */
  getPhoneCommands(): string[] {
    return [...this.#phoneCommands];
  }

  /** @internal Takes the phone layout whatever the split's width (or leaves
   *  it): a DockLayout decides for its own split. */
  _forceCompact(on: boolean): this {
    if (this.#forced === on) return this;
    this.#forced = on;
    this.#syncCompact();
    return this;
  }

  /** @internal A bar over the first pane on a phone that goes to the second
   *  ("" for none): a DockLayout's way from its panels to its work area. */
  _forwardLabel(text: string): this {
    this.#forwardLabel = text;
    untrack(() => {
      if (this.#compact.get()) this.#applyCompactState();
    });
    return this;
  }

  /** @internal Whether compact single-pane mode is currently active. */
  _isCompact(): boolean {
    return this.#compact.get();
  }

  override _publishLifecycle(): void {
    super._publishLifecycle();
    if (this.lifecycle === "mounted") {
      this.#separator.syncPointer();
      this.#syncCompact();
    }
  }

  /** @internal Whether the compact overlay drawer is currently open. */
  _isCompactDrawerOpen(): boolean {
    return this.#compact.get() && this.#drawerOpen.get();
  }

  /** @internal Opens or closes the compact overlay drawer. */
  _setCompactDrawerOpen(open: boolean): void {
    this.#setDrawerOpen(open);
  }

  /** @internal The active pane in compact `"drill"` mode (`"a"` or `"b"`). */
  _getCompactPane(): "a" | "b" {
    return this.#drillPane.get();
  }

  /** @internal Switches the active pane in compact `"drill"` mode (`"a"` or `"b"`). */
  _setCompactPane(pane: "a" | "b"): void {
    this.#drillPane.set(pane);
    this.#syncCompactEscape();
  }

  /** Shows or hides pane A (the divider hides with it). */
  showA(on = true): this {
    this.#shownA.set(on);
    this.#persistShown("showA", on);
    return this;
  }

  /** Whether pane A shows. */
  isShowA(): boolean {
    return this.#shownA.get();
  }

  /** `showA()` that follows a signal. */
  bindShowA(source: ReadSignal<boolean>): this {
    return this.own(effect(() => this.showA(source.get())));
  }

  /** Shows or hides pane B (the divider hides with it). */
  showB(on = true): this {
    this.#shownB.set(on);
    this.#persistShown("showB", on);
    return this;
  }

  /** Whether pane B shows. */
  isShowB(): boolean {
    return this.#shownB.get();
  }

  /** `showB()` that follows a signal. */
  bindShowB(source: ReadSignal<boolean>): this {
    return this.own(effect(() => this.showB(source.get())));
  }

  /**
   * Puts the divider: the fixed pane's size in pixels, or in a ratio split
   * pane A's share of the width (0 to 1). Dragging the divider moves it too.
   *
   * @wren-design label=Split_Position min=0
   * @wren-default 160
   * @wren-type value = Num
   */
  position(value: number | null): this {
    if (value === null) {
      // A pixel split back to unplaced: the fixed pane sizes itself.
      if (this.#mode !== "px" || this.#currentPx === null) return this;
      if (this.lifecycle === "detached") this.#positioned = false;
      this.#currentPx = null;
      widgetKernel(this.#fixedPane()).layout({
        grow: undefined,
        shrink: undefined,
        basis: undefined,
        ...(this.#axis === "x" ? { width: undefined } : { height: undefined }),
      });
      return this;
    }
    if (this.lifecycle === "detached") this.#positioned = true;
    if (this.#mode === "px") this.#applyPx(value);
    else this.#applyRatio(value);
    return this;
  }

  /** Where the divider is (see `position`); null until it is placed or dragged. */
  getPosition(): number | null {
    return this.#mode === "px" ? this.#currentPx : this.#currentRatio;
  }

  /**
   * Whether a pane was shown when the split was last used (`persistShown`),
   * or null when nothing is remembered — the app then keeps its own default.
   * `legacyKey` is an older storage key to read once when the split's own is
   * empty (same "1"/"0" text). What is remembered belongs to where the split
   * is shown, so it is null until the split is; with `persistShown` the
   * split shows the remembered panes itself when it is.
   */
  storedShown(pane: "a" | "b", legacyKey?: string): boolean | null {
    return this.#readShown(this.#store(), pane, legacyKey);
  }

  #readShown(store: WidgetStateStore | null, pane: "a" | "b", legacyKey?: string): boolean | null {
    const key = this.#opts.persistKey;
    if (!key || !store) return null;
    const raw =
      store.read(`yore-splitter.${key}.show${pane.toUpperCase()}`) ??
      (legacyKey === undefined ? null : store.read(legacyKey));
    return raw === null ? null : raw !== "0";
  }

  /** The store where the split is shown now; null while it is not. */
  #store(): WidgetStateStore | null {
    return widgetStateIn(this.hostServices, "SplitView");
  }

  /** Show what `store` remembers: the divider's place (unless the caller
   *  placed it) and, with `persistShown`, which panes show. */
  #restore(store: WidgetStateStore | null): void {
    if (!store || !this.#opts.persistKey) return;
    if (!this.#positioned) {
      if (this.#mode === "px") {
        const stored = this.#readPx(store);
        if (stored !== null) this.#applyPx(stored);
      } else if (this.#shownB.get()) {
        this.#applyRatio(this.#storedRatio(store));
      }
    }
    if (!this.#opts.persistShown) return;
    const a = this.#readShown(store, "a");
    const b = this.#readShown(store, "b");
    if (a !== null) this.#shownA.set(a);
    if (b !== null) this.#shownB.set(b);
  }

  #persistShown(slot: "showA" | "showB", on: boolean): void {
    const key = this.#opts.persistKey;
    if (!key || !this.#opts.persistShown) return;
    this.#store()?.write(`yore-splitter.${key}.${slot}`, on ? "1" : "0");
  }

  #fixedPane(): Widget {
    return this.#opts.fixedPane === "b" ? this.paneB : this.paneA;
  }

  #clampPx(value: number): number {
    return Math.min(this.#opts.max ?? Infinity, Math.max(this.#opts.min ?? 0, value));
  }

  #clampRatio(value: number): number {
    return Math.min(this.#opts.max ?? 1, Math.max(this.#opts.min ?? 0, value));
  }

  /** The stored place of a px split, clamped; null when none is stored. */
  #readPx(store: WidgetStateStore | null): number | null {
    const raw =
      store && this.#opts.persistKey ? store.read(`yore-splitter.${this.#opts.persistKey}`) : null;
    const stored = raw === null ? Number.NaN : Number.parseFloat(raw);
    return Number.isFinite(stored) ? this.#clampPx(stored) : null;
  }

  #storedPx(store: WidgetStateStore | null): number | null {
    const stored = this.#readPx(store);
    if (stored !== null) return stored;
    const fallback =
      this.#opts.defaultPx ??
      (this.#opts.slotPx === undefined ? undefined : this.#opts.slotPx - this.#dividerPx());
    return fallback === undefined ? null : this.#clampPx(fallback);
  }

  #dividerPx(): number {
    return Math.max(1, this.#opts.dividerPx ?? 1);
  }

  #storedRatio(store: WidgetStateStore | null): number {
    const raw = store && this.#opts.persistKey ? store.read(this.#opts.persistKey) : null;
    const stored = raw === null ? Number.NaN : Number.parseFloat(raw);
    return this.#clampRatio(Number.isFinite(stored) ? stored : (this.#opts.defaultRatio ?? 0.5));
  }

  #applyPx(value: number | null): void {
    if (value === null) return;
    const next = this.#clampPx(value);
    this.#currentPx = next;
    const patch = {
      grow: 0,
      shrink: 0,
      basis: px(next),
      ...(this.#axis === "x" ? { width: px(next) } : { height: px(next) }),
    };
    if (this.#savedDesktop) {
      const slot = this.#opts.fixedPane === "b" ? "paneB" : "paneA";
      this.#savedDesktop = {
        ...this.#savedDesktop,
        [slot]: { ...this.#savedDesktop[slot], ...patch },
      };
    } else {
      widgetKernel(this.#fixedPane()).layout(patch);
    }
    this.#separator.value(
      Math.round(next),
      this.#opts.min ?? 0,
      Number.isFinite(this.#opts.max) ? this.#opts.max : undefined,
    );
  }

  #applyRatio(value: number): void {
    const next = this.#clampRatio(value);
    this.#currentRatio = next;
    const patch = { grow: 0, shrink: 0, basis: percent(next * 100) };
    if (this.#savedDesktop) {
      this.#savedDesktop = {
        ...this.#savedDesktop,
        paneA: { ...this.#savedDesktop.paneA, ...patch },
      };
    } else {
      widgetKernel(this.paneA).layout(patch);
    }
    this.#separator.value(
      Math.round(next * 100),
      Math.round((this.#opts.min ?? 0) * 100),
      Math.round((this.#opts.max ?? 1) * 100),
    );
  }

  #clearRatio(): void {
    const patch = { grow: 1, shrink: 1, basis: px(0) };
    if (this.#savedDesktop) {
      this.#savedDesktop = {
        ...this.#savedDesktop,
        paneA: { ...this.#savedDesktop.paneA, ...patch },
      };
    } else {
      widgetKernel(this.paneA).layout(patch);
    }
  }

  // ── Responsive compact mode ────────────────────────────────────────────────

  #behavior(): SplitViewMobileBehavior {
    if (this.#behaviorSet) return this.#behaviorSet;
    if (this.#opts.mobileBehavior) return this.#opts.mobileBehavior;
    return this.#axis === "x" ? "drawer" : "none";
  }

  #compactThreshold(): number {
    return this.#opts.compactBelowPx ?? DEFAULT_COMPACT_BELOW_PX;
  }

  #syncCompact(): void {
    if (this.#forced) {
      if (untrack(() => this.#compact.get())) return;
      this.#compact.set(true);
      this.#syncCompactEscape();
      return;
    }
    if (this.#behavior() === "none") {
      if (untrack(() => this.#compact.get())) {
        this.#setDrawerOpen(false);
        this.#compact.set(false);
      }
      return;
    }
    const narrow = phoneLayoutAt(
      this.#hostWidth,
      () => this.environment?.services.geometry.read().width ?? 0,
      this.#compactThreshold(),
    );
    if (narrow === untrack(() => this.#compact.get())) return;
    if (!narrow) this.#setDrawerOpen(false);
    this.#compact.set(narrow);
    this.#syncCompactEscape();
  }

  #setDrawerOpen(open: boolean): void {
    if (untrack(() => this.#drawerOpen.get()) === open) return;
    this.#drawerOpen.set(open);
    this.#syncCompactEscape();
  }

  #syncCompactEscape(): void {
    this.#releaseCompactEscape?.();
    this.#releaseCompactEscape = null;
    if (!this.environment || !untrack(() => this.#compact.get())) return;
    const behavior = this.#behavior();
    if (behavior === "drawer" && untrack(() => this.#drawerOpen.get())) {
      this.#releaseCompactEscape = this.environment.services.keyboard.push(
        "split-compact-drawer",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          this.#setDrawerOpen(false);
          return true;
        },
        { tier: "transient" },
      );
    } else if (behavior === "drill" && untrack(() => this.#drillPane.get()) === "b") {
      this.#releaseCompactEscape = this.environment.services.keyboard.push(
        "split-compact-drill",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          this._setCompactPane("a");
          return true;
        },
        { tier: "transient" },
      );
    }
  }

  #secondaryIsPaneB(): boolean {
    return this.#opts.fixedPane === "b";
  }

  #secondaryLabel(): string {
    if (this.#opts.secondaryLabel) return this.#opts.secondaryLabel;
    const secondary = this.#secondaryIsPaneB() ? this.paneB : this.paneA;
    const aria = widgetKernel(secondary).state.semantics.label;
    if (aria && aria.trim().length > 0) return aria.trim();
    return this.#secondaryIsPaneB() ? "Panel" : "Sidebar";
  }

  #drawerWidth(): number {
    const hostW =
      this.#hostWidth && this.#hostWidth > 0
        ? this.#hostWidth
        : (this.environment?.services.geometry.read().width ?? 390);
    const maxW = Math.max(180, Math.floor(hostW * 0.85));
    const desired = Math.max(220, this.#currentPx ?? this.#opts.defaultPx ?? 240);
    return Math.min(desired, maxW);
  }

  #ensureCompactChrome() {
    if (this.#compactChrome) return this.#compactChrome;
    const toggle = new Button()
      .look("ghost")
      .inlineFlex()
      .items("center")
      .flexNone()
      .minH(30)
      .padX(10)
      .padY(4)
      .gap(6)
      .border(accentColor(0.32))
      .rounded(3)
      .onClick(() => {
        if (this.#behavior() === "drill") {
          this._setCompactPane(untrack(() => this.#drillPane.get()) === "b" ? "a" : "b");
        } else {
          this.#setDrawerOpen(!untrack(() => this.#drawerOpen.get()));
        }
        return { type: "consume" };
      });
    // The glyph before the words (a button's own text would follow its glyph).
    const glyph = new Icon("chevron-left").w(14).h(14).flexNone();
    const caption = new Text("").style("inline");
    toggle.children([glyph, caption]);
    // The back bar's commands (`phoneCommands`), at its far end.
    const commands = new Box().flexRow().items("center").justify("end").gap(2).grow().minW(0);
    const bar = new Box()
      .flexRow()
      .flexNone()
      .items("center")
      .h(COMPACT_BAR_PX)
      .padX(6)
      .padY(3)
      .gap(6)
      .z(13)
      .background(buttonColor())
      .borderBottom(accentColor(0.22))
      .child(toggle)
      .child(commands)
      .hidden();
    const backdrop = new Box()
      .absolute()
      .top(COMPACT_BAR_PX)
      .left(0)
      .right(0)
      .bottom(0)
      .z(10)
      .background(foregroundColor(0.22))
      .hidden()
      .onClick(() => {
        this.#setDrawerOpen(false);
        return { type: "consume" };
      });
    const backing = new Box()
      .absolute()
      .top(COMPACT_BAR_PX)
      .bottom(0)
      .z(11)
      .background(windowColor())
      .hidden();
    this.insert(bar, 0);
    this.child(backdrop);
    this.child(backing);
    this.#compactChrome = { bar, toggle, glyph, caption, commands, backdrop, backing };
    return this.#compactChrome;
  }

  #setToggle(
    chrome: { readonly toggle: Button; readonly glyph: Icon; readonly caption: Text },
    icon: string,
    label: string,
    glyphAfter = false,
  ): void {
    chrome.glyph.name(icon);
    chrome.caption.text(label);
    chrome.toggle.ariaLabel(label);
    // Back reads "‹ Inbox"; forward reads "Inbox ›".
    const order = glyphAfter ? [chrome.caption, chrome.glyph] : [chrome.glyph, chrome.caption];
    if (chrome.toggle.childNodes[0] !== order[0]) chrome.toggle.children(order);
  }

  /** The back bar's command buttons: one per `phoneCommands` name the
   *  window has a command for (none over the first pane). */
  #syncCommandButtons(commands: Box, show: boolean): void {
    const win = show ? this.#window() : null;
    const wanted: Button[] = [];
    for (const name of show ? this.#phoneCommands : []) {
      const command = win ? untrack(() => win.command(name)) : null;
      const held = this.#commandButtons.get(name);
      if (held && held.command !== command) {
        held.button.dispose();
        this.#commandButtons.delete(name);
      }
      if (!command) continue;
      let entry = this.#commandButtons.get(name);
      if (!entry) {
        entry = { command, button: command.toolButton() };
        this.#commandButtons.set(name, entry);
      }
      wanted.push(entry.button);
    }
    for (const child of commands.childNodes.slice()) {
      if (!wanted.includes(child as Button)) commands.remove(child);
    }
    wanted.forEach((button, index) => {
      if (commands.childNodes[index] !== button) commands.insert(button, index);
    });
    commands.hidden(wanted.length === 0);
  }

  #window(): Window | null {
    for (let node = this.parent; node; node = node.parent) {
      if (node instanceof Window) return node;
    }
    return null;
  }

  #applyCompactState(): void {
    const showA = untrack(() => this.#shownA.get());
    const showB = untrack(() => this.#shownB.get());
    if (!this.#savedDesktop) {
      this.#savedDesktop = {
        paneA: snapshotPaneLayout(this.paneA),
        paneB: snapshotPaneLayout(this.paneB),
        selfPosition: widgetKernel(this).state.layout.position,
      };
    }
    const chrome = this.#ensureCompactChrome();
    const behavior = this.#behavior();
    this.relative().flexCol().items("stretch");
    this.divider.hidden(true);

    const fillPane: Partial<LayoutState> = {
      grow: 1,
      shrink: 1,
      basis: px(0),
      width: undefined,
      height: undefined,
      minWidth: px(0),
      // A shown pane still holds what is placed in it: absolutely placed
      // children (a designed form's controls) are laid out in the pane, not
      // under the compact bar in the split around it.
      position: "relative",
      top: undefined,
      bottom: undefined,
      left: undefined,
      right: undefined,
      zIndex: undefined,
    };

    // If only one (or neither) pane is logically visible, show it full width
    // without compact drawer/back chrome.
    if (!showA || !showB) {
      chrome.bar.hidden(true);
      chrome.backdrop.hidden(true);
      chrome.backing.hidden(true);
      widgetKernel(this.paneA).layout(fillPane);
      widgetKernel(this.paneB).layout(fillPane);
      this.paneA.hidden(!showA);
      this.paneB.hidden(!showB);
      return;
    }

    if (behavior === "stack") {
      chrome.bar.hidden(true);
      chrome.backdrop.hidden(true);
      chrome.backing.hidden(true);
      widgetKernel(this.paneA).layout(fillPane);
      widgetKernel(this.paneB).layout(fillPane);
      this.paneA.hidden(false);
      this.paneB.hidden(false);
      return;
    }

    if (behavior === "drill") {
      const onDetail = untrack(() => this.#drillPane.get()) === "b";
      chrome.backdrop.hidden(true);
      chrome.backing.hidden(true);
      // One back bar at a time: a split drilled into its second pane inside
      // this one's second pane shows its own, and goes back first. Over the
      // first pane, a forward bar when one is asked for (`_forwardLabel`).
      const forward = !onDetail && this.#forwardLabel !== "";
      chrome.bar
        .justify(forward ? "end" : "start")
        .hidden(onDetail ? this.#drilledInside(this.paneB) : !forward);
      if (forward) this.#setToggle(chrome, "chevron-right", this.#forwardLabel, true);
      else this.#setToggle(chrome, "chevron-left", this.getBackLabel());
      this.#syncCommandButtons(chrome.commands, onDetail);
      widgetKernel(this.paneA).layout(fillPane);
      widgetKernel(this.paneB).layout(fillPane);
      this.paneA.hidden(onDetail);
      this.paneB.hidden(!onDetail);
      return;
    }

    // Default: "drawer"
    const rightSide = this.#secondaryIsPaneB();
    const primary = rightSide ? this.paneA : this.paneB;
    const secondary = rightSide ? this.paneB : this.paneA;
    const open = untrack(() => this.#drawerOpen.get());
    const label = this.#secondaryLabel();

    chrome.bar.justify(rightSide ? "end" : "start").hidden(false);
    this.#syncCommandButtons(chrome.commands, false);
    if (open) {
      this.#setToggle(chrome, "close", `Close ${label}`);
    } else {
      this.#setToggle(chrome, "sidebar", label);
    }

    widgetKernel(primary).layout(fillPane);
    primary.hidden(false);

    if (!open) {
      chrome.backdrop.hidden(true);
      chrome.backing.hidden(true);
      secondary.hidden(true);
      widgetKernel(secondary).layout(fillPane);
      return;
    }

    const drawerW = this.#drawerWidth();
    chrome.backdrop.hidden(false);
    widgetKernel(chrome.backing).layout({
      left: rightSide ? undefined : px(0),
      right: rightSide ? px(0) : undefined,
      top: px(COMPACT_BAR_PX),
      bottom: px(0),
      width: px(drawerW),
    });
    chrome.backing.shadow(foregroundColor(0.3), rightSide ? -2 : 2, 0, 12).hidden(false);
    if (rightSide) chrome.backing.borderLeft(accentColor(0.28));
    else chrome.backing.borderRight(accentColor(0.28));
    widgetKernel(secondary).layout({
      position: "absolute",
      top: px(COMPACT_BAR_PX),
      bottom: px(0),
      left: rightSide ? undefined : px(0),
      right: rightSide ? px(0) : undefined,
      width: px(drawerW),
      height: undefined,
      minWidth: px(0),
      grow: undefined,
      shrink: undefined,
      basis: undefined,
      zIndex: 12,
    });
    secondary.hidden(false);
  }

  /** Whether a split inside `root` shows its second pane under its own back bar. */
  #drilledInside(root: Widget): boolean {
    for (const child of root.childNodes) {
      if (!(child instanceof Widget) || child.isHidden()) continue;
      if (child instanceof SplitView && child.#showsBackBar()) return true;
      if (this.#drilledInside(child)) return true;
    }
    return false;
  }

  #showsBackBar(): boolean {
    return (
      untrack(() => this.#compact.get() && this.#drillPane.get() === "b") &&
      this.#behavior() === "drill"
    );
  }

  /** A drilled split around this one shows its back bar only while this one does not. */
  #refreshAncestors(): void {
    for (let at = this.parent; at; at = at.parent) {
      if (at instanceof SplitView && untrack(() => at.#compact.get())) at.#applyCompactState();
    }
  }

  #restoreDesktopState(showA: boolean, showB: boolean): void {
    if (this.#compactChrome) {
      this.#compactChrome.bar.hidden(true);
      this.#compactChrome.backdrop.hidden(true);
      this.#compactChrome.backing.hidden(true);
    }
    if (this.#savedDesktop) {
      const saved = this.#savedDesktop;
      this.#savedDesktop = null;
      if (this.#axis === "x") this.flexRow().items("stretch");
      else this.flexCol().items("stretch");
      widgetKernel(this).layout({ position: saved.selfPosition });
      widgetKernel(this.paneA).layout(saved.paneA);
      widgetKernel(this.paneB).layout(saved.paneB);
    }
    this.paneA.hidden(!showA);
    this.paneB.hidden(!showB);
    this.divider.hidden(!(showA && showB));
  }

  #axisSize(widget: Widget): number {
    const bounds = widget.measure();
    return this.#axis === "x" ? bounds.width : bounds.height;
  }

  #persistCurrent(): void {
    const key = this.#opts.persistKey;
    const store = key ? this.#store() : null;
    if (!key || !store) return;
    if (this.#mode === "px") {
      if (this.#currentPx !== null) store.write(`yore-splitter.${key}`, String(this.#currentPx));
    } else {
      store.write(key, this.#currentRatio.toFixed(4));
    }
  }

  #onDividerDrag(delta: number): void {
    const sign = this.#mode === "px" && this.#opts.fixedPane === "b" ? -1 : 1;
    const nextPx = this.#dragStartSize + sign * delta;
    if (this.#mode === "px") this.#applyPx(nextPx);
    else {
      const total = this.#axisSize(this);
      if (total > 0) this.#applyRatio(nextPx / total);
    }
  }

  #onDividerKey(key: SplitDividerKey, big: boolean): void {
    const direction = key === "lower" ? -1 : key === "upper" ? 1 : 0;
    if (this.#mode === "px") {
      const measured = this.#axisSize(this.#fixedPane());
      const min = this.#opts.min ?? 0;
      const max = this.#opts.max ?? Math.max(measured, min);
      const sign = this.#opts.fixedPane === "b" ? -1 : 1;
      const step = big ? 80 : 8;
      const next = key === "home" ? min : key === "end" ? max : measured + sign * direction * step;
      this.#applyPx(next);
    } else {
      const min = this.#opts.min ?? 0;
      const max = this.#opts.max ?? 1;
      const step = big ? 0.1 : 0.02;
      const next =
        key === "home" ? min : key === "end" ? max : this.#currentRatio + direction * step;
      this.#applyRatio(next);
    }
  }
}
