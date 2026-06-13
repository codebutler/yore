// @ts-nocheck
import { test, expect } from "bun:test";
import {
  randomSecret,
  roomIdForSecret,
  buildJoinUrl,
  parseJoinParams,
  signRoomNonce,
  verifyRoomNonce,
  randomNonce,
} from "./invite.js";

const toHex = (buf) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

test("randomSecret is url-safe and 43 chars (32 bytes base64url)", () => {
  const s = randomSecret();
  expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(s.length).toBe(43);
  expect(randomSecret()).not.toBe(s);
});

test("roomIdForSecret is deterministic and secret-specific", async () => {
  const s = randomSecret();
  expect(await roomIdForSecret(s)).toBe(await roomIdForSecret(s));
  expect(await roomIdForSecret(s)).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(await roomIdForSecret(randomSecret())).not.toBe(await roomIdForSecret(s));
});

test("buildJoinUrl / parseJoinParams round-trip", () => {
  const url = buildJoinUrl({ scheme: "paint", secret: "sek_ABC-123", hostPubkey: "deadbeef" });
  expect(url.startsWith("paint:join?")).toBe(true);
  expect(parseJoinParams(new URL(url))).toEqual({ secret: "sek_ABC-123", hostPubkey: "deadbeef" });
});

test("parseJoinParams rejects non-join path and missing params", () => {
  expect(parseJoinParams(new URL("paint:open?s=a&k=b"))).toBeNull();
  expect(parseJoinParams(new URL("paint:join?s=a"))).toBeNull();
  expect(parseJoinParams(new URL("paint:join?k=b"))).toBeNull();
});

test("signRoomNonce / verifyRoomNonce: valid verifies, tampering fails", async () => {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pubHex = toHex(await crypto.subtle.exportKey("raw", kp.publicKey));
  const roomId = await roomIdForSecret(randomSecret());
  const nonce = randomNonce();
  const sig = await signRoomNonce(kp.privateKey, roomId, nonce);
  expect(await verifyRoomNonce(pubHex, roomId, nonce, sig)).toBe(true);
  expect(await verifyRoomNonce(pubHex, roomId, randomNonce(), sig)).toBe(false); // tampered nonce
  const other = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const otherHex = toHex(await crypto.subtle.exportKey("raw", other.publicKey));
  expect(await verifyRoomNonce(otherHex, roomId, nonce, sig)).toBe(false); // wrong key
});
