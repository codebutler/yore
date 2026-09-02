import { effect, type ReadSignal } from "../../reactive.ts";
import { accent } from "./style.ts";
import { Box } from "./box.ts";
import { SplitDivider } from "./split-divider.ts";
import { Widget } from "./widget.ts";

/**
 * Legacy two-pane split with a draggable hairline divider. Supports fixed-pixel
 * and ratio sizing, both axes, persisted sizing, and independently hidden panes.
 */
export interface SplitViewOpts {
  mode?: "px" | "ratio";
  axis?: "x" | "y";
  persistKey?: string;
  min?: number;
  max?: number;
  defaultRatio?: number;
  defaultPx?: number;
  dividerPx?: number;
  dividerColor?: string;
  dividerHoverColor?: string;
  fixedPane?: "a" | "b";
}

export class SplitView extends Box {
  private readonly paneA: Widget;
  private readonly paneB: Widget;
  private readonly divider: SplitDivider;
  private readonly mode: "px" | "ratio";
  private readonly axis: "x" | "y";
  private readonly sizeOpts: SplitViewOpts;

  constructor(a: Widget, b: Widget, opts: SplitViewOpts = {}) {
    super();
    this.paneA = a;
    this.paneB = b;
    this.mode = opts.mode ?? "px";
    this.axis = opts.axis ?? "x";
    this.sizeOpts = opts;
    if (this.axis === "x") this.flexRow().items("stretch");
    else this.flexCol().items("stretch");
    const divColor = opts.dividerColor ?? accent(0.3);
    const divHover = opts.dividerHoverColor ?? accent(0.6);
    const divPx = opts.dividerPx ?? 1;
    const line = (color: string) =>
      this.axis === "x"
        ? `linear-gradient(to right, transparent 0 4px, ${color} 4px ${4 + divPx}px, transparent ${4 + divPx}px)`
        : `linear-gradient(to bottom, transparent 0 4px, ${color} 4px ${4 + divPx}px, transparent ${4 + divPx}px)`;
    this.divider = new SplitDivider()
      .flexNone()
      .relative()
      .z(1)
      .bg(line(divColor))
      .hover((d) => d.bg(line(divHover)))
      .active((d) => d.bg(line(divHover)));
    if (this.axis === "x")
      this.divider
        .w(divPx + 8)
        .mL(-4)
        .mR(-4)
        .cursor("col-resize");
    else
      this.divider
        .h(divPx + 8)
        .mY(-4)
        .cursor("row-resize");
    if (this.mode === "ratio") {
      a.flex("1 1 0");
      this.applyRatio(this.storedRatio());
    } else this.applyPx(this.storedPx());
    this.child(a).child(this.divider).child(b);
    this.wireDrag();
  }

  private storedPx(): number | null {
    const { persistKey, min, max, defaultPx } = this.sizeOpts;
    const clamp = (px: number) => Math.min(max ?? Infinity, Math.max(min ?? 0, px));
    if (persistKey) {
      try {
        const raw = localStorage.getItem("yore-splitter." + persistKey);
        const px = raw != null ? parseFloat(raw) : NaN;
        if (Number.isFinite(px)) return clamp(px);
      } catch {
        /* fall through to defaultPx */
      }
    }
    return defaultPx != null ? clamp(defaultPx) : null;
  }
  storedRatio(): number {
    const { persistKey, defaultRatio } = this.sizeOpts;
    try {
      const raw = persistKey ? localStorage.getItem(persistKey) : null;
      const r = raw != null ? parseFloat(raw) : NaN;
      return Number.isFinite(r) ? this.clampRatio(r) : (defaultRatio ?? 0.5);
    } catch {
      return defaultRatio ?? 0.5;
    }
  }
  private clampRatio(r: number): number {
    const { min, max } = this.sizeOpts;
    return Math.min(max ?? 1, Math.max(min ?? 0, r));
  }
  private fixedPane(): Widget {
    return this.sizeOpts.fixedPane === "b" ? this.paneB : this.paneA;
  }
  private applyPx(px: number | null): void {
    if (px == null) return;
    const pane = this.fixedPane();
    pane.flex(`0 0 ${px}px`);
    if (this.axis === "x") pane.w(px);
    else pane.h(px);
  }
  applyRatio(r: number): void {
    this.paneA.flex(`0 0 ${(this.clampRatio(r) * 100).toFixed(2)}%`);
  }
  clearRatio(): void {
    this.paneA.unset("flex");
  }
  bindShowA(src: ReadSignal<boolean>): this {
    this.paneA.bindVisible(src);
    this.divider.bindVisible(src);
    return this;
  }
  bindShowB(src: ReadSignal<boolean>): this {
    this.paneB.bindVisible(src);
    this.divider.bindVisible(src);
    if (this.mode === "ratio")
      this.disposers.push(
        effect(() => (src.get() ? this.applyRatio(this.storedRatio()) : this.clearRatio())),
      );
    return this;
  }
  private paneASize(): number {
    const r = this.paneA.rect();
    return this.axis === "x" ? r.width : r.height;
  }
  private fixedPaneSize(): number {
    const r = this.fixedPane().rect();
    return this.axis === "x" ? r.width : r.height;
  }
  private ownSize(): number {
    const r = this.rect();
    return this.axis === "x" ? r.width : r.height;
  }
  private persist(): void {
    const { persistKey } = this.sizeOpts;
    if (!persistKey) return;
    try {
      if (this.mode === "px")
        localStorage.setItem("yore-splitter." + persistKey, String(this.fixedPaneSize()));
      else localStorage.setItem(persistKey, this.currentRatio().toFixed(4));
    } catch {
      /* preference just won't persist */
    }
  }
  private currentRatio(): number {
    const total = this.ownSize();
    if (total <= 0) return this.storedRatio();
    return this.clampRatio(this.paneASize() / total);
  }
  private wireDrag(): void {
    const sign = this.sizeOpts.fixedPane === "b" ? -1 : 1;
    let startSize = 0;
    this.divider.draggable({
      axis: this.axis,
      onStart: () => {
        startSize = this.mode === "px" ? this.fixedPaneSize() : this.paneASize();
        this.divider.dragging(true);
      },
      onMove: (info) => {
        const delta = this.axis === "x" ? info.dx : info.dy;
        const px = startSize + sign * delta;
        if (this.mode === "px") {
          const { min, max } = this.sizeOpts;
          this.applyPx(Math.min(max ?? Infinity, Math.max(min ?? 0, px)));
        } else {
          const total = this.ownSize();
          if (total > 0) this.applyRatio(px / total);
        }
      },
      onEnd: () => {
        this.divider.dragging(false);
        this.persist();
      },
    });
  }
}
