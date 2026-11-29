import { defined } from "./invariants.ts";
// Compile-only service: each owner reuses a worker, never the run VM.
// See docs/wren-compile-check.md for the deliberate-error technique and limits.
import { createModuleWorker } from "../platform/make-worker.ts";
export interface WrenDiagnostic {
  line: number;
  message: string;
}

export interface CheckRequest {
  id: number;
  source: string;
  prelude: string;
}
export type CheckResponse =
  | { id: number; diagnostics: WrenDiagnostic[] }
  | { id: number; error: string };

/**
 * A lazy, reusable compile-only worker. `prelude` supplies module declarations
 * (e.g. Scribe's stdlib); neither it nor source is executed. Each check starts
 * with fresh module state. Missing imports/foreign bindings are runtime concerns.
 * Failures reject, never masquerade as a clean source. cancel() rejects pending
 * checks and terminates work; the next check respawns. dispose() is permanent.
 */
export function createWrenChecker(prelude: string | (() => Promise<string>) = "") {
  let worker: Worker | null = null;
  let disposed = false;
  let nextId = 0;
  const pending = new Map<
    number,
    {
      resolve: (value: WrenDiagnostic[]) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function cancel() {
    stop(new Error("Wren check cancelled"));
  }
  function stop(error: Error) {
    worker?.terminate();
    worker = null;
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    pending.clear();
  }
  async function checkWren(source: string): Promise<WrenDiagnostic[]> {
    if (disposed) return Promise.reject(new Error("Wren checker disposed"));
    if (!worker) {
      // GitHub Pages serves the worker script through sw.js. Chromium blocks that
      // reconstructed top-level module worker (ERR_BLOCKED_BY_RESPONSE); the Blob
      // shim in createModuleWorker is the path that actually starts.
      worker = createModuleWorker(new URL("./compile-worker.ts", import.meta.url));
      worker.onmessage = ({ data }: MessageEvent<CheckResponse>) => {
        const job = pending.get(data.id);
        if (!job) return;
        pending.delete(data.id);
        clearTimeout(job.timer);
        if ("error" in data) job.reject(new Error(data.error));
        else job.resolve(data.diagnostics);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        stop(new Error(event.message || "Wren check worker failed"));
      };
      worker.onmessageerror = () => {
        stop(new Error("Wren check response could not be decoded"));
      };
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      // Bounds pathological compiler inputs as well as worker startup failures.
      const timer = setTimeout(() => {
        stop(new Error("Wren check timed out"));
      }, 5000);
      pending.set(id, { resolve, reject, timer });
      void Promise.resolve()
        .then(() => (typeof prelude === "string" ? prelude : prelude()))
        .then(
          (context) => {
            if (!pending.has(id)) return;
            try {
              defined(worker, "worker must exist").postMessage({
                id,
                source,
                prelude: context,
              } satisfies CheckRequest);
            } catch (error) {
              stop(error instanceof Error ? error : new Error(String(error)));
            }
          },
          (error: unknown) => {
            if (pending.has(id)) stop(error instanceof Error ? error : new Error(String(error)));
          },
        );
    });
  }
  return {
    checkWren,
    cancel,
    dispose() {
      disposed = true;
      cancel();
    },
  };
}

/** One-shot convenience; editors should retain a createWrenChecker() owner. */
export async function checkWren(source: string): Promise<WrenDiagnostic[]> {
  const checker = createWrenChecker();
  try {
    return await checker.checkWren(source);
  } finally {
    checker.dispose();
  }
}
