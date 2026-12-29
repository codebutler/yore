import { expect, test } from "bun:test";
import { decidedProof } from "../../system/yorenet/internal/testing/fake-connections.ts";
import { onlyProven, proveRoom, type SessionRoom } from "./room-proof.ts";

function setup() {
  const sent: [string, unknown, string | undefined][] = [];
  const handlers = new Map<string, (message: never) => void>();
  const joins: ((peer: string) => void)[] = [];
  const leaves: ((peer: string) => void)[] = [];
  let here = ["bob", "eve"];
  const channel = (name: string) => ({
    send: (data: unknown, to?: string) => void sent.push([name, data, to]),
    sendAwait: (data: unknown, to?: string) => {
      sent.push([name, data, to]);
      return Promise.resolve();
    },
    onMessage(handler: (message: never) => void) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  });
  const room = {
    peerId: "me",
    joined: true,
    peers: () => here,
    channel,
    byteChannel: channel,
    onJoin(fn: (peer: string) => void) {
      joins.push(fn);
      return () => {};
    },
    onLeave(fn: (peer: string) => void) {
      leaves.push(fn);
      return () => {};
    },
    leave() {},
  } as unknown as SessionRoom;
  const keys = new Map<string, string>();
  const proof = decidedProof(keys);
  const failed: string[] = [];
  const only = onlyProven(room, proof, "bob", "bob-key", (why) => failed.push(why));
  return {
    sent,
    keys,
    proof,
    failed,
    only,
    joins,
    receive: (name: string, message: unknown) => handlers.get(name)?.(message as never),
    gone: (peer: string) => {
      here = here.filter((id) => id !== peer);
      for (const fn of leaves) fn(peer);
    },
  };
}

test("a session room holds the proven peer and nobody else", async () => {
  const { sent, keys, proof, failed, only, receive, gone } = setup();
  const heard: unknown[] = [];
  const joined: string[] = [];
  const left: string[] = [];
  only.onJoin((peer) => joined.push(peer));
  only.onLeave((peer) => left.push(peer));
  only.channel("chat").onMessage((message) => heard.push(message.data));
  const bytes = only.byteChannel("bytes");

  // Not proven yet: nothing goes in or out.
  only.channel("chat").send("early", "bob");
  receive("chat", { from: "bob", data: "early" });
  expect(only.peers()).toEqual([]);
  await bytes.sendAwait(new Uint8Array(1), "bob");
  expect([sent, heard, joined]).toEqual([[], [], []]);

  keys.set("bob", "bob-key");
  keys.set("eve", "eve-key");
  proof.changed("bob");
  proof.changed("eve");
  expect(joined).toEqual(["bob"]);
  expect(only.peers()).toEqual(["bob"]);
  only.channel("chat").send("hi");
  only.channel("chat").send("not for you", "eve");
  receive("chat", { from: "bob", data: "hi back" });
  receive("chat", { from: "eve", data: "me too" });
  await bytes.sendAwait(new Uint8Array(1), "bob");
  // To everybody means to the one who is in it.
  expect(sent).toEqual([
    ["chat", "hi", "bob"],
    ["bytes", new Uint8Array(1), "bob"],
  ]);
  expect(heard).toEqual(["hi back"]);

  // Its proof ends.
  keys.set("bob", "another-key");
  only.channel("chat").send("late", "bob");
  receive("chat", { from: "bob", data: "late" });
  proof.changed("bob");
  proof.changed("bob");
  expect(sent).toHaveLength(2);
  expect(heard).toHaveLength(1);
  expect(failed).toEqual(["failed"]);

  gone("eve");
  gone("bob");
  expect(left).toEqual(["bob"]);
});

test("whoever does not prove it in time is said to be unproven, once", async () => {
  const { failed, joins, only } = setup();
  for (const fn of joins) fn("eve");
  await Bun.sleep(1);
  expect(failed).toEqual([]);
  for (const fn of joins) fn("bob");
  for (const fn of joins) fn("bob");
  await Bun.sleep(1);
  expect(failed).toEqual(["failed"]);
  expect(only.peers()).toEqual([]);
});

test("a room that is not the fabric's cannot prove a key", () => {
  expect(() => proveRoom({}, { app: "a", room: "b", key: () => Promise.resolve("k") })).toThrow(
    "no connections",
  );
});
