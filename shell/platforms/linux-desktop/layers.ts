// Where the surfaces other programs put outside any window go: a panel along
// an edge, a launcher in the middle, a wallpaper over all of it. They share a
// screen with Yore's taskbar, which has its room first.
import type {
  LayerRequest,
  WaylandSize,
} from "../../../sdk/platform/native/linux/wayland/server.ts";
import type { WaylandRect } from "../../../sdk/platform/vendors/wayland/contract.ts";
import { Z_LAYERS } from "../../../sdk/platform/z-bands.ts";

/** How high each level is: a panel over the windows and under the taskbar, an
 *  overlay over that, and nothing over Yore's own dialogs and menus. */
export const LAYER_Z: Readonly<Record<LayerRequest["level"], number>> = {
  background: Z_LAYERS.background,
  bottom: Z_LAYERS.desktop - 1,
  top: Z_LAYERS.taskbar - 1,
  overlay: Z_LAYERS.presentation - 1,
};

/** What two rectangles have in common. */
export function commonOf(a: WaylandRect, b: WaylandRect): WaylandRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.left + a.width, b.left + b.width) - left;
  const height = Math.min(a.top + a.height, b.top + b.height) - top;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

/** Whether all of `inner` lies in `outer`. */
export function holds(outer: WaylandRect, inner: WaylandRect): boolean {
  return (
    outer.left <= inner.left &&
    outer.top <= inner.top &&
    outer.left + outer.width >= inner.left + inner.width &&
    outer.top + outer.height >= inner.top + inner.height
  );
}

export type Edge = "top" | "bottom" | "left" | "right";

export interface PlacedLayer {
  readonly rect: WaylandRect;
  /** The edge it keeps room at, and how much. */
  readonly strut: { readonly edge: Edge; readonly size: number } | null;
}

/** The one edge a surface that keeps room is along: the edge it holds on to
 *  alone, or with both its neighbours. */
function edgeOf({ edges, zone }: Pick<LayerRequest, "edges" | "zone">): Edge | null {
  if (zone <= 0) return null;
  const { top, bottom, left, right } = edges;
  if (top !== bottom && left === right) return top ? "top" : "bottom";
  if (left !== right && top === bottom) return left ? "left" : "right";
  return null;
}

function place(asked: LayerRequest, area: WaylandRect): WaylandRect {
  const { edges, margin, size } = asked;
  const along = (
    start: number,
    room: number,
    length: number,
    before: boolean,
    after: boolean,
    [first, last]: readonly [number, number],
  ): readonly [number, number] => {
    const given = length || Math.max(1, room - first - last);
    if (before && !after) return [start + first, given];
    if (after && !before) return [start + room - last - given, given];
    return [start + Math.round((room - given) / 2 + (first - last) / 2), given];
  };
  const [left, width] = along(area.left, area.width, size.width, edges.left, edges.right, [
    margin.left,
    margin.right,
  ]);
  const [top, height] = along(area.top, area.height, size.height, edges.top, edges.bottom, [
    margin.top,
    margin.bottom,
  ]);
  return { left, top, width, height };
}

const LEVELS = ["overlay", "top", "bottom", "background"] as const;

/** Places every surface on `screen`, `free` being what the taskbar leaves of
 *  it: those that keep room first, from the highest, then the rest in what
 *  those left. */
export function arrangeLayers<K>(
  asked: ReadonlyMap<K, LayerRequest>,
  screen: WaylandRect,
  free: WaylandRect,
): Map<K, PlacedLayer> {
  const placed = new Map<K, PlacedLayer>();
  let { left, top, width, height } = free;
  const each = (keepsRoom: boolean, run: (key: K, request: LayerRequest) => void) => {
    for (const level of LEVELS)
      for (const [key, request] of asked)
        if (request.level === level && (edgeOf(request) !== null) === keepsRoom) run(key, request);
  };
  each(true, (key, request) => {
    const edge = edgeOf(request);
    if (!edge) return;
    const rect = place(request, { left, top, width, height });
    const size = request.zone + request.margin[edge];
    placed.set(key, { rect, strut: { edge, size } });
    if (edge === "top" || edge === "bottom") height = Math.max(0, height - size);
    else width = Math.max(0, width - size);
    if (edge === "top") top += size;
    if (edge === "left") left += size;
  });
  each(false, (key, request) => {
    const area = request.zone < 0 ? screen : { left, top, width, height };
    placed.set(key, { rect: place(request, area), strut: null });
  });
  return placed;
}

export const sizeOf = ({ width, height }: WaylandRect): WaylandSize => ({ width, height });
