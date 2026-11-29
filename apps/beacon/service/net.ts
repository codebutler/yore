import { promiseFrom } from "../../../sdk/std/promise.ts";
// apps/beacon/service/net.ts
// Beacon's networking. Joins the dedicated `yore-beacon` YoreNet room
// (sdk/net/rooms.ts) and is the only Beacon module that touches the network.
//
// Live tier: `post()` broadcasts a signed event on the `evt` action; online
// followers receive it, verify + cache it, and surface it via onEvent — the
// reader updates with no polling.
// Durable tier: presence (`hello`) builds a roster of reachable feeds (each
// peer announces its own pubkey/screenName, so others can discover and
// subscribe). `freq`/`fresp` let a follower backfill an author's feed on
// reconnect, so posts published while you were offline arrive on catch-up.
//
// Channel names must fit the 12-byte limit: evt, hello, freq, fresp.

import { noteActivity } from "../../../sdk/system/yorenet.ts";
import { join, type Room, type RoomChannel } from "../../../sdk/net/rooms.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";
import {
  publicIdentity as loadOrCreate,
  currentIdentity as current,
} from "../../../sdk/system/identity.ts";
import { makeEvent, verifyEvent, ROOM, APP_ID, EVENT_KINDS } from "./protocol.ts";
import { sign } from "../../../sdk/system/identity.ts";
import { now } from "../../../sdk/std/time.ts";
import { putSeen, putMyEvent, getMyEventsSince, type BeaconEvent } from "./store.ts";

// One channel as this module speaks it: its payload typed on the way out,
// narrowed by the handler on the way in (peers send what they like).
type BeaconAction<T> = [
  (data: T, peerId?: string) => void,
  (fn: (data: T, peerId: string) => void | Promise<void>) => void,
];
function action<T>(channel: RoomChannel): BeaconAction<T> {
  return [
    (data, peerId) => {
      channel.send(data as unknown as JsonValue, peerId);
    },
    (fn) => {
      channel.onMessage((m) => {
        const completion = fn(m.data as unknown as T, m.from);
        if (completion)
          completion.catch((error: unknown) => {
            console.error("[beacon] receive failed:", error);
          });
      });
    },
  ];
}
type HelloPayload = { pubkey?: string; screenName?: string };
type FreqPayload = { reqId: string; sinceTs?: number };
type FrespPayload = { reqId: string; events?: BeaconEvent[] };
type BeaconActions = {
  sendHello: (payload: HelloPayload) => void;
  sendEvt: (event: BeaconEvent, peerId?: string) => void;
  sendFreq: (payload: FreqPayload, peerId: string) => void;
  sendFresp?: (payload: FrespPayload, peerId: string) => void;
};
type RosterEntry = { peerId: string; pubkey: string; screenName: string };
type PendingReq = { resolve: (n: number) => void; events: BeaconEvent[] };

let room: Room | null = null;
let actions: BeaconActions | null = null;
let started = false;
let handlers: {
  onEvent: ((e: BeaconEvent) => void) | null | undefined;
  onRoster: ((r: object[]) => void) | null | undefined;
} = { onEvent: null, onRoster: null };
const roster = new Map<string, RosterEntry>(); // peerId -> { peerId, pubkey, screenName }
const pubkeyToPeer = new Map<string, string>(); // pubkey -> peerId
const pendingReq = new Map<string, PendingReq>(); // reqId -> { resolve, events: [] }

// current() is null until loadOrCreate() resolves; the authoring entry
// points below all run after start() has awaited it, so a missing identity
// is a programming error worth failing loudly on.
function requireIdentity() {
  const c = current();
  if (!c) throw new Error("identity not loaded");
  return c;
}

export function MY_PUBKEY() {
  const c = current();
  return c ? c.pubkey : null;
}

export function getRoster() {
  return [...roster.values()];
}

export function peerForPubkey(pubkey: string) {
  return pubkeyToPeer.get(pubkey) || null;
}

export async function start(
  opts: { onEvent?: (e: BeaconEvent) => void; onRoster?: (r: object[]) => void } = {},
) {
  handlers = { onEvent: opts.onEvent, onRoster: opts.onRoster };
  if (started) return;
  await loadOrCreate();
  const joinedRoom = await join(ROOM, { app: APP_ID });
  room = joinedRoom;
  actions = setupActions(joinedRoom);
  started = true;
  broadcastHello();
  joinedRoom.onJoin(() => {
    broadcastHello();
  });
  joinedRoom.onLeave((peerId: string) => {
    const rec = roster.get(peerId);
    if (rec) pubkeyToPeer.delete(rec.pubkey);
    roster.delete(peerId);
    handlers.onRoster?.(getRoster());
  });
}

export function stop() {
  return promiseFrom(() => {
    const activeRoom = room;
    if (activeRoom) {
      activeRoom.leave();
    }
    room = null;
    actions = null;
    started = false;
    roster.clear();
    pubkeyToPeer.clear();
    pendingReq.clear();
  });
}

function setupActions(r: Room): BeaconActions {
  const [sendEvt, recvEvt] = action<BeaconEvent>(r.channel("evt"));
  const [sendHello, recvHello] = action<HelloPayload>(r.channel("hello"));
  const [sendFreq, recvFreq] = action<FreqPayload>(r.channel("freq"));
  const [sendFresp, recvFresp] = action<FrespPayload>(r.channel("fresp"));

  recvEvt(async (event) => {
    await ingest(event);
  });

  recvHello((hello: HelloPayload | null | undefined, peerId) => {
    if (!hello || typeof hello.pubkey !== "string" || !/^[0-9a-f]{64}$/.test(hello.pubkey)) return;
    const rec = { peerId, pubkey: hello.pubkey, screenName: hello.screenName || "" };
    roster.set(peerId, rec);
    pubkeyToPeer.set(hello.pubkey, peerId);
    handlers.onRoster?.(getRoster());
  });

  recvFreq(async (payload: FreqPayload | null | undefined, peerId) => {
    const { reqId, sinceTs } = payload || ({} as FreqPayload);
    const events = await getMyEventsSince(typeof sinceTs === "number" ? sinceTs : 0);
    sendFresp({ reqId, events }, peerId);
  });

  recvFresp(async (payload: FrespPayload | null | undefined) => {
    noteActivity();
    const { reqId, events } = payload || ({} as FrespPayload);
    const pend = pendingReq.get(reqId);
    if (!pend) return;
    for (const ev of events || []) {
      if (await verifyEvent(ev)) {
        await putSeen(ev);
        handlers.onEvent?.(ev);
        pend.events.push(ev);
      }
    }
    pend.resolve(pend.events.length);
    pendingReq.delete(reqId);
  });

  return { sendEvt, sendHello, sendFreq, sendFresp };
}

async function ingest(event: BeaconEvent) {
  if (!(await verifyEvent(event))) return;
  noteActivity();
  await putSeen(event);
  handlers.onEvent?.(event);
}

function broadcastHello() {
  if (!actions) return;
  const c = current();
  actions.sendHello({ pubkey: c?.pubkey, screenName: c?.screenName || "" });
}

// Author a post to YOUR feed: store locally, broadcast to the room, and
// loop it back so it shows immediately.
export async function post(title: string, body: string) {
  const c = requireIdentity();
  const event = await makeEvent(
    { kind: EVENT_KINDS.POST, author: c.pubkey, ts: now(), title, body },
    (message) => sign(message),
  );
  await putMyEvent(event);
  await putSeen(event);
  actions?.sendEvt(event);
  handlers.onEvent?.(event); // loopback so it shows immediately
  return event;
}

// Ask `pubkey`'s peer for everything they've published since `sinceTs`.
// Resolves the number of new events ingested, or 0 on timeout / offline.
export async function backfillFrom(pubkey: string, sinceTs: number) {
  if (!actions) return 0;
  const peerId = pubkeyToPeer.get(pubkey);
  if (!peerId) return 0;
  const reqId = Math.random().toString(36).slice(2, 10);
  const done = new Promise<number>((resolve) => pendingReq.set(reqId, { resolve, events: [] }));
  actions.sendFreq({ reqId, sinceTs: sinceTs || 0 }, peerId);
  const result = await Promise.race([
    done,
    new Promise<number>((resolve) =>
      setTimeout(() => {
        resolve(0);
      }, 8000),
    ),
  ]);
  pendingReq.delete(reqId);
  return result;
}
