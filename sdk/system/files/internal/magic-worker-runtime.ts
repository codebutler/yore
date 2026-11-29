// sdk/system/files/internal/magic-worker.js — the worker half of the libmagic sniffer. Persistent
// module worker (one per page, spawned lazily by sdk/system/files/internal/magic.js): compiles
// vendor/file/file.wasm ONCE, then services batched sniff requests. Each
// request instantiates a fresh wasm instance (that's how the `file` CLI runs —
// ~10ms warm per batch, off the main thread per .claude/rules/workers.md).
//
// Protocol: { id, buffers: ArrayBuffer[] } → { id, results } or { id, error }.
// results[i] is { mime, description, kind } or null, 1:1 with buffers.

import { loadFile } from "../../kernel/internal/wasi/coreutils.ts";
import { sniffBatchSync } from "./magic-core.ts";
import type { MagicRequest, MagicReply } from "./magic-contract.ts";
import type { WorkerScope } from "../../../platform/worker-scope.ts";

export function serveMagicWorker(scope: WorkerScope<MagicRequest, MagicReply>): () => void {
  async function receive({ id, buffers }: MagicRequest): Promise<void> {
    try {
      const pkg = await loadFile(); // compiled module, memoized across requests
      const results = sniffBatchSync(
        pkg.module,
        buffers.map((buffer) => new Uint8Array(buffer)),
      );
      scope.postMessage({ id, results });
    } catch (error) {
      scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return scope.onMessage((data) => {
    receive(data).catch((error: unknown) => {
      // A failed response post must reach the worker error channel unchanged.
      queueMicrotask(() => {
        throw error;
      });
    });
  });
}
