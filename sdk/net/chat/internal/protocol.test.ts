import { test, expect } from "bun:test";
import { generateKeypair } from "../../../system/identity/internal/keys.ts";
import { encryptForPeer, decryptFromPeer, type InviteInner } from "./protocol.ts";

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

test("NIP-44 decrypt fails with wrong peer key", async () => {
  const a = generateKeypair();
  const b = generateKeypair();
  const c = generateKeypair();
  const envelope = await encryptForPeer(
    { roomSlug: "x", fromName: "A", password: null, ts: 1 },
    a.nostrPrivKey,
    b.nostrPubkey,
  );
  await expect(decryptFromPeer(envelope, c.nostrPrivKey, a.nostrPubkey)).rejects.toThrow();
});
