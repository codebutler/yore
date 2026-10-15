// Platform-owned realization for Gecko's popup pixel protocol.
//
// Popups are native DOM nodes owned by the platform renderer. The engine
// vendor never hands a canvas or a widget to sdk/gui or to an application;
// only semantic input and lifecycle callbacks cross this boundary.

import { Z_LAYERS } from "../z-bands.ts";
import type { GeckoPopup } from "./gecko-chrome.ts";

function dbg(...args: unknown[]): void {
  if (globalThis.localStorage?.getItem("yore.gecko.chromeDebug") === "1") {
    console.debug("[gecko-chrome]", ...args);
  }
}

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
  surface: HTMLDivElement;
  canvas: HTMLCanvasElement;
  dispose: () => void;
}

function mods(e: Pick<MouseEvent, "altKey" | "ctrlKey" | "shiftKey" | "metaKey">): number {
  return (
    (e.altKey ? 0x1 : 0) | (e.ctrlKey ? 0x2 : 0) | (e.shiftKey ? 0x4 : 0) | (e.metaKey ? 0x8 : 0)
  );
}

function addListener<K extends keyof HTMLElementEventMap>(
  target: HTMLElement,
  type: K,
  listener: (event: HTMLElementEventMap[K]) => void,
): () => void {
  target.addEventListener(type, listener as EventListener);
  return () => target.removeEventListener(type, listener as EventListener);
}

function blitBgra(canvas: HTMLCanvasElement, w: number, h: number, pixels: Uint8Array): void {
  const width = Math.max(1, w);
  const height = Math.max(1, h);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(width, height);
  const dst = new Uint32Array(image.data.buffer);
  const n = Math.min(dst.length, pixels.byteLength >>> 2);
  const src = new Uint32Array(pixels.buffer, pixels.byteOffset, n);
  for (let i = 0; i < n; i++) {
    const p = src[i]!;
    // Engine pixels are BGRA; ImageData is RGBA.
    dst[i] = ((p >>> 16) & 0xff) | (p & 0x0000ff00) | ((p & 0xff) << 16) | (p & 0xff000000);
  }
  ctx.putImageData(image, 0, 0);
}

export function createPopupHost(opts: {
  canvas: HTMLCanvasElement;
  engine: () => PopupHostEngine | null;
  engineSize: () => { w: number; h: number };
  keyboardHandler?: (
    name: string,
    handler: (event: { readonly key: string }) => boolean | void,
  ) => () => void;
}): { sync: (popups: GeckoPopup[]) => void; destroy: () => void } {
  const live = new Map<number, LivePopup>();
  let lastOrigin = { left: 0, top: 0 };
  let rollingUp = false;

  const rollup = (): void => {
    if (rollingUp) return;
    rollingUp = true;
    destroyAll();
    void Promise.resolve(opts.engine()?.rollup?.()).finally(() => {
      rollingUp = false;
    });
  };

  function destroyAll(): void {
    for (const popup of live.values()) popup.dispose();
    live.clear();
  }

  function canvasOrigin(): DOMRect {
    return opts.canvas.getBoundingClientRect();
  }

  function place(surface: HTMLDivElement, x: number, y: number, w: number, h: number): void {
    const rect = canvasOrigin();
    const size = opts.engineSize();
    const sx = rect.width / Math.max(1, size.w);
    const sy = rect.height / Math.max(1, size.h);
    // Gecko constrains menus in its own screen coordinates. The canvas's host
    // offset can still put a long menu below the desktop. Translate it back
    // inside the viewport; input maps from these displayed bounds to Gecko.
    const fit = Math.min(1, innerWidth / Math.max(1, w * sx), innerHeight / Math.max(1, h * sy));
    const width = w * sx * fit;
    const height = h * sy * fit;
    if (surface.style.width !== `${width}px` || surface.style.height !== `${height}px`) {
      dbg("popup geometry", { x, y, w, h, engine: size, sx, sy, fit, width, height });
    }
    surface.style.left = `${Math.max(0, Math.min(rect.left + x * sx, innerWidth - width))}px`;
    surface.style.top = `${Math.max(0, Math.min(rect.top + y * sy, innerHeight - height))}px`;
    surface.style.width = `${width}px`;
    surface.style.height = `${height}px`;
  }

  function bindInput(popup: LivePopup): () => void {
    const cleanups: Array<() => void> = [];
    const toEngine = (clientX: number, clientY: number) => {
      const rect = popup.canvas.getBoundingClientRect();
      const lx = rect.width > 0 ? ((clientX - rect.left) / rect.width) * popup.w : 0;
      const ly = rect.height > 0 ? ((clientY - rect.top) / rect.height) * popup.h : 0;
      return { x: popup.x + lx, y: popup.y + ly };
    };
    const engine = () => opts.engine();
    cleanups.push(
      addListener(popup.canvas, "pointerdown", (event) => {
        event.stopPropagation();
        popup.canvas.setPointerCapture(event.pointerId);
        opts.canvas.focus();
        const pt = toEngine(event.clientX, event.clientY);
        dbg("popup pointer", popup.id, "down", pt);
        void engine()?.sendMouse?.({
          evType: 1,
          x: pt.x,
          y: pt.y,
          button: event.button,
          buttons: event.buttons,
          clickCount: event.detail || 1,
          modifiers: mods(event),
        });
        event.preventDefault();
      }),
    );
    cleanups.push(
      addListener(popup.canvas, "pointerup", (event) => {
        event.stopPropagation();
        const pt = toEngine(event.clientX, event.clientY);
        dbg("popup pointer", popup.id, "up", pt);
        void engine()?.sendMouse?.({
          evType: 2,
          x: pt.x,
          y: pt.y,
          button: event.button,
          buttons: event.buttons,
          clickCount: event.detail || 1,
          modifiers: mods(event),
        });
        event.preventDefault();
      }),
    );
    cleanups.push(
      addListener(popup.canvas, "pointermove", (event) => {
        event.stopPropagation();
        const pt = toEngine(event.clientX, event.clientY);
        void engine()?.sendMouse?.({
          evType: 0,
          x: pt.x,
          y: pt.y,
          button: event.button,
          buttons: event.buttons,
          modifiers: mods(event),
        });
      }),
    );
    cleanups.push(
      addListener(popup.canvas, "wheel", (event) => {
        event.stopPropagation();
        const pt = toEngine(event.clientX, event.clientY);
        void engine()?.sendWheel?.({
          x: pt.x,
          y: pt.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          modifiers: mods(event),
        });
        event.preventDefault();
      }),
    );
    cleanups.push(
      addListener(popup.canvas, "contextmenu", (event) => {
        event.stopPropagation();
        event.preventDefault();
      }),
    );
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }

  function createOne(pop: GeckoPopup): LivePopup {
    const surface = document.createElement("div");
    surface.classList.add("yore-popup");
    surface.style.position = "fixed";
    surface.style.zIndex = String(Z_LAYERS.menu);
    surface.style.padding = "0";
    surface.style.margin = "0";
    surface.style.overflow = "hidden";
    surface.style.lineHeight = "0";
    surface.style.pointerEvents = "auto";

    const canvas = document.createElement("canvas");
    canvas.tabIndex = -1;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.outline = "none";
    surface.append(canvas);
    document.body.append(surface);

    const popup: LivePopup = {
      id: pop.id,
      x: pop.x,
      y: pop.y,
      w: pop.w,
      h: pop.h,
      surface,
      canvas,
      dispose: () => {},
    };
    const disposeInput = bindInput(popup);
    let outsideCleanup: (() => void) | null = null;
    const timer = setTimeout(() => {
      const onDown = (event: PointerEvent) => {
        const bounds = surface.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX >= bounds.right ||
          event.clientY < bounds.top ||
          event.clientY >= bounds.bottom
        ) {
          rollup();
        }
      };
      document.addEventListener("pointerdown", onDown, true);
      outsideCleanup = () => document.removeEventListener("pointerdown", onDown, true);
    }, 0);
    const unregister =
      opts.keyboardHandler?.("gecko-popup", (event) => {
        if (event.key !== "Escape") return false;
        rollup();
        return true;
      }) ?? (() => {});
    popup.dispose = () => {
      clearTimeout(timer);
      outsideCleanup?.();
      unregister();
      disposeInput();
      surface.remove();
    };
    place(surface, pop.x, pop.y, pop.w, pop.h);
    blitBgra(canvas, pop.w, pop.h, pop.pixels);
    dbg("popup create", pop.id, pop.w, pop.h, pop.x, pop.y);
    return popup;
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
      let current = live.get(pop.id);
      if (current && (current.w !== pop.w || current.h !== pop.h)) {
        current.dispose();
        live.delete(pop.id);
        current = undefined;
      }
      if (!current) {
        current = createOne(pop);
        live.set(pop.id, current);
      } else {
        current.x = pop.x;
        current.y = pop.y;
        place(current.surface, pop.x, pop.y, pop.w, pop.h);
        blitBgra(current.canvas, pop.w, pop.h, pop.pixels);
      }
    }
    for (const [id, current] of live) {
      if (!seen.has(id)) {
        dbg("popup destroy", id);
        current.dispose();
        live.delete(id);
      }
    }
  }

  return { sync, destroy: destroyAll };
}
