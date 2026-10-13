import { expect, test } from "bun:test";
import { bytesToHex } from "../std/hex.ts";
import { generateKeypair, signBytes } from "./identity/internal/keys.ts";
import { createProof } from "./proof.ts";
import { imProofPayload, roomProofPayload, verifyImProof, verifyRoomProof } from "./chat-proof.ts";

test("Buzz proofs bind nested text, recipient, and room", async () => {
  const key = generateKeypair();
  const signer = async (bytes: Uint8Array) => bytesToHex(await signBytes(key.nostrPrivKey, bytes));
  const im = {
    msgId: "one",
    body: { text: "Hello", style: { bold: true } },
    ts: 1000,
    toPubkey: "a".repeat(64),
  };
  const imProof = await createProof(imProofPayload(im, key.nostrPubkey), signer);
  expect(await verifyImProof(imProof, im, key.nostrPubkey)).toBe(true);
  expect(
    await verifyImProof(imProof, { ...im, body: { ...im.body, text: "Changed" } }, key.nostrPubkey),
  ).toBe(false);
  expect(await verifyImProof(imProof, { ...im, toPubkey: "b".repeat(64) }, key.nostrPubkey)).toBe(
    false,
  );
  const room = {
    msgId: "two",
    fromPubkey: key.nostrPubkey,
    screenName: "Alice",
    body: { text: "Hi" },
    ts: 1000,
  };
  const roomProof = await createProof(roomProofPayload("lobby", room), signer);
  expect(await verifyRoomProof(roomProof, "lobby", room)).toBe(true);
  expect(await verifyRoomProof(roomProof, "other", room)).toBe(false);
});
