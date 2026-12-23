// Whose computer a buddy's messages go to: an announcement signed with a key can
// come from anywhere, a proof only from that key's own computer.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import * as keysModule from "../../identity/internal/keys.ts";
import * as peerProof from "../../yorenet/internal/peer-proof.ts";
import { decidedProof, FakeRoom } from "../../yorenet/internal/testing/fake-connections.ts";
import type { ImEnvelope, PresencePayload } from "../../chat/internal/protocol.ts";

const { generateKeypair } = keysModule;
const [me, alice, host, guest] = [1, 2, 3, 4].map(() => generateKeypair()) as [
  ReturnType<typeof generateKeypair>,
  ReturnType<typeof generateKeypair>,
  ReturnType<typeof generateKeypair>,
  ReturnType<typeof generateKeypair>,
];
const proven = new Map<string, string>();
const proof = decidedProof(proven);
const room = new FakeRoom();
await mock.module("../../yorenet/internal/peer-proof.ts", () => ({
  ...peerProof,
  installPeerProof: () => proof,
}));
await mock.module("../../yorenet/internal/fabric.ts", () => ({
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
await mock.module("../../yorenet.ts", () => ({
  ensureOnline: () => Promise.resolve(),
  noteActivity() {},
}));
await mock.module("../../identity/internal/keys.ts", () => ({
  ...keysModule,
  current: () => null,
  loadOrCreate: () => Promise.resolve({ signingPubkey: me.nostrPubkey }),
}));
const { joinLobby, signOff } = await import("../../chat/internal/lobby.ts");
const { checkLobbyPresence, sign } = await import("../../chat/internal/protocol.ts");
const { getByPubkey, getRoster, whenProven, proxyPeerIdFor } = await import("./roster.ts");

let actions: Awaited<ReturnType<typeof joinLobby>>["actions"];
beforeAll(async () => {
  ({ actions } = await joinLobby());
});
afterAll(() => {
  signOff();
  mock.restore();
});
beforeEach(() => {
  for (const peerId of ["alice-1", "alice-2", "host-1"]) room.leave(peerId);
  proven.clear();
  room.sent.length = 0;
});

async function announce(
  peerId: string,
  keys: ReturnType<typeof generateKeypair>,
  more: Partial<PresencePayload> = {},
): Promise<void> {
  const payload: PresencePayload = {
    pubkey: keys.nostrPubkey,
    ecdhPubkey: keys.nostrPubkey,
    screenName: "Somebody",
    status: "available",
    awayMsg: "",
    profile: "",
    rooms: [],
    nowPlaying: "",
    playingGame: "",
    ts: Date.now(),
    peerId,
    presenceVersion: 2,
    ...more,
  };
  const signed = { ...payload, sig: await sign(payload, keys.nostrPrivKey) };
  room.receive("presence", signed, peerId);
  // The lobby checks the signature first; its check began before this one.
  await checkLobbyPresence(signed, peerId);
  await Bun.sleep(5);
}
const im = (toPubkey: string) => ({ msgId: "1", toPubkey }) as ImEnvelope;
const sentIms = () => room.sent.filter(({ action }) => action === "im").map(({ to }) => to);

test("a message goes to nobody who only passes an announcement on", async () => {
  const key = alice.nostrPubkey;
  await announce("alice-1", alice);
  expect(getByPubkey(key)).toMatchObject({ proven: false, unproven: "Unverified" });
  expect(await whenProven(key)).toBe(false);
  expect(await actions.sendIm(im(key), "alice-1").catch(String)).toContain("not proven");
  expect(sentIms()).toEqual([]);
  await actions.sendIm(im(key), "alice-1", { evenUnproven: true });
  expect(sentIms()).toEqual(["alice-1"]);

  proven.set("alice-1", key);
  proof.changed("alice-1");
  expect(getByPubkey(key)).toMatchObject({ proven: true, unproven: "" });
  await actions.sendIm(im(key), "alice-1");
  expect(sentIms()).toHaveLength(2);
  proven.set("alice-1", me.nostrPubkey);
  expect(await actions.sendIm(im(key), "alice-1").catch(String)).toContain("not proven");
});

test("a proven computer is listed before a later one that is not", async () => {
  const key = alice.nostrPubkey;
  proven.set("alice-1", key);
  await announce("alice-1", alice, { ts: Date.now() - 1000 });
  await announce("alice-2", alice, { screenName: "Later" });
  expect(getByPubkey(key)?.peerId).toBe("alice-1");
  // And its goodbye takes nobody else off the list.
  await announce("alice-2", alice, { status: "offline", ts: Date.now() + 1 });
  expect(getRoster().map(({ peerId }) => peerId)).toEqual(["alice-1"]);
  await announce("alice-2", alice, { ts: Date.now() + 2 });
  room.leave("alice-1");
  expect(getByPubkey(key)).toMatchObject({ peerId: "alice-2", proven: false });
});

test("a hosted guest is at the computer of the host it names", async () => {
  proven.set("host-1", host.nostrPubkey);
  await announce("host-1", host);
  await announce("host-1", guest, { host: host.nostrPubkey });
  expect(getByPubkey(guest.nostrPubkey)?.proven).toBe(true);
  // Somebody else's guest, passed on by this computer.
  await announce("host-1", alice, { host: me.nostrPubkey });
  await announce("host-1", me);
  expect(getByPubkey(alice.nostrPubkey)?.proven).toBe(false);
  expect(getByPubkey(me.nostrPubkey)?.proven).toBe(false);
});

test("a peer cannot go by the name of a guest hosted here", async () => {
  await announce(proxyPeerIdFor(alice.nostrPubkey), alice);
  expect(getByPubkey(alice.nostrPubkey)).toBeNull();
});
