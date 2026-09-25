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

const scope = /** @type {any} */ (self);

let wasm = null;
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

const handles = new Map(); // handleId → archive handle (from openWasmArchive)
let handleSeq = 0;

function opOpen(buf) {
  const arc = openWasmArchive(wasm, new Uint8Array(buf));
  const handleId = ++handleSeq;
  handles.set(handleId, arc);
  return { result: { handleId, entries: arc.entries }, transfer: [] };
}

function opFork(handleId, index, fork) {
  const arc = handles.get(handleId);
  if (!arc) throw new Error("stale StuffIt handle");
  const out = arc.fork(index, fork);
  return { result: out.buffer, transfer: [out.buffer] };
}

function opClose(handleId) {
  const arc = handles.get(handleId);
  if (arc) {
    arc.close();
    handles.delete(handleId);
  }
  return { result: null, transfer: [] };
}

scope.onmessage = async (e) => {
  const { reqId, op } = e.data;
  try {
    await ensureWasm();
    let out;
    if (op === "open") out = opOpen(e.data.buf);
    else if (op === "fork") out = opFork(e.data.handleId, e.data.index, e.data.fork);
    else if (op === "close") out = opClose(e.data.handleId);
    else throw new Error(`unknown op ${op}`);
    scope.postMessage({ reqId, result: out.result }, out.transfer);
  } catch (err) {
    scope.postMessage({ reqId, error: String((err && err.message) || err) });
  }
};
