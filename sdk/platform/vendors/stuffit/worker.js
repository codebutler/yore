// StuffIt decode worker — hosts vendor/stuffit/stuffit.wasm (the Rust
// stuffit-rs decoder behind a flat C ABI; see vendor/stuffit/SOURCE.md) off
// the main thread so decompressing a multi-MB archive never janks the
// desktop (.claude/rules/workers.md). The thin client lives in ./index.js.
//
// Protocol (request { reqId, op, ... } → { reqId, result } | { reqId, error }):
//   open  { buf }                 → { handleId, entries: EntryMeta[] }
//   fork  { handleId, index, fork } → ArrayBuffer (decompressed fork bytes)
//   close { handleId }            → null
//
// One wasm instance, many open archives keyed by handleId. Fork bytes are
// copied out of wasm memory and transferred back, so the borrowed one-slot
// cache pointer the wasm hands us never escapes a single message.

import { openWasmArchive } from "./wasm-abi.js";

/** @import { StuffitRequest, StuffitResponse } from "./protocol.ts" */
// This entry runs only as the decoder's dedicated worker. Its own request
// handler catches failures and posts them through the closed response protocol.
const scope = /** @type {unknown} */ (self);
const worker =
  /** @type {{onmessage: ((e: MessageEvent<StuffitRequest>) => Promise<void>) | null, postMessage(message: StuffitResponse, transfer?: Transferable[]): void}} */ (
    scope
  );

/** @type {WebAssembly.Exports | null} */
let wasm = null;
/** @type {Promise<WebAssembly.Exports> | null} */
let wasmPromise = null;

async function ensureWasm() {
  if (wasm) return wasm;
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const url = new URL("../../../../vendor/stuffit/stuffit.wasm", import.meta.url);
      const bytes = await (await fetch(url)).arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      wasm = instance.exports;
      return wasm;
    })();
  }
  return wasmPromise;
}

/** @type {Map<number, ReturnType<typeof openWasmArchive>>} */
const handles = new Map(); // handleId → archive handle (from openWasmArchive)
let handleSeq = 0;

/** @param {WebAssembly.Exports} module @param {ArrayBuffer} buf */
function opOpen(module, buf) {
  const arc = openWasmArchive(module, new Uint8Array(buf));
  const handleId = ++handleSeq;
  handles.set(handleId, arc);
  return { result: { handleId, entries: arc.entries }, transfer: [] };
}

/** @param {number} handleId @param {number} index @param {0|1} fork */
function opFork(handleId, index, fork) {
  const arc = handles.get(handleId);
  if (!arc) throw new Error("stale StuffIt handle");
  const out = arc.fork(index, fork);
  return { result: out.buffer, transfer: [out.buffer] };
}

/** @param {number} handleId */
function opClose(handleId) {
  const arc = handles.get(handleId);
  if (arc) {
    arc.close();
    handles.delete(handleId);
  }
  return { result: null, transfer: [] };
}

worker.onmessage = async (e) => {
  const { reqId } = e.data;
  const op = e.data.op;
  try {
    const module = await ensureWasm();
    let out;
    switch (e.data.op) {
      case "open":
        out = opOpen(module, e.data.buf);
        break;
      case "fork":
        out = opFork(e.data.handleId, e.data.index, e.data.fork);
        break;
      case "close":
        out = opClose(e.data.handleId);
        break;
      default:
        throw new Error(`unknown op ${op}`);
    }
    worker.postMessage({ reqId, result: out.result }, out.transfer);
  } catch (err) {
    worker.postMessage({
      reqId,
      error: String((err && typeof err === "object" && "message" in err && err.message) || err),
    });
  }
};
