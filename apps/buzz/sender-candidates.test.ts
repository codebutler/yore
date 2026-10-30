import { expect, test } from "bun:test";
import { senderCandidatesForPeer, resolveSignedSender } from "./sender-candidates.ts";
import { generateKeypair } from "../../sdk/system/identity/internal/keys.ts";
import { sign } from "../../sdk/net/chat/internal/protocol.ts";
import { verify } from "../../sdk/net/chat/internal/protocol.ts";

const isProxy = (peerId: string) => peerId.startsWith("yore-proxy:");

test("a peer without presence cannot borrow an unrelated roster identity", () => {
  const me = { pubkey: "me", screenName: "Me" };
  const roster = [
    { pubkey: "alice", screenName: "Alice", peerId: "alice-peer" },
    { pubkey: "guest", screenName: "Guest", peerId: "yore-proxy:guest" },
  ];
  expect(senderCandidatesForPeer("unknown-peer", "self", roster, me, isProxy)).toEqual([]);
  expect(senderCandidatesForPeer("alice-peer", "self", roster, me, isProxy)).toEqual([roster[0]]);
  expect(senderCandidatesForPeer("self", "self", roster, me, isProxy)).toEqual([me, roster[1]]);
  expect(senderCandidatesForPeer("yore-proxy:guest", "self", roster, me, isProxy)).toEqual([
    roster[1],
  ]);
});

test("a valid ack signature from an unrelated key cannot resolve for an unannounced peer", async () => {
  const alice = generateKeypair();
  const ack = { msgId: "im-1", ts: 123 };
  const sig = await sign(ack, alice.nostrPrivKey);
  const roster = [{ pubkey: alice.nostrPubkey, screenName: "Alice", peerId: "alice-peer" }];
  expect(
    await resolveSignedSender("unknown", "self", roster, null, ack, sig, "ack", isProxy, verify),
  ).toBeNull();
  expect(
    await resolveSignedSender("alice-peer", "self", roster, null, ack, sig, "ack", isProxy, verify),
  ).toEqual({
    pubkey: alice.nostrPubkey,
    screenName: "Alice",
  });
});
