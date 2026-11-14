// StuffIt (.sit) decoder — thin async client over ./worker.js, which hosts
// the vendored wasm decoder (vendor/stuffit/). Decodes classic `SIT!`
// (StuffIt 1.x–4.x) and StuffIt 5.0 archives, preserving each entry's data
// fork, resource fork, and Finder type/creator/flags. The Archiver engine
// uses this for `.sit` files (libarchive has no StuffIt support).
//
// Pure service module: no DOM, no VFS import — callers pass bytes in and get
// bytes out, so it stays reusable (and the worker owns all the heavy work per
// .claude/rules/workers.md). Lazy: the worker + wasm spawn on first open.

/** @import { StuffitOperation, StuffitOpenResult, StuffitResponse } from "./protocol.ts" */
/** @type {Worker | null} */
let worker = null;
let seq = 0;
/** @type {Map<number, { resolve: (value: unknown) => void, reject: (error: Error) => void }>} */
const pending = new Map(); // reqId → { resolve, reject }

function ensureWorker() {
  if (worker) return;
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  /** @param {MessageEvent<StuffitResponse>} e */
  worker.onmessage = (e) => {
    const { reqId, result, error } = e.data;
    const p = pending.get(reqId);
    if (!p) return;
    pending.delete(reqId);
    if (error) p.reject(new Error(error));
    else p.resolve(result);
  };
  worker.onerror = () => {
    // A crash kills every in-flight request; the next call respawns a fresh
    // worker (macintalk-style death handling).
    for (const p of pending.values()) p.reject(new Error("StuffIt worker crashed"));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
}

/**
 * @overload
 * @param {{op: "open", buf: ArrayBuffer}} msg
 * @param {Transferable[]} [transfer]
 * @returns {Promise<StuffitOpenResult>}
 */
/**
 * @overload
 * @param {{op: "fork", handleId: number, index: number, fork: 0|1}} msg
 * @param {Transferable[]} [transfer]
 * @returns {Promise<ArrayBuffer>}
 */
/**
 * @overload
 * @param {{op: "close", handleId: number}} msg
 * @param {Transferable[]} [transfer]
 * @returns {Promise<null>}
 */
/** @param {StuffitOperation} msg @param {Transferable[]} [transfer] @returns {Promise<unknown>} */
function call(msg, transfer) {
  ensureWorker();
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(reqId, { resolve, reject });
    if (!worker) throw new Error("StuffIt worker unavailable");
    worker.postMessage({ reqId, ...msg }, transfer || []);
  });
}

// Seconds between the classic Mac epoch (1904-01-01) and the Unix epoch.
const MAC_EPOCH_OFFSET = 2082844800;

/**
 * @typedef {{
 *   name: string, isFolder: boolean,
 *   macType: string, macCreator: string, finderFlags: number,
 *   dataLen: number, rsrcLen: number, mtimeMac: number,
 * }} SitEntryMeta
 *
 * @typedef {{
 *   entries: SitEntryMeta[],
 *   fork(index: number, fork: 0|1): Promise<Uint8Array<ArrayBuffer>>,
 *   close(): void,
 * }} SitHandle
 */

/**
 * Sniff whether a blob's leading bytes are a StuffIt archive we can open —
 * classic `SIT!` or StuffIt 5's `StuffIt ` banner. Cheap: reads only the
 * first 8 bytes. (`.sitx` — StuffIt X — is a different container the decoder
 * does not support, and its banner isn't `StuffIt (c)1997`, so it won't match.)
 * @param {Blob} blob
 * @returns {Promise<boolean>}
 */
export async function isStuffit(blob) {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const ascii = String.fromCharCode(...head);
  return ascii.startsWith("SIT!") || ascii.startsWith("StuffIt ");
}

/**
 * Open a StuffIt archive. Rejects if the bytes aren't a supported StuffIt
 * container (or use a compression method the decoder doesn't implement).
 * @param {Blob} blob
 * @returns {Promise<SitHandle>}
 */
export async function openStuffit(blob) {
  const buf = await blob.arrayBuffer();
  const { handleId, entries } = await call({ op: "open", buf }, [buf]);
  return {
    entries,
    /** @param {number} index @param {0|1} fork @returns {Promise<Uint8Array<ArrayBuffer>>} */
    async fork(index, fork) {
      const ab = await call({ op: "fork", handleId, index, fork });
      return new Uint8Array(ab);
    },
    close() {
      void call({ op: "close", handleId }).catch(() => {});
    },
  };
}

/** Convert a classic Mac epoch timestamp (seconds since 1904) to epoch ms.
 * @param {number} macSeconds
 */
export function macTimeToMillis(macSeconds) {
  if (!macSeconds) return 0;
  return (macSeconds - MAC_EPOCH_OFFSET) * 1000;
}
