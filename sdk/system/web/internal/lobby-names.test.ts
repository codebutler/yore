// Whose site an announcement in the site lobby is, over a stand-in for the rooms
// a page joins: this one, and file sharing's with its signed announcements.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { bytesToHex } from "../../../std/hex.ts";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { systemTranscript } from "../../identity/internal/system-signature.ts";
import * as neighborsIdentity from "../../neighbors/identity.ts";
import { helloFields } from "../../neighbors/internal/hello.ts";
import * as neighbors from "../../neighbors/internal/lobby.ts";
import * as neighborsProtocol from "../../neighbors/internal/protocol.ts";
import {
  fetchHead,
  fetchPage,
  fetchPost,
  getServers,
  hostnameFor,
  resolveHost,
  siteLabel,
} from "../../web.ts";
import * as fabric from "../../yorenet/internal/fabric.ts";
import { installPeerProof, PROOF_ACTION, PROOF_TAG } from "../../yorenet/internal/peer-proof.ts";
import { FakeRoom, joinRooms } from "../../yorenet/internal/testing/fake-connections.ts";
import * as signatures from "../post-signature.ts";
import * as protocol from "../protocol.ts";
import * as lobby from "./lobby.ts";

const rooms = new Map<string, FakeRoom>();
/** Whose connection a peer id in file sharing's lobby is. */
const holders = new Map<string, unknown>();
/** What this computer sent: room, action, payload. */
let sent: [string, string, unknown][] = [];
const restore: { mockRestore(): void }[] = [];

beforeEach(async () => {
  sent = [];
  const me = generateKeypair();
  restore.push(
    spyOn(neighborsIdentity, "getIdentity").mockResolvedValue({
      hostname: "Me",
      pubkey: me.nostrPubkey,
    } as never),
    spyOn(fabric, "getTrystero").mockReturnValue({
      selfId: "me",
      joinRoom: (_app: unknown, room: string) => {
        const joined = new FakeRoom();
        joined.deliver = (name, payload) => void sent.push([room, name, payload]);
        rooms.set(room, joined);
        if (room === neighborsProtocol.ROOM) holders.clear();
        return Object.assign(joined, { leave() {} });
      },
    } as never),
  );
  await neighbors.start();
  await lobby.start();
});

afterEach(() => {
  lobby.stop();
  neighbors.stop();
  for (const spy of restore.splice(0)) spy.mockRestore();
});

let ts = Date.now();

/** A computer whose page has the peer id `peerId`. */
function computer(peerId: string, keys = generateKeypair()) {
  const { nostrPubkey: pubkey, nostrPrivKey } = keys;
  /** Comes in under its peer id over a connection of its own, on which it can
   *  prove its key. Whoever had that id is gone. */
  const comeIn = () => {
    const here = rooms.get(neighborsProtocol.ROOM);
    if (!here || holders.get(peerId) === self) return;
    if (holders.has(peerId)) here.leave(peerId);
    holders.set(peerId, self);
    const there = new FakeRoom();
    installPeerProof(there, {
      app: neighborsProtocol.APP_ID,
      room: neighborsProtocol.ROOM,
      key: () => Promise.resolve(pubkey),
      sign: async (_key, text) =>
        bytesToHex(await signBytes(nostrPrivKey, systemTranscript(PROOF_TAG, [text]))),
    });
    joinRooms(here, "me", there, peerId);
  };
  const self = {
    pubkey,
    sign: async (tag: `yore-${string}-v${number}`, fields: (string | number)[]) =>
      bytesToHex(await signBytes(nostrPrivKey, systemTranscript(tag, fields))),
    /** The same computer after a reload: its page has another id. */
    reloaded: (as: string) => computer(as, keys),
    /** The signed announcement in file sharing's lobby. One that comes over
     *  another connection than it was signed for is refused. */
    async signed(hostname: string, from = peerId) {
      const body = { v: neighborsProtocol.PROTOCOL_VERSION, hostname, pubkey, peerId, ts: ++ts };
      const sig = bytesToHex(
        await signBytes(
          nostrPrivKey,
          systemTranscript(neighborsProtocol.HELLO_TAG, helloFields(body)),
        ),
      );
      const before = neighbors.findByPeerId(from);
      if (from === peerId) comeIn();
      rooms
        .get(neighborsProtocol.ROOM)
        ?.receive(neighborsProtocol.ACT_HELLO, { ...body, sig }, from);
      if (from !== peerId) await Bun.sleep(50);
      else while (neighbors.findByPeerId(from) === before) await Bun.sleep(1);
    },
  };
  return self;
}

/** An announcement in the site lobby, as it has always been: anybody can send it. */
function site(peerId: string, pubkey: string, hostname: string) {
  rooms
    .get(protocol.ROOM)
    ?.receive(
      protocol.ACT_HELLO,
      { v: protocol.PROTOCOL_VERSION, hostname, pubkey, serving: true, ts: 1 },
      peerId,
    );
}

test("a site is its computer's once that has signed for the same connection", async () => {
  const friend = computer("f");
  site("f", friend.pubkey, "Friend's PC");
  expect(getServers()).toMatchObject([{ hostname: "", pubkey: friend.pubkey }]);
  expect(getServers().map(siteLabel)).toEqual([`Unverified (${friend.pubkey.slice(0, 8)})`]);
  expect(resolveHost("Friend's PC")).toBeNull();
  expect(resolveHost("")).toBeNull();
  expect(hostnameFor(friend.pubkey)).toBeNull();
  // Its key is an address all the same: whoever answers there has to prove it.
  expect(resolveHost(friend.pubkey)).toBe(friend.pubkey);

  await friend.signed("Friend's PC");
  expect(getServers().map(siteLabel)).toEqual(["Friend's PC"]);
  expect(resolveHost("friend's pc")).toBe(friend.pubkey);

  // An older link may have the name as that computer writes it.
  await friend.signed("my.mac");
  expect(getServers().map(siteLabel)).toEqual(["my-mac"]);
  expect(resolveHost("my.mac")).toBe(friend.pubkey);
});

test("nobody else has that computer's name, key or place", async () => {
  const friend = computer("f");
  const other = computer("o");
  site("f", friend.pubkey, "OLD-PC");
  await friend.signed("OLD-PC");

  // Its key, over another connection; also with a copy of what it signed.
  site("o", friend.pubkey, "OLD-PC");
  await friend.signed("OLD-PC", "o");
  expect(getServers()).toHaveLength(1);
  expect(lobby.getRoster().map(({ peerId, hostname }) => [peerId, hostname])).toEqual([
    ["f", "OLD-PC"],
    ["o", ""],
  ]);

  // Its name, with a key of its own; and with somebody else's announced key.
  await other.signed("old-pc");
  site("o", other.pubkey, "OLD-PC");
  expect(getServers().map(siteLabel)).toEqual(["OLD-PC", `old-pc·${other.pubkey.slice(0, 4)}`]);
  site("o", "e".repeat(64), "OLD-PC");
  expect(getServers().map(siteLabel)).toEqual(["OLD-PC", "Unverified (eeeeeeee)"]);
  expect(resolveHost("OLD-PC")).toBe(friend.pubkey);
});

for (const restarted of [false, true])
  test(`a computer that reloads keeps its name, whoever has its old id${restarted ? ", also when this side starts again" : ""}`, async () => {
    const name = `ATTIC-PC${restarted ? "-2" : ""}`;
    // Names outlast a stop, and so does what an id holds.
    const [old, now] = restarted ? ["r1", "r2"] : ["f1", "f2"];
    const friend = computer(old);
    await friend.signed(name);
    if (restarted) {
      neighbors.stop();
      await neighbors.start();
    }
    const again = friend.reloaded(now);
    await again.signed(name);
    const other = computer(old);
    for (let i = 0; i < 9; i++) await other.signed(`${name}-other-${String(i)}`);
    await other.signed(name);
    await again.signed(name);
    expect(neighbors.findByPeerId(now)?.hostname).toBe(name);
    expect(neighbors.findByPeerId(old)?.hostname).toBe(`${name}·${other.pubkey.slice(0, 4)}`);
    site(old, other.pubkey, name);
    site(now, friend.pubkey, name);
    expect(resolveHost(name)).toBe(friend.pubkey);
  });

test("a site is asked in its key's own room only, whatever the list says", async () => {
  const friend = computer("f");
  await friend.signed("KITCHEN-PC");
  // The same id and the same key, from anybody.
  site("f", friend.pubkey, "KITCHEN-PC");
  expect(getServers().map(siteLabel)).toEqual(["KITCHEN-PC"]);
  const sign = spyOn(signatures, "signPost").mockResolvedValue({ secret: "mine" } as never);
  try {
    const answers = await Promise.allSettled([
      fetchPage(friend.pubkey, "/", {}),
      fetchHead(friend.pubkey, "/"),
      fetchPost(friend.pubkey, "/book", { name: "me" }),
    ]);
    for (const answer of answers)
      expect(answer).toMatchObject({ status: "rejected", reason: { code: "EOFFLINE" } });
  } finally {
    sign.mockRestore();
  }
  const asked = sent.filter(
    ([, action]) => action !== protocol.ACT_HELLO && action !== PROOF_ACTION,
  );
  expect(asked).toEqual([]);
  expect(JSON.stringify(sent)).not.toContain("mine");
}, 20_000);

test("a computer is on the roster by its proof, not by what it says", async () => {
  const friend = computer("f");
  const other = computer("o");
  await other.signed("OTHER-PC");
  // It comes in and announces the friend's key, which the friend signed.
  const here = rooms.get(neighborsProtocol.ROOM);
  const body = {
    v: neighborsProtocol.PROTOCOL_VERSION,
    hostname: "FRIEND-PC",
    pubkey: friend.pubkey,
    peerId: "o",
    ts: ++ts,
  };
  const sig = await friend.sign(neighborsProtocol.HELLO_TAG, helloFields(body));
  here?.receive(neighborsProtocol.ACT_HELLO, { ...body, sig }, "o");
  await Bun.sleep(50);
  expect(neighbors.getRoster()).toEqual([]);
  expect(neighbors.findPeerByPubkey(friend.pubkey)).toBeNull();
  expect(neighbors.findByPeerId("o")).toBeNull();
  // It is only listed, and the friend's name is still free.
  await friend.signed("FRIEND-PC");
  expect(neighbors.getRoster().map(({ hostname, peerId }) => [hostname, peerId])).toEqual([
    ["FRIEND-PC", "f"],
  ]);
  expect(neighbors.getUnproven()).toEqual([]);
  // A connection that is replaced has to be proven anew.
  rooms.get(neighborsProtocol.ROOM)?.join("f", {});
  expect(neighbors.getRoster()).toEqual([]);
  expect(neighbors.findPeerByPubkey(friend.pubkey)).toBeNull();
});

test("a key is a key", () => {
  for (const pubkey of ["", "e", "E".repeat(64), "e".repeat(65), "../x", null])
    site("e", pubkey as string, "X");
  expect(lobby.getRoster()).toEqual([]);
});
