// Browser realization of bare-desktop rubber-band selection. The desktop
// renderer owns the pointer stream and native overlay; callers exchange only
// stable item ids and selection values. Pointerdown is observed on document
// because html-canvas hosts punch through `yore-desktop`; the overlay still
// mounts on the desktop root so it stacks under windows.

import { isDesktopBackgroundTarget } from "../input.ts";

type Dispose = () => void;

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

interface DesktopMarqueeOptions {
  readonly root: HTMLElement;
  readonly items: () => readonly { readonly id: string; readonly element: HTMLElement }[];
  readonly select: (ids: ReadonlySet<string>) => void;
}

const DRAG_THRESHOLD_PX = 3;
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

export function wireDesktopMarquee(options: DesktopMarqueeOptions): Dispose {
  const { root } = options;
  let cancelGesture: Dispose | null = null;

  const onDown = (event: PointerEvent): void => {
    if (event.button !== 0 || !isDesktopBackgroundTarget(event.target)) return;
    cancelGesture?.();
    event.preventDefault();
    options.select(new Set());

    const start = { x: event.clientX, y: event.clientY };
    let dragging = false;
    let overlay: HTMLDivElement | null = null;

    const finish = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      overlay?.remove();
      overlay = null;
      document.body.classList.remove("yore-marquee-active");
      cancelGesture = null;
    };

    const onMove = (move: PointerEvent): void => {
      if (
        !dragging &&
        Math.hypot(move.clientX - start.x, move.clientY - start.y) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      if (!dragging) {
        dragging = true;
        overlay = document.createElement("div");
        overlay.dataset.yoreSystem = "selection-marquee";
        root.appendChild(overlay);
        document.body.classList.add("yore-marquee-active");
      }

      const frame = desktopMarqueeRect(start, { x: move.clientX, y: move.clientY });
      const rootBounds = root.getBoundingClientRect();
      overlay!.style.left = `${frame.left - rootBounds.left + root.scrollLeft}px`;
      overlay!.style.top = `${frame.top - rootBounds.top + root.scrollTop}px`;
      overlay!.style.width = `${frame.width}px`;
      overlay!.style.height = `${frame.height}px`;
      options.select(
        desktopMarqueeSelection(
          frame,
          options.items().map((item) => ({
            id: item.id,
            bounds: item.element.getBoundingClientRect(),
          })),
        ),
      );
      move.preventDefault();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    cancelGesture = finish;
  };

  document.addEventListener("pointerdown", onDown);
  return () => {
    document.removeEventListener("pointerdown", onDown);
    cancelGesture?.();
  };
}
