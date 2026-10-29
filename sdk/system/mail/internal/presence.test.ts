import { expect, test } from "bun:test";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { acceptHello, helloTranscript, signHello } from "./presence.ts";

const roomId = "yore-mail-lobby";
const now = 1_000_000;

async function hello(key: ReturnType<typeof generateKeypair>, peerId = "peer-a", issuedAt = now) {
  const fields = { v: 1, pubkey: key.nostrPubkey, peerId, roomId, issuedAt, screenName: "Alice" };
  return { ...fields, sig: bytesToHex(await signBytes(key.nostrPrivKey, helloTranscript(fields))) };
}

test("forged and unsigned hellos cannot claim another identity", async () => {
  const alice = generateKeypair();
  const mallory = generateKeypair();
  const seen = new Map<string, number>();
  const valid = await hello(alice);
  expect(await acceptHello(valid, "peer-a", roomId, seen, now)).toEqual(valid);
  expect(await acceptHello({ ...valid, sig: undefined }, "peer-b", roomId, seen, now)).toBeNull();
  const forged = { ...valid, peerId: "peer-b" };
  forged.sig = bytesToHex(await signBytes(mallory.nostrPrivKey, helloTranscript(forged)));
  expect(await acceptHello(forged, "peer-b", roomId, seen, now)).toBeNull();
  expect(seen.has("peer-b")).toBe(false);
});

test("replayed hellos cannot re-enter a roster", async () => {
  const alice = generateKeypair();
  const seen = new Map<string, number>();
  const valid = await hello(alice);
  expect(await acceptHello(valid, "peer-a", roomId, seen, now)).toEqual(valid);
  expect(await acceptHello(valid, "peer-a", roomId, seen, now)).toBeNull();
  expect(
    await acceptHello(await hello(alice, "peer-a", now - 61_000), "peer-a", roomId, new Map(), now),
  ).toBeNull();
  expect(
    await acceptHello(await hello(alice, "peer-a", now + 61_000), "peer-a", roomId, new Map(), now),
  ).toBeNull();
});

test("a signed hello is bound to its actual sender and room", async () => {
  const alice = generateKeypair();
  const valid = await hello(alice);
  expect(await acceptHello(valid, "peer-b", roomId, new Map(), now)).toBeNull();
  expect(await acceptHello(valid, "peer-a", "other-room", new Map(), now)).toBeNull();
  expect(
    await acceptHello({ ...valid, screenName: "Mallory" }, "peer-a", roomId, new Map(), now),
  ).toBeNull();
});

test("the local identity signs the wire hello accepted by the receiver", async () => {
  const alice = generateKeypair();
  const signed = await signHello(
    {
      signingPubkey: alice.nostrPubkey,
      signingPrivateKey: alice.nostrPrivKey,
      screenName: "Alice",
    },
    "peer-a",
    roomId,
    now,
  );
  expect(await acceptHello(signed, "peer-a", roomId, new Map(), now)).toEqual(signed);
});
