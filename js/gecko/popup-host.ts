// js/gecko/popup-host.ts — host nsMenuPopupFrame pixels in Yore Surfaces.
//
// Gecko still paints `<select>` / autocomplete; we only supply the OS window
// (sdk/gui Surface at z-band menu). Surfaces never take keyboard focus.
//
// The popup host itself is retained: native popup canvases, input listeners,
// and document mounting stay behind the renderer/platform boundary.

import { RWidget as Widget, RCanvas as Canvas } from "../../sdk/gui/toolkit.ts";
import { onGlobalPointerStream } from "../../sdk/platform/dom.ts";
import { mountRetainedToDocumentBody } from "../../sdk/platform/retained-portal.ts";
import { pushHandler } from "../keyboard.ts";
import { dbg, type GeckoPopup } from "./chrome.ts";

export interface PopupHostEngine {
  sendMouse?(opts: {
    evType: number;
    x: number;
    y: number;
    button?: number;
    buttons?: number;
    modifiers?: number;
    clickCount?: number;
  }): Promise<unknown>;
  sendWheel?(opts: {
    x: number;
    y: number;
    deltaX: number;
    deltaY: number;
    modifiers?: number;
  }): Promise<unknown>;
  rollup?(): Promise<unknown>;
}

interface LivePopup {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  surface: GeckoPopupSurface;
  canvas: Canvas;
}

class GeckoPopupSurface extends Widget {
  #disposeMount: (() => void) | null = null;

  constructor() {
    super("popover");
    this.fixed().z(110000);
  }

  mountPopup(): this {
    this.#disposeMount = mountRetainedToDocumentBody(this);
    return this;
  }

  override dispose(): void {
    const disposeMount = this.#disposeMount;
    this.#disposeMount = null;
    super.dispose();
    disposeMount?.();
  }

  dismiss(rollup: () => void): this {
    let offOutside: (() => void) | null = null;
    const timer = setTimeout(() => {
      offOutside = onGlobalPointerStream({
        phase: "capture",
        onDown: (event) => {
          const bounds = this.measure();
          if (
            event.clientX < bounds.left ||
            event.clientX >= bounds.right ||
            event.clientY < bounds.top ||
            event.clientY >= bounds.bottom
          ) {
            rollup();
          }
        },
      });
    }, 0);
    const unregister = pushHandler("gecko-popup", (event) => {
      if (event.key !== "Escape") return false;
      rollup();
      return true;
    });
    return this.own(() => {
      clearTimeout(timer);
      offOutside?.();
      unregister();
    });
  }
}

function mods(e: { alt: boolean; ctrl: boolean; shift: boolean; meta: boolean }): number {
  return (e.alt ? 0x1 : 0) | (e.ctrl ? 0x2 : 0) | (e.shift ? 0x4 : 0) | (e.meta ? 0x8 : 0);
}

function blitBgra(canvas: Canvas, w: number, h: number, pixels: Uint8Array): void {
  canvas.setBacking(Math.max(1, w), Math.max(1, h));
  const ctx = canvas.ctx();
  const img = ctx.createImageData(w, h);
  const dst = new Uint32Array(img.data.buffer);
  const n = Math.min(dst.length, pixels.byteLength >>> 2);
  const src = new Uint32Array(pixels.buffer, pixels.byteOffset, n);
  for (let i = 0; i < n; i++) {
    const p = src[i]!;
    dst[i] = ((p >>> 16) & 0xff) | (p & 0x0000ff00) | ((p & 0xff) << 16) | (p & 0xff000000);
  }
  ctx.putImageData(img, 0, 0);
}

export function createPopupHost(opts: {
  canvas: HTMLCanvasElement;
  engine: () => PopupHostEngine | null;
  engineSize: () => { w: number; h: number };
}): { sync: (popups: GeckoPopup[]) => void; destroy: () => void } {
  const live = new Map<number, LivePopup>();
  let lastOrigin = { left: 0, top: 0 };
  let rollingUp = false;

  const rollup = (): void => {
    if (rollingUp) return;
    rollingUp = true;
    destroyAll();
    // engine()/rollup are both optional (no engine, or a disc that hasn't
    // implemented rollup yet) — Promise.resolve(undefined) still gives us a
    // real promise to .finally() on, so the latch always clears.
    void Promise.resolve(opts.engine()?.rollup?.()).finally(() => {
      rollingUp = false;
    });
  };

  function destroyAll(): void {
    for (const p of live.values()) p.surface.dispose();
    live.clear();
  }

  function canvasOrigin(): { left: number; top: number; width: number; height: number } {
    return opts.canvas.getBoundingClientRect();
  }

  function place(surface: GeckoPopupSurface, x: number, y: number, w: number, h: number): void {
    const r = canvasOrigin();
    const sz = opts.engineSize();
    const sx = r.width / Math.max(1, sz.w);
    const sy = r.height / Math.max(1, sz.h);
    surface
      .left(r.left + x * sx)
      .top(r.top + y * sy)
      .w(w * sx)
      .h(h * sy);
  }

  function bindInput(p: LivePopup): void {
    const toEngine = (clientX: number, clientY: number) => {
      const r = p.canvas.measure();
      const lx = r.width > 0 ? ((clientX - r.left) / r.width) * p.w : 0;
      const ly = r.height > 0 ? ((clientY - r.top) / r.height) * p.h : 0;
      return { x: p.x + lx, y: p.y + ly };
    };
    const eng = () => opts.engine();
    p.canvas.onPointer((event) => {
      if (event.phase !== "down" && event.phase !== "up" && event.phase !== "move") return;
      if (event.phase === "down") opts.canvas.focus();
      const pt = toEngine(event.clientX, event.clientY);
      void eng()?.sendMouse?.({
        evType: event.phase === "down" ? 1 : event.phase === "up" ? 2 : 0,
        x: pt.x,
        y: pt.y,
        button: event.button,
        buttons: event.buttons,
        clickCount: event.detail ?? 1,
        modifiers: mods(event.modifiers),
      });
      if (event.phase === "down" || event.phase === "up") return { type: "prevent-default" };
    });
    p.canvas.onWheel((event) => {
      const pt = toEngine(event.clientX, event.clientY);
      void eng()?.sendWheel?.({
        x: pt.x,
        y: pt.y,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        modifiers: mods(event.modifiers),
      });
      return { type: "prevent-default" };
    });
    p.canvas.onRightClick(() => ({ type: "prevent-default" }));
  }

  function createOne(pop: GeckoPopup): LivePopup {
    const surface = new GeckoPopupSurface().p(0).m(0).clip().lineHeight(0).pointerEvents("auto");
    const canvas = new Canvas().tabIndex(-1).display("block").wFull().hFull().noOutline();
    surface.child(canvas);
    surface.mountPopup().dismiss(rollup);
    const livePop: LivePopup = {
      id: pop.id,
      x: pop.x,
      y: pop.y,
      w: pop.w,
      h: pop.h,
      surface,
      canvas,
    };
    bindInput(livePop);
    place(surface, pop.x, pop.y, pop.w, pop.h);
    blitBgra(canvas, pop.w, pop.h, pop.pixels);
    dbg("popup create", pop.id, pop.w, pop.h, pop.x, pop.y);
    return livePop;
  }

  function sync(popups: GeckoPopup[]): void {
    const origin = canvasOrigin();
    if (live.size && (origin.left !== lastOrigin.left || origin.top !== lastOrigin.top)) {
      dbg("popup rollup: canvas moved");
      rollup();
      lastOrigin = { left: origin.left, top: origin.top };
      return;
    }
    lastOrigin = { left: origin.left, top: origin.top };

    const seen = new Set<number>();
    for (const pop of popups) {
      seen.add(pop.id);
      let cur = live.get(pop.id);
      if (cur && (cur.w !== pop.w || cur.h !== pop.h)) {
        cur.surface.dispose();
        live.delete(pop.id);
        cur = undefined;
      }
      if (!cur) {
        cur = createOne(pop);
        live.set(pop.id, cur);
      } else {
        cur.x = pop.x;
        cur.y = pop.y;
        place(cur.surface, pop.x, pop.y, pop.w, pop.h);
        blitBgra(cur.canvas, pop.w, pop.h, pop.pixels);
      }
    }
    for (const [id, cur] of live) {
      if (!seen.has(id)) {
        dbg("popup destroy", id);
        cur.surface.dispose();
        live.delete(id);
      }
    }
  }

  return { sync, destroy: destroyAll };
}
