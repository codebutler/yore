// Retained SplitView widget (#950).

import type { ThemeColor } from "../../../platform/renderer/types.ts";
import {
  readPersistentValue,
  writePersistentValue,
} from "../../../platform/renderer/persistent-storage.ts";
import { effect, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { createSplitDivider, type SplitDivider, type SplitDividerKey } from "../split-divider.ts";
import { Box } from "./box.ts";
import { Widget, percent, px, accentColor } from "./widget.ts";

export interface SplitViewOptions {
  readonly mode?: "px" | "ratio";
  readonly axis?: "x" | "y";
  readonly persistKey?: string;
  readonly min?: number;
  readonly max?: number;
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
  readonly dividerPx?: number;
  readonly dividerColor?: ThemeColor;
  readonly dividerHoverColor?: ThemeColor;
  readonly fixedPane?: "a" | "b";
}

export type SplitViewOpts = SplitViewOptions;

/** Persist a collapsible pane's shown/hidden state next to the width the
 *  divider already stores, under `yore-splitter.<persistKey>.showA|showB`.
 *  Needs a writable source, because restoring means writing back into it. */
export interface SplitVisibilityPersistence {
  readonly persist: true;
  /** An app's pre-widget storage key, read once when nothing is stored under
   *  the widget's own key. Same `"1"`/`"0"` encoding. */
  readonly legacyKey?: string;
}

/** A renderer-neutral, keyboard-accessible two-pane split. The divider is the
 * shared separator (`../split-divider.ts`): a 1px rule inside a 9px hit target.
 * Pixel widths keep the legacy `yore-splitter.*` persistence namespace while
 * ratio splits keep their historical raw key.
 *
 * A split **self-grows**: it claims the flexible remainder of its parent and
 * resets both automatic minimums, because a split whose panes scroll must be
 * free to shrink below their content. Every call site used to chain that by
 * hand (`.grow().minW(0).minH(0)`); overriding it afterwards still works
 * (`file-picker.ts` wants `growAuto()`). */
export class SplitView extends Box {
  readonly paneA: Widget;
  readonly paneB: Widget;
  readonly divider: Box;

  readonly #mode: "px" | "ratio";
  readonly #axis: "x" | "y";
  readonly #opts: SplitViewOptions;
  readonly #separator: SplitDivider;
  #showA: ReadSignal<boolean> | null = null;
  #showB: ReadSignal<boolean> | null = null;
  #dragStartSize = 0;
  #cancelPx: number | null = null;
  #cancelRatio = 0.5;
  #currentPx: number | null = null;
  #currentRatio = 0.5;

  constructor(paneA: Widget, paneB: Widget, opts: SplitViewOptions = {}) {
    super();
    this.paneA = paneA;
    this.paneB = paneB;
    this.#mode = opts.mode ?? "px";
    this.#axis = opts.axis ?? "x";
    this.#opts = opts;

    this.grow().minW(0).minH(0);
    if (this.#axis === "x") this.flexRow().items("stretch");
    else this.flexCol().items("stretch");

    this.#separator = createSplitDivider({
      axis: this.#axis,
      dividerPx: opts.dividerPx,
      color: opts.dividerColor ?? accentColor(0.3),
      hoverColor: opts.dividerHoverColor ?? accentColor(0.6),
      onDragStart: () => {
        this.#dragStartSize = this.#axisSize(this.#mode === "px" ? this.#fixedPane() : this.paneA);
        this.#cancelPx = this.#currentPx;
        this.#cancelRatio = this.#currentRatio;
      },
      onDragMove: (delta) => this.#onDividerDrag(delta),
      onDragCancel: () => {
        if (this.#mode === "px") this.#applyPx(this.#cancelPx ?? this.#dragStartSize);
        else this.#applyRatio(this.#cancelRatio);
      },
      onKey: (key, big) => this.#onDividerKey(key, big),
      onCommit: () => this.#persistCurrent(),
    });
    this.divider = this.#separator.handle;

    if (this.#mode === "ratio") {
      paneA.layout({ grow: 1, shrink: 1, basis: px(0) });
      this.#applyRatio(this.#storedRatio());
    } else {
      this.#applyPx(this.#storedPx());
    }
    this.children([paneA, this.divider, paneB]);
  }

  bindShowA(source: ReadSignal<boolean>): this;
  bindShowA(source: Signal<boolean>, persistence: SplitVisibilityPersistence): this;
  bindShowA(source: ReadSignal<boolean>, persistence?: SplitVisibilityPersistence): this {
    this.#showA = source;
    this.#restoreVisibility(source, persistence, "showA");
    return this.own(effect(() => this.#syncVisibility()));
  }

  bindShowB(source: ReadSignal<boolean>): this;
  bindShowB(source: Signal<boolean>, persistence: SplitVisibilityPersistence): this;
  bindShowB(source: ReadSignal<boolean>, persistence?: SplitVisibilityPersistence): this {
    this.#showB = source;
    this.#restoreVisibility(source, persistence, "showB");
    return this.own(
      effect(() => {
        this.#syncVisibility();
        if (this.#mode === "ratio") {
          if (source.get()) this.#applyRatio(this.#storedRatio());
          else this.#clearRatio();
        }
      }),
    );
  }

  /** Read the stored (or legacy) state back into the caller's signal, then
   *  keep writing it. Nothing stored anywhere leaves the app's own default
   *  alone, so adopting this never changes what a fresh profile sees. */
  #restoreVisibility(
    source: ReadSignal<boolean>,
    persistence: SplitVisibilityPersistence | undefined,
    slot: "showA" | "showB",
  ): void {
    const key = this.#opts.persistKey;
    if (!persistence || !key) return;
    const storeKey = `yore-splitter.${key}.${slot}`;
    const raw =
      readPersistentValue(storeKey) ??
      (persistence.legacyKey === undefined ? null : readPersistentValue(persistence.legacyKey));
    if (raw !== null) (source as Signal<boolean>).set(raw !== "0");
    this.own(effect(() => writePersistentValue(storeKey, source.get() ? "1" : "0")));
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

  #storedPx(): number | null {
    const raw = this.#opts.persistKey
      ? readPersistentValue(`yore-splitter.${this.#opts.persistKey}`)
      : null;
    const stored = raw === null ? Number.NaN : Number.parseFloat(raw);
    if (Number.isFinite(stored)) return this.#clampPx(stored);
    const fallback =
      this.#opts.defaultPx ??
      (this.#opts.slotPx === undefined ? undefined : this.#opts.slotPx - this.#dividerPx());
    return fallback === undefined ? null : this.#clampPx(fallback);
  }

  #dividerPx(): number {
    return Math.max(1, this.#opts.dividerPx ?? 1);
  }

  #storedRatio(): number {
    const raw = this.#opts.persistKey ? readPersistentValue(this.#opts.persistKey) : null;
    const stored = raw === null ? Number.NaN : Number.parseFloat(raw);
    return this.#clampRatio(Number.isFinite(stored) ? stored : (this.#opts.defaultRatio ?? 0.5));
  }

  #applyPx(value: number | null): void {
    if (value === null) return;
    const next = this.#clampPx(value);
    this.#currentPx = next;
    const pane = this.#fixedPane();
    pane.layout({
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
    this.paneA.layout({ grow: 0, shrink: 0, basis: percent(next * 100) });
    this.#separator.value(
      Math.round(next * 100),
      Math.round((this.#opts.min ?? 0) * 100),
      Math.round((this.#opts.max ?? 1) * 100),
    );
  }

  #clearRatio(): void {
    this.paneA.layout({ grow: 1, shrink: 1, basis: px(0) });
  }

  #axisSize(widget: Widget): number {
    const bounds = widget.measure();
    return this.#axis === "x" ? bounds.width : bounds.height;
  }

  #persistCurrent(): void {
    const key = this.#opts.persistKey;
    if (!key) return;
    if (this.#mode === "px") {
      if (this.#currentPx !== null)
        writePersistentValue(`yore-splitter.${key}`, String(this.#currentPx));
    } else {
      writePersistentValue(key, this.#currentRatio.toFixed(4));
    }
  }

  #syncVisibility(): void {
    const showA = this.#showA?.get() ?? true;
    const showB = this.#showB?.get() ?? true;
    this.paneA.hidden(!showA);
    this.paneB.hidden(!showB);
    this.divider.hidden(!(showA && showB));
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
