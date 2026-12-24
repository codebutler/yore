// Clients' pictures as the frames of worker canvases: the desktop shows a
// client's surface in a Canvas handed over as one an engine draws, and each
// frame of it is the client's own texture, with nothing copied. A surface
// with subsurfaces, or that shows a part of its buffer, is composed first.
import type { CanvasChange } from "../../../drawing/picture-change.ts";
import type { SkiaImage } from "../../../renderer/skia-api.ts";
import type { SkiaWorkerSurfaces } from "../../../renderer/skia-renderer.ts";
import type { createNativeSkiaFromBindings, NativeSkiaWindow } from "../../skia/objects.ts";
import type { WaylandLayer, WaylandServer, WaylandSize } from "./server.ts";

type NativeSkia = ReturnType<typeof createNativeSkiaFromBindings>;

/** Whether `layer` alone, its whole picture, is a surface of `size`. */
export function showsWhole(layer: WaylandLayer, size: WaylandSize): boolean {
  const { from, to } = layer;
  return (
    from.x === 0 &&
    from.y === 0 &&
    from.width === layer.size.width &&
    from.height === layer.size.height &&
    to.x === 0 &&
    to.y === 0 &&
    to.width === size.width &&
    to.height === size.height
  );
}

/** What `layer` changes on a canvas that shows `before`, both whole; null: all
 *  of it. */
export function layerChange(
  before: WaylandLayer | null,
  layer: WaylandLayer,
): CanvasChange | null {
  const { width, height } = layer.size;
  if (
    before?.size.width !== width ||
    before.size.height !== height ||
    before.opaque !== layer.opaque
  )
    return null;
  const { x, y, width: across, height: down } = layer.news;
  const boxes =
    across > 0 && down > 0 ? [{ left: x, top: y, right: x + across, bottom: y + down }] : [];
  return { width, height, boxes };
}

/** How many pixels a composed picture has to each logical one: the sharpest
 *  of its layers'. */
export function layersScale(layers: readonly WaylandLayer[]): number {
  let scale = 1;
  for (const { from, to } of layers)
    if (to.width > 0) scale = Math.max(scale, Math.min(4, from.width / to.width));
  return scale;
}

/** The longest side of a composed picture. A program names any size (a
 *  `wp_viewport`'s, or that of a surface far from its parent), and the GPU makes
 *  none larger than it can. */
const LONGEST_SIDE = 8192;

/** How many pixels a composed picture of `size` has to each logical one, at
 *  most `scale`: fewer where it would be larger than a picture can be. */
export function composedScale(size: WaylandSize, scale: number): number {
  return Math.min(scale, LONGEST_SIDE / Math.max(1, size.width, size.height));
}

export interface ClientSurfaces<Rest extends SkiaWorkerSurfaces = SkiaWorkerSurfaces> {
  /** The host's worker surfaces, with clients' beside them. */
  readonly surfaces: Rest;
  /** Runs `claim`, which takes the canvas of surface `id` from its widget
   *  (`transferCanvasToWorker`). */
  claim<T>(id: number, claim: () => T): T;
  /** The surface has a new picture, of logical size `size`. */
  drawn(id: number, size: WaylandSize): void;
}

export function createClientSurfaces<Rest extends SkiaWorkerSurfaces>(options: {
  readonly native: NativeSkia;
  readonly window: NativeSkiaWindow;
  readonly server: () => Pick<WaylandServer, "layers" | "image">;
  /** Every other canvas's. */
  readonly rest: Rest;
}): ClientSurfaces<Rest> {
  const { native, window } = options;
  const { kit } = native;
  let claimed: number | null = null;
  interface Lease {
    size: WaylandSize;
    fresh: boolean;
    /** The last picture could not be made, and that was told. */
    failed: boolean;
    /** The one picture the canvas shows, when it shows it whole. */
    shown: WaylandLayer | null;
    /** What the last picture taken changed; null: all of it. */
    change: CanvasChange | null;
    readonly onFrame: () => void;
  }
  const leases = new Map<number, Lease>();

  const imageOf = (layer: WaylandLayer): SkiaImage =>
    native.adoptImage(options.server().image(native.windowHandle(window), layer));

  function compose(layers: readonly WaylandLayer[], size: WaylandSize): SkiaImage {
    const scale = composedScale(size, layersScale(layers));
    const surface = native.makeGpuSurface(
      window,
      Math.max(1, Math.round(size.width * scale)),
      Math.max(1, Math.round(size.height * scale)),
    );
    try {
      const canvas = surface.getCanvas();
      canvas.clear(kit.TRANSPARENT);
      canvas.scale(scale, scale);
      const paint = new kit.Paint();
      try {
        for (const layer of layers) {
          const image = imageOf(layer);
          try {
            const { from, to } = layer;
            canvas.drawImageRectOptions(
              image,
              kit.XYWHRect(from.x, from.y, from.width, from.height),
              kit.XYWHRect(to.x, to.y, to.width, to.height),
              kit.FilterMode.Linear,
              kit.MipmapMode.None,
              paint,
            );
          } finally {
            image.delete();
          }
        }
      } finally {
        paint.delete();
      }
      return surface.makeImageSnapshot();
    } finally {
      surface.dispose();
    }
  }

  return {
    surfaces: {
      ...options.rest,
      open(width, height, context, onFrame) {
        const id = claimed;
        if (id === null) return options.rest.open(width, height, context, onFrame);
        const lease: Lease = {
          size: { width, height },
          fresh: true,
          failed: false,
          shown: null,
          change: null,
          onFrame,
        };
        leases.set(id, lease);
        return {
          transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
          take() {
            if (!lease.fresh || leases.get(id) !== lease) return null;
            const layers = options.server().layers(id, true);
            const [only] = layers;
            // Unmapped since: the last picture stays until the window goes.
            if (!only) return null;
            lease.fresh = false;
            const before = lease.shown;
            lease.shown = lease.change = null;
            try {
              const alone = layers.length === 1 && showsWhole(only, lease.size);
              const image = alone ? imageOf(only) : compose(layers, lease.size);
              lease.failed = false;
              if (alone) {
                lease.change = layerChange(before, only);
                lease.shown = only;
              }
              return image;
            } catch (error) {
              // One program's picture: the desktop is drawn without the news.
              if (!lease.failed)
                console.error(`[linux-desktop] surface ${String(id)} has no new picture:`, error);
              lease.failed = true;
              return null;
            }
          },
          changed: () => lease.change,
          close() {
            if (leases.get(id) === lease) leases.delete(id);
          },
        };
      },
    },
    claim(id, claim) {
      claimed = id;
      try {
        return claim();
      } finally {
        claimed = null;
      }
    },
    drawn(id, size) {
      const lease = leases.get(id);
      if (!lease) return;
      lease.size = size;
      lease.fresh = true;
      lease.onFrame();
    },
  };
}
