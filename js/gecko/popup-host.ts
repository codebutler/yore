// js/gecko/popup-host.ts — host nsMenuPopupFrame pixels in Yore Surfaces.
//
// Gecko still paints `<select>` / autocomplete; we only supply the OS window
// (sdk/gui Surface at z-band menu). Surfaces never take keyboard focus.
//
// DOM module — not imported by bun tests.

import { Widget } from "../../sdk/gui/toolkit.ts";
import { NativeCanvas as Canvas } from "../../sdk/platform/native-canvas-widget.ts";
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
  constructor() {
    super("yore-surface");
    this.fixed().z(110000);
  }

  mount(): this {
    document.body.appendChild(this.node);
    return this;
  }

  dismiss(rollup: () => void): this {
    const onOutside = (event: PointerEvent) => {
      if (!event.composedPath().includes(this.node)) rollup();
    };
    const timer = setTimeout(() => document.addEventListener("pointerdown", onOutside, true), 0);
    const unregister = pushHandler("gecko-popup", (event) => {
      if (event.key !== "Escape") return false;
      rollup();
      return true;
    });
    return this.own(() => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onOutside, true);
      unregister();
    });
  }
}

function mods(e: MouseEvent | WheelEvent): number {
  return (
    (e.altKey ? 0x1 : 0) | (e.ctrlKey ? 0x2 : 0) | (e.shiftKey ? 0x4 : 0) | (e.metaKey ? 0x8 : 0)
  );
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
    const cv = p.canvas.__deprecated_el;
    cv.tabIndex = -1;
    const toEngine = (e: MouseEvent | WheelEvent) => {
      const r = cv.getBoundingClientRect();
      const lx = r.width > 0 ? ((e.clientX - r.left) / r.width) * p.w : 0;
      const ly = r.height > 0 ? ((e.clientY - r.top) / r.height) * p.h : 0;
      return { x: p.x + lx, y: p.y + ly };
    };
    const eng = () => opts.engine();
    cv.addEventListener("mousedown", (e) => {
      e.preventDefault();
      opts.canvas.focus();
      const pt = toEngine(e);
      void eng()?.sendMouse?.({
        evType: 1,
        x: pt.x,
        y: pt.y,
        button: e.button,
        buttons: e.buttons,
        clickCount: e.detail,
        modifiers: mods(e),
      });
    });
    cv.addEventListener("mouseup", (e) => {
      e.preventDefault();
      const pt = toEngine(e);
      void eng()?.sendMouse?.({
        evType: 2,
        x: pt.x,
        y: pt.y,
        button: e.button,
        buttons: e.buttons,
        clickCount: e.detail,
        modifiers: mods(e),
      });
    });
    cv.addEventListener("mousemove", (e) => {
      const pt = toEngine(e);
      void eng()?.sendMouse?.({
        evType: 0,
        x: pt.x,
        y: pt.y,
        buttons: e.buttons,
        modifiers: mods(e),
      });
    });
    cv.addEventListener("wheel", (e) => {
      e.preventDefault();
      const pt = toEngine(e);
      void eng()?.sendWheel?.({
        x: pt.x,
        y: pt.y,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        modifiers: mods(e),
      });
    });
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  function createOne(pop: GeckoPopup): LivePopup {
    const surface = new GeckoPopupSurface().p(0).m(0).clip().lineHeight(0).pointerEvents("auto");
    const canvas = new Canvas().tabIndex(-1).display("block").wFull().hFull().outline("none");
    surface.child(canvas);
    surface.mount().dismiss(rollup);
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
