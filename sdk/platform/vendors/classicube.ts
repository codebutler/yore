// Renderer-injected native surface for the vendored ClassiCube engine. The
// app owns only an EngineSurface registration; native canvas sizing, Emscripten
// wiring, texture-pack URLs, and engine teardown stay here.

import { createEngineHostOnCanvas } from "../renderer/dom/engine-host.ts";
import type { EngineSurfaceEngine, EngineSurfaceHandlers } from "../engine-factories.ts";

const VENDOR = new URL("../../../vendor/classicube/", import.meta.url).href;

interface ClassicubeModuleInstance {
  JSEvents?: { removeAllEventListeners?(): void };
}

export function createClassicubeEngine(
  canvas: HTMLCanvasElement,
  handlers: EngineSurfaceHandlers,
): EngineSurfaceEngine {
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.background = "#000";
  canvas.style.outline = "0";

  const engineHost = createEngineHostOnCanvas(canvas, {
    canvasId: "canvas",
    sizing: "once-then-css",
    tabIndex: 0,
  });
  let module: ClassicubeModuleInstance | null = null;
  let texturePackUrl: string | null = null;
  let booting: Promise<void> | null = null;
  let disposed = false;
  let lastWidth = -1;
  let lastHeight = -1;

  function syncSize(width: number, height: number): void {
    const dpr = Math.max(1, Math.min(globalThis.devicePixelRatio || 1, 2));
    const backingWidth = Math.round(Math.max(320, width || 800) * dpr);
    const backingHeight = Math.round(Math.max(240, height || 480) * dpr);
    if (backingWidth === lastWidth && backingHeight === lastHeight) return;
    lastWidth = backingWidth;
    lastHeight = backingHeight;
    canvas.width = backingWidth;
    canvas.height = backingHeight;
    if (module) engineHost.notifyResize();
  }

  async function load(): Promise<void> {
    if (disposed) return;
    if (module) {
      engineHost.focus();
      handlers.onOverlay(null);
      handlers.onStatus("Ready");
      return;
    }
    if (booting) return booting;
    handlers.onOverlay("Loading ClassiCube…");
    booting = (async () => {
      syncSize(canvas.clientWidth, canvas.clientHeight);
      const packBlob = await (await fetch(VENDOR + "default.zip")).blob();
      texturePackUrl = URL.createObjectURL(packBlob);

      let readyResolve!: () => void;
      let readyReject!: (error: Error) => void;
      let readySettled = false;
      const ready = new Promise<void>((resolve, reject) => {
        readyResolve = () => {
          if (readySettled) return;
          readySettled = true;
          resolve();
        };
        readyReject = (error) => {
          if (readySettled) return;
          readySettled = true;
          reject(error);
        };
      });
      const timeout = setTimeout(
        () => readyReject(new Error("classicube: never finished loading")),
        60_000,
      );
      try {
        const bridge = await engineHost.boot({
          scriptUrl: VENDOR + "ClassiCube.js",
          mode: "modularize",
          factoryName: "createClassiCube",
          moduleConfig: {
            ccTexturePackUrl: texturePackUrl,
            locateFile: (path: string) => VENDOR + path,
            print: (text: string) => console.log("[classicube]", text),
            printErr: (text: string) => console.warn("[classicube]", text),
            setStatus: (text: string) => {
              if (text) handlers.onStatus(text);
              else readyResolve();
            },
            onAbort: (what: unknown) =>
              readyReject(new Error("classicube aborted: " + String(what))),
          },
        });
        module = bridge.instance as ClassicubeModuleInstance;
        await ready;
      } finally {
        clearTimeout(timeout);
      }
      if (disposed) return;
      engineHost.focus();
      handlers.onOverlay(null);
      handlers.onStatus("Ready");
    })().finally(() => {
      booting = null;
    });
    return booting;
  }

  return {
    load: () => load(),
    reload: () => load(),
    resize: async (width, height) => syncSize(width, height),
    dispose() {
      if (disposed) return;
      disposed = true;
      const currentModule = module;
      const closing = engineHost.teardown({
        beforeTeardown: () => currentModule?.JSEvents?.removeAllEventListeners?.(),
      });
      module = null;
      if (texturePackUrl) URL.revokeObjectURL(texturePackUrl);
      texturePackUrl = null;
      return closing;
    },
  };
}
