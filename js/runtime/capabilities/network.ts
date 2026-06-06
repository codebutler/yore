// pc-os/network — P2P connectivity as an inert, per-app facade over the host
// Trystero stack (/legacy/network: ensureOnline + the connect state machine +
// TURN + the instrumented joinRoom with peer tracking / byte counters).
//
// SES: a Trystero room exposes live RTCPeerConnections (room.getPeers() returns
// `{ peerId: RTCPeerConnection }`); those host objects must NEVER cross into a
// compartment. This facade wraps each room so a compartment only ever sees inert
// values — peer ids are STRINGS (Object.keys, never the connections), makeAction's
// send/recv carry JSON-/binary-serializable data + string peer ids, and the
// peer-join/leave callbacks receive a string id. Nothing returned holds a host
// reference. (verify-network: inert projection + a SELF-loopback send→recv
// roundtrip; real multi-peer exchange is verified on the PR preview.)
//
// Per-app: the calling app's id is the Trystero `appId`, so one app's room "foo"
// and another's "foo" don't collide (v1's per-app APP_ID isolation). Bound at the
// module map via createNetwork(appId), like pc-os/storage.
//
// The v1 dial-up modal is v1 host chrome (`#content` desktop) absent in v2;
// /legacy/network now skips it gracefully (a v2 dial-up modal is separate host
// chrome — TODO), so ensureOnline resolves headless under ?mocknet=1.
import * as net from "/legacy/network/index.js";

export type NetworkState = "offline" | "connecting" | "online";

/** A named message channel on a room — send to peers / SELF, receive inbound. */
export interface Action {
  /** Send inert data to all peers, specific peer id(s), or SELF (loopback). */
  send(data: unknown, target?: string | string[] | symbol): void;
  /** Receive inbound (inert data, sender peer id — a string, or SELF for loopback). */
  recv(handler: (data: unknown, peerId: string | symbol) => void): void;
}

/** An inert view of a Trystero room — peer ids are strings, never connections. */
export interface Room {
  makeAction(name: string): Action;
  onPeerJoin(handler: (peerId: string) => void): void;
  onPeerLeave(handler: (peerId: string) => void): void;
  /** Connected peer ids (the KEYS of getPeers — never the RTCPeerConnections). */
  getPeers(): string[];
  leave(): void;
}

/** The per-app network facade (bound to the calling app's id as the Trystero appId). */
export interface AppNetwork {
  /** Loopback target for Action.send — delivers to this peer's own recv handler. */
  readonly SELF: symbol;
  /** Bring the connection up (opens the dial-up modal while offline); resolves online. */
  ensureOnline(): Promise<void>;
  getState(): NetworkState;
  /** Subscribe to state changes; fires immediately with the current state. Returns unsubscribe. */
  onState(handler: (state: NetworkState) => void): () => void;
  /** Join (or create) a room by id; returns an inert room facade. */
  joinRoom(roomId: string, opts?: { password?: string }): Room;
}

export function createNetwork(appId: string): AppNetwork {
  return {
    SELF: net.SELF,
    async ensureOnline() {
      await net.ensureOnline();
    },
    getState() {
      return net.getState();
    },
    onState(handler: (state: NetworkState) => void) {
      return net.networkState.on((s: NetworkState) => handler(s));
    },
    joinRoom(roomId: string, opts: { password?: string } = {}): Room {
      // room is host-realm (any, from the untyped legacy module) — never surfaced.
      const room = net.getTrystero().joinRoom({ appId, password: opts.password }, roomId);
      return {
        makeAction(name: string): Action {
          const [send, recv] = room.makeAction(name);
          return {
            send(data: unknown, target?: string | string[] | symbol) {
              send(data, target);
            },
            recv(handler: (data: unknown, peerId: string | symbol) => void) {
              recv((data: unknown, peerId: string | symbol) => handler(data, peerId));
            },
          };
        },
        onPeerJoin(handler: (peerId: string) => void) {
          room.onPeerJoin((id: string) => handler(id));
        },
        onPeerLeave(handler: (peerId: string) => void) {
          room.onPeerLeave((id: string) => handler(id));
        },
        getPeers() {
          return Object.keys(room.getPeers?.() ?? {});
        },
        leave() {
          room.leave();
        },
      };
    },
  };
}
