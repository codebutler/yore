// Online roster: who's connected to the lobby right now, what their
// announced status / screen name / pubkeys are. Also drives the local
// idle timer that auto-flips Available → Idle after 5 minutes.

import { getLobbyActions } from "./net.ts";
import { sign, verify } from "./protocol.ts";
import { current as currentIdentity } from "../identity.js";
import { log, dbg, warn, shortPub } from "./debug.ts";
import { doorOpen, doorSlam } from "./sounds.ts";
import { activityProp } from "../activity.ts";
import { emit as busEmit } from "../bus.js";

export const TOPIC_PRESENCE_CHANGED = "cb.buzz.presence.changed";

// peerId → { pubkey, ecdhPubkey, screenName, status, awayMsg, profile, rooms,
//             nowPlaying, playingGame, lastTs }
const roster = new Map();
// Cap-length for activity strings on receive so a hostile/buggy peer can't
// blow up the buddy-row layout with a runaway label.
const ACTIVITY_MAX = 80;
function trimActivity(s: string | any[]) {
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
function maybePlayDoor(fn: { (): Promise<void>; (): Promise<void>; (): Promise<void>; (): any }) {
  const now = Date.now();
  if (now < suppressDoorUntil) return;
  if (now - lastDoorTs < DOOR_THROTTLE_MS) return;
  lastDoorTs = now;
  Promise.resolve(fn()).catch(() => {});
}
// pubkey → peerId (for resolving outgoing IMs to a peer-id)
const pubkeyIndex = new Map();
let myStatus = "available";
let myAwayMsg = "";
let myRooms: string | any[] = [];
let myNowPlaying = "";
let myPlayingGame = "";
let unsubActivity: (() => any) | null = null;
const ACTIVITY_DEBOUNCE_MS = 500;
let pendingActivityRebroadcast: number | null = null;
// When the screensaver flips us to Away, remember what we were before so
// we can flip back on dismiss. Cleared if the user manually picks a
// status while the auto-away is in effect.
let autoAwayPriorStatus: string | null = null;
let heartbeatTimer: number | null = null;
const HEARTBEAT_MS = 15_000;
// Multi-shot retry schedule (ms after peer-join) for re-announcing
// presence to a freshly-joined peer. The Trystero data channel can
// take a moment to settle after onPeerJoin fires, and individual
// packets can drop, so we send three times. The other peer's presence
// handler dedupes by pubkey+ts, so dupes are harmless.
const REBROADCAST_DELAYS_MS = [100, 1500, 5000];
let pendingRebroadcast: number[] | null = null;
const IDLE_MS = 5 * 60_000;
let lastActivityTs = Date.now();
let idleTimer: number | null = null;

function notify() {
  busEmit(TOPIC_PRESENCE_CHANGED);
}

export function getRoster() {
  return [...roster.entries()].map(([peerId, rec]) => ({ peerId, ...rec }));
}

export function findPeerByPubkey(pubkey: string) {
  return pubkeyIndex.get(pubkey) || null;
}

export function getRecord(peerId: any) {
  return roster.get(peerId) || null;
}

export function getStatus() {
  return myStatus;
}
export function getAwayMessage() {
  return myAwayMsg;
}

export async function setStatus(status: string, awayMsg = "") {
  myStatus = status;
  myAwayMsg = awayMsg;
  lastActivityTs = Date.now();
  // A manual setStatus invalidates any pending screensaver-restore.
  autoAwayPriorStatus = null;
  await broadcastPresence();
  // Local listeners (e.g. buddy list dropdown / self badge) need to
  // re-render. handleIncomingPresence only fires for OTHER peers'
  // presence, so we have to notify ourselves explicitly.
  notify();
}

// Called by the screensaver bridge. Saves the prior status so we can
// flip back automatically when the saver dismisses — unless the user
// manually changes status in the meantime (which clears the saved one).
export async function beginAutoAway(awayMsg: string) {
  if (autoAwayPriorStatus !== null) return; // already auto-away
  autoAwayPriorStatus = myStatus;
  myStatus = "away";
  myAwayMsg = awayMsg || "";
  await broadcastPresence();
  notify();
}

export async function endAutoAway() {
  if (autoAwayPriorStatus === null) return;
  const restore = autoAwayPriorStatus;
  autoAwayPriorStatus = null;
  // Only restore if we're still in the auto-away state. If something
  // else changed the status, leave it alone.
  if (myStatus === "away") {
    myStatus = restore;
    myAwayMsg = "";
    await broadcastPresence();
    notify();
  }
}

export function noteActivity() {
  lastActivityTs = Date.now();
  if (myStatus === "idle") {
    myStatus = "available";
    broadcastPresence();
  }
}

export function setRoomList(rooms: any[]) {
  myRooms = [...rooms];
  broadcastPresence();
}

// Send our presence to everyone (target=undefined, default) or to a
// specific peer (used for the immediate per-peer-join targeted hello).
export async function broadcastPresence(targetPeerId?: string) {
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
  // shareActivity defaults to true — pre-existing identities won't have
  // this pref recorded yet, so treat anything other than an explicit
  // `false` as opted-in.
  const shareActivity = id.prefs?.shareActivity !== false;
  const payload = {
    pubkey: id.signingPubkey,
    ecdhPubkey: id.ecdhPubkey,
    screenName: id.screenName,
    status: myStatus,
    awayMsg: myStatus === "away" ? myAwayMsg : "",
    profile: id.profile || "",
    rooms: myRooms,
    nowPlaying: shareActivity ? myNowPlaying : "",
    playingGame: shareActivity ? myPlayingGame : "",
    ts: Date.now(),
  };
  const sig = await sign(payload, id.signingPrivateKey);
  dbg(
    "broadcastPresence:",
    targetPeerId ? "to " + targetPeerId : "broadcast",
    "status=" + myStatus,
    "rooms=",
    myRooms,
  );
  actions.sendPresence?.({ ...payload, sig }, targetPeerId);
}

async function handleIncomingPresence(payload: { [x: string]: any; sig: any }, peerId: string) {
  if (!payload || typeof payload !== "object") {
    warn("presence: malformed payload from", peerId);
    return;
  }
  const { sig, ...inner } = payload;
  if (!sig || !inner.pubkey) {
    warn("presence: missing sig/pubkey from", peerId);
    return;
  }
  const ok = await verify(inner, sig, inner.pubkey);
  if (!ok) {
    warn(
      "presence: signature FAILED from peerId",
      peerId,
      "claimed pubkey",
      shortPub(inner.pubkey),
    );
    return;
  }
  // Same user from a second tab: latest presence wins.
  const prev = roster.get(peerId);
  if (prev && prev.ts && inner.ts < prev.ts) {
    dbg("presence: dropping stale ts from", shortPub(inner.pubkey));
    return;
  }
  const isFirstSighting = !prev;
  roster.set(peerId, {
    pubkey: inner.pubkey,
    ecdhPubkey: inner.ecdhPubkey,
    screenName: inner.screenName,
    status: inner.status,
    awayMsg: inner.awayMsg,
    profile: inner.profile,
    rooms: inner.rooms || [],
    nowPlaying: trimActivity(inner.nowPlaying),
    playingGame: trimActivity(inner.playingGame),
    ts: inner.ts,
  });
  pubkeyIndex.set(inner.pubkey, peerId);
  if (inner.status === "offline") {
    roster.delete(peerId);
    pubkeyIndex.delete(inner.pubkey);
    log("presence: peer signed off", shortPub(inner.pubkey), 'name="' + inner.screenName + '"');
    maybePlayDoor(doorSlam);
  } else if (isFirstSighting) {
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

function handlePeerJoin(peerId: string) {
  log("lobby peer joined: peerId=" + peerId, "(WebRTC channel open)");
  // Fast path: immediately send our presence DIRECTLY to the new peer.
  // Targeted sends bypass the broadcast fanout and reach exactly one
  // peer, with no debounce. This is the primary delivery — the rest
  // of the retries below are safety nets for the rare case where the
  // data channel isn't fully settled at onPeerJoin time and the first
  // packet drops.
  broadcastPresence(peerId).catch((e) => warn("targeted presence threw", e));

  // Retry safety net: a few broadcasts at increasing delays. Receiver
  // dedupes by ts so dupes are harmless. Single-fire guard so a burst
  // of joins (typical at sign-on) doesn't schedule N parallel bursts.
  if (pendingRebroadcast) return;
  pendingRebroadcast = [];
  for (const delay of REBROADCAST_DELAYS_MS) {
    pendingRebroadcast.push(
      setTimeout(() => {
        dbg("rebroadcasting presence after peer-join (+" + delay + "ms)");
        broadcastPresence();
      }, delay),
    );
  }
  pendingRebroadcast.push(
    setTimeout(
      () => {
        pendingRebroadcast = null;
      },
      REBROADCAST_DELAYS_MS[REBROADCAST_DELAYS_MS.length - 1] + 100,
    ),
  );
}

function handlePeerLeave(peerId: string | any[]) {
  const rec = roster.get(peerId);
  if (rec) {
    log("lobby peer left: peerId=" + peerId, "pubkey=" + shortPub(rec.pubkey));
    pubkeyIndex.delete(rec.pubkey);
    roster.delete(peerId);
    notify();
    maybePlayDoor(doorSlam);
  } else {
    dbg("lobby peer left (unknown):", peerId);
  }
}

export function start(room: {
  onPeerJoin: (arg0: (peerId: any) => void) => void;
  onPeerLeave: (arg0: (peerId: any) => void) => void;
}) {
  const actions = getLobbyActions();
  actions?.recvPresence?.(handleIncomingPresence);
  room.onPeerJoin(handlePeerJoin);
  room.onPeerLeave(handlePeerLeave);

  // Mute the door sounds while the initial roster syncs in. Anyone who
  // was already online when we signed on shouldn't trigger a creak.
  suppressDoorUntil = Date.now() + DOOR_BOOT_SUPPRESS_MS;
  heartbeatTimer = setInterval(() => broadcastPresence(), HEARTBEAT_MS);
  idleTimer = setInterval(() => {
    if (myStatus !== "available") return;
    if (Date.now() - lastActivityTs > IDLE_MS) {
      myStatus = "idle";
      broadcastPresence();
    }
  }, 30_000);

  // Subscribe to activity. property.on fires immediately with the
  // current value so this also covers the seed case (Amp may have
  // started a track before sign-on).
  unsubActivity = activityProp.on(
    ({ music, game }: { music: { title?: string } | null; game: { label?: string } | null }) => {
      const nextNow = music?.title || "";
      const nextGame = game?.label || "";
      if (nextNow === myNowPlaying && nextGame === myPlayingGame) return;
      myNowPlaying = nextNow;
      myPlayingGame = nextGame;
      // Debounce — pause→play and rapid window-focus changes can fire several
      // emits in a row; collapse them into a single broadcast.
      if (pendingActivityRebroadcast) return;
      pendingActivityRebroadcast = setTimeout(() => {
        pendingActivityRebroadcast = null;
        broadcastPresence();
      }, ACTIVITY_DEBOUNCE_MS);
    },
  );

  document.addEventListener("mousemove", noteActivity, { passive: true });
  document.addEventListener("keydown", noteActivity, { passive: true });
}

export function stop() {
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
  document.removeEventListener("mousemove", noteActivity);
  document.removeEventListener("keydown", noteActivity);
  roster.clear();
  pubkeyIndex.clear();
  myStatus = "available";
  myAwayMsg = "";
  myRooms = [];
  myNowPlaying = "";
  myPlayingGame = "";
  notify();
}

export async function announceGoodbye() {
  myStatus = "offline";
  await broadcastPresence();
}
