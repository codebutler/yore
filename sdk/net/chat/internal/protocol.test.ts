import { required as requireFixture } from "../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import { generateKeypair } from "../../../system/identity/internal/keys.ts";
import { encryptForPeer, decryptFromPeer, type InviteInner } from "./protocol.ts";
import { sign, verify, checkImEnvelope, checkRoomLine, checkRoomPresence } from "./protocol.ts";
import {
  createImProof,
  createRoomProof,
  verifyRoomProof,
  roomLineFromProofPayload,
  checkRoomBackfillLine,
} from "../../../system/chat-proof.ts";
import { signBytes } from "../../../system/identity/internal/keys.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { verifyProof } from "../../../system/proof.ts";

test("NIP-44 peer invite round-trips", async () => {
  const a = generateKeypair();
  const b = generateKeypair();
  const inner: InviteInner = {
    roomSlug: "test-room",
    fromName: "Alice",
    password: null,
    ts: 1_700_000_000_000,
  };
  const envelope = await encryptForPeer(inner, a.nostrPrivKey, b.nostrPubkey);
  expect(envelope.v).toBe(2);
  expect(envelope.iv).toBeUndefined();
  expect(typeof envelope.ciphertext).toBe("string");
  expect(envelope.ciphertext.length).toBeGreaterThan(20);

  const out = (await decryptFromPeer(envelope, b.nostrPrivKey, a.nostrPubkey)) as InviteInner;
  expect(out.roomSlug).toBe("test-room");
  expect(out.fromName).toBe("Alice");
  expect(out.password).toBeNull();
});

test("peer invite preserves an unset screen name through encryption", async () => {
  const a = generateKeypair();
  const b = generateKeypair();
  const inner: InviteInner = { roomSlug: "unnamed", fromName: null, password: null, ts: 2 };
  const envelope = await encryptForPeer(inner, a.nostrPrivKey, b.nostrPubkey);
  const out: unknown = await decryptFromPeer(envelope, b.nostrPrivKey, a.nostrPubkey);
  expect(out).toEqual(inner);
});

test("NIP-44 decrypt fails with wrong peer key", async () => {
  const a = generateKeypair();
  const b = generateKeypair();
  const c = generateKeypair();
  const envelope = await encryptForPeer(
    { roomSlug: "x", fromName: "A", password: null, ts: 1 },
    a.nostrPrivKey,
    b.nostrPubkey,
  );
  {
    expect(decryptFromPeer(envelope, c.nostrPrivKey, a.nostrPubkey)).rejects.toThrow();
    await Promise.resolve();
  }
});

test("every nested IM body field is signed and the v2 receiver requires a proof", async () => {
  const key = generateKeypair();
  const signProof = async (bytes: Uint8Array) =>
    bytesToHex(await signBytes(key.nostrPrivKey, bytes));
  const inner = {
    msgId: "im-1",
    body: { text: "hello", action: true, style: { bold: true, color: "red", themeColor: "blue" } },
    ts: 12,
    toPubkey: "b".repeat(64),
    proofVersion: 1,
    sigv: 2 as const,
  };
  const sig = await sign(inner, key.nostrPrivKey);
  const proof = await createImProof(inner, key.nostrPubkey, signProof);
  const envelope = { ...inner, sig, proof };
  expect(await checkImEnvelope(envelope, [key.nostrPubkey], inner.toPubkey)).toEqual({
    ok: true,
    pubkey: key.nostrPubkey,
  });
  const changes = [
    { ...inner.body, text: "changed" },
    { ...inner.body, action: false },
    { ...inner.body, style: { ...inner.body.style, bold: false } },
    { ...inner.body, style: { ...inner.body.style, color: "green" } },
    { ...inner.body, style: { ...inner.body.style, themeColor: "gold" } },
    { ...inner.body, style: { ...inner.body.style, extra: "added" } },
  ];
  for (const body of changes) {
    expect(await verify({ ...inner, body }, sig, key.nostrPubkey)).toBe(false);
    expect((await checkImEnvelope({ ...envelope, body }, [key.nostrPubkey])).ok).toBe(false);
  }
  expect((await checkImEnvelope({ ...envelope, sigv: undefined }, [key.nostrPubkey])).ok).toBe(
    false,
  );
  expect((await checkImEnvelope({ ...envelope, proof: undefined }, [key.nostrPubkey])).ok).toBe(
    false,
  );
  const ack = { msgId: "ack-1", ts: 13 };
  const ackSig = await sign(ack, key.nostrPrivKey);
  expect((await checkImEnvelope({ ...ack, sig: ackSig }, [key.nostrPubkey])).ok).toBe(false);
  const changed = { ...inner, body: { ...inner.body, text: "signed different text" } };
  expect(
    (
      await checkImEnvelope({ ...changed, sig: await sign(changed, key.nostrPrivKey), proof }, [
        key.nostrPubkey,
      ])
    ).ok,
  ).toBe(false);
  expect((await checkImEnvelope({ ...envelope, ts: NaN }, [key.nostrPubkey])).ok).toBe(false);
});

test("room signature and proof bind body and room; v2 backfill reconstructs exact proof fields", async () => {
  const key = generateKeypair();
  const signProof = async (bytes: Uint8Array) =>
    bytesToHex(await signBytes(key.nostrPrivKey, bytes));
  const inner = {
    msgId: "line-1",
    ts: 44,
    fromPubkey: key.nostrPubkey,
    screenName: "Ada",
    body: { text: "hello", style: { bold: true } },
    proofVersion: 1,
    room: "lobby",
    sigv: 2 as const,
  };
  const sig = await sign(inner, key.nostrPrivKey);
  const proof = await createRoomProof("lobby", inner, signProof);
  const envelope = { ...inner, sig, proof };
  expect((await checkRoomLine(envelope, "lobby")).ok).toBe(true);
  expect((await checkRoomLine(envelope, "other")).ok).toBe(false);
  expect((await checkRoomLine({ ...envelope, body: { text: "tampered" } }, "lobby")).ok).toBe(
    false,
  );
  expect((await checkRoomLine({ ...envelope, sigv: undefined }, "lobby")).ok).toBe(false);
  expect((await checkRoomLine({ ...envelope, proof: undefined }, "lobby")).ok).toBe(false);
  const p = requireFixture(
    (await verifyProof(proof)).payload,
    "protocol.test.ts:124: expected (await verifyProof(proof)).payload",
  );
  const backfill = roomLineFromProofPayload(p);
  expect(await verifyRoomProof(proof, "lobby", backfill)).toBe(true);
});

test("room presence replay into another room is rejected, including goodbye", async () => {
  const key = generateKeypair();
  for (const leaving of [undefined, true]) {
    const inner = { pubkey: key.nostrPubkey, screenName: "Ada", ts: Date.now(), leaving };
    const payload = { ...inner, sig: await sign(inner, key.nostrPrivKey) };
    expect((await checkRoomPresence(payload, "lobby", "peer-a")).ok).toBe(false);
    expect((await checkRoomPresence(payload, "other", "peer-a")).ok).toBe(false);
    const bound = { ...inner, room: "lobby", peerId: "peer-a", presenceVersion: 3 };
    const signed = { ...bound, sig: await sign(bound, key.nostrPrivKey) };
    expect((await checkRoomPresence(signed, "lobby", "peer-a")).ok).toBe(true);
    expect((await checkRoomPresence(signed, "other", "peer-a")).reject).toBe("wrong-room");
    expect((await checkRoomPresence(signed, "lobby", "peer-b")).reject).toBe("wrong-peer");
    expect(
      (await checkRoomPresence({ ...signed, peerId: undefined }, "lobby", "peer-a")).reject,
    ).toBe("wrong-peer");
    expect(
      (await checkRoomPresence({ ...signed, presenceVersion: 2 }, "lobby", "peer-a")).reject,
    ).toBe("legacy");
  }
});

test("backfill rejects a guest line without a proof and cross-room proof replay", async () => {
  const key = generateKeypair();
  const inner = {
    msgId: "guest-1",
    ts: 44,
    fromPubkey: key.nostrPubkey,
    screenName: "Guest",
    body: { text: "forged guest line" },
    proofVersion: 1,
    room: "lobby",
    sigv: 2 as const,
  };
  expect(await checkRoomBackfillLine(inner, "lobby")).toBe("no-proof");
  const proof = await createRoomProof("lobby", inner, async (bytes) =>
    bytesToHex(await signBytes(key.nostrPrivKey, bytes)),
  );
  expect(await checkRoomBackfillLine({ ...inner, proof }, "lobby")).toBeNull();
  expect(await checkRoomBackfillLine({ ...inner, proof }, "other")).toBe("bad-sig");
  expect(
    await checkRoomBackfillLine({ ...inner, body: { text: "rewritten" }, proof }, "lobby"),
  ).toBe("bad-sig");
});
