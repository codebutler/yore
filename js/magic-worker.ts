// js/magic-worker.js — the worker half of the libmagic sniffer. Persistent
// module worker (one per page, spawned lazily by js/magic.js): compiles
// vendor/file/file.wasm ONCE, then services batched sniff requests. Each
// request instantiates a fresh wasm instance (that's how the `file` CLI runs —
// ~10ms warm per batch, off the main thread per .claude/rules/workers.md).
//
// Protocol: { id, buffers: ArrayBuffer[] } → { id, results } or { id, error }.
// results[i] is { mime, description, kind } or null, 1:1 with buffers.

import { loadFile } from "./kernel/wasi/coreutils.ts";
import { sniffBatchSync } from "./magic-core.js";

const scope = self as any;

scope.onmessage = async (e: MessageEvent) => {
  const { id, buffers } = e.data;
  try {
    const pkg = await loadFile(); // compiled module, memoized across requests
    const results = sniffBatchSync(
      pkg.module,
      buffers.map((b: any) => new Uint8Array(b)),
    );
    scope.postMessage({ id, results });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    scope.postMessage({ id, error: message });
  }
};
