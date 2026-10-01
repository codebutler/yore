export interface DesktopMarqueeRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopMarqueeItem {
  readonly id: string;
  readonly bounds: DesktopMarqueeRect;
}

const CELL_PX = 10;

function snap(value: number): number {
  return Math.round(value / CELL_PX) * CELL_PX;
}

export function desktopMarqueeRect(
  start: { readonly x: number; readonly y: number },
  current: { readonly x: number; readonly y: number },
): DesktopMarqueeRect {
  const left = snap(Math.min(start.x, current.x));
  const top = snap(Math.min(start.y, current.y));
  const right = snap(Math.max(start.x, current.x));
  const bottom = snap(Math.max(start.y, current.y));
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function desktopMarqueeSelection(
  marquee: DesktopMarqueeRect,
  items: readonly DesktopMarqueeItem[],
): ReadonlySet<string> {
  const selected = new Set<string>();
  for (const item of items) {
    const bounds = item.bounds;
    if (
      bounds.left < marquee.right &&
      bounds.right > marquee.left &&
      bounds.top < marquee.bottom &&
      bounds.bottom > marquee.top
    ) {
      selected.add(item.id);
    }
  }
  return selected;
}
