// The platform side of MeshView: owns the worker and its transferable surface.
import { createModuleWorker, type ModuleWorker } from "../make-worker.ts";
import { postCanvasToWorker } from "../canvas-worker-bridge.ts";
import type { CanvasWorkerTransfer } from "./canvas-values-contract.ts";
import type { MeshScene } from "./mesh-contract.ts";
import { debugValue } from "../perf-debug.ts";

/** `yore.mesh.renderDebug` = "1": the mesh worker reports which renderer it
 *  drew with (WebGL or software), its buffer size and its frame times once a
 *  second, logged as `[mesh-render]`. */
const RENDER_DEBUG = "yore.mesh.renderDebug";

import type { MeshHost } from "../../gui/internal/mesh-host.ts";

export function createMeshHost(
  transfer: CanvasWorkerTransfer,
  initial: MeshScene,
  width: number,
  height: number,
  dpr: number,
  committed: () => void,
  failed: (message: string) => void,
  retire: (completion: Promise<void>) => void,
): MeshHost {
  const worker = createModuleWorker(new URL("./mesh-worker.ts", import.meta.url));
  let dead = false;
  let terminated = false;
  let termination: ReturnType<ModuleWorker["terminate"]>;
  let geometry = initial.geometry;
  const dispose = () => {
    if (terminated) return termination;
    dead = true;
    terminated = true;
    termination = worker.terminate();
    return termination;
  };
  const disposeAndRetire = () => {
    const completion = dispose();
    if (completion) retire(completion);
  };
  const fail = (message: string) => {
    if (!dead) {
      disposeAndRetire();
      failed(message);
    }
  };
  const post = (message: object) => {
    if (!dead) worker.postMessage(message);
  };
  worker.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (dead) return;
    if (!data || typeof data !== "object" || !("type" in data)) return;
    if (data.type === "frame") committed();
    else if (data.type === "stats") console.log("[mesh-render]", JSON.stringify(data));
    else if (data.type === "error" && "message" in data && typeof data.message === "string")
      fail(data.message);
  };
  worker.onerror = (event) => {
    fail(event.message || "The mesh renderer stopped.");
  };
  try {
    postCanvasToWorker(worker, transfer, {
      type: "init",
      scene: initial,
      width,
      height,
      dpr,
      displayPaced: transfer.displayPaced,
      debug: debugValue(RENDER_DEBUG) === "1",
    });
  } catch (error) {
    disposeAndRetire();
    throw error;
  }
  return {
    update(next) {
      const { geometry: replacement, ...scene } = next;
      post({
        type: "scene",
        scene,
        ...(replacement !== geometry ? { geometry: replacement } : {}),
      });
      geometry = replacement;
    },
    resize: (width, height, dpr) => {
      post({ type: "resize", width, height, dpr });
    },
    frameDue: () => {
      post({ type: "frame-due" });
    },
    run: (running) => {
      post({ type: "run", running });
    },
    dispose,
  };
}
