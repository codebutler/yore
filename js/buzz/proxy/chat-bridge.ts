// chat-bridge.ts — minimal Buzz room join/send/recv for the guest proxy.
// Does not touch js/apps/buzz (no storage / UI). Wire format matches rooms.ts.

import { current as currentIdentity } from "../../identity.ts";
import {
  joinChatRoom,
  leaveChatRoom,
  getJoinedRoom,
  listJoinedRooms,
  sign,
  verify,
  newMsgId,
} from "../net.ts";
import { setRoomList, TOPIC_PRESENCE_CHANGED, getRoster } from "../presence.ts";
import { on as busOn } from "../../bus.ts";
import { ensureBuzzService, releaseBuzzService, getLobbyActions, resolvePeer } from "../service.ts";
import { SELF } from "../../network/index.ts";
import type { PeerTarget } from "../net.ts";
import { dbg, warn } from "../debug.ts";

export type ChatStyle = { action?: boolean };

export interface BridgeHandlers {
  onIm?: (fromPubkey: string, screenName: string, text: string, action?: boolean) => void;
  onChat?: (
    slug: string,
    fromPubkey: string,
    screenName: string,
    text: string,
    action?: boolean,
  ) => void;
  onRoster?: () => void;
  onPeerOffline?: (pubkey: string) => void;
}

const roomHandlers = new Map<string, Set<BridgeHandlers>>();
let lobbyWired = false;
const proxySessions = new Set<BridgeHandlers>();

function refreshRoomList(): void {
  setRoomList(listJoinedRooms());
}

async function wireLobbyOnce(): Promise<void> {
  if (lobbyWired) return;
  lobbyWired = true;
  const actions = getLobbyActions();
  if (!actions) return;

  actions.recvIm(async (payload, peerId) => {
    if (!payload || typeof payload !== "object") return;
    const { sig, ...rest } = payload as {
      sig?: string;
      msgId?: string;
      body?: { text?: string; action?: boolean };
      ts?: number;
    };
    if (!sig || !rest.body) return;
    const roster = getRoster();
    const rec =
      peerId === (SELF as unknown as string) ? null : roster.find((r) => r.peerId === peerId);
    // SELF loopback uses symbol; presence recordFor isn't here — skip verify for unknown.
    let pubkey = rec?.pubkey;
    let screenName = rec?.screenName || "unknown";
    if (!pubkey) {
      // Try verify against each roster member (rare race).
      for (const r of roster) {
        if (await verify(rest as object, sig, r.pubkey)) {
          pubkey = r.pubkey;
          screenName = r.screenName;
          break;
        }
      }
    } else if (!(await verify(rest as object, sig, pubkey))) {
      warn("bridge: im sig failed");
      return;
    }
    if (!pubkey) return;
    const text = rest.body.text || "";
    const action = !!rest.body.action;
    for (const h of proxySessions) h.onIm?.(pubkey, screenName, text, action);
  });

  busOn(TOPIC_PRESENCE_CHANGED, () => {
    for (const h of proxySessions) h.onRoster?.();
  });
}

export async function acquireBridge(handlers: BridgeHandlers): Promise<() => void> {
  await ensureBuzzService("proxy");
  await wireLobbyOnce();
  proxySessions.add(handlers);
  return () => {
    proxySessions.delete(handlers);
    for (const set of roomHandlers.values()) set.delete(handlers);
    void releaseBuzzService("proxy");
  };
}

export async function sendImToPubkey(
  pubkey: string,
  text: string,
  style: ChatStyle = {},
): Promise<boolean> {
  const id = currentIdentity();
  const actions = getLobbyActions();
  if (!id || !actions) return false;
  let peerId: PeerTarget | null = resolvePeer(pubkey);
  if (!peerId) {
    if (pubkey === id.signingPubkey) peerId = SELF;
    else return false;
  }
  const body: { text: string; action?: boolean } = { text };
  if (style.action) body.action = true;
  const payload = { msgId: newMsgId(), body, ts: Date.now() };
  const sig = await sign(payload, id.signingPrivateKey);
  try {
    await actions.sendIm({ ...payload, sig }, peerId);
    return true;
  } catch (e) {
    warn("bridge: sendIm failed", String(e));
    return false;
  }
}

export async function joinBridgeRoom(slug: string, handlers: BridgeHandlers): Promise<boolean> {
  const s = slug.replace(/^#/, "").toLowerCase();
  try {
    const entry = await joinChatRoom(s);
    let set = roomHandlers.get(s);
    if (!set) {
      set = new Set();
      roomHandlers.set(s, set);
      entry.actions.recvChat(async (payload) => {
        if (!payload || typeof payload !== "object") return;
        const p = payload as {
          sig?: string;
          msgId?: string;
          fromPubkey?: string;
          screenName?: string;
          body?: { text?: string; action?: boolean };
          ciphertext?: string;
        };
        // Skip password-room envelopes for the proxy MVP.
        if (p.ciphertext && !p.fromPubkey) return;
        if (!p.sig || !p.fromPubkey || !p.body) return;
        if (
          !(await verify(
            {
              msgId: p.msgId,
              ts: (p as { ts?: number }).ts,
              fromPubkey: p.fromPubkey,
              screenName: p.screenName,
              body: p.body,
            } as object,
            p.sig,
            p.fromPubkey,
          ))
        ) {
          return;
        }
        const text = p.body.text || "";
        const action = !!p.body.action;
        for (const h of roomHandlers.get(s) || []) {
          h.onChat?.(s, p.fromPubkey!, p.screenName || "?", text, action);
        }
      });
      // Announce presence in-room.
      const id = currentIdentity()!;
      const pres = { pubkey: id.signingPubkey, screenName: id.screenName, ts: Date.now() };
      const psig = await sign(pres, id.signingPrivateKey);
      try {
        await entry.actions.sendPresence({ ...pres, sig: psig });
      } catch {}
    }
    set.add(handlers);
    refreshRoomList();
    return true;
  } catch (e) {
    warn("bridge: joinRoom failed", s, String(e));
    return false;
  }
}

export async function leaveBridgeRoom(slug: string, handlers: BridgeHandlers): Promise<void> {
  const s = slug.replace(/^#/, "").toLowerCase();
  const set = roomHandlers.get(s);
  if (set) {
    set.delete(handlers);
    if (set.size === 0) {
      roomHandlers.delete(s);
      leaveChatRoom(s);
      refreshRoomList();
    }
  }
}

export async function sendBridgeChat(
  slug: string,
  text: string,
  style: ChatStyle = {},
): Promise<boolean> {
  const s = slug.replace(/^#/, "").toLowerCase();
  const entry = getJoinedRoom(s);
  const id = currentIdentity();
  if (!entry || !id) return false;
  const body: { text: string; action?: boolean } = { text };
  if (style.action) body.action = true;
  const inner = {
    msgId: newMsgId(),
    ts: Date.now(),
    fromPubkey: id.signingPubkey,
    screenName: id.screenName || "me",
    body,
  };
  const sig = await sign(inner, id.signingPrivateKey);
  try {
    await entry.actions.sendChat({ ...inner, sig });
    return true;
  } catch (e) {
    warn("bridge: sendChat failed", String(e));
    return false;
  }
}

export function listBridgeRooms(): string[] {
  return listJoinedRooms();
}

export { dbg };
