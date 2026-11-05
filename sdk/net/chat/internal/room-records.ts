import { decryptWithKey, type InvitePayload } from "./protocol.ts";
import { deriveRoomSecrets, legacyRoomKey } from "./room-key.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { MAX_SKEW_MS, ROOM_PRESENCE_MAX_AGE_MS } from "./room-timing.ts";

export type RoomMode = "public" | "private";
export type FounderRecord = {
  rv: 2;
  mode: RoomMode;
  slug: string;
  signer: string;
  createdTs: number;
  sig: string;
};
export type OpsRecord = {
  rv: 2;
  mode: RoomMode;
  slug: string;
  founder: string;
  founderCreatedTs: number;
  seq: number;
  ops: string[];
  sig: string;
};
export type TopicRecord = {
  rv: 2;
  mode: RoomMode;
  slug: string;
  signer: string;
  ts: number;
  text: string;
  sig: string;
};
export type KickRecord = {
  rv: 2;
  mode: RoomMode;
  slug: string;
  signer: string;
  ts: number;
  target: string;
  reason: string;
  sig: string;
};
export type RoomRecord = FounderRecord | OpsRecord | TopicRecord | KickRecord;
export type StoredAuthorityMeta = {
  rv: 2;
  founderRecord: FounderRecord | null;
  opsRecord: OpsRecord | null;
  topicRecord: TopicRecord | null;
  mutedPubkeys: string[];
  kickTsByTarget: Record<string, number>;
};
export type RecordKind = "founder" | "ops" | "topic" | "kick";
export type OpenResult =
  | { value: unknown; reason?: never }
  | { value?: never; reason: "plaintext-in-private" | "key-version" | "unseal" };

export type SealedRoomPayload = { v: 3; iv: string; ciphertext: string };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const aad = (action: string) => encoder.encode("yore-chat-room-v3|" + action);

const hex64 = /^[0-9a-f]{64}$/;
const hex128 = /^[0-9a-f]{128}$/;
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const mode = (v: unknown): v is RoomMode => v === "public" || v === "private";
const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const pub = (v: unknown): v is string => typeof v === "string" && hex64.test(v);
const kickTimestampMap = (v: unknown): v is Record<string, number> =>
  obj(v) && Object.entries(v).every(([target, ts]) => pub(target) && time(ts));
const common = (v: Record<string, unknown>) =>
  v.rv === 2 &&
  mode(v.mode) &&
  typeof v.slug === "string" &&
  v.slug.length > 0 &&
  hex128.test(String(v.sig));

export function parseRoomRecord(value: unknown, kind: RecordKind): RoomRecord | null {
  if (!obj(value) || !common(value)) return null;
  const ops = value.ops;
  if (kind === "founder" && pub(value.signer) && time(value.createdTs))
    return value as FounderRecord;
  if (
    kind === "ops" &&
    pub(value.founder) &&
    time(value.founderCreatedTs) &&
    Number.isSafeInteger(value.seq) &&
    (value.seq as number) >= 1 &&
    Array.isArray(ops) &&
    ops.length <= 32 &&
    ops.every(pub) &&
    ops.every((op: string, i: number) => {
      const previous = i === 0 ? undefined : ops[i - 1];
      return i === 0 || (previous !== undefined && previous < op);
    }) &&
    !ops.includes(value.founder)
  )
    return value as OpsRecord;
  if (
    kind === "topic" &&
    pub(value.signer) &&
    time(value.ts) &&
    typeof value.text === "string" &&
    value.text.length <= 1024
  )
    return value as TopicRecord;
  if (
    kind === "kick" &&
    pub(value.signer) &&
    pub(value.target) &&
    time(value.ts) &&
    typeof value.reason === "string" &&
    value.reason.length <= 256
  )
    return value as KickRecord;
  return null;
}

export function recordKind(value: unknown): RecordKind | null {
  if (!obj(value)) return null;
  if ("createdTs" in value && "signer" in value) return "founder";
  if ("founder" in value) return "ops";
  if ("target" in value) return "kick";
  if ("text" in value) return "topic";
  return null;
}

export function parseStoredAuthorityMeta(value: unknown): StoredAuthorityMeta | null {
  if (
    !obj(value) ||
    value.rv !== 2 ||
    !Array.isArray(value.mutedPubkeys) ||
    !value.mutedPubkeys.every(pub)
  )
    return null;
  const kickTsByTarget = value.kickTsByTarget ?? {};
  if (!kickTimestampMap(kickTsByTarget)) return null;
  const founderRecord =
    value.founderRecord == null
      ? null
      : (parseRoomRecord(value.founderRecord, "founder") as FounderRecord | null);
  const opsRecord =
    value.opsRecord == null ? null : (parseRoomRecord(value.opsRecord, "ops") as OpsRecord | null);
  const topicRecord =
    value.topicRecord == null
      ? null
      : (parseRoomRecord(value.topicRecord, "topic") as TopicRecord | null);
  if (
    (value.founderRecord != null && !founderRecord) ||
    (value.opsRecord != null && !opsRecord) ||
    (value.topicRecord != null && !topicRecord)
  )
    return null;
  return {
    rv: 2,
    founderRecord,
    opsRecord,
    topicRecord,
    mutedPubkeys: value.mutedPubkeys,
    kickTsByTarget: { ...kickTsByTarget },
  };
}

export async function sealRoomPayload<T extends object>(
  value: T,
  password: string | null,
  slug: string,
  action: string,
): Promise<T | SealedRoomPayload> {
  if (password === null) return value;
  const key = (await deriveRoomSecrets(password, slug)).sealKey;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(action) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return { v: 3, iv: bytesToHex(iv), ciphertext: bytesToHex(new Uint8Array(ciphertext)) };
}

export async function openRoomPayload(
  value: unknown,
  password: string | null,
  slug: string,
  action: string,
): Promise<OpenResult> {
  if (password === null) return { value };
  if (!obj(value) || typeof value.iv !== "string" || typeof value.ciphertext !== "string")
    return { reason: "plaintext-in-private" };
  if (value.v !== 3) return { reason: "key-version" };
  try {
    const key = (await deriveRoomSecrets(password, slug)).sealKey;
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: hexToBytes(value.iv), additionalData: aad(action) },
      key,
      hexToBytes(value.ciphertext),
    );
    return {
      value: JSON.parse(decoder.decode(plaintext)) as unknown,
    };
  } catch {
    return { reason: "unseal" };
  }
}

/** Read only during the one-time migration of v2 room metadata. */
export async function openLegacyRoomMeta(
  value: unknown,
  password: string,
  slug: string,
): Promise<OpenResult> {
  if (!obj(value) || typeof value.iv !== "string" || typeof value.ciphertext !== "string")
    return { reason: "unseal" };
  try {
    return {
      value: await decryptWithKey(
        value as unknown as InvitePayload,
        await legacyRoomKey(password, slug),
      ),
    };
  } catch {
    return { reason: "unseal" };
  }
}

/** Upgrade stored v2 metadata without changing its signed authority records. */
export async function loadSealedRoomMeta(
  stored: { rv?: number; kv?: number; sealed?: unknown } | undefined,
  password: string,
  slug: string,
  write: (sealed: SealedRoomPayload) => Promise<void>,
): Promise<{ meta: StoredAuthorityMeta | null; migrated: boolean }> {
  if (stored?.rv !== 2) return { meta: null, migrated: false };
  const opened =
    stored.kv === 3
      ? await openRoomPayload(stored.sealed, password, slug, "meta-at-rest")
      : stored.kv === undefined
        ? await openLegacyRoomMeta(stored.sealed, password, slug)
        : { reason: "key-version" as const };
  const meta = opened.reason ? null : parseStoredAuthorityMeta(opened.value);
  if (!meta || stored.kv === 3) return { meta, migrated: false };
  await write((await sealRoomPayload(meta, password, slug, "meta-at-rest")) as SealedRoomPayload);
  return { meta, migrated: true };
}

export function sameRoomPassword(
  existing: string | null,
  requested: string | null,
  slug: string,
): void {
  if (existing !== requested) throw new Error(`Already in ${slug} with a different password`);
}

export function presenceTimeReason(
  ts: number,
  now: number,
): "stale-presence" | "future-ts" | "shape" | null {
  if (!Number.isFinite(ts)) return "shape";
  if (ts < now - ROOM_PRESENCE_MAX_AGE_MS) return "stale-presence";
  if (ts > now + MAX_SKEW_MS) return "future-ts";
  return null;
}

export function isDuplicateLine(
  stored: { msgId: string; privateRoom?: true } | undefined,
  msgId: string,
  privateRoom: boolean,
): boolean {
  return stored?.msgId === msgId && (stored.privateRoom === true) === privateRoom;
}

export function roomMessageMatchesMode(message: { privateRoom?: true }, mode: RoomMode): boolean {
  return mode === "private" ? message.privateRoom === true : message.privateRoom !== true;
}

export function legacySelfClaimTs(
  meta: { rv?: number; founderPubkey?: string | null; createdTs?: number | null } | undefined,
  me: string,
): number | null {
  return meta?.rv !== 2 &&
    meta?.founderPubkey === me &&
    typeof meta.createdTs === "number" &&
    Number.isFinite(meta.createdTs)
    ? meta.createdTs
    : null;
}
