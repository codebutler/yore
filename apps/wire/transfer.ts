// Chunked file transfer for Wire. Both directions:
//   - Outgoing: handleIncomingRequest reads + slices + streams xfChunk
//     messages with per-peer upload-slot queueing.
//   - Incoming: download() initiates a request; chunks accumulate, are
//     persisted via VFS openWrite after every batch (for resume), and
//     assembled on done into a VFS record under /Home/Shared.
//
// Resume: paused downloads are loaded from VFS partials on bootstrap. A Resume
// click re-issues xfReq with { offset, length } so the uploader streams
// only the missing tail.

import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { read as vfsRead, write as vfsWrite, uniqueName, folder } from "../../sdk/system/files.ts";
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
  /** The computer the file was asked of, and the connection to it. Nobody
   *  else's bytes are taken. */
  peerId: string | null;
  link: number | null;
  /** Whether that computer had proven to be `peerPubkey`'s. */
  proven: boolean;
  peerScreenName: string;
  hash: string | null;
  expectedSize: number;
  /** The length the sender says the whole file has. */
  size: number | null;
  /** What the finished file was held against: the hash it was found under, or
   *  only its length. */
  checkedBy: "hash" | "size" | null;
  /** Whether it has been asked for: another request gets a number of its own. */
  asked: boolean;
  total: number;
  received: number;
  bytesSent: number;
  bytesTotal: number;
  chunks: Map<number, Uint8Array>;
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
  hash: unknown;
}

interface TransferRun {
  active: boolean;
  retirement: AsyncRetirement;
  returned: Set<Promise<void>>;
  cancellation?: Promise<void>;
}
function newRun(): TransferRun {
  return { active: true, retirement: new AsyncRetirement(), returned: new Set() };
}
let currentRun = newRun();
const downloadRuns = new WeakMap<DownloadState, TransferRun>();
const partialOwners = new Map<string, DownloadState>();
const partialWrites = new WeakMap<DownloadState, Set<Promise<void>>>();
const partialRemovals = new WeakMap<DownloadState, Promise<void>>();
/** The earlier requests whose bytes a download goes on from. Their parts on disk
 *  stay until its own is written whole. */
const partialsBefore = new WeakMap<DownloadState, DownloadState[]>();
function isCurrent(run: TransferRun): boolean {
  return run.active && currentRun === run;
}
function isCurrentDownload(dl: DownloadState, run: TransferRun): boolean {
  return isCurrent(run) && downloads.get(dl.reqId) === dl && dl.status !== "cancelled";
}
function claimDownload(dl: DownloadState, run: TransferRun): void {
  downloadRuns.set(dl, run);
  partialOwners.set(dl.reqId, dl);
  downloads.set(dl.reqId, dl);
}
// Public request/restore completions already have a caller (the net subscriber
// or startup owner). Join them at cancellation without reporting their same
// rejection a second time through a background retirement collector.
function returnedWork(run: TransferRun, completion: Promise<void>): Promise<void> {
  run.returned.add(completion);
  void completion.then(
    () => run.returned.delete(completion),
    () => run.returned.delete(completion),
  );
  return completion;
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

function pushSample(rec: { samples?: Sample[] | null }, bytes: number) {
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
export function speedBps(rec: { samples?: Sample[] | null }) {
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

async function materializeBytes(rec: { body?: unknown; file?: unknown }, run: TransferRun) {
  if (!isCurrent(run)) return null;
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
    if (!isCurrent(run)) return null;
    if (!resp.ok) throw new Error("fetch-" + String(resp.status));
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new Error("no-body");
}

// ── Outgoing — handle xfReq from a peer ────────────────────────────

export function handleIncomingRequest(
  payload:
    | { reqId: string; path: string; offset?: unknown; length?: unknown; hash?: unknown }
    | null
    | undefined,
  peerId: string,
) {
  const run = currentRun;
  return returnedWork(run, receiveRequest(payload, peerId, run));
}

async function receiveRequest(
  payload:
    | { reqId: string; path: string; offset?: unknown; length?: unknown; hash?: unknown }
    | null
    | undefined,
  peerId: string,
  run: TransferRun,
) {
  if (!isCurrent(run)) return;
  const reqId = payload?.reqId;
  const path = payload?.path;
  if (!reqId || typeof path !== "string") return;
  if (!library.isPathShared(path)) {
    sendErr(reqId, peerId, "EFORBIDDEN");
    return;
  }

  const offset = Math.max(0, Number(payload.offset) || 0);
  const length = Number(payload.length) || null; // null = whole rest of file
  if (!isCurrent(run)) return;

  // Slot check.
  const active = activeUploads.get(peerId) || 0;
  if (active >= UPLOAD_SLOTS) {
    const queue = pendingUploads.get(peerId) || [];
    queue.push({ reqId, path, offset, length, hash: payload.hash });
    if (!isCurrent(run)) return;
    pendingUploads.set(peerId, queue);
    try {
      net.send.xfQueued({ v: PROTOCOL_VERSION, reqId, position: queue.length }, peerId);
    } catch {}
    return;
  }
  activeUploads.set(peerId, active + 1);
  try {
    await streamUpload(reqId, peerId, path, offset, length, payload.hash, run);
  } finally {
    if (isCurrent(run)) {
      activeUploads.set(peerId, (activeUploads.get(peerId) || 1) - 1);
      pumpQueue(peerId, run);
    }
  }
}

function pumpQueue(peerId: string, run: TransferRun) {
  if (!isCurrent(run)) return;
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
  if (!isCurrent(run)) return;
  activeUploads.set(peerId, (activeUploads.get(peerId) || 0) + 1);
  const completion = streamUpload(
    next.reqId,
    peerId,
    next.path,
    next.offset,
    next.length,
    next.hash,
    run,
  ).finally(() => {
    if (isCurrent(run)) {
      activeUploads.set(peerId, (activeUploads.get(peerId) || 1) - 1);
      pumpQueue(peerId, run);
    }
  });
  run.retirement.own(completion);
}

async function streamUpload(
  reqId: string,
  peerId: string,
  path: string,
  offset: number,
  length: number | null,
  expectedHash: unknown,
  run: TransferRun,
) {
  if (!isCurrent(run)) return;
  let bytes;
  try {
    const rec = await vfsRead(path);
    if (!isCurrent(run)) return;
    if (await library.isThroughLink(path)) {
      if (isCurrent(run)) sendErr(reqId, peerId, "EFORBIDDEN");
      return;
    }
    bytes = await materializeBytes(rec, run);
    if (!isCurrent(run) || !bytes) return;
  } catch (error) {
    // The active protocol maps read failures to ENOENT. Once its receiver was
    // revoked, retain an admitted native failure through the actual job owner.
    if (!isCurrent(run)) throw error;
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
      if (!isCurrent(run)) return;
      const hex = bytesToHex(new Uint8Array(buf));
      if (hex !== expectedHash) {
        sendErr(reqId, peerId, "EHASH");
        return;
      }
    } catch (error) {
      if (!isCurrent(run)) throw error;
    }
  }

  if (!isCurrent(run)) return;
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
  const wasCancelled = () => up.cancelled;
  uploads.set(reqId, up);
  notify();

  for (let seq = 0; seq < total; seq++) {
    if (!isCurrent(run)) return;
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
          size: bytes.byteLength,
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
    if (!isCurrent(run) || wasCancelled()) return;
    notify();
  }
  if (!isCurrent(run) || wasCancelled()) return;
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
  const run = currentRun;
  if (!isCurrent(run)) return null;
  if (!peerState.peerIdFor(peerPubkey)) return null;
  const reqId = newReqId();
  const dl: DownloadState = {
    reqId,
    name,
    sourcePath: path,
    peerPubkey,
    peerId: null,
    link: null,
    proven: false,
    peerScreenName: peerScreenName || peerState.nameFor(peerPubkey),
    hash: hash || null,
    expectedSize: size || 0,
    size: null,
    checkedBy: null,
    asked: false,
    total: 0,
    received: 0,
    bytesSent: 0, // for the speed sampler (we treat dl bytes the same way)
    bytesTotal: size || 0,
    chunks: new Map(),
    accumulatedBytes: 0,
    status: "transferring",
    savePath: null,
    timer: null,
    samples: [],
    direction: "download",
  };
  claimDownload(dl, run);
  requestFile(dl, run);
  return reqId;
}

/** Whether `peerId` is still the computer the file was asked of. */
function isSource(dl: DownloadState, peerId: string): boolean {
  return dl.peerId === peerId && dl.link !== null && peerState.linkOf(peerId) === dl.link;
}

/** Asks for the file: the computer that has proven to be the person's, at once.
 *  While there is none the download waits for one, or for the user to agree to
 *  the one there is; without either it is paused, and Resume asks again. */
function requestFile(dl: DownloadState, run: TransferRun): void {
  const peerId = peerState.peerIdFor(dl.peerPubkey);
  if (peerId && peerState.mayAsk(peerId, dl.peerPubkey)) {
    sendRequest(dl, run, peerId);
    return;
  }
  dl.status = "proving";
  dl.errorCode = undefined;
  notify();
  void peerState.whereTo(dl.peerPubkey).then(
    (target) => {
      if (!isCurrentDownload(dl, run) || dl.status !== "proving") return;
      if (target) {
        sendRequest(dl, run, target);
        return;
      }
      dl.status = "paused";
      dl.errorCode = "EUNPROVEN";
      run.retirement.own(persistPartial(dl, run));
      notify();
    },
    (error: unknown) => {
      console.warn("[wire/transfer] could not ask about a peer", error);
      if (!isCurrentDownload(dl, run)) return;
      dl.status = "failed";
      notify();
    },
  );
}

/** Asks `peerId` for what is missing. Every request has a number of its own, so
 *  that chunks an earlier one brings late are nobody's. The bytes there are go
 *  on only from where they came from: the computers proven to be the person's,
 *  or the one unproven computer on the same connection. From anybody else the
 *  file begins anew. */
function sendRequest(known: DownloadState, run: TransferRun, peerId: string): void {
  const link = peerState.linkOf(peerId);
  const proven = peerState.isProven(peerId, known.peerPubkey);
  const goesOn = proven ? known.proven : !known.proven && link !== null && known.link === link;
  const dl = known.asked ? askedAgain(known, run, goesOn) : known;
  const offset = dl.accumulatedBytes || undefined;
  dl.asked = true;
  dl.peerId = peerId;
  dl.link = link;
  dl.proven = proven;
  dl.status = "transferring";
  dl.errorCode = undefined;
  armTimer(dl);
  notify();
  if (!isCurrentDownload(dl, run)) return;
  try {
    net.send.xfReq(
      {
        v: PROTOCOL_VERSION,
        reqId: dl.reqId,
        path: dl.sourcePath,
        hash: dl.hash || undefined,
        ...(offset === undefined ? {} : { offset }),
      },
      peerId,
    );
  } catch {
    dl.status = "failed";
    notify();
  }
}

/** Where the bytes of earlier requests are among the chunks: the sender numbers
 *  those of each request from 0. */
const BEFORE = -1;

/** What has arrived, in its order. */
function joined(dl: DownloadState): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(dl.accumulatedBytes);
  let offset = 0;
  for (const seq of [...dl.chunks.keys()].sort((a, b) => a - b)) {
    const part = dl.chunks.get(seq);
    if (!part) continue;
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

/** The same download under a new number, with the bytes there are or without. */
function askedAgain(old: DownloadState, run: TransferRun, goesOn: boolean): DownloadState {
  const kept = goesOn && old.accumulatedBytes ? joined(old) : null;
  const dl: DownloadState = {
    ...old,
    reqId: newReqId(),
    size: null,
    total: 0,
    received: 0,
    bytesSent: kept?.byteLength ?? 0,
    chunks: new Map(kept ? [[BEFORE, kept]] : []),
    accumulatedBytes: kept?.byteLength ?? 0,
    timer: null,
    samples: [],
  };
  clearTimeout(old.timer ?? undefined);
  if (old.peerId && isSource(old, old.peerId)) sendErr(old.reqId, old.peerId, "ECANCELLED");
  downloads.delete(old.reqId);
  claimDownload(dl, run);
  if (kept) {
    partialsBefore.set(dl, [old, ...(partialsBefore.get(old) ?? [])]);
    partialsBefore.delete(old);
    run.retirement.own(persistPartial(dl, run));
  } else run.retirement.own(removePartial(old));
  return dl;
}

function armTimer(dl: DownloadState) {
  const run = downloadRuns.get(dl);
  if (!run || !isCurrentDownload(dl, run)) return;
  if (dl.timer) clearTimeout(dl.timer);
  dl.timer = setTimeout(() => {
    if (isCurrentDownload(dl, run)) failDownload(dl.reqId, "ETIMEDOUT");
  }, XF_CHUNK_TIMEOUT_MS);
}

// The JSON framing that rides alongside a chunk's binary payload.
interface XfChunkFraming {
  reqId?: unknown;
  seq?: unknown;
  total?: unknown;
  done?: unknown;
  size?: unknown;
}

function asFraming(x: unknown): XfChunkFraming {
  return x && typeof x === "object" ? x : {};
}

function nativeInt32(value: unknown): number {
  // The legacy framing ABI uses the native operator's ToNumeric conversion:
  // object numeric hints and Symbol/BigInt failures remain the engine's own.
  return (value as number) | 0;
}

// Trystero delivers (payload, peerId, meta) where payload is the binary
// chunk bytes and meta carries the JSON framing. Older callers passed
// a single object — accept both for backward compat with any in-flight
// senders mid-upgrade.
export function handleIncomingChunk(payload: unknown, peerId: string, meta: unknown) {
  const framing = asFraming(meta ?? payload);
  // Native Map lookup accepts any key. A readonly unknown-key view preserves
  // legacy truthiness, repeated getter reads and key identity without a schema assertion.
  const rowsByKey: ReadonlyMap<unknown, DownloadState> = downloads;
  const dl = framing.reqId ? rowsByKey.get(framing.reqId) : undefined;
  if (!dl || dl.status !== "transferring" || !isSource(dl, peerId)) return;
  const run = downloadRuns.get(dl);
  if (!run || !isCurrentDownload(dl, run)) return;
  const seq = nativeInt32(framing.seq ?? 0);
  const total = nativeInt32(framing.total ?? 0);
  if (!isCurrentDownload(dl, run)) return;
  const data =
    payload instanceof Uint8Array
      ? payload
      : payload instanceof ArrayBuffer
        ? new Uint8Array(payload)
        : null;
  if (!data) return;

  dl.total = total;
  const size = framing.size;
  if (typeof size === "number" && Number.isSafeInteger(size) && size >= 0) {
    dl.size = size;
    dl.bytesTotal = size;
  }
  if (!dl.chunks.has(seq)) {
    dl.chunks.set(seq, data);
    dl.accumulatedBytes += data.byteLength;
    dl.received++;
    dl.bytesSent += data.byteLength;
    pushSample(dl, data.byteLength);
  }
  armTimer(dl);

  // Persist a snapshot every 8 chunks (or on done) so a crash mid-stream
  // still leaves a resumable record.
  if (framing.done || (dl.received & 7) === 0) {
    run.retirement.own(persistPartial(dl, run));
  }

  if (framing.done && dl.received >= dl.total) {
    run.retirement.own(
      finishDownload(dl, run).catch((e: unknown) => {
        console.warn("[wire/transfer] finish failed", e);
        if (isCurrentDownload(dl, run)) {
          dl.status = "failed";
          notify();
        }
      }),
    );
  } else {
    notify();
  }
}

function failDownload(reqId: string, code: string) {
  const dl = downloads.get(reqId);
  if (!dl) return;
  const run = downloadRuns.get(dl);
  if (!run || !isCurrentDownload(dl, run)) return;
  clearTimeout(dl.timer ?? undefined);
  dl.status = code === "EHASH" ? "failed" : "paused";
  dl.errorCode = code;
  run.retirement.own(persistPartial(dl, run));
  notify();
}

export function handleIncomingError(
  payload: { reqId: string; error: string } | null | undefined,
  peerId: string,
) {
  if (!payload || !isCurrent(currentRun)) return;
  // Could be a response to either an upload we're streaming or a
  // download we initiated. Look in both maps.
  const dl = downloads.get(payload.reqId);
  if (dl) {
    if (!isSource(dl, peerId)) return;
    const run = downloadRuns.get(dl);
    if (!run || !isCurrentDownload(dl, run)) return;
    clearTimeout(dl.timer ?? undefined);
    dl.status = payload.error === "ECANCELLED" ? "cancelled" : "failed";
    dl.errorCode = payload.error;
    notify();
    return;
  }
  const up = uploads.get(payload.reqId);
  if (up?.peerId === peerId) {
    up.cancelled = true;
    up.status = payload.error === "ECANCELLED" ? "cancelled" : "failed";
    up.errorCode = payload.error;
    notify();
  }
  const queue = pendingUploads.get(peerId);
  if (queue)
    pendingUploads.set(
      peerId,
      queue.filter((waiting) => waiting.reqId !== payload.reqId),
    );
}

export function handleIncomingQueued(
  payload: { reqId: string; position: number } | null | undefined,
  peerId: string,
) {
  if (!payload) return;
  const dl = downloads.get(payload.reqId);
  if (!dl || !isSource(dl, peerId)) return;
  const run = downloadRuns.get(dl);
  if (!run || !isCurrentDownload(dl, run)) return;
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

async function finishDownload(dl: DownloadState, run: TransferRun) {
  if (!isCurrentDownload(dl, run)) return;
  clearTimeout(dl.timer ?? undefined);
  // Assemble bytes in seq order.
  const merged = joined(dl);
  // Keep crypto's existing best-effort fallback, but a refused hash never
  // becomes an accepted file merely because deleting its partial fails.
  // Only the sender knows the length for certain: a listing may have guessed it.
  let refused = dl.size === null || merged.byteLength === dl.size ? "" : "ESIZE";
  dl.checkedBy = merged.byteLength === (dl.size ?? dl.expectedSize) ? "size" : null;
  if (dl.hash && !refused) {
    try {
      const buf = await crypto.subtle.digest("SHA-256", merged);
      if (!isCurrentDownload(dl, run)) return;
      if (bytesToHex(new Uint8Array(buf)) === dl.hash) dl.checkedBy = "hash";
      else refused = "EHASH";
    } catch (error) {
      if (!isCurrentDownload(dl, run)) throw error;
    }
  }
  if (refused) {
    dl.status = "failed";
    dl.errorCode = refused;
    await removePartial(dl);
    if (isCurrentDownload(dl, run)) notify();
    return;
  }
  if (!isCurrentDownload(dl, run)) return;
  // Build the VFS record by kind.
  const ext = (dl.name.split(".").pop() || "").toLowerCase();
  const mime = mimeFor(ext);
  const dataUrl = "data:" + mime + ";base64," + base64FromBytes(merged);
  const shared = folder("shared");
  const target = await uniqueName(shared, dl.name);
  if (!isCurrentDownload(dl, run)) return;
  const savePath = shared + "/" + target;

  const record = buildRecord(ext, dataUrl, dl);
  record.name = target;
  await vfsWrite(savePath, record);
  if (!isCurrentDownload(dl, run)) return;

  dl.savePath = savePath;
  dl.status = "complete";
  dl.chunks.clear();
  await removePartial(dl);
  if (isCurrentDownload(dl, run)) notify();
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
  if (dl.peerId) {
    try {
      net.send.xfErr({ v: PROTOCOL_VERSION, reqId, error: "ECANCELLED" }, dl.peerId);
    } catch {}
  }
  const run = downloadRuns.get(dl);
  if (run) run.retirement.own(removePartial(dl));
  notify();
}

function removePartial(dl: DownloadState): Promise<void> {
  const existing = partialRemovals.get(dl);
  if (existing) return existing;
  const own = removeStoredPartial(dl);
  const before = partialsBefore.get(dl);
  partialsBefore.delete(dl);
  const completion = before ? Promise.all([own, ...before.map(removePartial)]).then(() => {}) : own;
  partialRemovals.set(dl, completion);
  const release = () => {
    partialRemovals.delete(dl);
  };
  void completion.then(release, release);
  return completion;
}

async function removeStoredPartial(dl: DownloadState): Promise<void> {
  // Keep the original eager delete. Parallel puts already admitted for this
  // row may finish later, so delete once more after those writes retire.
  const writes = [...(partialWrites.get(dl) ?? [])];
  const initial = partialsDb.remove(dl.reqId);
  const failures: unknown[] = [];
  const initialResult = await Promise.allSettled([initial]);
  for (const result of initialResult)
    if (result.status === "rejected") failures.push(result.reason);
  await Promise.allSettled(writes);
  if (writes.length && partialOwners.get(dl.reqId) === dl) {
    try {
      await partialsDb.remove(dl.reqId);
    } catch (error) {
      failures.push(error);
    }
  }
  if (partialOwners.get(dl.reqId) === dl) partialOwners.delete(dl.reqId);
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Wire partial cleanup failed");
}

export function cancelAll(): Promise<void> {
  const run = currentRun;
  if (run.cancellation) return run.cancellation;
  const completion: { resolve?: () => void; reject?: (error: unknown) => void } = {};
  const receipt = new Promise<void>((resolve, reject) => {
    completion.resolve = resolve;
    completion.reject = reject;
  });
  run.cancellation = receipt;
  const resolve = completion.resolve,
    reject = completion.reject;
  if (!resolve || !reject) throw new Error("Wire transfer cancellation was not initialized");
  run.active = false;
  const failures: unknown[] = [];
  for (const reqId of uploads.keys())
    try {
      cancelUpload(reqId);
    } catch (error) {
      failures.push(error);
    }
  for (const reqId of downloads.keys())
    try {
      cancelDownload(reqId);
    } catch (error) {
      failures.push(error);
    }
  uploads.clear();
  downloads.clear();
  pendingUploads.clear();
  activeUploads.clear();
  try {
    notify();
  } catch (error) {
    failures.push(error);
  }
  currentRun = newRun();
  // Returned jobs report through their existing caller; the transfer collector
  // reports only background jobs, avoiding duplicate failures at app shutdown.
  Promise.allSettled(run.returned)
    .then(() => run.retirement.settled())
    .then(
      () => {
        if (failures.length === 1) reject(failures[0]);
        else if (failures.length)
          reject(new AggregateError(failures, "Wire transfer cancellation failed"));
        else resolve();
      },
      (error: unknown) => {
        if (failures.length)
          reject(
            new AggregateError(
              [...failures, error],
              "Wire transfer cancellation and retirement failed",
            ),
          );
        else reject(error);
      },
    );
  return receipt;
}

export function clearCompleted() {
  for (const [id, u] of uploads)
    if (u.status === "complete" || u.status === "cancelled" || u.status === "failed")
      uploads.delete(id);
  for (const [id, d] of downloads)
    if (d.status === "complete" || d.status === "cancelled" || d.status === "failed") {
      downloads.delete(id);
      if (partialOwners.get(id) === d && !partialRemovals.has(d) && !partialWrites.get(d)?.size)
        partialOwners.delete(id);
    }
  notify();
}

// ── Resume ─────────────────────────────────────────────────────────

/** Lets go of the parts `dl` goes on from, once its own has their bytes on disk. */
async function dropPartialsBefore(dl: DownloadState, size: number): Promise<void> {
  if (!partialsBefore.has(dl)) return;
  const stored = await partialsDb.get(dl.reqId).catch(() => null);
  const before = partialsBefore.get(dl);
  if (!before || !stored || stored.blob.size < size) return;
  partialsBefore.delete(dl);
  await Promise.all(before.map(removePartial));
}

async function persistPartial(dl: DownloadState, run: TransferRun) {
  if (!isCurrentDownload(dl, run) || dl.status === "complete") return;
  const size = dl.accumulatedBytes;
  try {
    // Snapshot current bytes into a Blob.
    const blob = new Blob([joined(dl)]);
    const write = partialsDb.put({
      reqId: dl.reqId,
      peerPubkey: dl.peerPubkey,
      proven: dl.proven,
      peerScreenName: dl.peerScreenName,
      sourcePath: dl.sourcePath,
      name: dl.name,
      hash: dl.hash || "",
      expectedSize: dl.expectedSize || 0,
      receivedBytes: dl.accumulatedBytes,
      blob,
      updatedAt: Date.now(),
    });
    let pending = partialWrites.get(dl);
    if (!pending) {
      pending = new Set();
      partialWrites.set(dl, pending);
    }
    pending.add(write);
    const writes = pending;
    const release = () => {
      writes.delete(write);
      if (
        !writes.size &&
        downloads.get(dl.reqId) !== dl &&
        !partialRemovals.has(dl) &&
        partialOwners.get(dl.reqId) === dl
      )
        partialOwners.delete(dl.reqId);
    };
    void write.then(release, release);
    await write;
  } catch (e) {
    console.warn("[wire/transfer] persist failed", e);
    return;
  }
  await dropPartialsBefore(dl, size);
}

// Called once on bootstrap to surface incomplete downloads from a
// previous session as 'paused' rows in the Transfer tab. A startup owner may
// revoke publication without hiding a byte-read rejection already in flight.
export function restoreFromIdb(signal?: AbortSignal): Promise<void> {
  const run = currentRun;
  return returnedWork(run, restorePartials(run, signal));
}

async function restorePartials(run: TransferRun, signal?: AbortSignal) {
  if (signal?.aborted || !isCurrent(run)) return;
  let rows: Awaited<ReturnType<typeof partialsDb.all>>;
  try {
    rows = await partialsDb.all();
  } catch {
    rows = [];
  }
  if (signal?.aborted || !isCurrent(run)) return;
  for (const row of rows) {
    if (signal?.aborted || !isCurrent(run)) return;
    if (downloads.has(row.reqId)) continue;
    const buf = new Uint8Array(await row.blob.arrayBuffer());
    if (signal?.aborted || !isCurrent(run)) return;
    const dl: DownloadState = {
      reqId: row.reqId,
      name: row.name,
      sourcePath: row.sourcePath,
      peerPubkey: row.peerPubkey,
      peerId: null,
      link: null,
      proven: row.proven,
      peerScreenName: row.peerScreenName,
      hash: row.hash,
      expectedSize: row.expectedSize,
      size: null,
      checkedBy: null,
      asked: true,
      total: 0,
      received: 0,
      bytesSent: row.receivedBytes,
      bytesTotal: row.expectedSize,
      chunks: new Map([[BEFORE, buf]]),
      accumulatedBytes: row.receivedBytes,
      status: "paused",
      savePath: null,
      timer: null,
      samples: [],
      direction: "download",
    };
    claimDownload(dl, run);
  }
  notify();
}

export function resumeDownload(reqId: string) {
  const dl = downloads.get(reqId);
  if (!dl || dl.status !== "paused") return;
  const run = downloadRuns.get(dl);
  if (!run || !isCurrentDownload(dl, run)) return;
  if (!peerState.peerIdFor(dl.peerPubkey)) return; // peer offline; user can retry later
  requestFile(dl, run);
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
