import { expect, test } from "bun:test";
import { Room } from "./rooms.ts";

function messageData(data: unknown): string {
  if (typeof data === "string") return data;
  return JSON.stringify(data);
}

test("room and channel listeners can retire independently while a room remains joined", () => {
  const receives = new Map<string, (data: unknown, peer: string, meta: unknown) => void>();
  let join: (peer: string) => void = () => {};
  let leave: (peer: string) => void = () => {};
  let nativeLeaves = 0;
  const peers: Record<string, unknown> = {};
  const native = {
    makeAction(name: string) {
      return [
        () => {},
        (handler: (data: unknown, peer: string, meta: unknown) => void) => {
          receives.set(name, handler);
        },
      ];
    },
    onPeerJoin(handler: (peer: string) => void) {
      join = handler;
      for (const peer of Object.keys(peers)) handler(peer);
    },
    onPeerLeave(handler: (peer: string) => void) {
      leave = handler;
    },
    getPeers: () => peers,
    leave() {
      nativeLeaves++;
    },
  };
  const room = Reflect.construct(Room, ["shared", native, "self"]) as Room;
  const messages: string[] = [];
  const channel = room.channel("hello");
  const stopFirst = channel.onMessage(({ data }) => messages.push(`first:${messageData(data)}`));
  const stopSecond = channel.onMessage(({ data }) => messages.push(`second:${messageData(data)}`));
  receives.get("hello")?.("one", "peer", null);
  stopFirst();
  receives.get("hello")?.("two", "peer", null);
  expect(messages).toEqual(["first:one", "second:one", "second:two"]);
  stopSecond();
  let stopLate: (() => void) | null = null;
  const stopEarly = channel.onMessage(() => {
    stopLate ??= channel.onMessage(({ data }) => messages.push(`late:${messageData(data)}`));
  });
  receives.get("hello")?.("three", "peer", null);
  receives.get("hello")?.("four", "peer", null);
  expect(messages).toEqual(["first:one", "second:one", "second:two", "late:four"]);
  stopEarly();
  stopLate?.();

  const arrivals: string[] = [];
  const stopJoin = room.onJoin((peer) => arrivals.push(`first:${peer}`));
  peers.peer = {};
  join("peer");
  const stopLaterJoin = room.onJoin((peer) => arrivals.push(`second:${peer}`));
  stopJoin();
  join("another");
  expect(arrivals).toEqual(["first:peer", "second:peer", "second:another"]);
  stopLaterJoin();

  const departures: string[] = [];
  const stopLeave = room.onLeave((peer) => departures.push(peer));
  leave("peer");
  stopLeave();
  leave("another");
  expect(departures).toEqual(["peer"]);
  room.leave();
  room.leave();
  expect(nativeLeaves).toBe(1);
});
