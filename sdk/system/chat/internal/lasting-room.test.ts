import { expect, test } from "bun:test";
import { lastingRoom, type Joined } from "./lasting-room.ts";

type Peer = (peerId: string) => void;

/** The room of one connection, and what its test does to it. */
function connection() {
  const joins: Peer[] = [];
  const leaves: Peer[] = [];
  const receivers = new Map<string, (payload: unknown, peerId: string) => void>();
  const sent: unknown[] = [];
  let ended = 0;
  return {
    sent,
    ended: () => ended,
    joined: {
      proof: null,
      room: {
        leave: () => ended++,
        makeAction: (name: string) => [
          (payload: unknown) => {
            sent.push(payload);
            return Promise.resolve();
          },
          (fn: (payload: unknown, peerId: string) => void) => receivers.set(name, fn),
        ],
        onPeerJoin: (fn: Peer) => joins.push(fn),
        onPeerLeave: (fn: Peer) => leaves.push(fn),
      },
    } satisfies Joined,
    comes: (peerId: string) => {
      for (const fn of joins) fn(peerId);
    },
    goes: (peerId: string) => {
      for (const fn of leaves) fn(peerId);
    },
    says: (payload: unknown, peerId: string) => receivers.get("chat")?.(payload, peerId),
  };
}

function held(again: () => Joined | Promise<Joined>) {
  const first = connection();
  let network: (isOnline: boolean) => void = () => {};
  let isHeard = true;
  const { room } = lastingRoom(first.joined, again, (fn) => {
    network = fn;
    return () => (isHeard = false);
  });
  const heard: string[] = [];
  const [send, receive] = room.makeAction("chat") as [
    (payload: unknown) => Promise<void>,
    (fn: (payload: unknown, peerId: string) => void) => void,
  ];
  receive((payload, peerId) => heard.push(`${peerId}: ${String(payload)}`));
  room.onPeerJoin((peerId) => heard.push(`+${peerId}`));
  room.onPeerLeave((peerId) => heard.push(`-${peerId}`));
  return {
    first,
    room,
    send,
    heard,
    isHeard: () => isHeard,
    network: (isOnline: boolean) => {
      network(isOnline);
    },
  };
}

test("a held room is joined again when the network is back, for the same holders", async () => {
  const second = connection();
  const { first, send, heard, network } = held(() => second.joined);
  first.comes("ann");
  first.says("hello", "ann");
  network(false);
  // The connection that ended says nothing any more, and what is sent goes nowhere.
  first.says("late", "ann");
  first.goes("ann");
  await send("lost");
  expect(heard).toEqual(["+ann", "ann: hello", "-ann"]);
  expect(first.ended()).toBe(1);
  expect(first.sent).toEqual([]);

  network(true);
  await Bun.sleep(0);
  second.comes("ann");
  second.says("again", "ann");
  await send("back");
  expect(heard.slice(3)).toEqual(["+ann", "ann: again"]);
  expect(second.sent).toEqual(["back"]);
});

test("a room that is left while it is joined again is left there too", async () => {
  const second = connection();
  const joining = Promise.withResolvers<Joined>();
  const { room, network, heard, isHeard } = held(() => joining.promise);
  network(false);
  network(true);
  room.leave();
  joining.resolve(second.joined);
  await Bun.sleep(0);
  expect(second.ended()).toBe(1);
  expect(isHeard()).toBe(false);
  second.comes("ann");
  expect(heard).toEqual([]);
});
