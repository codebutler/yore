import { test, expect } from "bun:test";
import { generateKeypair, signBytes, verifyBytes, ecdhSharedSecret } from "./identity.ts";
import { bytesToHex } from "../sdk/std/hex.ts";

test("schnorr sign/verify round-trip", async () => {
  const { nostrPrivKey, nostrPubkey } = generateKeypair();
  const msg = new TextEncoder().encode("hello nostr");
  const sig = await signBytes(nostrPrivKey, msg);
  expect(sig.byteLength).toBe(64);
  expect(nostrPubkey).toMatch(/^[0-9a-f]{64}$/);
  expect(await verifyBytes(nostrPubkey, msg, sig)).toBe(true);
  expect(await verifyBytes(nostrPubkey, new TextEncoder().encode("nope"), sig)).toBe(false);
  const other = generateKeypair();
  expect(await verifyBytes(other.nostrPubkey, msg, sig)).toBe(false);
});

test("ecdhSharedSecret is symmetric for a pair of keys", async () => {
  const a = generateKeypair();
  const b = generateKeypair();
  const ab = await ecdhSharedSecret(a.nostrPrivKey, b.nostrPubkey);
  const ba = await ecdhSharedSecret(b.nostrPrivKey, a.nostrPubkey);
  expect(ab.byteLength).toBe(32);
  expect(bytesToHex(ab)).toBe(bytesToHex(ba));
});
