// Content-addressed version storage — the pure half.
//
// A captured version starts life as a full structured clone of the prior
// record (the write transaction cannot wait on hashing). A background
// packer (user-fs.ts) then splits the snapshot's byte payloads into
// content-defined chunks (fastcdc.ts, in the chunk worker), stores each
// chunk once in the `chunks` store keyed by its SHA-256 with a reference
// count, and rewrites the version as metadata + an ordered list of chunk
// ids per stream. Identical chunks are shared across a file's versions AND
// across files (a copy shares everything). Reads reassemble the payload on
// demand. No diffs are stored — a diff is a view-time thing (sdk/std/diff.ts).
//
// The per-stream chunk list is the unit a future Neighbors sync could
// exchange (send the ids, then only the chunks the other side lacks).
//
// This module owns the shapes and the arithmetic: which fields are streams,
// what a packed row looks like, reference-count deltas, unique-byte sums,
// and reassembly over an injected chunk reader. Headless; bun-tested.

import { payloadSize } from "./versions-policy.ts";

/** Payloads at or under this many bytes stay inline in the version row:
 *  chunking a sticky note buys nothing and costs a chunk row. */
export const INLINE_MAX = 4 * 1024;

/** One chunk of a stream: its id and its STORED (compressed) byte size. */
export interface ChunkRef {
  hash: string;
  bytes: number;
}

/** Where a stream's bytes came from in the record, and how to put them back. */
export type StreamField = "body" | "blob" | "blobs" | "fork";

export interface StreamRef {
  field: StreamField;
  /** A fork's name, or a `blobs` part's index. */
  key?: string | number;
  /** The Blob's type, restored on reassembly. */
  mime?: string;
  /** Raw byte length. */
  size: number;
  chunks: ChunkRef[];
}

/** A byte payload to chunk: a text body or a Blob. */
export interface StreamSource {
  field: StreamField;
  key?: string | number;
  mime?: string;
  value: string | Blob;
}

type Rec = Record<string, unknown>;

function isBlob(v: unknown): v is Blob {
  return typeof Blob !== "undefined" && v instanceof Blob;
}

/** The byte payloads of a snapshot that packing turns into chunk lists. */
export function streamSources(snapshot: Rec): StreamSource[] {
  const out: StreamSource[] = [];
  if (typeof snapshot.body === "string") out.push({ field: "body", value: snapshot.body });
  if (isBlob(snapshot.blob)) {
    out.push({ field: "blob", mime: snapshot.blob.type, value: snapshot.blob });
  }
  if (Array.isArray(snapshot.blobs)) {
    snapshot.blobs.forEach((b, i) => {
      if (isBlob(b)) out.push({ field: "blobs", key: i, mime: b.type, value: b });
    });
  }
  const forks = snapshot.forks;
  if (forks && typeof forks === "object") {
    for (const [name, b] of Object.entries(forks as Rec)) {
      if (isBlob(b)) out.push({ field: "fork", key: name, mime: b.type, value: b });
    }
  }
  return out;
}

/** Whether a snapshot is worth packing (versus staying inline). */
export function shouldPack(snapshot: Rec): boolean {
  return streamSources(snapshot).length > 0 && payloadSize(snapshot as never) > INLINE_MAX;
}

/** The snapshot with its streamed payloads removed (kept alongside `streams`). */
export function stripStreams(snapshot: Rec): Rec {
  const out: Rec = { ...snapshot };
  if (typeof out.body === "string") delete out.body;
  if (isBlob(out.blob)) delete out.blob;
  if (Array.isArray(out.blobs)) delete out.blobs;
  if (out.forks && typeof out.forks === "object") delete out.forks;
  return out;
}

/** How many references each chunk id gets from these streams (a chunk that
 *  occurs twice counts twice). */
export function chunkCounts(streams: readonly StreamRef[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of streams) for (const c of s.chunks) out.set(c.hash, (out.get(c.hash) ?? 0) + 1);
  return out;
}

/**
 * Apply a reference delta to current counts: which chunk rows to write with
 * what count, and which to delete (count reached zero). `current` holds the
 * stored counts of the chunks in `delta` (absent: not stored yet).
 */
export function applyRefDelta(
  current: ReadonlyMap<string, number>,
  delta: ReadonlyMap<string, number>,
): { put: Array<{ hash: string; refs: number; isNew: boolean }>; drop: string[] } {
  const put: Array<{ hash: string; refs: number; isNew: boolean }> = [];
  const drop: string[] = [];
  for (const [hash, d] of delta) {
    const had = current.get(hash);
    const refs = (had ?? 0) + d;
    if (refs <= 0) {
      if (had !== undefined) drop.push(hash);
    } else {
      put.push({ hash, refs, isNew: had === undefined });
    }
  }
  return { put, drop };
}

/** Unique stored bytes referenced by a set of versions' chunk lists. */
export function uniqueBytes(parts: ReadonlyArray<readonly ChunkRef[]>): number {
  const seen = new Map<string, number>();
  for (const list of parts) for (const c of list) seen.set(c.hash, c.bytes);
  let n = 0;
  for (const b of seen.values()) n += b;
  return n;
}

/** All chunk refs of a packed row, flattened (retention's view of it). */
export function flatParts(streams: readonly StreamRef[] | undefined): ChunkRef[] | undefined {
  return streams ? streams.flatMap((s) => s.chunks) : undefined;
}

/**
 * Put a packed snapshot back together. `readChunk` returns a chunk's raw
 * bytes. Text bodies come back as strings, the rest as Blobs of their
 * original type.
 */
export async function unpackSnapshot(
  meta: Rec,
  streams: readonly StreamRef[],
  readChunk: (hash: string) => Promise<Uint8Array>,
): Promise<Rec> {
  const out: Rec = { ...meta };
  const blobs: Blob[] = [];
  const forks: Record<string, Blob> = {};
  for (const s of streams) {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (const c of s.chunks) parts.push((await readChunk(c.hash)) as Uint8Array<ArrayBuffer>);
    const blob = new Blob(parts, s.mime ? { type: s.mime } : undefined);
    if (s.field === "body") out.body = await blob.text();
    else if (s.field === "blob") out.blob = blob;
    else if (s.field === "blobs") blobs[Number(s.key)] = blob;
    else forks[String(s.key)] = blob;
  }
  if (streams.some((s) => s.field === "blobs")) out.blobs = blobs;
  if (streams.some((s) => s.field === "fork")) out.forks = forks;
  return out;
}

/** A stream source's bytes. */
export async function sourceBytes(s: StreamSource): Promise<ArrayBuffer> {
  if (typeof s.value === "string") {
    const b = new TextEncoder().encode(s.value);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }
  return s.value.arrayBuffer();
}

// ── Store-generic steps (user-fs.ts runs them over IndexedDB; the tests
// over memory). Encoding happens BETWEEN the transactions: a transaction
// auto-commits on any await that is not its own request.

/** A stored chunk row. */
export interface ChunkRow {
  hash: string;
  /** Raw byte length. */
  size: number;
  /** Stored bytes (compressed when `enc` is "deflate-raw"). */
  data: ArrayBuffer;
  enc: "deflate-raw" | "raw";
  /** How many stream positions, across every version, name this chunk. */
  refs: number;
}

/** The part of a version row packing reads and writes. */
export interface PackableRow {
  vid: number;
  recordId: string;
  snapshot: Rec;
  streams?: StreamRef[];
  [key: string]: unknown;
}

export interface PackStore {
  getVersion(vid: number): Promise<PackableRow | undefined>;
  putVersion(row: PackableRow): Promise<void>;
  getChunk(hash: string): Promise<ChunkRow | undefined>;
  putChunk(row: ChunkRow): Promise<void>;
  deleteChunk(hash: string): Promise<void>;
}

/** The encoded chunks of each source, as the chunk worker returns them. */
export interface EncodedSource {
  source: StreamSource;
  chunks: Array<{ hash: string; size: number; data: ArrayBuffer; enc: "deflate-raw" | "raw" }>;
}

/**
 * Rewrite a version as chunk lists (inside a transaction). Returns false
 * when there is nothing to do: the version is gone, or already packed.
 */
export async function commitPack(
  store: PackStore,
  vid: number,
  encoded: readonly EncodedSource[],
): Promise<boolean> {
  const row = await store.getVersion(vid);
  if (!row || row.streams) return false;
  const streams: StreamRef[] = encoded.map(({ source, chunks }) => ({
    field: source.field,
    ...(source.key !== undefined ? { key: source.key } : {}),
    ...(source.mime ? { mime: source.mime } : {}),
    size: chunks.reduce((n, c) => n + c.size, 0),
    chunks: chunks.map((c) => ({ hash: c.hash, bytes: c.data.byteLength })),
  }));
  const data = new Map<string, (typeof encoded)[number]["chunks"][number]>();
  for (const e of encoded) for (const c of e.chunks) data.set(c.hash, c);
  const delta = chunkCounts(streams);
  const current = new Map<string, number>();
  const rows = new Map<string, ChunkRow>();
  for (const hash of delta.keys()) {
    const had = await store.getChunk(hash);
    if (had) {
      current.set(hash, had.refs);
      rows.set(hash, had);
    }
  }
  const { put } = applyRefDelta(current, delta);
  for (const p of put) {
    const had = rows.get(p.hash);
    if (had) await store.putChunk({ ...had, refs: p.refs });
    else {
      const c = data.get(p.hash);
      if (!c) throw new Error("Missing encoded data for version chunk " + p.hash);
      await store.putChunk({ hash: p.hash, size: c.size, data: c.data, enc: c.enc, refs: p.refs });
    }
  }
  // A version waiting in a side store (user-fs's pendingPayload) is marked
  // `pending`; packed, it no longer is.
  const { pending: _pending, ...rest } = row;
  await store.putVersion({ ...rest, snapshot: stripStreams(row.snapshot), streams } as PackableRow);
  return true;
}

/** Release a version's chunks before the version row is deleted (inside
 *  the deleting transaction): counts drop, and chunks nobody names go. */
export async function releaseChunks(store: PackStore, streams: readonly StreamRef[] | undefined) {
  if (!streams?.length) return;
  const delta = new Map<string, number>();
  for (const [hash, n] of chunkCounts(streams)) delta.set(hash, -n);
  const current = new Map<string, number>();
  const rows = new Map<string, ChunkRow>();
  for (const hash of delta.keys()) {
    const had = await store.getChunk(hash);
    if (had) {
      current.set(hash, had.refs);
      rows.set(hash, had);
    }
  }
  const { put, drop } = applyRefDelta(current, delta);
  for (const p of put) {
    const row = rows.get(p.hash);
    if (!row) throw new Error("Missing retained version chunk " + p.hash);
    await store.putChunk({ ...row, refs: p.refs });
  }
  for (const hash of drop) await store.deleteChunk(hash);
}
