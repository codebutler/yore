// Retained SplitView widget (#950).

import type { Color } from "../../../std/color.ts";
import { widgetStateIn, type WidgetStateStore } from "../host-services.ts";
import { effect, signal, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { createSplitDivider, type SplitDivider, type SplitDividerKey } from "../split-divider.ts";
import { Box } from "./box.ts";
import { Widget, percent, px, accentColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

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
 * import "gui/toolkit" for SplitView, Text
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
    this.own(
      effect(() => {
        const showA = this.#shownA.get();
        const showB = this.#shownB.get();
        this.paneA.hidden(!showA);
        this.paneB.hidden(!showB);
        this.divider.hidden(!(showA && showB));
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
   * import "gui/toolkit" for SplitView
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
    const pane = this.#fixedPane();
    widgetKernel(pane).layout({
      grow: 0,
      shrink: 0,
      basis: px(next),
      ...(this.#axis === "x" ? { width: px(next) } : { height: px(next) }),
    });
    this.#separator.value(
      Math.round(next),
      this.#opts.min ?? 0,
      Number.isFinite(this.#opts.max) ? this.#opts.max : undefined,
    );
  }

  #applyRatio(value: number): void {
    const next = this.#clampRatio(value);
    this.#currentRatio = next;
    widgetKernel(this.paneA).layout({ grow: 0, shrink: 0, basis: percent(next * 100) });
    this.#separator.value(
      Math.round(next * 100),
      Math.round((this.#opts.min ?? 0) * 100),
      Math.round((this.#opts.max ?? 1) * 100),
    );
  }

  #clearRatio(): void {
    widgetKernel(this.paneA).layout({ grow: 1, shrink: 1, basis: px(0) });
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
