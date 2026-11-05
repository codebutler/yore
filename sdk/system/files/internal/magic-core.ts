// Pure core of the libmagic byte sniffer — the batch runner + the mime→kind
// mapping, shared by sdk/system/files/internal/magic-worker.js (production, off-main-thread) and the
// bun tests (which run it directly over the compiled module). Browser-free:
// only the WASI host + MemVfs, both leaf modules.
//
// Detection is the REAL `file`/libmagic 5.45 (vendor/file/file.wasm, embedded
// magic database — see vendor/file/SOURCE.md), not a hand-rolled signature
// table. A batch of byte buffers becomes a single-use MemVfs and TWO `file`
// invocations over a stdin file list (`-b -f -`): one for the human
// description, one for `--mime-type`. Output lines map 1:1 to inputs by
// order (`-b` strips the `path:` prefix; libmagic escapes unprintables, so a
// description never contains a newline).

import { runWasi } from "../../kernel/internal/wasi/host.ts";
import { MemVfs } from "../../kernel/internal/wasi/sync-vfs.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// Head-of-file cap for sniffing. Generous on purpose: ISO9660's magic sits at
// byte 32769, and some formats key on structures tens of KB in. 512 KB per
// file keeps a worst-case 64-file batch at ~32 MB of transient MemVfs.
export const SNIFF_HEAD_BYTES = 512 * 1024;

// libmagic's coarse family → the record-kind vocabulary pc already uses
// (external-drop's import routing, Wire's library rows). Returns null for
// mimes that don't imply a kind (application/octet-stream, inode/x-empty, …).
const ARCHIVE_MIMES = new Set([
  "application/zip",
  "application/gzip",
  "application/x-tar",
  "application/x-bzip2",
  "application/x-xz",
  "application/zstd",
  "application/x-7z-compressed",
  "application/x-rar",
  "application/vnd.rar",
  "application/x-lzip",
  "application/x-compress",
  "application/x-cpio",
  "application/x-archive",
  "application/java-archive",
  "application/x-iso9660-image",
]);

const DOC_MIMES = new Set([
  "application/pdf",
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-shellscript",
  "application/rtf",
  "application/msword",
  "application/postscript",
  "application/vnd.ms-excel",
  "application/vnd.oasis.opendocument.text",
]);

/** @param {string} mime @returns {'audio'|'image'|'video'|'doc'|'archive'|null} */
export function kindForMime(mime: string): "audio" | "image" | "video" | "doc" | "archive" | null {
  if (!mime) return null;
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("text/")) return "doc";
  if (ARCHIVE_MIMES.has(mime)) return "archive";
  if (DOC_MIMES.has(mime)) return "doc";
  if (mime.startsWith("application/vnd.openxmlformats-officedocument.")) return "doc";
  return null;
}

// Mimes that carry no real information — a sniff resolving to one of these is
// reported as null so callers fall back to whatever they already knew
// (browser-supplied mime, extension). "data" is libmagic's shrug.
const NO_INFO_MIMES = new Set(["application/octet-stream", "inode/x-empty"]);

/**
 * Run real libmagic over a batch of byte buffers, synchronously (call this on
 * a worker thread — never the main thread; each run instantiates the wasm
 * fresh and is ~10ms warm).
 *
 * @param {WebAssembly.Module} module compiled vendor/file/file.wasm
 * @param {Uint8Array[]} buffers one head-of-file buffer per input
 * @returns {Array<{ mime: string, description: string, kind: string|null } | null>}
 *   per input: the detection, or null when libmagic learned nothing
 *   (empty file / bare "data").
 */
export function sniffBatchSync(
  module: WebAssembly.Module,
  buffers: Uint8Array[],
): Array<{ mime: string; description: string; kind: string | null } | null> {
  const mem = new MemVfs();
  const names = buffers.map((_, i) => `/f${i}`);
  for (let i = 0; i < buffers.length; i++) {
    // write() creates the node even for a 0-byte buffer, so empty inputs
    // exist and come back as libmagic's "empty" (→ null below).
    const name = names[i];
    const buffer = buffers[i];
    if (name === undefined || buffer === undefined)
      throw new RangeError("Invalid sniff batch index");
    mem.write(name, 0, buffer.subarray(0, SNIFF_HEAD_BYTES));
  }
  const stdinList = enc.encode(names.join("\n") + "\n");
  const run = (extra: string[]) => {
    let out = "";
    runWasi({
      module,
      argv: ["file", "-b", ...extra, "-f", "-"],
      env: {},
      cwd: "/",
      syncVfs: mem,
      stdin: stdinList,
      onStdout: (b) => (out += dec.decode(b, { stream: true })),
      onStderr: () => {},
    });
    return out.split("\n");
  };
  const descriptions = run([]);
  const mimes = run(["--mime-type"]);
  return buffers.map((_, i) => {
    const mime = (mimes[i] || "").trim();
    const description = (descriptions[i] || "").trim();
    if (!mime || NO_INFO_MIMES.has(mime) || description === "data" || description === "empty") {
      return null;
    }
    return { mime, description, kind: kindForMime(mime) };
  });
}
