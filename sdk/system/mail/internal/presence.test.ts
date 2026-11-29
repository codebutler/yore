import { expect, spyOn, test } from "bun:test";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { sign } from "../../identity.ts";
import type { Program } from "../../program/internal/program.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { acceptHello, helloTranscript, signHello } from "./presence.ts";

const roomId = "yore-mail-lobby";
const now = 1_000_000;

async function hello(key: ReturnType<typeof generateKeypair>, peerId = "peer-a", issuedAt = now) {
  const fields = { v: 2, pubkey: key.nostrPubkey, peerId, roomId, issuedAt, screenName: "Alice" };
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
      screenName: "Alice",
    },
    "peer-a",
    roomId,
    now,
    async (bytes) => bytesToHex(await signBytes(alice.nostrPrivKey, bytes)),
  );
  expect(await acceptHello(signed, "peer-a", roomId, new Map(), now)).toEqual(signed);
});

test("a program cannot sign a system presence transcript", async () => {
  const alice = generateKeypair();
  const fields = {
    v: 2 as const,
    pubkey: alice.nostrPubkey,
    peerId: "peer-a",
    roomId,
    issuedAt: now,
    screenName: "Alice",
  };
  {
    expect(sign(helloTranscript(fields), { program: {} as Program })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    await Promise.resolve();
  }
});

test("a long screen name is clamped before the hello is signed", async () => {
  const alice = generateKeypair();
  const signed = await signHello(
    {
      signingPubkey: alice.nostrPubkey,
      screenName: "A".repeat(200),
    },
    "peer-a",
    roomId,
    now,
    async (bytes) => bytesToHex(await signBytes(alice.nostrPrivKey, bytes)),
  );
  expect(signed.screenName).toHaveLength(128);
  expect(await acceptHello(signed, "peer-a", roomId, new Map(), now)).toEqual(signed);
});

test("clock skew warns only once for a peer", async () => {
  const alice = generateKeypair();
  const stale = await hello(alice, "peer-a", now - 61_000);
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const warned = new Set<string>();
    await acceptHello(stale, "peer-a", roomId, new Map(), now, warned);
    await acceptHello(stale, "peer-a", roomId, new Map(), now, warned);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

test("a v1 hello is refused with one older-build notice per peer", async () => {
  const alice = generateKeypair();
  const old = {
    v: 1,
    pubkey: alice.nostrPubkey,
    peerId: "peer-old",
    roomId,
    issuedAt: now,
    screenName: "Alice",
    sig: "a".repeat(128),
  };
  const info = spyOn(console, "info").mockImplementation(() => {});
  try {
    const warned = new Set<string>();
    expect(
      await acceptHello(old, "peer-old", roomId, new Map(), now, undefined, warned),
    ).toBeNull();
    expect(
      await acceptHello(old, "peer-old", roomId, new Map(), now, undefined, warned),
    ).toBeNull();
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0]?.[0])).toContain("older Yore");
  } finally {
    info.mockRestore();
  }
});
