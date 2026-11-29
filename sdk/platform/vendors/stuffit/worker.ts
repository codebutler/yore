// StuffIt decode worker — hosts vendor/stuffit/stuffit.wasm (the Rust
// stuffit-rs decoder behind a flat C ABI; see vendor/stuffit/SOURCE.md) off
// the main thread so decompressing a multi-MB archive never janks the
// desktop (.claude/rules/workers.md). The thin client lives in ./index.ts.
//
// Protocol (request { reqId, op, ... } → { reqId, result } | { reqId, error }):
//   open  { buf }                 → { handleId, entries: EntryMeta[] }
//   fork  { handleId, index, fork } → ArrayBuffer (decompressed fork bytes)
//   close { handleId }            → null
//
// One wasm instance, many open archives keyed by handleId. Fork bytes are
// copied out of wasm memory and transferred back, so the borrowed one-slot
// cache pointer the wasm hands us never escapes a single message.

import {
  openWasmArchive,
  stuffitExports,
  type StuffitExports,
  type WasmArchive,
} from "./wasm-abi.ts";
import type { StuffitRequest, StuffitResponse } from "./index.ts";

/** The dedicated-worker global this module runs in. */
interface StuffitWorkerScope {
  onmessage: ((event: MessageEvent<StuffitRequest>) => void) | null;
  postMessage(message: StuffitResponse, transfer?: Transferable[]): void;
}

declare const self: StuffitWorkerScope;

let wasmPromise: Promise<StuffitExports> | null = null;

function ensureWasm(): Promise<StuffitExports> {
  wasmPromise ??= (async () => {
    const url = new URL("../../../../vendor/stuffit/stuffit.wasm", import.meta.url);
    const bytes = await (await fetch(url)).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return stuffitExports(instance.exports);
  })();
  return wasmPromise;
}

const handles = new Map<number, WasmArchive>(); // handleId → archive handle
let handleSeq = 0;

interface OpResult {
  result: StuffitResponse["result"];
  transfer: Transferable[];
}

function opOpen(wasm: StuffitExports, buf: ArrayBuffer): OpResult {
  const arc = openWasmArchive(wasm, new Uint8Array(buf));
  const handleId = ++handleSeq;
  handles.set(handleId, arc);
  return { result: { handleId, entries: arc.entries }, transfer: [] };
}

function opFork(handleId: number, index: number, fork: 0 | 1): OpResult {
  const arc = handles.get(handleId);
  if (!arc) throw new Error("stale StuffIt handle");
  const out = arc.fork(index, fork);
  return { result: out.buffer, transfer: [out.buffer] };
}

function opClose(handleId: number): OpResult {
  const arc = handles.get(handleId);
  if (arc) {
    arc.close();
    handles.delete(handleId);
  }
  return { result: null, transfer: [] };
}

async function receive(e: MessageEvent<StuffitRequest>): Promise<void> {
  const request = e.data;
  const { reqId } = request;
  const op: string = request.op;
  try {
    const wasm = await ensureWasm();
    let out: OpResult;
    switch (request.op) {
      case "open":
        out = opOpen(wasm, request.buf);
        break;
      case "fork":
        out = opFork(request.handleId, request.index, request.fork);
        break;
      case "close":
        out = opClose(request.handleId);
        break;
      default:
        throw new Error(`unknown op ${op}`);
    }
    self.postMessage({ reqId, result: out.result }, out.transfer);
  } catch (err) {
    self.postMessage({
      reqId,
      error: String((err && typeof err === "object" && "message" in err && err.message) || err),
    });
  }
}
self.onmessage = (event) => {
  receive(event).catch((error: unknown) => {
    // A response post can fail too; surface the exact failure on the worker error path.
    queueMicrotask(() => {
      throw error;
    });
  });
};
