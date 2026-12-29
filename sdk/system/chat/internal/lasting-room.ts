// A chat room that outlasts its connection. Going offline ends every room of the
// network's for good; whoever holds this one keeps its handlers and its senders,
// and it is joined again when the network is back. In between it is a room with
// nobody else in it.

import type { RoomProof } from "../../yorenet/internal/peer-proof.ts";
import { log } from "./debug.ts";

type Receive = (payload: unknown, peerId: string, metadata?: unknown) => void;
type Send = (payload: unknown, target?: string) => Promise<void>;

/** The room of one connection, as the network gives it. */
export interface PassingRoom {
  leave(): unknown;
  makeAction(name: string): readonly unknown[];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
}
export interface Joined {
  readonly room: PassingRoom;
  readonly proof: RoomProof | null;
}

/** Tells whether the network came or went, from the next change on. */
export type OnNetwork = (fn: (isOnline: boolean) => void) => () => void;

export function lastingRoom(
  first: Joined,
  joinAgain: () => Joined | Promise<Joined>,
  onNetwork: OnNetwork,
): Joined {
  const actions = new Map<string, { receive: Receive | null; send: Send | null }>();
  const joinFns = new Set<(peerId: string) => void>();
  const leaveFns = new Set<(peerId: string) => void>();
  const proofFns = new Set<(peerId: string) => void>();
  const peers = new Set<string>();
  let now: Joined | null = null;
  /** Which connection is meant: one that was awaited may be too late. */
  let turn = 0;

  const bind = (name: string, action: { receive: Receive | null; send: Send | null }) => {
    const mine = now;
    if (!mine) return;
    const [send, receive] = mine.room.makeAction(name) as [Send, (fn: Receive) => void];
    action.send = send;
    if (action.receive)
      receive((payload, peerId, metadata) => {
        if (now === mine) action.receive?.(payload, peerId, metadata);
      });
  };
  /** `fn` hears of who is there already, too. */
  const bindJoin = (fn: (peerId: string) => void) => {
    const mine = now;
    mine?.room.onPeerJoin((peerId) => {
      if (now === mine) fn(peerId);
    });
  };
  const left = (peerId: string) => {
    if (!peers.delete(peerId)) return;
    for (const fn of leaveFns) {
      try {
        fn(peerId);
      } catch (error) {
        console.error("[Buzz] room leave handler threw:", error);
      }
    }
  };
  const begin = (joined: Joined) => {
    now = joined;
    for (const [name, action] of actions) bind(name, action);
    joined.proof?.onChange((peerId) => {
      if (now === joined) for (const fn of proofFns) fn(peerId);
    });
    joined.room.onPeerLeave((peerId) => {
      if (now === joined) left(peerId);
    });
    bindJoin((peerId) => peers.add(peerId));
    for (const fn of joinFns) bindJoin(fn);
  };
  const end = ({ room, proof }: Joined) => {
    proof?.stop();
    try {
      room.leave();
    } catch {}
  };
  const lose = () => {
    turn++;
    const lost = now;
    now = null;
    for (const action of actions.values()) action.send = null;
    if (lost) end(lost);
    for (const peerId of peers) left(peerId);
  };
  const rejoin = async () => {
    const mine = ++turn;
    const joined = await joinAgain();
    if (mine !== turn) {
      end(joined);
      return;
    }
    log("joined a room again");
    begin(joined);
  };

  begin(first);
  const offNetwork = onNetwork((isOnline) => {
    if (!isOnline) lose();
    else if (!now)
      rejoin().catch((error: unknown) => {
        console.warn("[Buzz] a room could not be joined again:", error);
      });
  });

  return {
    room: {
      leave() {
        offNetwork();
        // Nobody holds it any more, so nobody hears who was there.
        leaveFns.clear();
        lose();
      },
      makeAction(name) {
        const action = actions.get(name) ?? { receive: null, send: null };
        if (!actions.has(name)) {
          actions.set(name, action);
          bind(name, action);
        }
        const send: Send = (payload, target) => action.send?.(payload, target) ?? Promise.resolve();
        const receive = (fn: Receive) => {
          action.receive = fn;
          bind(name, action);
        };
        return [send, receive];
      },
      onPeerJoin(fn) {
        joinFns.add(fn);
        bindJoin(fn);
      },
      onPeerLeave(fn) {
        leaveFns.add(fn);
      },
    },
    proof: first.proof && {
      keyOf: (peerId) => now?.proof?.keyOf(peerId) ?? null,
      standing: (peerId) => now?.proof?.standing(peerId) ?? "failed",
      linkOf: (peerId) => now?.proof?.linkOf(peerId) ?? null,
      ask(peerId, key) {
        now?.proof?.ask(peerId, key);
      },
      onChange(fn) {
        proofFns.add(fn);
        return () => proofFns.delete(fn);
      },
      stop() {
        proofFns.clear();
        now?.proof?.stop();
      },
    },
  };
}
