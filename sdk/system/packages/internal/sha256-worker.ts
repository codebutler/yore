// Streaming SHA-256 of a (possibly multi-GB) Blob, OFF the main thread (#397).
// The installer hashes the downloaded .iso slice-by-slice with the pure-JS
// SHA-256 in verify.js — for a ~2.3 GB disc that's tens of seconds of work that
// would otherwise jank the desktop. This worker runs the IDENTICAL `Sha256`
// core (imported from verify.js, so correctness stays covered by verify.test.js)
// and posts the hex digest back, plus optional progress for a "Verifying…" bar.
//
// Protocol: the host posts `{ blob, sliceBytes? }`; the worker replies with
// `{ type: "progress", done, total }` messages, then a terminal
// `{ type: "done", hex }` or `{ type: "error", message }`. Content that is no
// Blob comes as `{ piece }` messages, each answered `{ type: "next" }`, and
// ends with `{ piece: null }`.
import type { Sha256WorkerRequest, Sha256WorkerReply } from "./sha256-protocol.ts";
import { Sha256, sha256HexOfBlob } from "./verify.ts";

const post = (message: Sha256WorkerReply) => {
  self.postMessage(message);
};

async function hash({
  blob,
  sliceBytes,
}: Extract<Sha256WorkerRequest, { blob: Blob }>): Promise<void> {
  try {
    const hex = await sha256HexOfBlob(blob, {
      sliceBytes,
      onProgress: (done, total) => {
        post({ type: "progress", done, total });
      },
    });
    post({ type: "done", hex });
  } catch (err) {
    const message =
      err && (typeof err === "object" || typeof err === "function") && "message" in err
        ? err.message
        : undefined;
    post({ type: "error", message: String(message || err) });
  }
}

const pieces = new Sha256();

self.onmessage = (e: MessageEvent<Sha256WorkerRequest>) => {
  if ("blob" in e.data) {
    void hash(e.data);
    return;
  }
  const { piece } = e.data;
  if (piece) {
    pieces.update(piece);
    post({ type: "next" });
  } else post({ type: "done", hex: pieces.digest() });
};
