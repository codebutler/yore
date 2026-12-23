// Net-fs client. Sends `nfsReq` to a peer, awaits `nfsResp` correlated
// by reqId. Owns the pending-request map and a small list/read cache.
//
// Cache TTLs are short (5 s for listings) so the /Neighbors folder feels
// live without hammering the network on every focus event or keystroke.
//
// Requests addressed to our own pubkey route via the network layer's
// SELF target (same pattern as net-web/client.ts) so browsing
// /Neighbors/<me> exercises the full host path without a special case.
//
// What this desktop has open on each peer — "/" while connected (its share
// list) and each mounted share's root — is tracked here (watchOpen /
// watchClose): a peer's change event for anything else is dropped, and
// closing tells the peer to stop sending them (KIND_UNWATCH). A peer that
// predates KIND_UNWATCH answers it EINVAL and keeps sending until we leave;
// dropping those events here is what keeps that pairing correct.

import { getActions, findByPeerId, findPeerByPubkey } from "./lobby.ts";
import { getIdentitySync } from "../identity.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { base64ToBytes, bytesToBase64 } from "../../../std/internal/base64.ts";
import { YoreError } from "../../../std/errors.ts";
import type { ThumbnailAsk } from "../../files/internal/file-thumbnail.ts";
import {
  KIND_LIST,
  KIND_STAT,
  KIND_READ,
  KIND_BYTES,
  KIND_WRITE,
  KIND_PUT,
  MAX_BYTES,
  MAX_FILE_BYTES,
  MAX_PART_BYTES,
  PUT_TIMEOUT_MS,
  KIND_UNWATCH,
  KIND_THUMBNAIL,
  THUMBNAIL_TIMEOUT_MS,
  PROTOCOL_VERSION,
  REQ_TIMEOUT_MS,
  newReqId,
} from "./protocol.ts";
import { OpenFolders } from "./watch-table.ts";
import { ThumbnailClient } from "./client-thumbnails.ts";

const LIST_TTL_MS = 5000;
const STAT_TTL_MS = 5000;
const READ_CACHE_MAX = 32;

// The correlated response envelope host.js sends back.
interface NfsResp {
  ok: boolean;
  error?: string;
  data?: unknown;
  reqId?: unknown;
}

// reqId → { resolve, timer }
const pending = new Map<
  unknown,
  {
    pubkey: string;
    target: string | typeof SELF;
    resolve: (resp: NfsResp) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
// "${pubkey}|${path}" → { data, ts }
const listCache = new Map<string, { data: unknown[]; ts: number }>();
const statCache = new Map<string, { data: unknown; ts: number }>();
// LRU. Map preserves insertion order; we delete-and-set on hit.
const readCache = new Map<string, { data: unknown; ts: number }>();

// Host-relative folders open on each peer ("/" and share roots).
const open = new OpenFolders();
// Hears a connected peer's share list changing (an event for "/").
const shareListListeners = new Set<(pubkey: string) => void>();

let started = false;

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvResp((payload, peerId) => {
    if (!payload || typeof payload !== "object") return;
    const resp = payload as NfsResp;
    const entry = pending.get(resp.reqId);
    if (!entry) return; // late / unmatched
    // Only from whom it was asked, who is still proven to be that computer.
    if (peerId !== entry.target) return;
    if (peerId !== SELF && findByPeerId(peerId)?.pubkey !== entry.pubkey) return;
    clearTimeout(entry.timer);
    pending.delete(resp.reqId);
    entry.resolve(resp);
  });
  actions.recvEvt(handleEvent);
  started = true;
}

export function stop() {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.resolve({ ok: false, error: "ECANCELLED" });
  }
  pending.clear();
  open.clear();
  listCache.clear();
  statCache.clear();
  readCache.clear();
  thumbnails.clear();
  started = false;
}

export function evictForPubkey(pubkey: string) {
  const prefix = pubkey + "|";
  for (const k of Array.from(listCache.keys())) if (k.startsWith(prefix)) listCache.delete(k);
  for (const k of Array.from(statCache.keys())) if (k.startsWith(prefix)) statCache.delete(k);
  for (const k of Array.from(readCache.keys())) if (k.startsWith(prefix)) readCache.delete(k);
  thumbnails.forget(pubkey);
}

/**
 * Map an app pubkey to a Trystero send target.
 * Returns SELF for our own key, a peerId string when known, or null if offline.
 */
export function resolvePeer(pubkey: string): string | typeof SELF | null {
  const self = getIdentitySync();
  if (self && pubkey === self.pubkey) return SELF;
  return findPeerByPubkey(pubkey);
}

function sendAndWait(
  pubkey: string,
  body: { kind: string; path: string; payload?: unknown },
  timeoutMs = REQ_TIMEOUT_MS,
): Promise<NfsResp> {
  // Own-pubkey requests loop back through the host handler via SELF —
  // the same req→serve→resp path a remote peer would take.
  const target = resolvePeer(pubkey);
  if (!target) return Promise.resolve({ ok: false, error: "EOFFLINE" });
  const actions = getActions();
  if (!actions) return Promise.resolve({ ok: false, error: "EOFFLINE" });

  const reqId = newReqId();
  const req = { ...body, v: PROTOCOL_VERSION, reqId };
  return new Promise<NfsResp>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(reqId);
      resolve({ ok: false, error: "ETIMEDOUT" });
    }, timeoutMs);
    pending.set(reqId, { pubkey, target, resolve, timer });
    try {
      // Fabric's wrappedSend catches native send rejection; the response owns settlement.
      // oxlint-disable-next-line typescript/no-floating-promises
      actions.sendReq(req, target);
    } catch {
      clearTimeout(timer);
      pending.delete(reqId);
      resolve({ ok: false, error: "ESEND" });
    }
  });
}

// ── Public API ──────────────────────────────────────────────────────

/** Marks a folder of a peer open ("/" when connecting, a share's root when
 *  mounting): its change events are let through from now on. */
export function watchOpen(pubkey: string, path: string) {
  open.add(pubkey, path);
}

/** Closes what watchOpen opened, and everything below it ("/": all of the
 *  peer), tells the peer to stop pushing it, and drops what is cached for it.
 *  Best effort: a peer that is gone or predates KIND_UNWATCH is not asked
 *  again. */
export async function watchClose(pubkey: string, path: string) {
  open.remove(pubkey, path);
  evictPath(pubkey, path);
  await sendAndWait(pubkey, { kind: KIND_UNWATCH, path });
}

/** Hears a connected peer telling us its share list changed. */
export function onShareListChange(fn: (pubkey: string) => void): () => void {
  shareListListeners.add(fn);
  return () => shareListListeners.delete(fn);
}

const thumbnails = new ThumbnailClient({
  connection: resolvePeer,
  send: (pubkey, path, px) =>
    sendAndWait(pubkey, { kind: KIND_THUMBNAIL, path, payload: { px } }, THUMBNAIL_TIMEOUT_MS),
});

/** The small picture a peer makes of one of its files, or null when that file
 *  has none. Rejects when it cannot be had now (see client-thumbnails.ts). */
export function thumbnail(pubkey: string, remotePath: string, ask: ThumbnailAsk) {
  return thumbnails.get(pubkey, remotePath, ask);
}

export async function list(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  const hit = listCache.get(key);
  if (hit && Date.now() - hit.ts < LIST_TTL_MS) return hit.data;
  const resp = await sendAndWait(pubkey, { kind: KIND_LIST, path: remotePath });
  if (!resp.ok) throw new YoreError(`Unable to list ${remotePath}`, resp.error || "EIO");
  const data: unknown[] = Array.isArray(resp.data) ? resp.data : [];
  // Watches usually evict bodies on a change push. A refreshed listing must
  // also invalidate them: polling is the fallback when that push is missed.
  if (hit) {
    const next = new Map(
      data
        .filter(
          (value): value is { path: string; modifiedAt?: number } =>
            !!value &&
            typeof value === "object" &&
            typeof (value as { path?: unknown }).path === "string",
        )
        .map((entry) => [entry.path, entry.modifiedAt]),
    );
    for (const value of hit.data) {
      if (!value || typeof value !== "object") continue;
      const entry = value as { path?: string; modifiedAt?: number };
      if (
        typeof entry.path === "string" &&
        (!next.has(entry.path) || next.get(entry.path) !== entry.modifiedAt)
      ) {
        readCache.delete(pubkey + "|" + entry.path);
        statCache.delete(pubkey + "|" + entry.path);
      }
    }
  }
  listCache.set(key, { data, ts: Date.now() });
  return data;
}

export async function stat(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  const hit = statCache.get(key);
  if (hit && Date.now() - hit.ts < STAT_TTL_MS) return hit.data;
  const resp = await sendAndWait(pubkey, { kind: KIND_STAT, path: remotePath });
  if (!resp.ok) {
    if (resp.error === "ENOENT") {
      statCache.set(key, { data: null, ts: Date.now() });
      return null;
    }
    throw new YoreError(`Unable to inspect ${remotePath}`, resp.error || "EIO");
  }
  statCache.set(key, { data: resp.data, ts: Date.now() });
  return resp.data;
}

export async function read(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  const hit = readCache.get(key);
  if (hit) {
    // LRU touch.
    readCache.delete(key);
    readCache.set(key, hit);
    return hit.data;
  }
  const resp = await sendAndWait(pubkey, { kind: KIND_READ, path: remotePath });
  if (!resp.ok) throw new YoreError(`Unable to read ${remotePath}`, resp.error || "EIO");
  readCache.set(key, { data: resp.data, ts: Date.now() });
  if (readCache.size > READ_CACHE_MAX) {
    const oldest = readCache.keys().next().value;
    if (oldest !== undefined) readCache.delete(oldest);
  }
  return resp.data;
}

/** Some of a file's bytes, and what the whole file is at that moment. */
export interface FilePart {
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** How long the whole file is; null when the peer does not say. */
  readonly size: number | null;
  readonly modifiedAt: number | null;
}

const numberOr = (value: unknown) => (typeof value === "number" ? value : null);

/** Part of a file: up to `count` (at most MAX_PART_BYTES) of its bytes from
 *  `at`. Null when the peer can only give files whole (`read`). */
export async function readPart(
  pubkey: string,
  remotePath: string,
  at: number,
  count: number,
): Promise<FilePart | null> {
  const payload = { at, count };
  const resp = await sendAndWait(pubkey, { kind: KIND_BYTES, path: remotePath, payload });
  if (!resp.ok) {
    if (resp.error === "EINVAL") return null;
    throw new YoreError(`Unable to read ${remotePath}`, resp.error || "EIO");
  }
  const { bytes, size, modifiedAt } = (resp.data ?? {}) as Record<string, unknown>;
  // Not more than was asked for, whatever it sends.
  if (typeof bytes !== "string" || bytes.length > Math.ceil(count / 3) * 4)
    throw new YoreError(`Unable to read ${remotePath}`, "EIO");
  return { bytes: base64ToBytes(bytes), size: numberOr(size), modifiedAt: numberOr(modifiedAt) };
}

export async function write(pubkey: string, remotePath: string, record: Record<string, unknown>) {
  const resp = await sendAndWait(pubkey, {
    kind: KIND_WRITE,
    path: remotePath,
    payload: record,
  });
  if (!resp.ok) throw new YoreError(whyNot(remotePath, resp.error, 0), resp.error || "EIO");
  invalidateNew(pubkey, remotePath);
  return resp.data;
}

// Bust the parent listing so the new file shows up on the next refresh, and
// the file, which was known not to be there until now.
function invalidateNew(pubkey: string, remotePath: string) {
  invalidate(pubkey, remotePath.slice(0, remotePath.lastIndexOf("/")) || "/");
  invalidate(pubkey, remotePath);
}

/** What a file is that is sent in pieces. */
export interface PutFile {
  readonly type: string;
  readonly mime?: string;
  readonly creator?: string;
  /** Its bytes are the words of a file of this type. */
  readonly text?: boolean;
  /** How long it is; null for a file that grows. */
  readonly size: number | null;
}

/** A file on its way to a peer. */
export interface Put {
  /** Sends what comes next, `at` bytes into the file (any length). */
  piece(at: number, bytes: Uint8Array): Promise<void>;
  /** All of it is sent; how long the peer says it is there. */
  end(size: number): Promise<number>;
  /** Gives it up. */
  drop(): Promise<void>;
}

/** A peer forgets a file when nothing comes for a minute. */
const PUT_ALIVE_MS = 20_000;

/** Why a peer did not take a file so long. */
function whyNot(path: string, code: string | undefined, long: number): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (code === "EFBIG" && long <= MAX_FILE_BYTES)
    return `“${name}” was not sent: that computer takes files of over ${String(MAX_BYTES / 1024 ** 2)} MB only from people it knows`;
  if (code === "ENOSPC") return `“${name}” was not sent: that computer has no more room for it`;
  return `Unable to write ${path}`;
}

/** Begins a new file at a peer, to be sent in pieces. Null when the peer takes
 *  files only whole (`write`). */
export async function openPut(
  pubkey: string,
  remotePath: string,
  { size, ...file }: PutFile,
): Promise<Put | null> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const ask = (payload: object) =>
    sendAndWait(
      pubkey,
      { kind: KIND_PUT, path: remotePath, payload: { id, ...payload } },
      PUT_TIMEOUT_MS,
    );
  const says = size === null ? { grows: true } : { size };
  const begun = await ask({ at: 0, bytes: "", ...file, ...says });
  // Nothing in this request is wrong: the peer does not know it.
  if (!begun.ok && begun.error === "EINVAL") return null;
  let over = false;
  let alive: ReturnType<typeof setTimeout> | undefined;
  const busy = () => {
    clearTimeout(alive);
    alive = undefined;
  };
  const held = (resp: NfsResp, long = size ?? 0) => {
    if (resp.ok) return (resp.data ?? {}) as { at?: unknown; size?: unknown };
    over = true;
    busy();
    // Also when it was only the answer that got lost: the peer lets go of it.
    if (resp.error === "ETIMEDOUT") void ask({ at: 0, bytes: "", drop: true });
    throw new YoreError(whyNot(remotePath, resp.error, long), resp.error || "EIO");
  };
  const wait = (at: number) => {
    busy();
    const mine = setTimeout(() => {
      // An error of this one comes with the next piece. One may have been begun
      // since, and then the file is longer than this knows.
      void ask({ at, bytes: "" }).then((resp) => {
        if (resp.ok && alive === mine) wait(at);
      });
    }, PUT_ALIVE_MS);
    alive = mine;
  };
  held(begun);
  invalidateNew(pubkey, remotePath);
  wait(0);
  return {
    async piece(at, bytes) {
      busy();
      for (let sent = 0; sent < bytes.length; ) {
        const part = bytes.subarray(sent, sent + MAX_PART_BYTES);
        const answer = held(
          await ask({ at: at + sent, bytes: bytesToBase64(part) }),
          at + sent + part.length,
        );
        sent += part.length;
        if (answer.at !== at + sent)
          throw new YoreError(`${remotePath} did not arrive whole`, "EIO");
      }
      wait(at + bytes.length);
    },
    async end(total) {
      busy();
      const answer = held(await ask({ at: total, bytes: "", end: true, size: total }), total);
      over = true;
      invalidateNew(pubkey, remotePath);
      if (typeof answer.size !== "number")
        throw new YoreError(`${remotePath} did not arrive`, "EIO");
      return answer.size;
    },
    async drop() {
      busy();
      if (over) return;
      over = true;
      await ask({ at: 0, bytes: "", drop: true });
      invalidateNew(pubkey, remotePath);
    },
  };
}

// Bust local caches so the next call refetches. Used after a successful
// write so the new file becomes visible on the next list/stat.
export function invalidate(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  listCache.delete(key);
  statCache.delete(key);
  readCache.delete(key);
}

export function evictPath(pubkey: string, remotePath: string) {
  const exact = pubkey + "|" + remotePath;
  const prefix = exact === pubkey + "|/" ? exact : exact + "/";
  for (const cache of [listCache, statCache, readCache]) {
    for (const key of Array.from(cache.keys())) {
      if (key === exact || key.startsWith(prefix)) cache.delete(key);
    }
  }
}

async function handleEvent(payload: unknown, peerId: string | typeof SELF) {
  if (!payload || typeof payload !== "object") return;
  const event = payload as { v?: unknown; t?: unknown; dir?: unknown; kind?: unknown };
  if (
    event.v !== PROTOCOL_VERSION ||
    event.t !== "chg" ||
    typeof event.dir !== "string" ||
    typeof event.kind !== "string"
  )
    return;
  const identity = getIdentitySync();
  const sender =
    peerId === SELF
      ? identity && { pubkey: identity.pubkey, hostname: identity.hostname }
      : findByPeerId(peerId);
  if (!sender) return;
  // Only what is open here: a share that is not mounted (or a peer we are
  // not connected to) is not ours to hear about, whatever the peer sends.
  if (!open.hears(sender.pubkey, event.dir)) return;
  evictPath(sender.pubkey, event.dir);
  if (event.dir === "/") for (const fn of shareListListeners) fn(sender.pubkey);
  const { folderNameForPubkey } = await import("../../neighbors.ts");
  const folderName = folderNameForPubkey(sender.pubkey);
  if (!folderName) return;
  const { invalidate: vfsInvalidate } = await import("../../files/internal/changes.ts");
  vfsInvalidate("/Neighbors/" + folderName + (event.dir === "/" ? "" : event.dir), {
    kind: "remote-change",
  });
}
