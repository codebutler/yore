// @ts-nocheck — module Web Worker: the worker-global `self`/`postMessage` can't
// be modeled by checkJs under the dom lib (it types `self` as a Window).
//
// Streaming SHA-256 of a (possibly multi-GB) Blob, OFF the main thread (#397).
// The installer hashes the downloaded .iso slice-by-slice with the pure-JS
// SHA-256 in verify.js — for a ~2.3 GB disc that's tens of seconds of work that
// would otherwise jank the desktop. This worker runs the IDENTICAL `Sha256`
// core (imported from verify.js, so correctness stays covered by verify.test.js)
// and posts the hex digest back, plus optional progress for a "Verifying…" bar.
//
// Protocol: the host posts `{ blob, sliceBytes? }`; the worker replies with
// `{ type: "progress", done, total }` messages, then a terminal
// `{ type: "done", hex }` or `{ type: "error", message }`.
import { sha256HexOfBlob } from "./verify.js";

self.onmessage = async (e) => {
  const { blob, sliceBytes } = e.data || {};
  try {
    const hex = await sha256HexOfBlob(blob, {
      sliceBytes,
      onProgress: (done, total) => self.postMessage({ type: "progress", done, total }),
    });
    self.postMessage({ type: "done", hex });
  } catch (err) {
    self.postMessage({ type: "error", message: String((err && err.message) || err) });
  }
};
