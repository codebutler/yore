// Chunked file transfer for Wire. Both directions:
//   - Outgoing: handleIncomingRequest reads + slices + streams xfChunk
//     messages with per-peer upload-slot queueing.
//   - Incoming: download() initiates a request; chunks accumulate, are
//     persisted to IDB after every batch (for resume), and assembled on
//     done into a VFS record under /Home/Shared.
//
// Resume: paused downloads are loaded from IDB on bootstrap. A Resume
// click re-issues xfReq with { offset, length } so the uploader streams
// only the missing tail.

import { read as vfsRead, write as vfsWrite, uniqueName } from "../../sdk/system/files.ts";
import * as peerState from "./peer-state.ts";
import * as library from "./library.ts";
import * as partialsDb from "./partials-db.ts";
import * as net from "./net.ts";
import {
  PROTOCOL_VERSION,
  CHUNK_SIZE,
  MAX_FILE_BYTES,
  XF_CHUNK_TIMEOUT_MS,
  UPLOAD_SLOTS,
  newReqId,
} from "./protocol.ts";

// ── State ──────────────────────────────────────────────────────────

interface Sample {
  t: number;
  bytes: number;
}

export interface UploadState {
  reqId: string;
  name: string;
  peerId: string;
  peerPubkey: string | undefined;
  peerScreenName: string;
  total: number;
  sent: number;
  bytesTotal: number;
  bytesSent: number;
  status: string;
  cancelled: boolean;
  samples: Sample[];
  direction: "upload";
  errorCode?: string;
}

export interface DownloadState {
  reqId: string;
  name: string;
  sourcePath: string;
  peerPubkey: string;
  peerScreenName: string;
  hash: string | null;
  expectedSize: number;
  total: number;
  received: number;
  bytesSent: number;
  bytesTotal: number;
  chunks: Map<number, Uint8Array>;
  chunkOrder: number[];
  accumulatedBytes: number;
  status: string;
  savePath: string | null;
  timer: ReturnType<typeof setTimeout> | null;
  samples: Sample[];
  direction: "download";
  errorCode?: string;
  queuePos?: number;
}

interface PendingUpload {
  reqId: string;
  path: string;
  offset: number;
  length: number | null;
  hash: string | undefined;
}

const uploads = new Map<string, UploadState>(); // reqId → upload state
const downloads = new Map<string, DownloadState>(); // reqId → download state
// Pending uploads per peer: array of { reqId, path, offset, length, hash }.
const pendingUploads = new Map<string, PendingUpload[]>(); // peerId → queue
const activeUploads = new Map<string, number>(); // peerId → count
const subs = new Set<(s: ReturnType<typeof snapshot>) => void>();

function notify() {
  for (const fn of subs)
    try {
      fn(snapshot());
    } catch (e) {
      console.warn("[wire/transfer] sub", e);
    }
}

export function subscribe(fn: (s: ReturnType<typeof snapshot>) => void) {
  subs.add(fn);
  fn(snapshot());
  return () => subs.delete(fn);
}

export function snapshot() {
  return {
    uploads: [...uploads.values()],
    downloads: [...downloads.values()],
  };
}

// ── Speed (2-second sliding window) ────────────────────────────────

function pushSample(rec: { samples: Sample[] }, bytes: number) {
  const now = performance.now();
  rec.samples = rec.samples || [];
  rec.samples.push({ t: now, bytes });
  const cutoff = now - 2000;
  while (rec.samples.length) {
    const oldest = rec.samples[0];
    if (!oldest || oldest.t >= cutoff) break;
    rec.samples.shift();
  }
}
export function speedBps(rec: { samples: Sample[] }) {
  if (!rec.samples || rec.samples.length < 2) return 0;
  const first = rec.samples[0];
  const last = rec.samples.at(-1);
  if (!first || !last) return 0;
  const span = last.t - first.t;
  if (span <= 0) return 0;
  const bytes = rec.samples.reduce((s: number, x: { bytes: number }) => s + x.bytes, 0);
  return (bytes * 1000) / span;
}

// ── Materialize bytes from a VFS record ────────────────────────────

async function materializeBytes(rec: { body?: unknown; file?: unknown }) {
  if (rec.body instanceof ArrayBuffer) return new Uint8Array(rec.body);
  if (ArrayBuffer.isView(rec.body))
    return new Uint8Array(rec.body.buffer, rec.body.byteOffset, rec.body.byteLength);
  if (typeof rec.body === "string" && rec.body.startsWith("data:")) {
    const comma = rec.body.indexOf(",");
    if (comma < 0) throw new Error("bad-data-url");
    const head = rec.body.slice(5, comma);
    const isB64 = /;base64/i.test(head);
    const body = rec.body.slice(comma + 1);
    if (isB64) {
      const bin = atob(body);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(body));
  }
  if (typeof rec.body === "string") return new TextEncoder().encode(rec.body);
  if (typeof rec.file === "string") {
    const resp = await fetch(rec.file);
    if (!resp.ok) throw new Error("fetch-" + resp.status);
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new Error("no-body");
}

// ── Outgoing — handle xfReq from a peer ────────────────────────────

export async function handleIncomingRequest(
  payload: { reqId: string; path: string; offset?: number; length?: number; hash?: string },
  peerId: string,
) {
  const reqId = payload?.reqId;
  const path = payload?.path;
  if (!reqId || typeof path !== "string") return;
  if (!library.isPathShared(path)) return sendErr(reqId, peerId, "EFORBIDDEN");

  const offset = Math.max(0, Number(payload.offset) || 0);
  const length = Number(payload.length) || null; // null = whole rest of file

  // Slot check.
  const active = activeUploads.get(peerId) || 0;
  if (active >= UPLOAD_SLOTS) {
    const queue = pendingUploads.get(peerId) || [];
    queue.push({ reqId, path, offset, length, hash: payload.hash });
    pendingUploads.set(peerId, queue);
    try {
      net.send.xfQueued({ v: PROTOCOL_VERSION, reqId, position: queue.length }, peerId);
    } catch {}
    return;
  }
  activeUploads.set(peerId, active + 1);
  try {
    await streamUpload(reqId, peerId, path, offset, length, payload.hash);
  } finally {
    activeUploads.set(peerId, (activeUploads.get(peerId) || 1) - 1);
    pumpQueue(peerId);
  }
}

function pumpQueue(peerId: string) {
  const queue = pendingUploads.get(peerId);
  if (!queue || !queue.length) return;
  const cur = activeUploads.get(peerId) || 0;
  if (cur >= UPLOAD_SLOTS) return;
  const next = queue.shift();
  if (!next) return;
  // Notify the requester that their queued reqId is now starting.
  try {
    net.send.xfQueued({ v: PROTOCOL_VERSION, reqId: next.reqId, position: 0 }, peerId);
  } catch {}
  activeUploads.set(peerId, (activeUploads.get(peerId) || 0) + 1);
  streamUpload(next.reqId, peerId, next.path, next.offset, next.length, next.hash).finally(() => {
    activeUploads.set(peerId, (activeUploads.get(peerId) || 1) - 1);
    pumpQueue(peerId);
  });
}

async function streamUpload(
  reqId: string,
  peerId: string,
  path: string,
  offset: number,
  length: number | null,
  expectedHash: string | undefined,
) {
  let bytes;
  try {
    const rec = await vfsRead(path);
    if (!rec) {
      sendErr(reqId, peerId, "ENOENT");
      return;
    }
    bytes = await materializeBytes(rec);
  } catch {
    sendErr(reqId, peerId, "ENOENT");
    return;
  }

  if (bytes.byteLength > MAX_FILE_BYTES) {
    sendErr(reqId, peerId, "ETOOBIG");
    return;
  }

  // Optional hash verification before streaming.
  if (expectedHash) {
    try {
      const buf = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
      const hex = bytesToHex(new Uint8Array(buf));
      if (hex !== expectedHash) {
        sendErr(reqId, peerId, "EHASH");
        return;
      }
    } catch {}
  }

  const start = Math.min(offset, bytes.byteLength);
  const end = length ? Math.min(start + length, bytes.byteLength) : bytes.byteLength;
  const range = bytes.subarray(start, end);
  const total = Math.max(1, Math.ceil(range.byteLength / CHUNK_SIZE));
  const name = basename(path);

  const up: UploadState = {
    reqId,
    name,
    peerId,
    peerPubkey: peerState.pubkeyFor(peerId) ?? undefined,
    peerScreenName: peerState.get(peerId)?.screenName || "anon",
    total,
    sent: 0,
    bytesTotal: range.byteLength,
    bytesSent: 0,
    status: "transferring",
    cancelled: false,
    samples: [],
    direction: "upload",
  };
  uploads.set(reqId, up);
  notify();

  for (let seq = 0; seq < total; seq++) {
    if (up.cancelled) {
      up.status = "cancelled";
      notify();
      return;
    }
    const sliceStart = seq * CHUNK_SIZE;
    const slice = range.subarray(sliceStart, Math.min(sliceStart + CHUNK_SIZE, range.byteLength));
    const done = seq === total - 1;
    try {
      net.send.xfChunk(
        slice,
        {
          v: PROTOCOL_VERSION,
          reqId,
          seq,
          total,
          done,
        },
        peerId,
      );
    } catch {
      up.status = "failed";
      notify();
      return;
    }
    up.sent = seq + 1;
    up.bytesSent += slice.byteLength;
    pushSample(up, slice.byteLength);
    if ((seq & 7) === 7) await new Promise((r) => setTimeout(r, 0));
    else await Promise.resolve();
    notify();
  }
  up.status = "complete";
  notify();
}

function sendErr(reqId: string, peerId: string, code: string) {
  try {
    net.send.xfErr({ v: PROTOCOL_VERSION, reqId, error: code }, peerId);
  } catch {}
}

// ── Incoming — initiate a download ─────────────────────────────────

export function download({
  peerPubkey,
  peerScreenName,
  path,
  name,
  size,
  hash,
}: {
  peerPubkey: string;
  peerScreenName?: string;
  path: string;
  name: string;
  size?: number;
  hash?: string;
}) {
  const peerId = peerState.peerIdFor(peerPubkey);
  if (!peerId) return null;
  const reqId = newReqId();
  const dl: DownloadState = {
    reqId,
    name,
    sourcePath: path,
    peerPubkey,
    peerScreenName: peerScreenName || peerState.nameFor(peerPubkey),
    hash: hash || null,
    expectedSize: size || 0,
    total: 0,
    received: 0,
    bytesSent: 0, // for the speed sampler (we treat dl bytes the same way)
    bytesTotal: size || 0,
    chunks: new Map(),
    chunkOrder: [],
    accumulatedBytes: 0,
    status: "transferring",
    savePath: null,
    timer: null,
    samples: [],
    direction: "download",
  };
  downloads.set(reqId, dl);
  notify();
  armTimer(dl);
  try {
    net.send.xfReq({ v: PROTOCOL_VERSION, reqId, path, hash: hash || undefined }, peerId);
  } catch {
    dl.status = "failed";
    notify();
  }
  return reqId;
}

function armTimer(dl: DownloadState) {
  if (dl.timer) clearTimeout(dl.timer);
  dl.timer = setTimeout(() => failDownload(dl.reqId, "ETIMEDOUT"), XF_CHUNK_TIMEOUT_MS);
}

// The JSON framing that rides alongside a chunk's binary payload.
interface XfChunkFraming {
  reqId?: string;
  seq?: number;
  total?: number;
  done?: boolean;
}

function asFraming(x: unknown): XfChunkFraming {
  return x && typeof x === "object" ? (x as XfChunkFraming) : {};
}

// Trystero delivers (payload, peerId, meta) where payload is the binary
// chunk bytes and meta carries the JSON framing. Older callers passed
// a single object — accept both for backward compat with any in-flight
// senders mid-upgrade.
export function handleIncomingChunk(payload: unknown, _peerId: string, meta: unknown) {
  const framing = asFraming(meta ?? payload);
  const dl = framing.reqId ? downloads.get(framing.reqId) : undefined;
  if (!dl || dl.status !== "transferring") return;
  const seq = (framing.seq ?? 0) | 0;
  const total = (framing.total ?? 0) | 0;
  const data =
    payload instanceof Uint8Array
      ? payload
      : payload instanceof ArrayBuffer
        ? new Uint8Array(payload)
        : null;
  if (!data) return;

  dl.total = total;
  if (!dl.chunks.has(seq)) {
    dl.chunks.set(seq, data);
    dl.chunkOrder.push(seq);
    dl.accumulatedBytes += data.byteLength;
    dl.received = dl.chunks.size;
    dl.bytesSent += data.byteLength;
    pushSample(dl, data.byteLength);
  }
  armTimer(dl);

  // Persist a snapshot every 8 chunks (or on done) so a crash mid-stream
  // still leaves a resumable record.
  if (framing.done || (dl.received & 7) === 0) {
    void persistPartial(dl);
  }

  if (framing.done && dl.received >= dl.total) {
    finishDownload(dl).catch((e) => {
      console.warn("[wire/transfer] finish failed", e);
      dl.status = "failed";
      notify();
    });
  } else {
    notify();
  }
}

function failDownload(reqId: string, code: string) {
  const dl = downloads.get(reqId);
  if (!dl) return;
  clearTimeout(dl.timer ?? undefined);
  dl.status = code === "EHASH" ? "failed" : "paused";
  dl.errorCode = code;
  void persistPartial(dl);
  notify();
}

export function handleIncomingError(payload: { reqId: string; error: string }, _peerId: string) {
  // Could be a response to either an upload we're streaming or a
  // download we initiated. Look in both maps.
  const dl = downloads.get(payload?.reqId);
  if (dl) {
    clearTimeout(dl.timer ?? undefined);
    dl.status = payload.error === "ECANCELLED" ? "cancelled" : "failed";
    dl.errorCode = payload.error;
    notify();
    return;
  }
  const up = uploads.get(payload?.reqId);
  if (up) {
    up.cancelled = true;
    up.status = payload.error === "ECANCELLED" ? "cancelled" : "failed";
    up.errorCode = payload.error;
    notify();
  }
}

export function handleIncomingQueued(payload: { reqId: string; position: number }) {
  const dl = downloads.get(payload?.reqId);
  if (!dl) return;
  if (payload.position > 0) {
    dl.status = "queued";
    dl.queuePos = payload.position;
  } else {
    dl.status = "transferring";
    dl.queuePos = 0;
    armTimer(dl);
  }
  notify();
}

async function finishDownload(dl: DownloadState) {
  clearTimeout(dl.timer ?? undefined);
  // Assemble bytes in seq order.
  const merged = new Uint8Array(dl.accumulatedBytes);
  let offset = 0;
  const sorted = [...dl.chunks.keys()].sort((a, b) => a - b);
  for (const seq of sorted) {
    const part = dl.chunks.get(seq);
    if (!part) continue;
    merged.set(part, offset);
    offset += part.byteLength;
  }
  // Optional hash verification.
  if (dl.hash) {
    try {
      const buf = await crypto.subtle.digest("SHA-256", merged);
      if (bytesToHex(new Uint8Array(buf)) !== dl.hash) {
        dl.status = "failed";
        dl.errorCode = "EHASH";
        await partialsDb.remove(dl.reqId);
        notify();
        return;
      }
    } catch {}
  }
  // Build the VFS record by kind.
  const ext = (dl.name.split(".").pop() || "").toLowerCase();
  const mime = mimeFor(ext);
  const dataUrl = "data:" + mime + ";base64," + base64FromBytes(merged);
  const target = (await uniqueName("/Home/Shared", dl.name)) as string;
  const savePath = "/Home/Shared/" + target;

  const record = buildRecord(ext, dataUrl, dl);
  record.name = target;
  await vfsWrite(savePath, record);

  dl.savePath = savePath;
  dl.status = "complete";
  dl.chunks.clear();
  await partialsDb.remove(dl.reqId);
  notify();
}

function buildRecord(
  ext: string,
  dataUrl: string,
  dl: { name: string; peerScreenName: string },
): {
  type: string;
  name?: string;
  creator?: string;
  file?: string;
  body?: string;
  title?: string;
  artist?: string;
} {
  const kind = library.kindForExt(ext);
  if (kind === "audio") {
    return {
      type: "music",
      creator: "player",
      file: dataUrl,
      body: dataUrl,
      title: dl.name.replace(/\.[^.]+$/, ""),
      artist: dl.peerScreenName,
    };
  }
  if (kind === "image") return { type: "image", file: dataUrl };
  if (kind === "video") return { type: "movie", file: dataUrl };
  if (kind === "doc" && (ext === "txt" || ext === "md" || ext === "note")) {
    // Decode the data URL back to text for note-style records.
    return { type: "note", body: dl.name.replace(/\.[^.]+$/, "") };
  }
  return { type: "file", file: dataUrl };
}

// ── Cancel ─────────────────────────────────────────────────────────

export function cancelUpload(reqId: string) {
  const up = uploads.get(reqId);
  if (!up) return;
  up.cancelled = true;
  up.status = "cancelled";
  try {
    net.send.xfErr({ v: PROTOCOL_VERSION, reqId, error: "ECANCELLED" }, up.peerId);
  } catch {}
  notify();
}

export function cancelDownload(reqId: string) {
  const dl = downloads.get(reqId);
  if (!dl) return;
  clearTimeout(dl.timer ?? undefined);
  dl.status = "cancelled";
  const peerId = peerState.peerIdFor(dl.peerPubkey);
  if (peerId) {
    try {
      net.send.xfErr({ v: PROTOCOL_VERSION, reqId, error: "ECANCELLED" }, peerId);
    } catch {}
  }
  void partialsDb.remove(reqId);
  notify();
}

export function cancelAll() {
  for (const reqId of uploads.keys()) cancelUpload(reqId);
  for (const reqId of downloads.keys()) cancelDownload(reqId);
  uploads.clear();
  downloads.clear();
  pendingUploads.clear();
  activeUploads.clear();
  notify();
}

export function clearCompleted() {
  for (const [id, u] of uploads)
    if (u.status === "complete" || u.status === "cancelled" || u.status === "failed")
      uploads.delete(id);
  for (const [id, d] of downloads)
    if (d.status === "complete" || d.status === "cancelled" || d.status === "failed")
      downloads.delete(id);
  notify();
}

// ── Resume ─────────────────────────────────────────────────────────

async function persistPartial(dl: DownloadState) {
  if (dl.status === "complete") return;
  try {
    // Snapshot current bytes into a Blob.
    const sorted = [...dl.chunks.keys()].sort((a, b) => a - b);
    const buf = new Uint8Array(dl.accumulatedBytes);
    let off = 0;
    for (const seq of sorted) {
      const part = dl.chunks.get(seq);
      if (!part) continue;
      buf.set(part, off);
      off += part.byteLength;
    }
    const blob = new Blob([buf]);
    await partialsDb.put({
      reqId: dl.reqId,
      peerPubkey: dl.peerPubkey,
      peerScreenName: dl.peerScreenName,
      sourcePath: dl.sourcePath,
      name: dl.name,
      hash: dl.hash || "",
      expectedSize: dl.expectedSize || 0,
      receivedBytes: dl.accumulatedBytes,
      blob,
      updatedAt: Date.now(),
    });
  } catch (e) {
    console.warn("[wire/transfer] persist failed", e);
  }
}

// Called once on bootstrap to surface incomplete downloads from a
// previous session as 'paused' rows in the Transfer tab.
export async function restoreFromIdb() {
  let rows: Awaited<ReturnType<typeof partialsDb.all>>;
  try {
    rows = await partialsDb.all();
  } catch {
    rows = [];
  }
  for (const row of rows) {
    if (downloads.has(row.reqId)) continue;
    const buf = row.blob ? new Uint8Array(await row.blob.arrayBuffer()) : new Uint8Array();
    const dl: DownloadState = {
      reqId: row.reqId,
      name: row.name,
      sourcePath: row.sourcePath,
      peerPubkey: row.peerPubkey,
      peerScreenName: row.peerScreenName,
      hash: row.hash,
      expectedSize: row.expectedSize,
      total: 0,
      received: 0,
      bytesSent: row.receivedBytes,
      bytesTotal: row.expectedSize,
      chunks: new Map([[0, buf]]),
      chunkOrder: [0],
      accumulatedBytes: row.receivedBytes,
      status: "paused",
      savePath: null,
      timer: null,
      samples: [],
      direction: "download",
    };
    downloads.set(row.reqId, dl);
  }
  notify();
}

export function resumeDownload(reqId: string) {
  const dl = downloads.get(reqId);
  if (!dl || dl.status !== "paused") return;
  const peerId = peerState.peerIdFor(dl.peerPubkey);
  if (!peerId) return; // peer offline; user can retry later

  const offset = dl.accumulatedBytes;
  dl.status = "transferring";
  armTimer(dl);
  notify();
  try {
    net.send.xfReq(
      {
        v: PROTOCOL_VERSION,
        reqId,
        path: dl.sourcePath,
        hash: dl.hash || undefined,
        offset,
      },
      peerId,
    );
  } catch {
    dl.status = "failed";
    notify();
  }
}

// ── Utilities ──────────────────────────────────────────────────────

function basename(path: string) {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function bytesToHex(u8: Uint8Array) {
  return Array.from(u8, (b: number) => b.toString(16).padStart(2, "0")).join("");
}

function base64FromBytes(u8: Uint8Array) {
  // Encode in 32 KB slices to avoid arg-count blowups on huge strings.
  const CHUNK = 0x8000;
  let out = "";
  for (let i = 0; i < u8.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + CHUNK)));
  }
  return btoa(out);
}

const MIME_MAP: Record<string, string> = {
  // audio
  mid: "audio/midi",
  midi: "audio/midi",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/mp4",
  wma: "audio/x-ms-wma",
  // image
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  // video
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
  // doc
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/plain",
  note: "text/plain",
  html: "text/html",
  htm: "text/html",
  json: "application/json",
  csv: "text/csv",
};

function mimeFor(ext: string | number) {
  return MIME_MAP[ext] || "application/octet-stream";
}
