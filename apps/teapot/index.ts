// Teapot — the Utah teapot, the standard OpenGL demo object, spinning on a
// lit turntable. Drag to orbit. Rendering runs in a module worker on the
// transferred canvas (teapot-worker.ts); this file only owns the worker's
// lifecycle: spawn + transfer on first show, pause on hide, terminate on quit.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { postCanvasToWorker } from "../../sdk/platform/canvas.ts";
import { buildTeapotView, type TeapotViewHandle } from "./view.ts";
import type { Canvas } from "../../sdk/gui/toolkit.ts";
import { commitCanvasWorkerFrame, transferCanvasToWorker } from "../../sdk/gui/canvas-surface.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";

const WORKER_URL = new URL("./teapot-worker.ts", import.meta.url);

/** The display's device pixel ratio: the pot renders at full resolution. */
const density = (canvas: Canvas) => environmentOf(canvas).services.geometry.read().scale;

interface TeapotInstance {
  view: TeapotViewHandle;
}

export function create(context: AppFactoryContext) {
  // Held in the create() closure so onQuit can reach it even after the registry
  // has dropped the singleton window from appWindows() (the tuxracer pattern).
  let worker: Worker | null = null;

  function post(message: object): void {
    worker?.postMessage(message);
  }

  const app = toolkitApp<TeapotInstance>(
    context,
    {
      app: "teapot",
      title: "Teapot",
      singleton: true,
      minimized: true,
      width: 480,
      height: 400,
      minWidth: 200,
      minHeight: 160,
    },
    (window) => {
      // `let` + null guard: the renderer can emit the first resize sample
      // synchronously while the view is still being built, before this binding
      // is assigned. Dropping that sample is harmless — onShow posts the initial
      // size with the init message anyway.
      let view: TeapotViewHandle | null = null;
      view = buildTeapotView(window, {
        onOrbit: (dx, dy) => post({ type: "orbit", dx, dy }),
        onFrameDue: () => post({ type: "frame-due" }),
        onResize: (width, height) => {
          if (!view) return;
          post({ type: "resize", width, height, dpr: density(view.canvas) });
        },
      });
      return { view };
    },
    {
      onShow(inst) {
        if (worker) {
          post({ type: "run", running: true });
          return;
        }
        const box = inst.view.canvas.measureLayout();
        const dpr = density(inst.view.canvas);
        const width = Math.max(1, box.width);
        const height = Math.max(1, box.height);
        const transfer = transferCanvasToWorker(
          inst.view.canvas,
          Math.round(width * dpr),
          Math.round(height * dpr),
          { context: "webgl" },
        );
        worker = new Worker(WORKER_URL, { type: "module" });
        worker.onmessage = (
          ev: MessageEvent<{ type: "error"; message: string } | { type: "frame" }>,
        ) => {
          if (ev.data?.type === "frame") commitCanvasWorkerFrame(inst.view.canvas);
          else if (ev.data?.type === "error") inst.view.setError(ev.data.message);
        };
        worker.onerror = (ev) => {
          console.warn("[teapot] worker error:", ev.message);
          inst.view.setError("The teapot renderer crashed.");
        };
        postCanvasToWorker(worker, transfer, {
          type: "init",
          width,
          height,
          dpr,
          displayPaced: transfer.displayPaced,
        });
        // A display-paced pot needs no pause: frame callbacks stop when nobody
        // shows it, and must keep coming for a live taskbar preview. A
        // self-paced pot (no compositor) owns its clock, and the titlebar
        // minimize never reaches onHide — measured: 60 draws/s while minimized.
        if (!transfer.displayPaced) {
          inst.view.onSuspendedChange((suspended) => post({ type: "run", running: !suspended }));
        }
      },
      onHide() {
        post({ type: "run", running: false });
      },
    },
  );

  return {
    ...app,
    onQuit(): void {
      worker?.terminate();
      worker = null;
      app.onQuit();
    },
  };
}
