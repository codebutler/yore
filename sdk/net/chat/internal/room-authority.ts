import { verifySystem } from "../../../system/identity/internal/system-signature.ts";
import {
  parseRoomRecord,
  recordKind,
  type FounderRecord,
  type OpsRecord,
  type TopicRecord,
  type KickRecord,
  type RoomMode,
  type RoomRecord,
} from "./room-records.ts";
import { MAX_SKEW_MS } from "./room-timing.ts";
export type { FounderRecord, OpsRecord, TopicRecord, KickRecord } from "./room-records.ts";

export { MAX_SKEW_MS } from "./room-timing.ts";
export const SELF_CLAIM_RACE_MS = 60_000;
export const DISCOVERY_MS = 3_000;

export type AuthorityState = {
  founder: FounderRecord | null;
  ops: OpsRecord | null;
  topic: TopicRecord | null;
  muted: string[];
  kickTsByTarget: Record<string, number>;
  selfClaimAt: number | null;
};
export type AuthorityContext = {
  slug: string;
  mode: RoomMode;
  me: string;
  now: number;
  curatedOwner: string | null;
  curated?: boolean;
  source?: "discovery" | "backfill" | "live" | "self" | "legacy-self";
};
export type AuthorityReason =
  | "legacy-shape"
  | "shape"
  | "wrong-room"
  | "bad-sig"
  | "future-ts"
  | "curated"
  | "not-founder"
  | "not-op"
  | "no-founder"
  | "stale-seq"
  | "stale-topic"
  | "stale-kick"
  | "too-long"
  | "founder-conflict";
export type AuthorityResult = {
  state: AuthorityState;
  accepted: boolean;
  reason?: AuthorityReason;
  event?: "founder-adopt" | "founder-yield" | "founder-conflict";
  topicCleared?: boolean;
};

export function emptyAuthority(): AuthorityState {
  return {
    founder: null,
    ops: null,
    topic: null,
    muted: [],
    kickTsByTarget: {},
    selfClaimAt: null,
  };
}

export function isAuthorityOp(
  state: AuthorityState,
  pubkey: string,
  curatedOwner: string | null,
): boolean {
  return (
    pubkey === curatedOwner || pubkey === state.founder?.signer || !!state.ops?.ops.includes(pubkey)
  );
}

export function compareFounder(a: FounderRecord, b: FounderRecord): number {
  return a.createdTs - b.createdTs || a.signer.localeCompare(b.signer);
}

export function selectFounderCandidate(candidates: FounderRecord[]): FounderRecord | null {
  return candidates.length ? [...candidates].sort(compareFounder)[0] : null;
}

function reject(state: AuthorityState, reason: AuthorityReason): AuthorityResult {
  return { state, accepted: false, reason };
}

export async function applyRoomRecord(
  state: AuthorityState,
  value: unknown,
  ctx: AuthorityContext,
): Promise<AuthorityResult> {
  if (!value || typeof value !== "object" || !("rv" in value) || value.rv !== 2)
    return reject(state, "legacy-shape");
  const v = value as Record<string, unknown>;
  const kind = recordKind(value);
  if (!kind) return reject(state, "shape");
  if (
    (kind === "topic" && typeof v.text === "string" && v.text.length > 1024) ||
    (kind === "kick" && typeof v.reason === "string" && v.reason.length > 256)
  )
    return reject(state, "too-long");
  const parsed = parseRoomRecord(value, kind);
  if (!parsed) return reject(state, "shape");
  const record = parsed as RoomRecord;
  if (record.mode !== ctx.mode || record.slug !== ctx.slug) return reject(state, "wrong-room");
  const signer =
    kind === "ops"
      ? (record as OpsRecord).founder
      : (record as FounderRecord | TopicRecord | KickRecord).signer;
  const fields =
    kind === "founder"
      ? [record.mode, record.slug, signer, (record as FounderRecord).createdTs]
      : kind === "ops"
        ? [
            record.mode,
            record.slug,
            signer,
            (record as OpsRecord).founderCreatedTs,
            (record as OpsRecord).seq,
            (record as OpsRecord).ops.join(","),
          ]
        : kind === "topic"
          ? [
              record.mode,
              record.slug,
              signer,
              (record as TopicRecord).ts,
              (record as TopicRecord).text,
            ]
          : [
              record.mode,
              record.slug,
              signer,
              (record as KickRecord).ts,
              (record as KickRecord).target,
              (record as KickRecord).reason,
            ];
  const tag =
    kind === "founder"
      ? "yore-chat-founder-v1"
      : kind === "ops"
        ? "yore-chat-ops-v1"
        : kind === "topic"
          ? "yore-chat-topic-v1"
          : "yore-chat-kick-v1";
  if (!(await verifySystem(signer, tag, fields, record.sig))) return reject(state, "bad-sig");
  const ts =
    kind === "founder"
      ? (record as FounderRecord).createdTs
      : kind === "ops"
        ? (record as OpsRecord).founderCreatedTs
        : (record as TopicRecord | KickRecord).ts;
  if (ts > ctx.now + MAX_SKEW_MS) return reject(state, "future-ts");

  if (kind === "founder") {
    const claim = record as FounderRecord;
    if (ctx.curated) return reject(state, "curated");
    if (!state.founder)
      return {
        state: {
          ...state,
          founder: claim,
          selfClaimAt: ctx.source === "self" || ctx.source === "legacy-self" ? ctx.now : null,
        },
        accepted: true,
        event: "founder-adopt",
      };
    if (state.founder.signer === claim.signer && state.founder.createdTs === claim.createdTs)
      return { state, accepted: false };
    if (
      state.founder.signer === ctx.me &&
      state.selfClaimAt !== null &&
      ctx.now - state.selfClaimAt < SELF_CLAIM_RACE_MS &&
      compareFounder(claim, state.founder) < 0
    ) {
      const next = { ...state, founder: claim, ops: null, selfClaimAt: null };
      const topicCleared =
        !!next.topic && !isAuthorityOp(next, next.topic.signer, ctx.curatedOwner);
      if (topicCleared) next.topic = null;
      return { state: next, accepted: true, event: "founder-yield", topicCleared };
    }
    return { state, accepted: false, reason: "founder-conflict", event: "founder-conflict" };
  }
  if (kind === "ops") {
    const ops = record as OpsRecord;
    if (
      !state.founder ||
      ops.founder !== state.founder.signer ||
      ops.founderCreatedTs !== state.founder.createdTs
    )
      return reject(state, "not-founder");
    if (state.ops && ops.seq <= state.ops.seq) return reject(state, "stale-seq");
    return { state: { ...state, ops }, accepted: true };
  }
  if (!state.founder && !ctx.curatedOwner) return reject(state, "no-founder");
  if (!isAuthorityOp(state, signer, ctx.curatedOwner)) return reject(state, "not-op");
  if (kind === "topic") {
    const topic = record as TopicRecord;
    if (state.topic && topic.ts <= state.topic.ts) return reject(state, "stale-topic");
    return { state: { ...state, topic }, accepted: true };
  }
  const kick = record as KickRecord;
  if (kick.ts <= (state.kickTsByTarget[kick.target] ?? -1)) return reject(state, "stale-kick");
  return {
    state: {
      ...state,
      muted: [...new Set([...state.muted, kick.target])],
      kickTsByTarget: { ...state.kickTsByTarget, [kick.target]: kick.ts },
    },
    accepted: true,
  };
}
