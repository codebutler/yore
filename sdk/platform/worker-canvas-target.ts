import type { CanvasWorkerTarget } from "./canvas.ts";

// Canvas/port transfer stays private to the rendering adapter. A protocol's
// ordinary transport only transfers byte buffers, including on scriptc.
const targets = new WeakMap<object, CanvasWorkerTarget>();
export function bindWorkerCanvasTarget(worker: object, target: CanvasWorkerTarget): () => void {
  targets.set(worker, target);
  return () => {
    targets.delete(worker);
  };
}
export function workerCanvasTarget(worker: object): CanvasWorkerTarget {
  const target = targets.get(worker);
  if (!target) throw new Error("unavailable: worker canvas transfer on this host");
  return target;
}
