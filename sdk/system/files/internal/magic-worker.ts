import type { MagicRequest, MagicReply } from "./magic-protocol.ts";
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

// Request/response shapes over the worker boundary (see the protocol
// comment above). This project's tsconfig has no `webworker` lib, so the
// ambient `self`/`onmessage`/`postMessage` types resolve to the Window
// overloads — narrow to the worker-global shape we actually use instead of
// casting to `any`.
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<MagicRequest>) => unknown) | null;
  postMessage(message: MagicReply): void;
};

scope.onmessage = async (e) => {
  const { id, buffers } = e.data;
  try {
    const pkg = await loadFile(); // compiled module, memoized across requests
    const results = sniffBatchSync(
      pkg.module,
      buffers.map((b) => new Uint8Array(b)),
    );
    scope.postMessage({ id, results });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    scope.postMessage({ id, error: message });
  }
};
