// Retained SplitView widget (#950).

import type {
  RetainedEvent,
  RetainedEventResponse,
  ThemeColor,
} from "../../platform/renderer/types.ts";
import { readLocalStorage, writeLocalStorage } from "../../platform/storage.ts";
import { effect, type ReadSignal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { type DragSample, RWidget, percent, px, rAccent } from "./widget.ts";

export interface RSplitViewOptions {
  readonly mode?: "px" | "ratio";
  readonly axis?: "x" | "y";
  readonly persistKey?: string;
  readonly min?: number;
  readonly max?: number;
  readonly defaultRatio?: number;
  readonly defaultPx?: number;
  readonly dividerPx?: number;
  readonly dividerColor?: ThemeColor;
  readonly dividerHoverColor?: ThemeColor;
  readonly fixedPane?: "a" | "b";
}

export type SplitViewOpts = RSplitViewOptions;

/** A renderer-neutral, keyboard-accessible two-pane split. The divider is
 * composed from ordinary retained boxes: a 1px rule inside a 9px hit target.
 * Pixel widths keep the legacy `yore-splitter.*` persistence namespace while
 * ratio splits keep their historical raw key. */
export class RSplitView extends RBox {
  readonly paneA: RWidget;
  readonly paneB: RWidget;
  readonly divider: RBox;

  readonly #mode: "px" | "ratio";
  readonly #axis: "x" | "y";
  readonly #opts: RSplitViewOptions;
  readonly #dividerLine: RBox;
  readonly #dividerColor: ThemeColor;
  readonly #dividerHoverColor: ThemeColor;
  #showA: ReadSignal<boolean> | null = null;
  #showB: ReadSignal<boolean> | null = null;
  #dragStartSize = 0;
  #currentPx: number | null = null;
  #currentRatio = 0.5;

  constructor(paneA: RWidget, paneB: RWidget, opts: RSplitViewOptions = {}) {
    super();
    this.paneA = paneA;
    this.paneB = paneB;
    this.#mode = opts.mode ?? "px";
    this.#axis = opts.axis ?? "x";
    this.#opts = opts;
    this.#dividerColor = opts.dividerColor ?? rAccent(0.3);
    this.#dividerHoverColor = opts.dividerHoverColor ?? rAccent(0.6);

    if (this.#axis === "x") this.flexRow().items("stretch");
    else this.flexCol().items("stretch");

    const dividerPx = Math.max(1, opts.dividerPx ?? 1);
    this.#dividerLine = new RBox()
      .absolute()
      .noPointer()
      .bg(this.#dividerColor)
      .parentHover((style) => style.bg(this.#dividerHoverColor));
    this.divider = new RBox()
      .flexNone()
      .relative()
      .z(1)
      .touchAction("none")
      .noSelect()
      .cursor(this.#axis === "x" ? "col-resize" : "row-resize")
      .semantics({
        role: "separator",
        label: "Resize panes",
        focusable: true,
        tabIndex: 0,
        orientation: this.#axis === "x" ? "vertical" : "horizontal",
      })
      .child(this.#dividerLine)
      .onDrag((event) => this.#onDividerDrag(event))
      .onKeyEvent((event) => this.#onDividerKey(event));
    if (this.#axis === "x") {
      this.divider.w(dividerPx + 8).marginX(-4);
      this.#dividerLine.top(0).bottom(0).left(4).w(dividerPx);
    } else {
      this.divider.h(dividerPx + 8).marginY(-4);
      this.#dividerLine.left(0).right(0).top(4).h(dividerPx);
    }

    if (this.#mode === "ratio") {
      paneA.layout({ grow: 1, shrink: 1, basis: px(0) });
      this.#applyRatio(this.#storedRatio());
    } else {
      this.#applyPx(this.#storedPx());
    }
    this.children([paneA, this.divider, paneB]);
  }

  bindShowA(source: ReadSignal<boolean>): this {
    this.#showA = source;
    return this.own(effect(() => this.#syncVisibility()));
  }

  bindShowB(source: ReadSignal<boolean>): this {
    this.#showB = source;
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

  #fixedPane(): RWidget {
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
      ? readLocalStorage(`yore-splitter.${this.#opts.persistKey}`)
      : null;
    const stored = raw === null ? Number.NaN : Number.parseFloat(raw);
    if (Number.isFinite(stored)) return this.#clampPx(stored);
    return this.#opts.defaultPx === undefined ? null : this.#clampPx(this.#opts.defaultPx);
  }

  #storedRatio(): number {
    const raw = this.#opts.persistKey ? readLocalStorage(this.#opts.persistKey) : null;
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
    this.divider.semantics({
      valueNow: Math.round(next),
      valueMin: this.#opts.min ?? 0,
      valueMax: Number.isFinite(this.#opts.max) ? this.#opts.max : undefined,
    });
  }

  #applyRatio(value: number): void {
    const next = this.#clampRatio(value);
    this.#currentRatio = next;
    this.paneA.layout({ grow: 0, shrink: 0, basis: percent(next * 100) });
    this.divider.semantics({
      valueNow: Math.round(next * 100),
      valueMin: Math.round((this.#opts.min ?? 0) * 100),
      valueMax: Math.round((this.#opts.max ?? 1) * 100),
    });
  }

  #clearRatio(): void {
    this.paneA.layout({ grow: 1, shrink: 1, basis: px(0) });
  }

  #axisSize(widget: RWidget): number {
    const bounds = widget.measure();
    return this.#axis === "x" ? bounds.width : bounds.height;
  }

  #persistCurrent(): void {
    const key = this.#opts.persistKey;
    if (!key) return;
    if (this.#mode === "px") {
      if (this.#currentPx !== null)
        writeLocalStorage(`yore-splitter.${key}`, String(this.#currentPx));
    } else {
      writeLocalStorage(key, this.#currentRatio.toFixed(4));
    }
  }

  #syncVisibility(): void {
    const showA = this.#showA?.get() ?? true;
    const showB = this.#showB?.get() ?? true;
    this.paneA.hidden(!showA);
    this.paneB.hidden(!showB);
    this.divider.hidden(!(showA && showB));
  }

  #onDividerDrag(event: DragSample): RetainedEventResponse {
    if (event.phase === "start") {
      this.#dragStartSize = this.#axisSize(this.#mode === "px" ? this.#fixedPane() : this.paneA);
      this.#dividerLine.bg(this.#dividerHoverColor);
      return { type: "prevent-default" };
    }
    if (event.phase === "cancel") {
      this.#dividerLine.bg(this.#dividerColor);
      return { type: "consume" };
    }
    const delta = this.#axis === "x" ? event.deltaX : event.deltaY;
    const sign = this.#mode === "px" && this.#opts.fixedPane === "b" ? -1 : 1;
    const nextPx = this.#dragStartSize + sign * delta;
    if (this.#mode === "px") this.#applyPx(nextPx);
    else {
      const total = this.#axisSize(this);
      if (total > 0) this.#applyRatio(nextPx / total);
    }
    if (event.phase === "move") return { type: "prevent-default" };
    this.#dividerLine.bg(this.#dividerColor);
    this.#persistCurrent();
    return { type: "consume" };
  }

  #onDividerKey(event: Extract<RetainedEvent, { type: "key" }>): RetainedEventResponse | void {
    if (event.kind !== "down" || event.composing) return;
    const lowerKey = this.#axis === "x" ? "ArrowLeft" : "ArrowUp";
    const upperKey = this.#axis === "x" ? "ArrowRight" : "ArrowDown";
    if (![lowerKey, upperKey, "Home", "End"].includes(event.key)) return;
    const direction = event.key === lowerKey ? -1 : event.key === upperKey ? 1 : 0;
    if (this.#mode === "px") {
      const measured = this.#axisSize(this.#fixedPane());
      const min = this.#opts.min ?? 0;
      const max = this.#opts.max ?? Math.max(measured, min);
      const sign = this.#opts.fixedPane === "b" ? -1 : 1;
      const step = event.modifiers.shift ? 80 : 8;
      const next =
        event.key === "Home" ? min : event.key === "End" ? max : measured + sign * direction * step;
      this.#applyPx(next);
    } else {
      const min = this.#opts.min ?? 0;
      const max = this.#opts.max ?? 1;
      const step = event.modifiers.shift ? 0.1 : 0.02;
      const next =
        event.key === "Home"
          ? min
          : event.key === "End"
            ? max
            : this.#currentRatio + direction * step;
      this.#applyRatio(next);
    }
    this.#persistCurrent();
    return { type: "prevent-default" };
  }
}
