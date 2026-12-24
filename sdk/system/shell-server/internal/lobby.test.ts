// What a proof that changes does to the shells already open.

import { afterAll, expect, mock, test } from "bun:test";
import * as fabric from "../../yorenet/internal/fabric.ts";
import * as peerProof from "../../yorenet/internal/peer-proof.ts";
import { decidedProof, FakeRoom } from "../../yorenet/internal/testing/fake-connections.ts";
import { hostLive } from "./p2p-wire.ts";

const proven = new Map([["alice", "first-key"]]);
const proof = decidedProof(proven);
await mock.module("../../yorenet/internal/peer-proof.ts", () => ({
  ...peerProof,
  installPeerProof: () => proof,
}));
const room = new FakeRoom();
await mock.module("../../yorenet/internal/fabric.ts", () => ({
  ...fabric,
  SELF: Symbol("self"),
  getTrystero: () => ({
    selfId: "me",
    joinRoom: () => ({
      makeAction: room.makeAction.bind(room),
      onPeerJoin: room.onPeerJoin.bind(room),
      onPeerLeave: room.onPeerLeave.bind(room),
      getPeers: room.getPeers.bind(room),
      leave() {},
    }),
  }),
}));
const lobby = await import("./lobby.ts");
afterAll(() => {
  lobby.stop();
  mock.restore();
});

test("another key on the same connection ends the shell the first one opened", async () => {
  await lobby.start();
  const ended: string[] = [];
  const open = (pubkey: string) =>
    hostLive.set(pubkey, {
      peerId: "alice",
      pubkey,
      push() {},
      resize() {},
      hangup() {
        ended.push(pubkey);
        hostLive.delete(pubkey);
      },
      end() {},
    });
  open("first-key");
  proof.changed("alice");
  expect(ended).toEqual([]);
  proven.set("alice", "second-key");
  proof.changed("alice");
  expect(ended).toEqual(["first-key"]);
  open("second-key");
  proof.changed("alice");
  expect(ended).toEqual(["first-key"]);
  proven.delete("alice");
  proof.changed("alice");
  expect(ended).toEqual(["first-key", "second-key"]);
});
