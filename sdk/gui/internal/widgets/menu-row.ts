import { Box } from "./box.ts";
import type { MenuIndicator } from "./menu-indicator.ts";
import { accentColor, transparentColor } from "./widget.ts";

export class MenuRow extends Box {
  private highlighted = false;
  private open = false;
  private hovered = false;
  private hoverSuppressed = false;
  private indicator: MenuIndicator | null = null;

  constructor(
    private current: boolean,
    private readonly indicatorKind: "radio" | "check" | undefined,
  ) {
    super();
    this.renderState();
  }

  setIndicator(indicator: MenuIndicator): this {
    this.indicator = indicator;
    return this;
  }

  setCurrent(current: boolean): void {
    this.current = current;
    this.indicator?.setCurrent(current);
    this.renderState();
  }

  setHighlighted(highlighted: boolean): void {
    this.highlighted = highlighted;
    this.renderState();
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.renderState();
  }

  setHovered(hovered: boolean): void {
    this.hovered = hovered;
    this.renderState();
  }

  setHoverSuppressed(suppressed: boolean): void {
    this.hoverSuppressed = suppressed;
    this.renderState();
  }

  private renderState(): void {
    const background = this.open
      ? accentColor(0.18)
      : this.highlighted
        ? accentColor(0.32)
        : this.current && !this.indicatorKind
          ? accentColor(0.18)
          : this.hovered && !this.hoverSuppressed && !this.indicatorKind
            ? accentColor(0.1)
            : transparentColor();
    this.paintBackground(background);
    if (this.highlighted) this.outline(accentColor(0.7), 1, -1);
    else this.noOutline();
  }
}
