// Online roster: who's connected to the lobby right now, what their
// announced status / screen name / pubkeys are. Also drives the local
// idle timer that auto-flips Available → Idle after 5 minutes.

import { getLobbyActions, selfPeerId } from "../../chat/internal/lobby.ts";
import type { LobbyRoom } from "../../chat/internal/lobby.ts";
import { sign, checkLobbyPresence } from "../../chat/internal/protocol.ts";
import type { PresencePayload } from "../../chat/internal/protocol.ts";
import { current as currentIdentity } from "../../identity/internal/keys.ts";
import { log, dbg, warn, shortPub } from "../../chat/internal/debug.ts";
import { doorOpen, doorSlam } from "../../chat/internal/sounds.ts";
import { activityProp } from "../../awareness/internal/activity.ts";
import { emit as busEmit, property as busProperty } from "../../bus.ts";
import { onUserActivity } from "../../../platform/input.ts";
import { getAppValue } from "../../prefs.ts";
import { now } from "../../../std/time.ts";
import { encodeMeeting, decodeMeeting } from "./meeting-wire.ts";
import type { ActivityMeeting } from "../../awareness/internal/activity.ts";
import { initialStatus, reduceStatus, visibleStatus, type StatusEvent } from "./status-policy.ts";
import { presenceWorkerTransport } from "./transport.ts";
import type { ContactCard } from "../../identity/internal/contact-card.ts";

/** The bus signal fired whenever the roster or this user's own status changes. */
export const TOPIC_PRESENCE_CHANGED = "yore.buzz.presence.changed";
/** Fired when a Trystero lobby peer's data channel opens — payload `{ peerId }`. */
export const TOPIC_PEER_JOINED = "yore.buzz.presence.peer-joined";

/** The peer-id prefix of an IRC or AIM guest this desktop hosts (not a YoreNet peer). */
export const PROXY_PEER_PREFIX = "yore-proxy:";

/** The peer id a locally hosted IRC or AIM guest with `pubkey` goes by. */
export function proxyPeerIdFor(pubkey: string): string {
  return PROXY_PEER_PREFIX + pubkey;
}

/** Whether `peerId` is a locally hosted IRC or AIM guest rather than a YoreNet peer. */
export function isProxyPeerId(peerId: string): boolean {
  return typeof peerId === "string" && peerId.startsWith(PROXY_PEER_PREFIX);
}

// A roster record is exactly the unsigned presence payload another peer
// last broadcast (see protocol.ts's PresencePayload), keyed by pubkey so
// multiple identities can share one Trystero peer (host + proxy guests).
/** Someone on YoreNet (or an IRC/AIM guest hosted here): who they are and what they are up to. */
export interface RosterEntry {
  /** Their public key: who they are, however they are named. */
  pubkey: string;
  /** Their encryption key (the same key today). */
  ecdhPubkey: string;
  /** Their screen name. */
  screenName: string;
  /** "available", "away", "idle" or "offline". */
  status: string;
  /** Their away message ("" when none). */
  awayMsg: string;
  /** Their profile text. */
  profile: string;
  /** The chat rooms they are in. */
  rooms: string[];
  /** What they are listening to ("" when nothing). */
  nowPlaying: string;
  /** The game they are playing ("" when none). */
  playingGame: string;
  /** When their shared meeting ends in real epoch milliseconds, or 0 when none. */
  meetingUntil: number;
  /** Its title when they chose to show it, or an empty string. */
  meetingLabel: string;
  /** Their My Card, or null when they publish none. */
  card: ContactCard | null;
  /** When they last announced themselves, in milliseconds since 1970. */
  ts: number;
  /** The peer id their messages come from. */
  peerId: string;
}

// pubkey → roster entry (includes the Trystero / synthetic peerId)
const roster = new Map<string, RosterEntry>();

/** The bus topic `buddies` changes on. */
export const TOPIC_BUDDIES = "yore.presence.buddies";

/**
 * Everyone on YoreNet who has announced themselves, kept current as they come, go and change status.
 *
 * @example
 * ```wren
 * import "system/presence" for Presence
 * for (b in Presence.buddies) System.print("%(b.screenName): %(b.status)")
 * Presence.onBuddiesChange {|e| System.print("%(e.value.count) online") }
 * ```
 */
export const buddies = busProperty<RosterEntry[]>(TOPIC_BUDDIES, []);
// Cap-length for activity strings on receive so a hostile/buggy peer can't
// blow up the buddy-row layout with a runaway label.
const ACTIVITY_MAX = 80;
function trimActivity(s: unknown): string {
  if (typeof s !== "string") return "";
  return s.length > ACTIVITY_MAX ? s.slice(0, ACTIVITY_MAX) : s;
}
// Door-sound gating: suppress for a short window right after sign-on so
// a roster bootstrap doesn't fire a flurry of overlapping door creaks.
// Also throttle subsequent doors so bursts (e.g. one user briefly
// disconnecting and reconnecting) don't stack.
const DOOR_BOOT_SUPPRESS_MS = 3000;
const DOOR_THROTTLE_MS = 2500;
let suppressDoorUntil = 0;
let lastDoorTs = 0;
function maybePlayDoor(fn: () => Promise<void>): void {
  const now = Date.now();
  if (now < suppressDoorUntil) return;
  if (now - lastDoorTs < DOOR_THROTTLE_MS) return;
  lastDoorTs = now;
  Promise.resolve(fn()).catch(() => {});
}
// pubkey → peerId (for resolving outgoing IMs to a peer-id)
const pubkeyIndex = new Map<string, string>();
let myStatus = "available";
let myAwayMsg = "";
let myRooms: string[] = [];
const privateRooms = new Set<string>();
export function markPrivateRoom(slug: string, isPrivate: boolean): void {
  if (isPrivate) privateRooms.add(slug);
  else privateRooms.delete(slug);
  const wasPublished = myRooms.includes(slug);
  myRooms = myRooms.filter((room) => !privateRooms.has(room));
  if (wasPublished && isPrivate) announcePresence();
}
export function publishedRoomListForTests(): string[] {
  return [...myRooms];
}
let myNowPlaying = "";
let myPlayingGame = "";
let myMeeting: ActivityMeeting | null = null;
let unsubActivity: (() => void) | null = null;
const ACTIVITY_DEBOUNCE_MS = 500;
let pendingActivityRebroadcast: ReturnType<typeof setTimeout> | null = null;
// Reducer state keeps manual choice, idle, saver and meeting episode distinct.
let statusState = initialStatus();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
const HEARTBEAT_MS = 15_000;
// Multi-shot retry schedule (ms after peer-join) for re-announcing
// presence to a freshly-joined peer. The Trystero data channel can
// take a moment to settle after onPeerJoin fires, and individual
// packets can drop, so we send three times. The other peer's presence
// handler dedupes by pubkey+ts, so dupes are harmless.
const REBROADCAST_DELAYS_MS = [100, 1500, 5000];
let pendingRebroadcast: ReturnType<typeof setTimeout>[] | null = null;
const IDLE_MS = 5 * 60_000;
let lastActivityTs = Date.now();
let idleTimer: ReturnType<typeof setInterval> | null = null;
let stopUserActivity: (() => void) | null = null;

function notify(): void {
  buddies.set(getRoster());
  busEmit(TOPIC_PRESENCE_CHANGED);
}

export function putRoster(
  peerId: string,
  inner: PresencePayload,
): { isFirst: boolean; applied: boolean; offline: boolean } {
  const prev = roster.get(inner.pubkey);
  if (prev && prev.ts && (inner.ts < prev.ts || (inner.ts === prev.ts && prev.peerId !== peerId))) {
    dbg("presence: dropping stale ts from", shortPub(inner.pubkey));
    return { isFirst: false, applied: false, offline: false };
  }
  const isFirst = !prev;
  if (inner.status === "offline") {
    roster.delete(inner.pubkey);
    pubkeyIndex.delete(inner.pubkey);
    return { isFirst: false, applied: true, offline: true };
  }
  const entry: RosterEntry = {
    peerId,
    pubkey: inner.pubkey,
    ecdhPubkey: inner.ecdhPubkey,
    screenName: inner.screenName,
    status: inner.status,
    awayMsg: inner.awayMsg,
    profile: inner.profile,
    rooms: inner.rooms,
    nowPlaying: trimActivity(inner.nowPlaying),
    playingGame: trimActivity(inner.playingGame),
    ...decodeMeeting(inner, Date.now()),
    card: inner.card ?? null,
    ts: inner.ts,
  };
  roster.set(inner.pubkey, entry);
  pubkeyIndex.set(inner.pubkey, peerId);
  return { isFirst, applied: true, offline: false };
}

/**
 * Everyone on YoreNet who has announced themselves now: `buddies`' current value.
 *
 * @example
 * ```wren
 * import "system/presence" for Presence
 * System.print(Presence.getRoster().count >= 0) //> true
 * ```
 */
export function getRoster(): RosterEntry[] {
  const transport = presenceWorkerTransport();
  if (transport) return transport.getRoster();
  return [...roster.values()].map((rec) => ({ ...rec }));
}

/** The peer id `pubkey` is reachable at now, or null when they are not online. */
export function findPeerByPubkey(pubkey: string): string | null {
  const transport = presenceWorkerTransport();
  if (transport) return transport.findPeerByPubkey(pubkey);
  return pubkeyIndex.get(pubkey) || null;
}

/** The roster entry for `pubkey`, or null when they are not online. */
export function getByPubkey(pubkey: string): RosterEntry | null {
  const transport = presenceWorkerTransport();
  if (transport) return transport.getByPubkey(pubkey);
  if (!pubkey) return null;
  return roster.get(pubkey) || null;
}

/**
 * The first roster entry that comes from `peerId`, or null.
 *
 * One peer can carry several identities (a host and the IRC guests it
 * hosts): `recordsForPeer` lists them all, `getByPubkey` finds one.
 */
export function getRecord(peerId: string): RosterEntry | null {
  const transport = presenceWorkerTransport();
  if (transport) return transport.getRecord(peerId);
  if (!peerId) return null;
  for (const rec of roster.values()) {
    if (rec.peerId === peerId) return rec;
  }
  return null;
}

/** Every roster entry that comes from `peerId`. */
export function recordsForPeer(peerId: string): RosterEntry[] {
  const transport = presenceWorkerTransport();
  if (transport) return transport.recordsForPeer(peerId);
  if (!peerId) return [];
  return [...roster.values()].filter((r) => r.peerId === peerId);
}

/**
 * Inject / update a locally-hosted proxy guest on the roster (no sig check —
 * the chat bridge already holds the key). Does not touch the mesh.
 */
export function adoptLocalPresence(payload: PresencePayload): void {
  const peerId = proxyPeerIdFor(payload.pubkey);
  const { isFirst, applied, offline } = putRoster(peerId, payload);
  if (!applied) return;
  if (offline) {
    log(
      "presence: local guest signed off",
      shortPub(payload.pubkey),
      'name="' + payload.screenName + '"',
    );
    maybePlayDoor(doorSlam);
  } else if (isFirst) {
    log(
      "presence: local guest",
      shortPub(payload.pubkey),
      'name="' + payload.screenName + '"',
      "status=" + payload.status,
    );
    maybePlayDoor(doorOpen);
  }
  notify();
}

/** Drop a locally-hosted proxy guest from the roster. */
export function removeLocalPresence(pubkey: string): void {
  const prev = roster.get(pubkey);
  if (!prev || !isProxyPeerId(prev.peerId)) return;
  roster.delete(pubkey);
  pubkeyIndex.delete(pubkey);
  notify();
}

/** This user's own status: "available", "away", "idle" or "offline". */
export function getStatus(): string {
  return myStatus;
}
/** This user's away message ("" when none). */
export function getAwayMessage(): string {
  return myAwayMsg;
}

/**
 * Sets this user's status ("available", "away", …) and away message, and tells everyone.
 *
 * @example
 * ```wren
 * import "system/presence" for Presence
 * Presence.setStatus("away", "Back in five")
 * System.print(Presence.getStatus()) //> away
 * ```
 */
export async function setStatus(status: string, awayMsg = ""): Promise<void> {
  lastActivityTs = Date.now();
  await applyStatus({ type: "manual", status, awayMsg });
}

async function applyStatus(event: StatusEvent): Promise<void> {
  statusState = reduceStatus(statusState, event);
  const next = visibleStatus(statusState, now());
  if (myStatus === next.status && myAwayMsg === next.awayMsg) return;
  myStatus = next.status;
  myAwayMsg = next.awayMsg;
  const debugStorage = (globalThis as { localStorage?: { getItem(key: string): string | null } })
    .localStorage;
  if (debugStorage?.getItem("yore.buzz.meetingAwayDebug") === "1")
    console.debug("[buzz-meeting-away]", event.type, next.status, next.awayMsg);
  await broadcastPresence();
  notify();
}

/** Set the automatic meeting status policy and whether its generated message may be shared. */
export async function setMeetingAway(enabled: boolean, shareMeetings: boolean): Promise<void> {
  await applyStatus({
    type: "preferences",
    autoAway: enabled,
    shareMeetings,
  });
}

function storedMeetingAway(): { enabled: boolean; shareMeetings: boolean } {
  return {
    enabled: getAppValue("buzz", "awayDuringMeetings") === true,
    shareMeetings: getAppValue("buzz", "shareMeetings") !== false,
  };
}

/** Goes away by itself (the screen saver started), remembering the status to come back to. */
export async function beginAutoAway(awayMsg: string): Promise<void> {
  await applyStatus({ type: "saver", active: true, awayMsg });
}

/** Comes back from an automatic away (unless the status was changed meanwhile). */
export async function endAutoAway(): Promise<void> {
  await applyStatus({ type: "saver", active: false });
}

/** The user did something: an idle status turns back to available. */
export function noteActivity(): void {
  lastActivityTs = Date.now();
  if (!statusState.idle) return;
  void applyStatus({ type: "activity" });
}

/** Tells everyone which chat rooms this user is in. */
export function setRoomList(rooms: string[]): void {
  myRooms = rooms.filter((room) => !privateRooms.has(room));
  announcePresence();
}

function announcePresence(): void {
  void broadcastPresence().catch((error: unknown) => {
    warn("presence announcement failed", error);
  });
}

// Send our presence to everyone (target=undefined, default) or to a
// specific peer (used for the immediate per-peer-join targeted hello).
/** Announces this user's presence again: to everyone, or to one peer. */
export async function broadcastPresence(targetPeerId?: string): Promise<void> {
  const actions = getLobbyActions();
  if (!actions) {
    dbg("broadcastPresence: no lobby actions yet");
    return;
  }
  const id = currentIdentity();
  if (!id) {
    dbg("broadcastPresence: no identity yet");
    return;
  }
  // Buzz's Preferences keep "share what I'm playing" under Prefs ("buzz");
  // anything but an explicit false is opted in.
  const shareActivity = getAppValue("buzz", "shareActivity") !== false;
  const shareMeetings = getAppValue("buzz", "shareMeetings") !== false;
  const payload: PresencePayload = {
    pubkey: id.signingPubkey,
    ecdhPubkey: id.ecdhPubkey,
    screenName: id.screenName ?? "",
    status: myStatus,
    awayMsg: myStatus === "away" ? myAwayMsg : "",
    profile: id.profile || "",
    rooms: myRooms,
    nowPlaying: shareActivity ? myNowPlaying : "",
    playingGame: shareActivity ? myPlayingGame : "",
    ...(shareMeetings && myStatus !== "invisible"
      ? encodeMeeting(myMeeting, Date.now(), now())
      : {}),
    // The My Card goes with every hello, an empty one included: an empty
    // card says it was cleared, a hello with none says nothing about it.
    // Invisible says nothing.
    ...(myStatus !== "invisible" ? { card: id.card } : {}),
    ts: Date.now(),
    peerId: selfPeerId(),
    presenceVersion: 2,
  };
  const sig = await sign(payload, id.signingPrivateKey);
  dbg(
    "broadcastPresence:",
    targetPeerId ? "to " + targetPeerId : "broadcast",
    "status=" + myStatus,
    "rooms=",
    myRooms,
  );
  await actions.sendPresence({ ...payload, sig }, targetPeerId);
}

async function handleIncomingPresence(payload: unknown, peerId: string): Promise<void> {
  if (!payload || typeof payload !== "object") {
    warn("presence: malformed payload from", peerId);
    return;
  }
  const checked = await checkLobbyPresence(payload, peerId);
  if (!checked.ok) return;
  const inner = payload as PresencePayload;
  // Same pubkey from a second tab / re-announce: latest ts wins (putRoster).
  const { isFirst, applied, offline } = putRoster(peerId, inner);
  if (!applied) return;
  if (offline) {
    log("presence: peer signed off", shortPub(inner.pubkey), 'name="' + inner.screenName + '"');
    maybePlayDoor(doorSlam);
  } else if (isFirst) {
    log(
      "presence: new peer",
      shortPub(inner.pubkey),
      'name="' + inner.screenName + '"',
      "status=" + inner.status,
      "(roster now",
      roster.size,
      "peers)",
    );
    maybePlayDoor(doorOpen);
  } else {
    dbg("presence: update from", shortPub(inner.pubkey), "status=" + inner.status);
  }
  notify();
}

function handlePeerJoin(peerId: string): void {
  log("lobby peer joined: peerId=" + peerId, "(WebRTC channel open)");
  // Fast path: immediately send our presence DIRECTLY to the new peer.
  // Targeted sends bypass the broadcast fanout and reach exactly one
  // peer, with no debounce. This is the primary delivery — the rest
  // of the retries below are safety nets for the rare case where the
  // data channel isn't fully settled at onPeerJoin time and the first
  // packet drops.
  broadcastPresence(peerId).catch((e: unknown) => {
    warn("targeted presence threw", e);
  });
  // Proxy guest identities rebroadcast via chat-bridge on this topic.
  busEmit(TOPIC_PEER_JOINED, { peerId });

  // Retry safety net: a few broadcasts at increasing delays. Receiver
  // dedupes by ts so dupes are harmless. Single-fire guard so a burst
  // of joins (typical at sign-on) doesn't schedule N parallel bursts.
  if (pendingRebroadcast) return;
  pendingRebroadcast = [];
  for (const delay of REBROADCAST_DELAYS_MS) {
    pendingRebroadcast.push(
      setTimeout(() => {
        dbg("rebroadcasting presence after peer-join (+" + String(delay) + "ms)");
        announcePresence();
      }, delay),
    );
  }
  pendingRebroadcast.push(
    setTimeout(
      () => {
        pendingRebroadcast = null;
      },
      (REBROADCAST_DELAYS_MS.at(-1) ?? 0) + 100,
    ),
  );
}

function handlePeerLeave(peerId: string): void {
  const gone = recordsForPeer(peerId);
  if (gone.length === 0) {
    dbg("lobby peer left (unknown):", peerId);
    return;
  }
  for (const rec of gone) {
    log("lobby peer left: peerId=" + peerId, "pubkey=" + shortPub(rec.pubkey));
    roster.delete(rec.pubkey);
    pubkeyIndex.delete(rec.pubkey);
  }
  notify();
  maybePlayDoor(doorSlam);
}

let running = false;

/** Whether presence is running (the user is signed on to the lobby). */
export function isPresenceRunning(): boolean {
  return running;
}

export function start(room: LobbyRoom): void {
  // Idempotent — ensureBuzzService and the Buzz app may both call start.
  if (running) return;
  running = true;
  const meetingAway = storedMeetingAway();
  statusState = reduceStatus(statusState, {
    type: "preferences",
    autoAway: meetingAway.enabled,
    shareMeetings: meetingAway.shareMeetings,
  });
  const actions = getLobbyActions();
  actions?.recvPresence(handleIncomingPresence);
  room.onPeerJoin(handlePeerJoin);
  room.onPeerLeave(handlePeerLeave);

  // Mute the door sounds while the initial roster syncs in. Anyone who
  // was already online when we signed on shouldn't trigger a creak.
  suppressDoorUntil = Date.now() + DOOR_BOOT_SUPPRESS_MS;
  heartbeatTimer = setInterval(announcePresence, HEARTBEAT_MS);
  idleTimer = setInterval(() => {
    if (statusState.chosenStatus !== "available") return;
    if (Date.now() - lastActivityTs > IDLE_MS) {
      void applyStatus({ type: "idle" });
    }
  }, 30_000);

  // Subscribe to activity. property.on fires immediately with the
  // current value so this also covers the seed case (Amp may have
  // started a track before sign-on).
  unsubActivity = activityProp.on(({ music, game, meeting }) => {
    const nextNow = music?.title || "";
    const nextGame = game?.label || "";
    if (
      nextNow === myNowPlaying &&
      nextGame === myPlayingGame &&
      meeting?.until === myMeeting?.until &&
      meeting?.label === myMeeting?.label
    )
      return;
    myNowPlaying = nextNow;
    myPlayingGame = nextGame;
    myMeeting = meeting;
    void applyStatus({ type: "meeting", meeting });
    // Debounce — pause→play and rapid window-focus changes can fire several
    // emits in a row; collapse them into a single broadcast.
    if (pendingActivityRebroadcast) return;
    pendingActivityRebroadcast = setTimeout(() => {
      pendingActivityRebroadcast = null;
      announcePresence();
    }, ACTIVITY_DEBOUNCE_MS);
  });

  stopUserActivity = onUserActivity(noteActivity);
}

export function stop(): void {
  if (!running) return;
  running = false;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (idleTimer) clearInterval(idleTimer);
  if (pendingRebroadcast) {
    for (const t of pendingRebroadcast) clearTimeout(t);
    pendingRebroadcast = null;
  }
  if (pendingActivityRebroadcast) {
    clearTimeout(pendingActivityRebroadcast);
    pendingActivityRebroadcast = null;
  }
  if (unsubActivity) {
    unsubActivity();
    unsubActivity = null;
  }
  heartbeatTimer = null;
  idleTimer = null;
  // Door-sound state — reset so the next sign-on session starts fresh.
  suppressDoorUntil = 0;
  lastDoorTs = 0;
  stopUserActivity?.();
  stopUserActivity = null;
  roster.clear();
  pubkeyIndex.clear();
  myStatus = "available";
  myAwayMsg = "";
  myRooms = [];
  myNowPlaying = "";
  myPlayingGame = "";
  myMeeting = null;
  statusState = initialStatus();
  notify();
}

export async function announceGoodbye(): Promise<void> {
  myStatus = "offline";
  await broadcastPresence();
}

/** Test helper — clear roster / timers without requiring start(). */
export function resetPresenceForTests(): void {
  running = false;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (idleTimer) clearInterval(idleTimer);
  if (pendingRebroadcast) {
    for (const t of pendingRebroadcast) clearTimeout(t);
    pendingRebroadcast = null;
  }
  if (pendingActivityRebroadcast) {
    clearTimeout(pendingActivityRebroadcast);
    pendingActivityRebroadcast = null;
  }
  if (unsubActivity) {
    unsubActivity();
    unsubActivity = null;
  }
  heartbeatTimer = null;
  idleTimer = null;
  suppressDoorUntil = 0;
  lastDoorTs = 0;
  roster.clear();
  pubkeyIndex.clear();
  myStatus = "available";
  myAwayMsg = "";
  myRooms = [];
  privateRooms.clear();
  myNowPlaying = "";
  myPlayingGame = "";
  myMeeting = null;
  statusState = initialStatus();
}
