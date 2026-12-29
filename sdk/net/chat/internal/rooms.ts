// The chat-room coordinator (hoisted from Buzz: every program's rooms are
// the service's). A "room" is keyed by slug. We own its Trystero room
// handle (via the lobby's joinChatRoom), the member roster (live
// presence within the room), the latest topic, room-meta (founder + ops),
// password (for private rooms), and an event bus for the view layer.

import { joinChatRoom, leaveChatRoom, type JoinedRoomEntry } from "./room-transport.ts";
import { verify, newMsgId, checkRoomLine, checkRoomPresence } from "./protocol.ts";
import type { Signed } from "./protocol.ts";
import {
  outgoingMessageStyle,
  sanitizeMessageBody,
  type MessageBody,
  type MessageStyle,
} from "../message.ts";
import { currentIdentity, publicIdentity } from "../../../system/identity.ts";
import { addMessage, getMessage, messagesFor, getRoomMeta, setRoomMeta } from "./storage.ts";
import { signAsMe } from "./protocol.ts";
import { deriveRoomSecrets } from "./room-key.ts";
import { selfPeerId } from "../lobby.ts";
import {
  createRoomProof,
  roomLineFromProofPayload,
  checkRoomBackfillLine,
} from "../../../system/chat-proof.ts";
import { verifyProof, type SignedProof } from "../../../system/proof.ts";
import type { InvitePayload } from "./protocol.ts";
import { isCurated, curatedOwner } from "./curated-rooms.ts";
import { setRoomList } from "../../../system/presence.ts";
import { isAtComputer, markPrivateRoom } from "../../../system/presence/internal/roster.ts";
import { UNPROVEN } from "../../../system/yorenet/internal/peer-proof.ts";
import { messageDing } from "./sounds.ts";
import { installPresenceProtocol } from "../../../system/presence/internal/protocol.ts";
import { emit as busEmit, on as busOn } from "../../../system/bus.ts";
import { isProxyPeerId, proxyPeerIdFor } from "../../../system/presence.ts";
import {
  TOPIC_PROXY_ROOM_CHAT,
  TOPIC_PROXY_ROOM_PRESENCE,
  deliverLocalRoomChatToGuests,
  listGuestIdentitiesInRoom,
} from "../../../system/chat-proxy/internal/chat-bridge.ts";
import { slugifyRoomName } from "./room-name.ts";
import { signSystem } from "../../../system/identity/internal/system-signature.ts";
import {
  applyRoomRecord,
  selectFounderCandidate,
  DISCOVERY_MS,
  emptyAuthority,
  isAuthorityOp,
  type AuthorityState,
} from "./room-authority.ts";
import {
  openRoomPayload,
  loadSealedRoomMeta,
  parseStoredAuthorityMeta,
  presenceTimeReason,
  isDuplicateLine,
  roomMessageMatchesMode,
  legacySelfClaimTs,
  recordKind,
  sameRoomPassword,
  sealRoomPayload,
  type FounderRecord,
  type OpsRecord,
  type TopicRecord,
  type KickRecord,
  type RoomMode,
  type SealedRoomPayload,
} from "./room-records.ts";
import { roomAuthDebug, shortPub } from "./room-auth-debug.ts";
import { PendingRoomJoins } from "./pending-room-joins.ts";
import { promiseFrom } from "../../../std/promise.ts";

type RoomMeta = {
  rv?: 2;
  founderRecord?: FounderRecord | null;
  opsRecord?: OpsRecord | null;
  topicRecord?: TopicRecord | null;
  founderPubkey: string | null;
  ops: string[];
  createdTs: number | null;
  isCurated: boolean;
  isPrivate: boolean;
  latestTopic: string | null;
  mutedPubkeys: string[];
  kickTsByTarget: Record<string, number>;
};

export type RoomMember = { pubkey: string; screenName: string; ts: number };

export type RoomEventData = {
  kind?: string;
  pubkey?: string;
  screenName?: string;
  fromPubkey?: string;
  body?: MessageBody;
  ts?: number;
  msgId?: string;
  text?: string;
  fromSelf?: boolean;
  local?: boolean;
  setterPubkey?: string;
  targetPubkey?: string;
  reason?: string;
  signerPubkey?: string;
  proof?: SignedProof;
};

type RoomListener = (event: string, data: RoomEventData) => void;

type RoomActions = JoinedRoomEntry["actions"];

type RoomEntry = {
  slug: string;
  transportName: string;
  room: {
    makeAction: (action: string) => readonly unknown[];
    onPeerJoin: (fn: (peerId: string) => void) => void;
    onPeerLeave: (fn: (peerId: string) => void) => void;
  };
  actions: RoomActions;
  proof: JoinedRoomEntry["proof"];
};

type RoomState = {
  slug: string;
  entry: RoomEntry;
  meta: RoomMeta;
  password: string | null;
  auth: AuthorityState;
  discovering: boolean;
  founderCandidates: FounderRecord[];
  pendingBackfillRecords: (OpsRecord | TopicRecord)[];
  founderConflicts: Set<string>;
  peerSyncTimers: Map<string, ReturnType<typeof setTimeout>[]>;
  recordQueue: Promise<void>;
  messageQueue: Promise<void>;
  members: Map<string, RoomMember>;
  listeners: Set<RoomListener>;
  receivedAnyBackfill: boolean;
  presence?: { stop: () => void } | null;
  offProof?: () => void;
};

// ── wire message shapes ─────────────────────────────────────────────────
// These are room-local wire payloads (distinct from sdk/net/chat/internal/protocol.ts's
// lobby-level PresencePayload/ImPayload/etc — rooms.ts's own presence/chat/
// topic/kick/backfill/room-meta actions have no canonical home there), but
// share protocol.ts's `Signed<T>` envelope shape.

type RoomPresenceInner = {
  pubkey: string;
  screenName: string;
  ts: number;
  leaving?: boolean;
  room: string;
  peerId: string;
  presenceVersion: 3;
};
type RoomPresencePayload = Signed<RoomPresenceInner>;

type RoomChatInner = {
  msgId: string;
  fromPubkey: string;
  screenName: string;
  body: MessageBody;
  ts: number;
  proofVersion?: number;
  room?: string;
  sigv?: 2;
};
type RoomChatPayload = Signed<RoomChatInner> & { proof?: SignedProof };

type RoomBackfillReqInner = { sinceTs: number; requesterPubkey: string; ts: number };
type RoomBackfillReqPayload = Signed<RoomBackfillReqInner>;

type RoomBackfillRespPayload = {
  rv: 2;
  messages: (RoomChatInner & { proof?: SignedProof })[];
  founderRecord: FounderRecord | null;
  opsRecord: OpsRecord | null;
  topicRecord: TopicRecord | null;
  ts: number;
};

// Room operations require the identity loaded by desktop startup. Fail at the
// boundary rather than dereferencing a missing identity deep in signing work.
function requireRoomIdentity() {
  const identity = currentIdentity();
  if (!identity) throw new Error("Room identity is not loaded");
  return identity;
}

function requireRoomSender() {
  const identity = requireRoomIdentity();
  if (identity.screenName === null) throw new Error("Choose a screen name before sending chat");
  return { ...identity, screenName: identity.screenName };
}

const rooms = new Map<string, RoomState>(); // slug -> RoomState

/** Install a synthetic coordinator state for headless lifecycle tests. */
export function installRoomStateForTest(state: RoomState): void {
  rooms.set(state.slug, state);
}
const pendingJoins = new PendingRoomJoins<RoomState>((slug, mode) => {
  roomAuthDebug("join-mismatch", { slug, mode });
});
const PEER_SYNC_RETRY_DELAYS_MS = [100, 1_500, 5_000];

function scopeFor(slug: string) {
  return "room:" + slug;
}

function modeFor(state: RoomState): RoomMode {
  return state.password === null ? "public" : "private";
}

function matchingMessages(state: RoomState, rows: Awaited<ReturnType<typeof messagesFor>>) {
  return rows.filter((m) => roomMessageMatchesMode(m, modeFor(state)));
}

export function roomIsPrivate(slug: string): boolean {
  const state = rooms.get(slug);
  return !!state && state.password !== null;
}

export async function roomHistory(slug: string, limit = 200) {
  const state = rooms.get(slug);
  if (!state) return [];
  return matchingMessages(state, await messagesFor(scopeFor(slug), { limit: Infinity })).slice(
    -limit,
  );
}

function curatedFor(slug: string, password: string | null): string | null {
  return password === null ? curatedOwner(slug) : null;
}

function projectMeta(state: RoomState): void {
  state.meta = {
    rv: 2,
    founderRecord: state.auth.founder,
    opsRecord: state.auth.ops,
    topicRecord: state.auth.topic,
    founderPubkey: state.auth.founder?.signer ?? curatedFor(state.slug, state.password),
    ops: state.auth.ops?.ops ?? [],
    createdTs: state.auth.founder?.createdTs ?? null,
    isCurated: state.password === null && isCurated(state.slug),
    isPrivate: state.password !== null,
    latestTopic: state.auth.topic?.text ?? null,
    mutedPubkeys: state.auth.muted,
    kickTsByTarget: state.auth.kickTsByTarget,
  };
}

async function persistMeta(state: RoomState): Promise<void> {
  projectMeta(state);
  if (state.password !== null) {
    const sealed = (await sealRoomPayload(
      state.meta,
      state.password,
      state.slug,
      "meta-at-rest",
    )) as SealedRoomPayload;
    await setRoomMeta("private:" + state.slug, { rv: 2, kv: 3, sealed });
  } else {
    await setRoomMeta(state.slug, state.meta);
  }
}

async function loadOrCreateMeta(
  slug: string,
  password: string | null,
  me: string,
): Promise<{ auth: AuthorityState; legacySelfTs: number | null }> {
  const key = password === null ? slug : "private:" + slug;
  const stored = await getRoomMeta<
    RoomMeta & { kv?: number; sealed?: InvitePayload | SealedRoomPayload }
  >(key);
  let meta = password === null ? parseStoredAuthorityMeta(stored) : null;
  if (password !== null && stored?.rv === 2) {
    const loaded = await loadSealedRoomMeta(stored, password, slug, async (sealed) => {
      await setRoomMeta(key, { rv: 2, kv: 3, sealed });
    });
    meta = loaded.meta;
    if (!meta) roomAuthDebug("stored-unseal", { slug, mode: "private" });
    if (loaded.migrated) roomAuthDebug("meta-migrated", { slug, mode: "private" });
  }
  const auth = emptyAuthority();
  const mode: RoomMode = password === null ? "public" : "private";
  if (meta) {
    const ctx = {
      slug,
      mode,
      me,
      now: Date.now(),
      curatedOwner: curatedFor(slug, password),
      curated: password === null && isCurated(slug),
      source: "backfill" as const,
    };
    if (meta.founderRecord) {
      const result = await applyRoomRecord(auth, meta.founderRecord, ctx);
      if (result.accepted) Object.assign(auth, result.state);
    }
    if (meta.opsRecord) {
      const result = await applyRoomRecord(auth, meta.opsRecord, ctx);
      if (result.accepted) Object.assign(auth, result.state);
    }
    if (meta.topicRecord) {
      const result = await applyRoomRecord(auth, meta.topicRecord, ctx);
      if (result.accepted) Object.assign(auth, result.state);
    }
    auth.muted = meta.mutedPubkeys;
    auth.kickTsByTarget = meta.kickTsByTarget;
    return { auth, legacySelfTs: null };
  }
  const legacy =
    stored?.rv !== 2 && password === null
      ? stored
      : password !== null && !stored
        ? await getRoomMeta<RoomMeta>(slug)
        : undefined;
  if (legacy && legacy.rv !== 2) roomAuthDebug("legacy-meta-ignored", { slug, mode });
  if (password === null && legacy?.rv !== 2) auth.muted = legacy?.mutedPubkeys ?? [];
  const legacySelfTs = legacySelfClaimTs(legacy, me);
  return { auth, legacySelfTs };
}

function traceReject(state: RoomState, reason: string, signer = "") {
  roomAuthDebug("reject", {
    slug: state.slug,
    mode: modeFor(state),
    signer: shortPub(signer),
    reason,
  });
}

function serialize<T>(
  state: RoomState,
  key: "recordQueue" | "messageQueue",
  run: () => Promise<T>,
): Promise<T> {
  const next = state[key].then(run, run);
  state[key] = next.then(
    () => {},
    () => {},
  );
  return next;
}

async function openAction(state: RoomState, payload: unknown, action: string): Promise<unknown> {
  const opened = await openRoomPayload(payload, state.password, state.slug, action);
  if (opened.reason) {
    traceReject(state, opened.reason);
    return null;
  }
  return opened.value;
}

async function sendAction(
  state: RoomState,
  payload: object,
  send: (value: unknown) => Promise<void>,
  action: string,
) {
  await send(await sealRoomPayload(payload, state.password, state.slug, action));
}

// Mirror inbound room events onto the system bus as the script-public
// topics declared in manifest.js (`events:` → buzz.text / buzz.join /
// buzz.part). Buzz scripts (and droplets) subscribe via Bus.on; the
// manifest declaration makes the topics app-owned so scripts can't
// forge them with Bus.emit. Returns null for events that shouldn't
// reach scripts.
function busEventFor(slug: string, event: string, data: RoomEventData) {
  if (event === "message") {
    // Own outbound messages also emit "message" with fromSelf: true —
    // skip those so a Chat.on("text") { Chat.msg(...) } handler can't
    // trivially infinite-loop on itself. Matches mIRC convention.
    if (data.fromSelf) return null;
    return {
      topic: data.body?.action ? "buzz.action" : "buzz.text",
      payload: { chan: slug, nick: data.screenName ?? "", text: data.body?.text ?? "" },
    };
  }
  if (event === "system" && data.kind === "joined") {
    return { topic: "buzz.join", payload: { chan: slug, nick: data.screenName ?? "", text: "" } };
  }
  if (event === "system" && data.kind === "left") {
    return { topic: "buzz.part", payload: { chan: slug, nick: data.screenName ?? "", text: "" } };
  }
  return null;
}

function emit(state: RoomState, event: string, data: RoomEventData = {}) {
  const busEvt = busEventFor(state.slug, event, data);
  if (busEvt) busEmit(busEvt.topic, busEvt.payload);
  for (const fn of state.listeners) {
    try {
      fn(event, data);
    } catch (e) {
      console.error("[room] listener:", e);
    }
  }
}

export function onRoomEvent(slug: string, fn: (event: string, data: RoomEventData) => void) {
  const state = rooms.get(slug);
  if (!state) return () => {};
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
}

/** What is to be said of the computer a member is at: nothing when it has
 *  proven to be theirs, or to host them as a guest, or still has time to. */
export function unprovenMember(
  state: Pick<RoomState, "entry">,
  peerId: string,
  pubkey: string,
): string {
  const { proof } = state.entry;
  if (!proof || isProxyPeerId(peerId)) return "";
  const standing = proof.standing(peerId);
  if (standing === "waiting") return "";
  const key = proof.keyOf(peerId);
  if (key !== null && (key === pubkey || isAtComputer(pubkey, key))) return "";
  return UNPROVEN[standing === "old" ? "old" : "failed"].label;
}

export function roomMembers(slug: string): (RoomMember & { unproven: string })[] {
  const state = rooms.get(slug);
  return state ? membersToShow(state) : [];
}

/** Who is in the room, each with what is to be said of its computer. Of those who
 *  go by one key only the proven ones are shown, whoever came first; while there
 *  is none, one that still has time to prove it. */
export function membersToShow(
  state: Pick<RoomState, "entry" | "members">,
): (RoomMember & { unproven: string })[] {
  const PROVEN = 0;
  const PROVING = 1;
  const UNSURE = 2;
  const members = [...state.members].map(([peerId, member]) => {
    const unproven = unprovenMember(state, peerId, member.pubkey);
    const isWaiting = !isProxyPeerId(peerId) && state.entry.proof?.standing(peerId) === "waiting";
    const standing = unproven ? UNSURE : isWaiting ? PROVING : PROVEN;
    return { ...member, unproven, standing };
  });
  const best = new Map<string, (typeof members)[number]>();
  for (const member of members)
    if (member.standing < (best.get(member.pubkey)?.standing ?? Infinity))
      best.set(member.pubkey, member);
  return members.flatMap(({ standing, ...member }, i) => {
    const first = best.get(member.pubkey);
    const isShown = standing === PROVING ? first === members[i] : first?.standing === standing;
    return isShown ? [member] : [];
  });
}

export function roomTopic(slug: string) {
  const state = rooms.get(slug);
  return state?.meta.latestTopic || null;
}

export function roomMeta(slug: string) {
  const state = rooms.get(slug);
  return state?.meta || null;
}

export function isInRoom(slug: string) {
  return rooms.has(slug);
}

export async function joinRoom(slug: string, password: string | null = null) {
  slug = slug.startsWith("#") ? slug : slugifyRoomName(slug);
  ensureProxyBusWired();
  const existing = rooms.get(slug);
  if (existing) {
    try {
      sameRoomPassword(existing.password, password, slug);
    } catch (error) {
      roomAuthDebug("join-mismatch", { slug, mode: modeFor(existing) });
      throw error;
    }
    return existing;
  }

  return pendingJoins.join(slug, password, () => joinRoomStarted(slug, password));
}

async function joinRoomStarted(slug: string, password: string | null): Promise<RoomState> {
  // Register before the first await: the proxy bridge may refresh presence
  // while the transport and stored metadata are still loading.
  if (password !== null) markPrivateRoom(slug, true);
  try {
    return await finishJoinRoom(slug, password);
  } catch (error) {
    if (password !== null && !rooms.has(slug)) markPrivateRoom(slug, false);
    throw error;
  }
}

async function finishJoinRoom(slug: string, password: string | null): Promise<RoomState> {
  const start = performance.now();
  const secrets = password === null ? null : await deriveRoomSecrets(password, slug);
  if (secrets)
    roomAuthDebug("kdf-ms", { slug, mode: "private", ms: Math.round(performance.now() - start) });
  const entry = await joinChatRoom(slug, secrets ?? undefined);
  if (!currentIdentity()) await publicIdentity();
  const me = requireRoomIdentity().pubkey;
  const loaded = await loadOrCreateMeta(slug, password, me);

  const state: RoomState = {
    slug,
    entry,
    meta: {} as RoomMeta,
    password,
    auth: loaded.auth,
    discovering: !loaded.auth.founder && !(password === null && isCurated(slug)),
    founderCandidates: [],
    pendingBackfillRecords: [],
    founderConflicts: new Set(),
    peerSyncTimers: new Map(),
    recordQueue: Promise.resolve(),
    messageQueue: Promise.resolve(),
    members: new Map(), // peerId -> { pubkey, screenName, ts }
    listeners: new Set(),
    receivedAnyBackfill: false,
  };
  projectMeta(state);
  rooms.set(slug, state);
  await wireActions(state);
  setRoomList([...rooms.values()].filter((r) => r.password === null).map((r) => r.slug));

  // IRC/OSCAR guests already in this room (joined before the Buzz window).
  if (password === null)
    for (const g of listGuestIdentitiesInRoom(slug)) ingestProxyRoomPresence(slug, g);

  // Install the shared presence protocol: targeted hello on each
  // peer-join (so freshly-joined peers see us within ms), retry
  // broadcasts as a safety net, and a heartbeat backstop. recv is
  // wired by wireActions above through entry.actions.recvPresence,
  // so we just provide build.
  state.presence = installPresenceProtocol(state.entry.room, {
    action: "presence",
    build: async () => {
      const id = requireRoomIdentity();
      const payload = {
        pubkey: id.pubkey,
        screenName: id.screenName,
        ts: Date.now(),
        room: state.slug,
        peerId: selfPeerId(),
        presenceVersion: 3 as const,
      };
      const sig = await signAsMe(payload);
      return sealRoomPayload({ ...payload, sig }, state.password, state.slug, "presence");
    },
  });

  if (loaded.legacySelfTs !== null)
    await maybeClaimFounder(state, loaded.legacySelfTs, "legacy-self");

  // Request backfill from anyone already in the room.
  await requestBackfill(state);

  // After a 3-second grace window, if nobody answered with a room-meta,
  // claim founder ourselves (for non-curated rooms).
  if (state.discovering) setTimeout(() => void finishDiscovery(state), DISCOVERY_MS);

  return state;
}

export async function leaveRoom(slug: string) {
  const state = rooms.get(slug);
  if (!state) return;
  for (const timers of state.peerSyncTimers.values())
    for (const timer of timers) clearTimeout(timer);
  state.peerSyncTimers.clear();
  // Goodbye presence (best-effort) — the leaving=true variant carries
  // an extra `leaving` field that the helper's build() doesn't produce,
  // so we send it directly through the entry actions one more time.
  await broadcastRoomPresence(state, true);
  if (state.presence) {
    state.presence.stop();
    state.presence = null;
  }
  state.offProof?.();
  leaveChatRoom(slug, state.entry.transportName);
  rooms.delete(slug);
  if (state.password !== null) markPrivateRoom(slug, false);
  setRoomList([...rooms.values()].filter((r) => r.password === null).map((r) => r.slug));
}

async function broadcastRoomPresence(state: RoomState, leaving = false) {
  try {
    const peerId = selfPeerId();
    const id = requireRoomIdentity();
    const payload = {
      pubkey: id.pubkey,
      screenName: id.screenName,
      ts: Date.now(),
      leaving: leaving || undefined,
      room: state.slug,
      peerId,
      presenceVersion: 3 as const,
    };
    const sig = await signAsMe(payload);
    await sendAction(state, { ...payload, sig }, state.entry.actions.sendPresence, "presence");
  } catch {}
}

async function requestBackfill(state: RoomState, peerId?: string) {
  const id = requireRoomIdentity();
  const sc = scopeFor(state.slug);
  const msgs = matchingMessages(state, await messagesFor(sc, { limit: Infinity }));
  const sinceTs = msgs.at(-1)?.ts ?? 0;
  const payload = { sinceTs, requesterPubkey: id.pubkey, ts: Date.now() };
  const sig = await signAsMe(payload);
  try {
    await sendAction(
      state,
      { ...payload, sig },
      (value) => state.entry.actions.sendBackfillReq(value, peerId),
      "bfReq",
    );
  } catch {}
}

async function maybeClaimFounder(
  state: RoomState,
  createdTs = Date.now(),
  source: "self" | "legacy-self" = "self",
) {
  if (state.auth.founder || state.meta.isCurated) return;
  state.discovering = false;
  const id = requireRoomIdentity();
  const mode = modeFor(state);
  const rec: FounderRecord = {
    rv: 2,
    mode,
    slug: state.slug,
    signer: id.pubkey,
    createdTs,
    sig: await signSystem(id.pubkey, "yore-chat-founder-v1", [
      mode,
      state.slug,
      id.pubkey,
      createdTs,
    ]),
  };
  if (!(await applyRecord(state, rec, source))) return;
  try {
    await sendAction(state, rec, state.entry.actions.sendRoomMeta, "rmeta");
  } catch {}
}

async function applyRecord(
  state: RoomState,
  value: unknown,
  source: "live" | "backfill" | "discovery" | "self" | "legacy-self",
): Promise<boolean> {
  return serialize(state, "recordQueue", () => applyRecordNow(state, value, source));
}

async function applyRecordNow(
  state: RoomState,
  value: unknown,
  source: "live" | "backfill" | "discovery" | "self" | "legacy-self",
): Promise<boolean> {
  const kind = recordKind(value);
  const signer =
    value && typeof value === "object"
      ? kind === "ops" && "founder" in value && typeof value.founder === "string"
        ? value.founder
        : "signer" in value && typeof value.signer === "string"
          ? value.signer
          : ""
      : "";
  const ctx = {
    slug: state.slug,
    mode: modeFor(state),
    me: requireRoomIdentity().pubkey,
    now: Date.now(),
    curatedOwner: curatedFor(state.slug, state.password),
    curated: state.meta.isCurated,
    source,
  };
  if (kind === "founder" && state.discovering && source !== "self" && source !== "legacy-self") {
    const result = await applyRoomRecord(emptyAuthority(), value, ctx);
    if (!result.accepted) {
      if (result.reason) traceReject(state, result.reason, signer);
      return false;
    }
    state.founderCandidates.push(value as FounderRecord);
    return true;
  }
  const result = await applyRoomRecord(state.auth, value, ctx);
  if (!result.accepted) {
    if (result.reason === "founder-conflict") {
      if (!state.founderConflicts.has(signer)) {
        state.founderConflicts.add(signer);
        roomAuthDebug("founder-conflict", {
          slug: state.slug,
          mode: ctx.mode,
          signer: shortPub(signer),
        });
      }
    } else if (result.reason) traceReject(state, result.reason, signer);
    return false;
  }
  state.auth = result.state;
  await persistMeta(state);
  if (result.event)
    roomAuthDebug(result.event, {
      slug: state.slug,
      mode: ctx.mode,
      signer: shortPub(signer),
      source,
      createdTs: (value as FounderRecord).createdTs,
    });
  if (kind === "founder" || kind === "ops") emit(state, "meta");
  if (kind === "topic") {
    const topic = value as TopicRecord;
    emit(state, "topic", { text: topic.text, setterPubkey: topic.signer });
  }
  if (kind === "kick") {
    const kick = value as KickRecord;
    emit(state, "kick", {
      targetPubkey: kick.target,
      reason: kick.reason,
      signerPubkey: kick.signer,
    });
    if (kick.target === requireRoomIdentity().pubkey)
      emit(state, "kicked-self", {
        targetPubkey: kick.target,
        reason: kick.reason,
        signerPubkey: kick.signer,
      });
  }
  if (result.topicCleared) emit(state, "topic", { text: "" });
  return true;
}

async function finishDiscovery(state: RoomState) {
  await state.recordQueue;
  if (rooms.get(state.slug) !== state || !state.discovering) return;
  state.discovering = false;
  const winner = selectFounderCandidate(state.founderCandidates);
  if (winner) await applyRecord(state, winner, "discovery");
  else await maybeClaimFounder(state);
  for (const record of state.pendingBackfillRecords) await applyRecord(state, record, "backfill");
  state.pendingBackfillRecords = [];
  state.founderCandidates = [];
}

export async function handlePresence(state: RoomState, payload: unknown, peerId: string) {
  payload = await openAction(state, payload, "presence");
  if (!payload || typeof payload !== "object") return;
  const checked = await checkRoomPresence(payload, state.slug, peerId);
  if (!checked.ok) {
    traceReject(state, checked.reject);
    return;
  }
  const inner = payload as RoomPresencePayload;
  const presenceReason = presenceTimeReason(inner.ts, Date.now());
  if (presenceReason) {
    traceReject(state, presenceReason, inner.pubkey);
    return;
  }
  // Already-known check: same pubkey could have a different peer-id
  // (same user, two tabs) — only emit a 'joined' system row when the
  // pubkey is truly new to us in this room.
  const knownPubkey = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
  if (inner.leaving) {
    const prev = state.members.get(peerId);
    state.members.delete(peerId);
    const stillHere = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
    if (prev && !stillHere) {
      emit(state, "system", { kind: "left", pubkey: inner.pubkey, screenName: prev.screenName });
    }
  } else {
    state.members.set(peerId, {
      pubkey: inner.pubkey,
      screenName: inner.screenName,
      ts: inner.ts,
    });
    const proof = state.entry.proof;
    if (proof && proof.keyOf(peerId) === null) proof.ask(peerId);
    if (!knownPubkey) {
      emit(state, "system", { kind: "joined", pubkey: inner.pubkey, screenName: inner.screenName });
    }
  }
  emit(state, "members");
}

async function handleChat(state: RoomState, payload: unknown, _peerId: string) {
  const plain = await openAction(state, payload, "chat");
  if (!plain || typeof plain !== "object") return;
  const checked = await checkRoomLine(plain, state.slug);
  if (!checked.ok) {
    traceReject(state, checked.reject, (plain as { fromPubkey?: string }).fromPubkey);
    return;
  }
  const { proof, ...rest } = plain as RoomChatPayload;
  const inner = rest as RoomChatInner;
  // Honor mute list.
  if (state.meta.mutedPubkeys.includes(inner.fromPubkey)) return;

  await ingestRoomChat(state, inner, proof);
}

/** Persist + emit a room chat line (shared by wire recv and proxy ingest).
 *  The body is sanitized here, AFTER the caller verified the signature over
 *  the bytes the peer sent: unknown keys and malformed style values are
 *  dropped, and the text still shows. */
async function ingestRoomChat(
  state: RoomState,
  inner: RoomChatInner,
  proof?: SignedProof,
): Promise<void> {
  return serialize(state, "messageQueue", () => ingestRoomChatNow(state, inner, proof));
}

async function ingestRoomChatNow(
  state: RoomState,
  inner: RoomChatInner,
  proof?: SignedProof,
): Promise<void> {
  if (state.meta.mutedPubkeys.includes(inner.fromPubkey)) return;
  const body = sanitizeMessageBody(inner.body);
  const sc = scopeFor(state.slug);
  const existing = await getMessage(sc, inner.ts);
  if (isDuplicateLine(existing, inner.msgId, state.password !== null)) {
    traceReject(state, "dup-line", inner.fromPubkey);
    return;
  }
  await addMessage(sc, inner.ts, {
    msgId: inner.msgId,
    direction: "in",
    fromPubkey: inner.fromPubkey,
    body,
    screenName: inner.screenName,
    proof,
    ...(state.password !== null ? { privateRoom: true } : {}),
  });
  emit(state, "message", {
    fromPubkey: inner.fromPubkey,
    screenName: inner.screenName,
    body,
    ts: inner.ts,
    msgId: inner.msgId,
    proof,
  });
  await messageDing();
}

/**
 * Ingest a chat line from a local IRC/OSCAR guest (already signed on the
 * mesh). No re-verify — the proxy holds the key. Idempotent on msgId via
 * storage collision handling upstream.
 */
export async function ingestProxyRoomChat(
  slug: string,
  inner: RoomChatInner & { proof?: SignedProof },
): Promise<void> {
  const state = rooms.get(slug);
  if (!state || state.password !== null) return;
  const { proof, ...line } = inner;
  await ingestRoomChat(state, line, proof);
}

/** Keep the complete signed line when the local proxy hands it to Buzz. */
export function proxyRoomChatFromBus(
  ev:
    | {
        slug?: string;
        msgId?: string;
        ts?: number;
        fromPubkey?: string;
        screenName?: string;
        body?: MessageBody;
        proofVersion?: number;
        room?: string;
        sigv?: 2;
        proof?: SignedProof;
      }
    | null
    | undefined,
): { slug: string; inner: RoomChatInner & { proof?: SignedProof } } | null {
  if (!ev?.slug || !ev.fromPubkey || !ev.body || !ev.msgId) return null;
  return {
    slug: ev.slug,
    inner: {
      msgId: ev.msgId,
      ts: ev.ts || Date.now(),
      fromPubkey: ev.fromPubkey,
      screenName: ev.screenName || "?",
      body: ev.body,
      ...(ev.proofVersion !== undefined ? { proofVersion: ev.proofVersion } : {}),
      ...(ev.room !== undefined ? { room: ev.room } : {}),
      ...(ev.sigv !== undefined ? { sigv: ev.sigv } : {}),
      ...(ev.proof !== undefined ? { proof: ev.proof } : {}),
    },
  };
}

/** Ingest room presence for a local proxy guest into the open room UI. */
export function ingestProxyRoomPresence(
  slug: string,
  inner: { pubkey: string; screenName: string; ts: number; leaving?: boolean },
): void {
  const state = rooms.get(slug);
  if (!state || state.password !== null) return;
  const peerId = proxyPeerIdFor(inner.pubkey);
  const knownPubkey = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
  if (inner.leaving) {
    const prev = state.members.get(peerId);
    state.members.delete(peerId);
    const stillHere = [...state.members.values()].some((m) => m.pubkey === inner.pubkey);
    if (prev && !stillHere) {
      emit(state, "system", { kind: "left", pubkey: inner.pubkey, screenName: prev.screenName });
    }
  } else {
    state.members.set(peerId, {
      pubkey: inner.pubkey,
      screenName: inner.screenName,
      ts: inner.ts,
    });
    if (!knownPubkey) {
      emit(state, "system", { kind: "joined", pubkey: inner.pubkey, screenName: inner.screenName });
    }
  }
  emit(state, "members");
}

// Wire bus listeners once — proxy emits even when the Buzz window is open.
let proxyBusWired = false;
function ensureProxyBusWired(): void {
  if (proxyBusWired) return;
  proxyBusWired = true;
  busOn(TOPIC_PROXY_ROOM_CHAT, (ev: Parameters<typeof proxyRoomChatFromBus>[0]) => {
    const line = proxyRoomChatFromBus(ev);
    if (line) void ingestProxyRoomChat(line.slug, line.inner);
  });
  busOn(
    TOPIC_PROXY_ROOM_PRESENCE,
    (
      ev:
        | {
            slug?: string;
            pubkey?: string;
            screenName?: string;
            ts?: number;
            leaving?: boolean;
          }
        | null
        | undefined,
    ) => {
      if (!ev?.slug || !ev.pubkey) return;
      ingestProxyRoomPresence(ev.slug, {
        pubkey: ev.pubkey,
        screenName: ev.screenName || "?",
        ts: ev.ts || Date.now(),
        leaving: ev.leaving,
      });
    },
  );
}

async function handleTopic(state: RoomState, payload: unknown) {
  const plain = await openAction(state, payload, "topic");
  if (plain !== null) await applyRecord(state, plain, "live");
}

async function handleKick(state: RoomState, payload: unknown) {
  const plain = await openAction(state, payload, "kick");
  if (plain !== null) await applyRecord(state, plain, "live");
}

async function handleBackfillReq(state: RoomState, payload: unknown, peerId: string) {
  const plain = await openAction(state, payload, "bfReq");
  if (!plain || typeof plain !== "object") return;
  const { sig, ...rest } = plain as Partial<RoomBackfillReqPayload>;
  if (!sig || !rest.requesterPubkey) {
    traceReject(state, "shape");
    return;
  }
  const inner = rest as RoomBackfillReqInner;
  if (!(await verify(inner, sig, inner.requesterPubkey))) {
    traceReject(state, "bad-sig", inner.requesterPubkey);
    return;
  }
  const sc = scopeFor(state.slug);
  const all = matchingMessages(state, await messagesFor(sc, { limit: Infinity })).slice(-100);
  const cutoff = Date.now() - 24 * 3_600_000;
  const recent = all.filter((m) => m.ts >= cutoff && m.ts > (inner.sinceTs || 0));
  const messages: RoomBackfillRespPayload["messages"] = [];
  for (const m of recent) {
    if (m.proof) {
      const verified = await verifyProof(m.proof);
      const p = verified.payload;
      if (
        verified.valid &&
        p?.type === "yore.buzz.room" &&
        p.room === state.slug &&
        p.msgId === m.msgId &&
        p.fromPubkey === m.fromPubkey &&
        (p.body as MessageBody | undefined)?.text === m.body.text
      ) {
        messages.push({ ...(roomLineFromProofPayload(p) as RoomChatInner), proof: m.proof });
        continue;
      }
    }
    traceReject(state, "no-proof", m.fromPubkey);
  }
  const resp: RoomBackfillRespPayload = {
    rv: 2,
    founderRecord: state.auth.founder,
    opsRecord: state.auth.ops,
    topicRecord: state.auth.topic,
    messages,
    ts: Date.now(),
  };
  roomAuthDebug("backfill-served", {
    slug: state.slug,
    mode: modeFor(state),
    lines: messages.length,
    records: Number(!!resp.founderRecord) + Number(!!resp.opsRecord) + Number(!!resp.topicRecord),
  });
  try {
    await sendAction(
      state,
      resp,
      (value) => state.entry.actions.sendBackfillResp(value, peerId),
      "bfResp",
    );
  } catch {}
}

async function handleBackfillResp(state: RoomState, payload: unknown, _peerId: string) {
  const plain = await openAction(state, payload, "bfResp");
  if (!plain || typeof plain !== "object") return;
  const resp = plain as Omit<Partial<RoomBackfillRespPayload>, "messages"> & {
    // The peer has not yet passed the per-line shape and proof checks below.
    messages?: ((Partial<RoomChatInner> & { proof?: SignedProof }) | null)[];
  };
  if (state.password !== null && (resp.rv !== 2 || "roomMeta" in resp || "topic" in resp)) {
    traceReject(state, "legacy-shape");
    return;
  }
  if (!Array.isArray(resp.messages)) {
    traceReject(state, "legacy-shape");
    return;
  }
  state.receivedAnyBackfill = true;
  if (resp.rv === 2 && resp.founderRecord) await applyRecord(state, resp.founderRecord, "backfill");
  if (resp.rv !== 2) {
    roomAuthDebug("legacy-meta-ignored", { slug: state.slug, mode: modeFor(state) });
  } else if (state.discovering) {
    if (resp.opsRecord) state.pendingBackfillRecords.push(resp.opsRecord);
    if (resp.topicRecord) state.pendingBackfillRecords.push(resp.topicRecord);
  } else {
    if (resp.opsRecord) await applyRecord(state, resp.opsRecord, "backfill");
    if (resp.topicRecord) await applyRecord(state, resp.topicRecord, "backfill");
  }
  const sc = scopeFor(state.slug);
  const existing = matchingMessages(state, await messagesFor(sc, { limit: Infinity }));
  const have = new Set(existing.map((m) => m.msgId));
  for (const m of resp.messages) {
    if (
      !m ||
      typeof m !== "object" ||
      typeof m.msgId !== "string" ||
      typeof m.ts !== "number" ||
      !Number.isFinite(m.ts) ||
      typeof m.fromPubkey !== "string" ||
      typeof m.screenName !== "string" ||
      !m.body ||
      typeof m.body !== "object"
    ) {
      traceReject(state, "shape");
      continue;
    }
    if (have.has(m.msgId)) continue;
    // Preserve the original field order for proof verification. Required line
    // fields were checked above; optional proof fields are verified below.
    const line = m as RoomChatInner & { proof?: SignedProof };
    const backfillReject = await checkRoomBackfillLine(line, state.slug);
    if (backfillReject) {
      traceReject(state, backfillReject, m.fromPubkey);
      continue;
    }
    await addMessage(sc, m.ts, {
      msgId: m.msgId,
      direction: "in",
      fromPubkey: m.fromPubkey,
      body: sanitizeMessageBody(m.body),
      screenName: m.screenName,
      proof: m.proof,
      ...(state.password !== null ? { privateRoom: true } : {}),
    });
    have.add(m.msgId);
  }
  emit(state, "history-loaded");
}

async function handleRoomMeta(state: RoomState, payload: unknown) {
  const plain = await openAction(state, payload, "rmeta");
  if (plain !== null) await applyRecord(state, plain, "live");
}

function wireActions(state: RoomState) {
  return promiseFrom(() => {
    const a = state.entry.actions;
    a.recvPresence((p, peerId) => {
      roomAuthDebug("recv-presence", { slug: state.slug, mode: modeFor(state) });
      return handlePresence(state, p, peerId);
    });
    state.offProof = state.entry.proof?.onChange((peerId) => {
      if (rooms.get(state.slug) === state && state.members.has(peerId)) emit(state, "members");
    });
    a.recvChat((p, peerId) => handleChat(state, p, peerId));
    a.recvTopic((p) => handleTopic(state, p));
    a.recvKick((p) => handleKick(state, p));
    a.recvBackfillReq((p, peerId) => handleBackfillReq(state, p, peerId));
    a.recvBackfillResp((p, peerId) => handleBackfillResp(state, p, peerId));
    a.recvRoomMeta((p) => handleRoomMeta(state, p));
    state.entry.room.onPeerJoin((peerId) => {
      console.log("[Buzz] room", state.slug, "peer joined:", peerId);
      // Data channels can settle after onPeerJoin. Retry a bounded number of
      // times, including after the discovery window may have minted our claim.
      if (state.peerSyncTimers.has(peerId)) return;
      const timers = PEER_SYNC_RETRY_DELAYS_MS.map((delay) =>
        setTimeout(() => {
          if (rooms.get(state.slug) !== state) return;
          void requestBackfill(state, peerId);
          if (state.auth.founder)
            void sendAction(
              state,
              state.auth.founder,
              (value) => state.entry.actions.sendRoomMeta(value, peerId),
              "rmeta",
            ).catch(() => {});
        }, delay),
      );
      state.peerSyncTimers.set(peerId, timers);
    });
    state.entry.room.onPeerLeave((peerId) => {
      console.log("[Buzz] room", state.slug, "peer left:", peerId);
      for (const timer of state.peerSyncTimers.get(peerId) ?? []) clearTimeout(timer);
      state.peerSyncTimers.delete(peerId);
      const member = state.members.get(peerId);
      if (!member) return;
      state.members.delete(peerId);
      const stillHere = [...state.members.values()].some((m) => m.pubkey === member.pubkey);
      if (!stillHere) {
        emit(state, "system", {
          kind: "left",
          pubkey: member.pubkey,
          screenName: member.screenName,
        });
      }
      emit(state, "members");
    });
  });
}

/** How a room line is sent: a `/me` action, and the composer's text style
 *  (the same `MessageStyle` an IM carries). */
type ChatSendOptions = { action?: boolean; style?: MessageStyle };

export async function sendChatMessage(slug: string, text: string, opts: ChatSendOptions = {}) {
  const state = rooms.get(slug);
  if (!state) return;
  const id = requireRoomSender();
  const body: MessageBody = { text };
  if (opts.action) body.action = true;
  const style = outgoingMessageStyle(opts.style);
  if (style) body.style = style;
  const msgId = newMsgId();
  const ts = Date.now();
  const inner: RoomChatInner = {
    msgId,
    ts,
    fromPubkey: id.pubkey,
    screenName: id.screenName,
    body,
    proofVersion: 1,
    room: state.slug,
    sigv: 2,
  };
  const sig = await signAsMe(inner);
  const proof = await createRoomProof(state.slug, inner);
  const signed: RoomChatPayload = { ...inner, sig, proof };
  const payload = await sealRoomPayload(signed, state.password, state.slug, "chat");
  const sc = scopeFor(slug);
  await addMessage(sc, ts, {
    msgId,
    direction: "out",
    fromPubkey: id.pubkey,
    body,
    screenName: id.screenName,
    proof,
    ...(state.password !== null ? { privateRoom: true } : {}),
  });
  emit(state, "message", {
    fromPubkey: id.pubkey,
    screenName: id.screenName,
    body,
    ts,
    msgId,
    fromSelf: true,
    proof,
  });
  // The local Buzz app and IRC/OSCAR proxies share a Trystero room, whose
  // broadcasts have no self-echo. Complete that local delivery leg directly
  // for plaintext rooms only: legacy proxies deliberately do not participate
  // in password-room encryption and must not see those messages locally.
  if (!state.password) {
    deliverLocalRoomChatToGuests(slug, id.pubkey, id.screenName, text, !!opts.action);
  }
  try {
    await state.entry.actions.sendChat(payload);
  } catch (e) {
    console.warn(e);
  }
}

// Local-only line in a room's log (mIRC's /echo): persisted + emitted so
// the open window renders it, but never sent to peers. Used by the Buzz
// scripting layer (Chat.echo) so a script can talk to its own user
// without spamming the channel.
export async function localEcho(slug: string, text: string) {
  const state = rooms.get(slug);
  if (!state) return;
  const id = requireRoomSender();
  const body = { text, style: { italic: true } };
  const msgId = newMsgId();
  const ts = Date.now();
  const sc = scopeFor(slug);
  await addMessage(sc, ts, {
    msgId,
    direction: "out",
    fromPubkey: id.pubkey,
    body,
    screenName: id.screenName,
    local: true,
    ...(state.password !== null ? { privateRoom: true } : {}),
  });
  emit(state, "message", {
    fromPubkey: id.pubkey,
    screenName: id.screenName,
    body,
    ts,
    msgId,
    fromSelf: true,
    local: true,
  });
}

export async function setTopic(slug: string, text: string | undefined) {
  const state = rooms.get(slug);
  if (!state) return false;
  const id = requireRoomIdentity();
  if (!isAuthorityOp(state.auth, id.pubkey, curatedFor(state.slug, state.password))) return false;
  const mode = modeFor(state);
  const ts = Date.now();
  // A delayed caller may revoke its optional suggestion. Keep the old signed
  // field rejection after room/authority admission, before creating a record.
  if (text === undefined) throw new Error("Invalid system signature field");
  const record: TopicRecord = {
    rv: 2,
    mode,
    slug: state.slug,
    signer: id.pubkey,
    ts,
    text,
    sig: await signSystem(id.pubkey, "yore-chat-topic-v1", [mode, state.slug, id.pubkey, ts, text]),
  };
  if (!(await applyRecord(state, record, "self"))) return false;
  try {
    await sendAction(state, record, state.entry.actions.sendTopic, "topic");
  } catch {}
  return true;
}

export async function kickFromRoom(slug: string, targetPubkey: string, reason = "") {
  const state = rooms.get(slug);
  if (!state) return false;
  const id = requireRoomIdentity();
  if (!isAuthorityOp(state.auth, id.pubkey, curatedFor(state.slug, state.password))) return false;
  const mode = modeFor(state);
  const ts = Math.max(Date.now(), (state.auth.kickTsByTarget[targetPubkey] ?? -1) + 1);
  const record: KickRecord = {
    rv: 2,
    mode,
    slug: state.slug,
    signer: id.pubkey,
    ts,
    target: targetPubkey,
    reason,
    sig: await signSystem(id.pubkey, "yore-chat-kick-v1", [
      mode,
      state.slug,
      id.pubkey,
      ts,
      targetPubkey,
      reason,
    ]),
  };
  if (!(await applyRecord(state, record, "self"))) return false;
  try {
    await sendAction(state, record, state.entry.actions.sendKick, "kick");
  } catch {}
  return true;
}

export function isOwnerOrOpOf(slug: string, pubkey: string) {
  const state = rooms.get(slug);
  if (!state) return false;
  return isAuthorityOp(state.auth, pubkey, curatedFor(state.slug, state.password));
}

export function listRooms() {
  return [...rooms.keys()];
}

// Listen for proxy guest room traffic as soon as the Buzz app module loads,
// so chat arrives even before a particular room window is opened (messages
// for rooms that aren't open yet are dropped — open the room first).
ensureProxyBusWired();
