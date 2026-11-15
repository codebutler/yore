// The worker program's neutral service contract. The platform entrypoint
// supplies its implementation before importing the program.
import type { JsonValue } from "../../std/json-value.ts";
import type { DrawingSurfaceSize } from "./thread.ts";

export interface PainterWorkerHandlers {
  update(surface: number, elapsed: number, now: number): void;
  paint(surface: number, frame: number, size: DrawingSurfaceSize): void;
  message(data: JsonValue): void;
}
export interface PainterWorkerPort {
  post(data: JsonValue): void;
}
type Runtime = (handlers: PainterWorkerHandlers) => PainterWorkerPort;
let runtime: Runtime | null = null;

export function bindPainterWorkerRuntime(value: Runtime): void {
  if (runtime) throw new Error("Painter worker runtime is already bound");
  runtime = value;
}

export function servePainterWorker(handlers: PainterWorkerHandlers): PainterWorkerPort {
  if (!runtime) throw new Error("Painter worker must start through its platform entrypoint");
  return runtime(handlers);
}
