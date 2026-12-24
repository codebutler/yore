import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
import { isUnknownArray } from "../../../std/array.ts";
import type { UserFsInventory } from "./user-fs-inventory.ts";

/** A streamable VFS-only section. Each Blob is split into bounded chunks;
 * the final hash chains every preceding line in order. */
export const USER_FS_TRANSFER_SCHEMA = 1;
const CHUNK_SIZE = 256 * 1024;
const MAX_CHUNK_BASE64_LENGTH = Math.ceil(CHUNK_SIZE / 3) * 4;
const MAX_LINE_LENGTH = 64 * 1024 * 1024;
const encoder = new TextEncoder();

type Encoded =
  | ["null"]
  | ["undefined"]
  | ["boolean", boolean]
  | ["number", number | "-0"]
  | ["string", string]
  | ["blob", number, string, number, number]
  | ["array", Encoded[]]
  | ["object" | "object-null", [string, Encoded][]];
type EntryKind = "record" | "version" | "session" | "state";
type Counts = { records: number; versions: number; sessions: number; states: number };
type BlobDefinition = { mime: string; size: number; chunks: number };

export type UserFsTransferItem =
  | { kind: "head"; counts: Counts }
  | { kind: EntryKind; value: unknown }
  | { kind: "end"; counts: Counts; sha256: string };

function safeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function base64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(pieces.join(""));
}

function unbase64(value: unknown): Uint8Array {
  if (typeof value === "string" && value.length > MAX_CHUNK_BASE64_LENGTH)
    throw new TypeError("VFS transfer Blob chunk is too large");
  if (
    typeof value !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    throw new TypeError("Invalid VFS transfer bytes");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeValue(value: unknown, blobs: Blob[], seen: Set<object>, depth = 0): Encoded {
  if (depth > 128) throw new TypeError("VFS transfer value is too deep");
  if (value === null) return ["null"];
  if (value === undefined) return ["undefined"];
  if (typeof value === "boolean") return ["boolean", value];
  if (typeof value === "string") return ["string", value];
  if (typeof value === "number" && Number.isFinite(value))
    return ["number", Object.is(value, -0) ? "-0" : value];
  if (typeof value !== "object") throw new TypeError("Unsupported VFS transfer value");
  if (typeof File !== "undefined" && value instanceof File)
    throw new TypeError("VFS File objects require an explicit native metadata codec");
  if (value instanceof Blob) {
    if (!Number.isSafeInteger(value.size)) throw new TypeError("VFS Blob is too large");
    const id = blobs.length;
    blobs.push(value);
    return ["blob", id, value.type, value.size, Math.ceil(value.size / CHUNK_SIZE)];
  }
  if (seen.has(value)) throw new TypeError("VFS transfer value is cyclic or shared");
  seen.add(value);
  if (isUnknownArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      throw new TypeError("Unsupported VFS transfer array shape");
    const values: Encoded[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor))
        throw new TypeError("Unsupported VFS transfer array shape");
      values.push(encodeValue(descriptor.value, blobs, seen, depth + 1));
    }
    return ["array", values];
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Unsupported VFS transfer object type");
  if (Reflect.ownKeys(value).length !== Object.keys(value).length)
    throw new TypeError("VFS transfer object has hidden or symbolic properties");
  const entries: [string, Encoded][] = [];
  for (const key of Object.keys(value).sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor))
      throw new TypeError("VFS transfer value has an accessor");
    entries.push([key, encodeValue(descriptor.value, blobs, seen, depth + 1)]);
  }
  return [prototype === null ? "object-null" : "object", entries];
}

function canonicalLedgerRow(value: unknown): unknown {
  const blobs: Blob[] = [];
  encodeValue(value, blobs, new Set());
  if (blobs.length) throw new TypeError("VFS session and version state cannot contain Blob data");
  // Native ledger rows use JSON; omit optional undefined fields now so the
  // staged read-back has the same representation as the browser export.
  return JSON.parse(JSON.stringify(value));
}

function inspectEncoded(value: unknown, blobs: BlobDefinition[], depth = 0): void {
  if (depth > 128 || !isUnknownArray(value)) throw new TypeError("Invalid VFS transfer value");
  const [tag, data] = value;
  if ((tag === "null" || tag === "undefined") && value.length === 1) return;
  if (tag === "boolean" && value.length === 2 && typeof data === "boolean") return;
  if (
    tag === "number" &&
    value.length === 2 &&
    (data === "-0" || (typeof data === "number" && Number.isFinite(data)))
  )
    return;
  if (tag === "string" && value.length === 2 && typeof data === "string") return;
  if (tag === "blob" && value.length === 5) {
    const [, id, mime, size, chunks] = value;
    if (
      id !== blobs.length ||
      typeof mime !== "string" ||
      !safeCount(size) ||
      !safeCount(chunks) ||
      chunks !== Math.ceil(size / CHUNK_SIZE)
    )
      throw new TypeError("Invalid VFS transfer Blob description");
    blobs.push({ mime, size, chunks });
    return;
  }
  if (tag === "array" && value.length === 2 && isUnknownArray(data)) {
    for (const part of data) inspectEncoded(part, blobs, depth + 1);
    return;
  }
  if ((tag === "object" || tag === "object-null") && value.length === 2 && isUnknownArray(data)) {
    let previous: string | null = null;
    for (const entry of data) {
      if (
        !isUnknownArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        (previous !== null && entry[0] <= previous)
      )
        throw new TypeError("Invalid VFS transfer object entry");
      previous = entry[0];
      inspectEncoded(entry[1], blobs, depth + 1);
    }
    return;
  }
  throw new TypeError("Invalid VFS transfer value");
}

function decodeValue(value: Encoded, blobs: Blob[], depth = 0): unknown {
  if (depth > 128) throw new TypeError("VFS transfer value is too deep");
  const [tag, data] = value;
  if (tag === "null") return null;
  if (tag === "undefined") return undefined;
  if (tag === "boolean" || tag === "string") return data;
  if (tag === "number") return data === "-0" ? -0 : data;
  if (tag === "blob") return blobs[data];
  if (tag === "array") return data.map((part) => decodeValue(part, blobs, depth + 1));
  const output: Record<string, unknown> =
    tag === "object-null" ? (Object.create(null) as Record<string, unknown>) : {};
  for (const [key, part] of data)
    Object.defineProperty(output, key, {
      value: decodeValue(part, blobs, depth + 1),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  return output;
}

async function hash(previous: string, line: string): Promise<string> {
  const bytes = encoder.encode(`${previous}\n${line}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function validatedCounts(value: unknown): Counts {
  if (!value || typeof value !== "object" || isUnknownArray(value))
    throw new TypeError("Invalid VFS transfer counts");
  const counts = value as Partial<Counts>;
  if (
    !safeCount(counts.records) ||
    !safeCount(counts.versions) ||
    !safeCount(counts.sessions) ||
    !safeCount(counts.states)
  )
    throw new TypeError("Invalid VFS transfer counts");
  return counts as Counts;
}

/** Produce one line at a time, reading no more than one Blob chunk at once. */
export async function* exportUserFsTransfer(
  inventory: UserFsInventory,
): AsyncGenerator<Uint8Array> {
  const counts: Counts = {
    records: inventory.headers.length,
    versions: inventory.versionIds.length,
    sessions: inventory.sessions.length,
    states: inventory.states.length,
  };
  let chain = "";
  const line = async (payload: unknown) => {
    const json = JSON.stringify(payload);
    if (json.length > MAX_LINE_LENGTH) throw new Error("VFS transfer line is too large");
    chain = await hash(chain, json);
    return encoder.encode(`${json}\n`);
  };
  yield await line(["head", USER_FS_TRANSFER_SCHEMA, counts]);
  const actual: Counts = { records: 0, versions: 0, sessions: 0, states: 0 };
  const entries = async function* (kind: EntryKind, values: AsyncIterable<unknown>) {
    for await (const value of values) {
      const blobs: Blob[] = [];
      const encoded = encodeValue(value, blobs, new Set());
      yield await line([kind, encoded]);
      for (let id = 0; id < blobs.length; id++) {
        const blob = checkedInvariant(blobs[id], "required blobs[id]");
        for (let offset = 0, index = 0; offset < blob.size; offset += CHUNK_SIZE, index++) {
          const bytes = new Uint8Array(await blob.slice(offset, offset + CHUNK_SIZE).arrayBuffer());
          yield await line(["chunk", id, index, base64(bytes)]);
        }
      }
      actual[`${kind}s` as keyof Counts]++;
    }
  };
  yield* entries("record", inventory.records());
  yield* entries(
    "version",
    (async function* () {
      for await (const version of inventory.versions()) {
        // Older IDB rows may omit these optional keys. SQLite's history reader
        // returns them as undefined, so make that representation canonical.
        yield {
          ...version,
          session: version.session,
          reason: version.reason,
          label: version.label,
        };
      }
    })(),
  );
  yield* entries(
    "session",
    // Keep asynchronous iteration/scheduling at the transfer boundary, even for in-memory rows.
    // eslint-disable-next-line typescript/require-await
    (async function* () {
      for (const session of inventory.sessions) yield canonicalLedgerRow(session);
    })(),
  );
  yield* entries(
    "state",
    // Keep the same asynchronous iterator contract as records and sessions.
    // eslint-disable-next-line typescript/require-await
    (async function* () {
      for (const state of inventory.states) yield canonicalLedgerRow(state);
    })(),
  );
  if (
    Object.keys(counts).some((key) => counts[key as keyof Counts] !== actual[key as keyof Counts])
  )
    throw new Error("VFS changed during transfer");
  await inventory.verifyUnchanged();
  yield encoder.encode(`${JSON.stringify(["end", actual, chain])}\n`);
}

async function* lines(source: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  for await (const chunk of source) {
    pending += decoder.decode(chunk, { stream: true });
    if (pending.length > MAX_LINE_LENGTH + chunk.length)
      throw new TypeError("VFS transfer line is too large");
    for (let newline = pending.indexOf("\n"); newline >= 0; newline = pending.indexOf("\n")) {
      const line = pending.slice(0, newline);
      if (line.length > MAX_LINE_LENGTH) throw new TypeError("VFS transfer line is too large");
      yield line;
      pending = pending.slice(newline + 1);
    }
  }
  pending += decoder.decode();
  if (pending) throw new TypeError("VFS transfer ends in an incomplete line");
}

/** Validate the hash and every Blob chunk before yielding a logical row.
 * Callers must keep a staging root until this generator reaches `end`. */
export async function* parseUserFsTransfer(
  source: AsyncIterable<Uint8Array>,
  /** `maxBlobBytes`: refuses a larger Blob before any of it is read, for a
   *  source that may be anybody's. */
  options: { readonly maxBlobBytes?: number } = {},
): AsyncGenerator<UserFsTransferItem> {
  let chain = "";
  let expected: Counts | null = null;
  const actual: Counts = { records: 0, versions: 0, sessions: 0, states: 0 };
  const order: EntryKind[] = ["record", "version", "session", "state"];
  let phase = 0;
  let ended = false;
  let pending: {
    kind: EntryKind;
    value: Encoded;
    defs: BlobDefinition[];
    parts: Uint8Array[][];
    blob: number;
    index: number;
  } | null = null;
  const finish = () => {
    const current = pending;
    if (!current) return null;
    const blobs = current.defs.map((definition, id) => {
      const parts = current.parts[id];
      if (!parts) throw new TypeError("VFS transfer Blob parts are missing");
      const size = parts.reduce((total, bytes) => total + bytes.length, 0);
      if (size !== definition.size) throw new TypeError("VFS transfer Blob size mismatch");
      return new Blob(
        // unbase64 allocated each part with an exact-sized ArrayBuffer.
        parts.map((part) => part.buffer as ArrayBuffer),
        { type: definition.mime },
      );
    });
    const result = { kind: current.kind, value: decodeValue(current.value, blobs) };
    actual[`${current.kind}s` as keyof Counts]++;
    pending = null;
    return result;
  };
  for await (const raw of lines(source)) {
    if (ended) throw new TypeError("VFS transfer has trailing data");
    const line = JSON.parse(raw) as unknown;
    if (!isUnknownArray(line) || typeof line[0] !== "string")
      throw new TypeError("Invalid VFS transfer line");
    if (line[0] === "end") {
      const completed = finish();
      if (completed) yield completed;
      if (
        !expected ||
        line.length !== 3 ||
        typeof line[2] !== "string" ||
        !/^[0-9a-f]{64}$/.test(line[2]) ||
        line[2] !== chain
      )
        throw new TypeError("VFS transfer hash mismatch or missing header");
      const footer = validatedCounts(line[1]);
      for (const key of Object.keys(actual) as (keyof Counts)[])
        if (actual[key] !== expected[key] || footer[key] !== expected[key])
          throw new TypeError("VFS transfer count mismatch");
      ended = true;
      yield { kind: "end", counts: actual, sha256: chain };
      continue;
    }
    chain = await hash(chain, raw);
    if (!expected) {
      if (line[0] !== "head" || line.length !== 3 || line[1] !== USER_FS_TRANSFER_SCHEMA)
        throw new TypeError("Unsupported VFS transfer schema");
      expected = validatedCounts(line[2]);
      yield { kind: "head", counts: expected };
      continue;
    }
    if (pending && pending.blob < pending.defs.length) {
      if (
        line[0] !== "chunk" ||
        line.length !== 4 ||
        line[1] !== pending.blob ||
        line[2] !== pending.index
      )
        throw new TypeError("Missing or out-of-order VFS transfer Blob chunk");
      const bytes = unbase64(line[3]);
      if (
        bytes.length > CHUNK_SIZE ||
        (pending.index <
          checkedInvariant(pending.defs[pending.blob], "required pending.defs[pending.blob]")
            .chunks -
            1 &&
          bytes.length !== CHUNK_SIZE)
      )
        throw new TypeError("Invalid VFS transfer Blob chunk length");
      checkedInvariant(pending.parts[pending.blob], "required pending.parts[pending.blob]").push(
        bytes,
      );
      pending.index++;
      if (
        pending.index ===
        checkedInvariant(pending.defs[pending.blob], "required pending.defs[pending.blob]").chunks
      ) {
        pending.blob++;
        pending.index = 0;
        while (
          pending.blob < pending.defs.length &&
          checkedInvariant(pending.defs[pending.blob], "required pending.defs[pending.blob]")
            .chunks === 0
        )
          pending.blob++;
      }
      continue;
    }
    const completed = finish();
    if (completed) yield completed;
    if (line.length !== 2 || !order.includes(line[0] as EntryKind))
      throw new TypeError("Invalid VFS transfer entry");
    const kind = line[0] as EntryKind;
    const position = order.indexOf(kind);
    if (position < phase) throw new TypeError("Out-of-order VFS transfer entry");
    phase = position;
    const defs: BlobDefinition[] = [];
    inspectEncoded(line[1], defs);
    const bytes = defs.reduce((all, def) => all + def.chunks * CHUNK_SIZE, 0);
    if (options.maxBlobBytes !== undefined && bytes > options.maxBlobBytes + CHUNK_SIZE)
      throw new TypeError("A file in the VFS transfer is too large");
    pending = {
      kind,
      value: line[1] as Encoded,
      defs,
      parts: defs.map(() => []),
      blob: 0,
      index: 0,
    };
    while (
      pending.blob < defs.length &&
      checkedInvariant(defs[pending.blob], "required defs[pending.blob]").chunks === 0
    )
      pending.blob++;
  }
  if (!ended) throw new TypeError("VFS transfer is incomplete");
}
