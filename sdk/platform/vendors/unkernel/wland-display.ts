import { ROLE_SUBSURFACE, ROLE_POPUP } from "../../../../vendor/unkernel/wland/engine.mjs";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";
import {
  intersect,
  layerBox,
  orderedLayers,
  compose,
  damageBoxes,
  updatePixels,
  type Box,
  type GpuLayerSurface,
  type Layer,
} from "./wland-scene.ts";
import type { DamageRect, PageToWl } from "./wayland-protocol.ts";

interface View {
  box: Box;
  dirty: Box | null;
  ready: boolean;
  visible: boolean;
  target?: {
    canvas: OffscreenCanvas;
    context: OffscreenCanvasRenderingContext2D;
    publish: (() => void) | null;
    paced: boolean;
  };
}
export interface LayerCommit {
  conn: number;
  surface: number;
  root: number;
  parent: number;
  role: number;
  z: number;
  x: number;
  y: number;
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
}
export class WlandDisplay {
  readonly layers = new Map<number, Layer>();
  readonly views = new Map<number, View>();
  #seq = 0;
  #shmScratch: GpuLayerSurface | undefined;
  constructor(
    private drawn: (surface: number) => void,
    private createCanvas: (width: number, height: number) => OffscreenCanvas = (width, height) =>
      new OffscreenCanvas(width, height),
  ) {}
  #releaseGpu(gpu?: GpuLayerSurface) {
    if (!gpu) return;
    gpu.canvas.width = 0;
    gpu.canvas.height = 0;
  }
  #scratch(width: number, height: number): GpuLayerSurface | null {
    if (!this.#shmScratch) {
      const canvas = this.createCanvas(width, height);
      const context = canvas.getContext("2d");
      if (!context) return null;
      this.#shmScratch = { canvas, context };
    } else if (this.#shmScratch.canvas.width < width || this.#shmScratch.canvas.height < height) {
      this.#shmScratch.canvas.width = Math.max(this.#shmScratch.canvas.width, width);
      this.#shmScratch.canvas.height = Math.max(this.#shmScratch.canvas.height, height);
    }
    return this.#shmScratch;
  }
  #damageLayer(owner: number, l: Layer, full: boolean, boxes: readonly Box[]) {
    if (full) {
      this.damage(owner, layerBox(l));
      return;
    }
    for (const r of boxes) {
      const sx = l.logicalWidth / l.width,
        sy = l.logicalHeight / l.height,
        x = Math.floor(r.x * sx),
        y = Math.floor(r.y * sy);
      this.damage(owner, {
        x: l.x + x,
        y: l.y + y,
        width: Math.ceil((r.x + r.width) * sx) - x,
        height: Math.ceil((r.y + r.height) * sy) - y,
      });
    }
  }
  owner(surface: number) {
    let l = this.layers.get(surface);
    const seen = new Set<number>();
    while (l?.role === ROLE_SUBSURFACE && !seen.has(l.surface)) {
      seen.add(l.surface);
      l = this.layers.get(l.parent);
    }
    return l?.surface;
  }
  damage(surface: number, rect?: Box) {
    const view = this.views.get(surface);
    if (!view) return;
    const r = rect ? intersect(view.box, rect) : view.box;
    if (!r) return;
    const prev = view.dirty;
    if (!prev) {
      view.dirty = r;
      return;
    }
    const x = Math.min(prev.x, r.x),
      y = Math.min(prev.y, r.y);
    view.dirty = {
      x,
      y,
      width: Math.max(prev.x + prev.width, r.x + r.width) - x,
      height: Math.max(prev.y + prev.height, r.y + r.height) - y,
    };
  }
  commit(e: LayerCommit, rects: DamageRect[]) {
    let l = this.layers.get(e.surface);
    const oldOwner = this.owner(e.surface);
    const reset = !l || !!l.gpu || l.width !== e.width || l.height !== e.height;
    const moved =
      l &&
      (l.x !== e.x ||
        l.y !== e.y ||
        l.z !== e.z ||
        l.parent !== e.parent ||
        l.logicalWidth !== e.logicalWidth ||
        l.logicalHeight !== e.logicalHeight ||
        reset);
    if (moved && oldOwner !== undefined && l) this.damage(oldOwner, layerBox(l));
    if (!l || reset) {
      this.#releaseGpu(l?.gpu);
      l = {
        // Retain owned pixels only. Decoder event objects can point into Wasm memory.
        surface: e.surface,
        parent: e.parent,
        root: e.root,
        role: e.role,
        z: e.z,
        x: e.x,
        y: e.y,
        width: e.width,
        height: e.height,
        logicalWidth: e.logicalWidth,
        logicalHeight: e.logicalHeight,
        seq: l?.seq ?? ++this.#seq,
        pixels: new Uint8ClampedArray(e.width * e.height * 4),
      };
      this.layers.set(e.surface, l);
    }
    Object.assign(l, {
      parent: e.parent,
      root: e.root,
      x: e.x,
      y: e.y,
      z: e.z,
      logicalWidth: e.logicalWidth,
      logicalHeight: e.logicalHeight,
    });
    updatePixels(l, rects);
    const owner = this.owner(e.surface);
    if (owner === undefined) return;
    this.#damageLayer(
      owner,
      l,
      Boolean(reset || moved),
      rects.map((r) => ({ x: r.x, y: r.y, width: r.w, height: r.h })),
    );
  }
  /**
   * Commits a GPU-rendered surface directly onto a GPU-resident OffscreenCanvas
   * via `drawImage`, avoiding synchronous `getImageData` readbacks on the worker thread.
   */
  commitGpu(e: LayerCommit, image: CanvasImageSource, damage: Int32Array): boolean {
    let l = this.layers.get(e.surface);
    const oldOwner = this.owner(e.surface);
    const reset = !l || !l.gpu || l.width !== e.width || l.height !== e.height;
    const moved =
      l &&
      (l.x !== e.x ||
        l.y !== e.y ||
        l.z !== e.z ||
        l.parent !== e.parent ||
        l.logicalWidth !== e.logicalWidth ||
        l.logicalHeight !== e.logicalHeight ||
        reset);
    let gpu = l?.gpu;
    if (!gpu) {
      const canvas = this.createCanvas(e.width, e.height);
      const context = canvas.getContext("2d");
      if (!context) return false;
      gpu = { canvas, context };
    } else if (gpu.canvas.width !== e.width || gpu.canvas.height !== e.height) {
      gpu.canvas.width = e.width;
      gpu.canvas.height = e.height;
    }
    if (moved && oldOwner !== undefined && l) this.damage(oldOwner, layerBox(l));
    if (!l || reset) {
      l = {
        surface: e.surface,
        parent: e.parent,
        root: e.root,
        role: e.role,
        z: e.z,
        x: e.x,
        y: e.y,
        width: e.width,
        height: e.height,
        logicalWidth: e.logicalWidth,
        logicalHeight: e.logicalHeight,
        seq: l?.seq ?? ++this.#seq,
        pixels: new Uint8ClampedArray(0),
        gpu,
      };
      this.layers.set(e.surface, l);
    } else {
      Object.assign(l, {
        parent: e.parent,
        root: e.root,
        x: e.x,
        y: e.y,
        z: e.z,
        logicalWidth: e.logicalWidth,
        logicalHeight: e.logicalHeight,
      });
    }
    const boxes = damageBoxes(e.width, e.height, damage);
    const ctx = gpu.context;
    if (reset && boxes.length > 0) {
      ctx.clearRect(0, 0, e.width, e.height);
      ctx.drawImage(image, 0, 0, e.width, e.height);
    } else {
      for (const r of boxes) {
        ctx.clearRect(r.x, r.y, r.width, r.height);
        ctx.drawImage(image, r.x, r.y, r.width, r.height, r.x, r.y, r.width, r.height);
      }
    }
    const owner = this.owner(e.surface);
    if (owner !== undefined) this.#damageLayer(owner, l, Boolean(reset || moved), boxes);
    return true;
  }
  viewport(surface: number, box: Box) {
    const v = this.views.get(surface);
    if (!v) {
      this.views.set(surface, { box, dirty: box, ready: true, visible: true });
      return true;
    }
    if (
      v.box.x === box.x &&
      v.box.y === box.y &&
      v.box.width === box.width &&
      v.box.height === box.height
    )
      return false;
    v.box = box;
    v.dirty = box;
    return true;
  }
  position(surface: number, x: number, y: number, z: number) {
    const l = this.layers.get(surface),
      owner = this.owner(surface);
    if (!l || owner === undefined) return;
    this.damage(owner, layerBox(l));
    Object.assign(l, { x, y, z });
    this.damage(owner, layerBox(l));
    if (l.role === ROLE_POPUP) this.viewport(surface, layerBox(l));
    this.paint(owner);
  }
  remove(surface: number) {
    const owner = this.owner(surface),
      l = this.layers.get(surface);
    if (l && owner !== undefined) this.damage(owner, layerBox(l));
    this.#releaseGpu(l?.gpu);
    this.views.delete(surface);
    this.layers.delete(surface);
    if (owner !== undefined && owner !== surface) this.paint(owner);
  }
  clear() {
    for (const l of this.layers.values()) this.#releaseGpu(l.gpu);
    this.layers.clear();
    this.views.clear();
    this.#releaseGpu(this.#shmScratch);
    this.#shmScratch = undefined;
  }
  bind(m: Extract<PageToWl, { w: "bind" }>, surface: number) {
    const v = this.views.get(surface);
    if (!v) return;
    const context = m.canvas.getContext("2d");
    if (!context) throw Error("Wayland canvas needs 2D context");
    v.target = {
      canvas: m.canvas,
      context,
      publish: workerFramePublisher(m, "canvas", m.canvas),
      paced: m.displayPaced,
    };
    this.paint(surface);
  }
  paint(surface: number) {
    const v = this.views.get(surface);
    if (!v?.target || !v.dirty || !v.ready || !v.visible) return;
    const { canvas, context, publish, paced } = v.target,
      box = v.box;
    if (canvas.width !== box.width || canvas.height !== box.height) {
      canvas.width = box.width;
      canvas.height = box.height;
      v.dirty = box;
    }
    const clip = intersect(v.dirty, box);
    v.dirty = null;
    if (!clip) return;
    const layers = orderedLayers(this.layers, surface);
    if (layers.some((l) => l.gpu)) {
      const dx0 = clip.x - box.x,
        dy0 = clip.y - box.y;
      context.save();
      context.beginPath();
      context.rect(dx0, dy0, clip.width, clip.height);
      context.clip();
      context.clearRect(dx0, dy0, clip.width, clip.height);
      for (const l of layers) {
        const hit = intersect(clip, layerBox(l));
        if (!hit) continue;
        const dx = hit.x - box.x,
          dy = hit.y - box.y;
        if (l.gpu) {
          const sx = ((hit.x - l.x) * l.width) / l.logicalWidth,
            sy = ((hit.y - l.y) * l.height) / l.logicalHeight,
            sw = (hit.width * l.width) / l.logicalWidth,
            sh = (hit.height * l.height) / l.logicalHeight;
          context.drawImage(l.gpu.canvas, sx, sy, sw, sh, dx, dy, hit.width, hit.height);
        } else {
          const patch = compose([l], hit);
          const scratch = this.#scratch(patch.w, patch.h);
          if (scratch) {
            scratch.context.putImageData(new ImageData(patch.data, patch.w, patch.h), 0, 0);
            context.drawImage(scratch.canvas, 0, 0, patch.w, patch.h, dx, dy, patch.w, patch.h);
          }
        }
      }
      context.restore();
    } else {
      const patch = compose(layers, clip);
      context.putImageData(
        new ImageData(patch.data, patch.w, patch.h),
        clip.x - box.x,
        clip.y - box.y,
      );
    }
    publish?.();
    if (paced) {
      v.ready = false;
      this.drawn(surface);
    }
  }
  /**
   * A guest commit that drew nothing on a visible display-paced view (a
   * frame request with no damage, a bufferless commit) still gets one page
   * commit, so a frame callback comes due and the guest's frame callback
   * runs. A commit that drew already did this; one waiting for its due
   * gets that due.
   */
  frameRequested(surface: number) {
    const owner = this.owner(surface) ?? surface;
    const v = this.views.get(owner);
    if (!v?.target?.paced || !v.visible || !v.ready) return;
    v.ready = false;
    this.drawn(owner);
  }
  /** The bound views the browser presents itself, which the worker paces. */
  *unpaced() {
    for (const [surface, v] of this.views)
      if (v.target && !v.target.paced && v.visible) yield surface;
  }
  hit(surface: number, x: number, y: number) {
    const v = this.views.get(surface);
    x += v?.box.x ?? 0;
    y += v?.box.y ?? 0;
    const layer = orderedLayers(this.layers, surface)
      .reverse()
      .find((l) => x >= l.x && y >= l.y && x < l.x + l.logicalWidth && y < l.y + l.logicalHeight);
    return { surface: layer?.surface ?? surface, x: x - (layer?.x ?? 0), y: y - (layer?.y ?? 0) };
  }
}
