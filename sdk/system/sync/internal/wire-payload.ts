// Validate untrusted action payloads before they enter the typed sync engine.
// Keep the original objects: signature verification covers their exact contents.
import type {
  AckPayload,
  ChgPayload,
  ChunkMeta,
  HelloPayload,
  ManGetPayload,
  ManPutPayload,
  NeedPayload,
  SyncEntry,
  VectorClock,
} from "./protocol.ts";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function clock(value: unknown): value is VectorClock {
  return record(value) && Object.values(value).every((count) => typeof count === "number");
}
function entry(value: unknown): value is SyncEntry {
  return (
    record(value) &&
    typeof value.path === "string" &&
    (value.type === "file" || value.type === "folder") &&
    typeof value.size === "number" &&
    typeof value.mtime === "number" &&
    typeof value.hash === "string" &&
    typeof value.peer === "string" &&
    typeof value.seq === "number" &&
    (value.deleted === undefined || typeof value.deleted === "boolean") &&
    (value.deletedAt === undefined || typeof value.deletedAt === "number")
  );
}
function entries(value: unknown): value is SyncEntry[] {
  return Array.isArray(value) && value.every(entry);
}
function base(value: unknown): value is Record<string, unknown> & { v: number; shareId: string } {
  return record(value) && typeof value.v === "number" && typeof value.shareId === "string";
}
interface Payloads {
  hello: HelloPayload;
  manGet: ManGetPayload;
  manPut: ManPutPayload;
  need: NeedPayload;
  chunk: ChunkMeta;
  chg: ChgPayload;
  ack: AckPayload;
}
const validators: { [K in keyof Payloads]: (value: unknown) => value is Payloads[K] } = {
  hello: (value): value is HelloPayload =>
    base(value) &&
    typeof value.pubkey === "string" &&
    typeof value.hostname === "string" &&
    clock(value.vectorClock) &&
    typeof value.ts === "number" &&
    typeof value.sig === "string",
  manGet: (value): value is ManGetPayload =>
    base(value) &&
    typeof value.reqId === "string" &&
    (value.since === undefined || clock(value.since)),
  manPut: (value): value is ManPutPayload =>
    base(value) && typeof value.reqId === "string" && entries(value.entries),
  need: (value): value is NeedPayload =>
    base(value) &&
    typeof value.reqId === "string" &&
    typeof value.path === "string" &&
    typeof value.hash === "string" &&
    (value.offset === undefined ||
      (typeof value.offset === "number" && Number.isInteger(value.offset) && value.offset >= 0)),
  chunk: (value): value is ChunkMeta =>
    base(value) &&
    typeof value.reqId === "string" &&
    typeof value.path === "string" &&
    typeof value.hash === "string" &&
    typeof value.seq === "number" &&
    typeof value.total === "number" &&
    typeof value.done === "boolean" &&
    typeof value.size === "number",
  chg: (value): value is ChgPayload =>
    base(value) &&
    typeof value.pubkey === "string" &&
    entries(value.entries) &&
    clock(value.vectorClock) &&
    typeof value.sig === "string",
  ack: (value): value is AckPayload =>
    base(value) && typeof value.pubkey === "string" && clock(value.vectorClock),
};
export function wirePayload<K extends keyof Payloads>(
  kind: K,
  value: unknown,
): Payloads[K] | undefined {
  return validators[kind](value) ? value : undefined;
}
