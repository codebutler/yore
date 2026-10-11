import { expect, test } from "bun:test";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { createMailProof, signEnvelope, verifyEnvelope } from "./protocol.ts";

test("Mail proof binds display names and message kind beyond the legacy delivery signature", async () => {
  const key = generateKeypair();
  const envelope = {
    v: 2,
    msgId: "test-id",
    from: key.nostrPubkey,
    fromName: "Alice",
    to: "a".repeat(64),
    toName: "Bob",
    subject: "Hello",
    body: "Lunch?",
    sentAt: 1000,
    kind: "letter",
    sig: "",
  };
  envelope.sig = await signEnvelope(envelope, key.nostrPrivKey);
  const signed = { ...envelope, proof: await createMailProof(envelope, key.nostrPrivKey) };
  expect(await verifyEnvelope(signed)).toBe(true);
  expect(await verifyEnvelope({ ...signed, body: "Changed" })).toBe(false);
  expect(await verifyEnvelope({ ...signed, fromName: "Mallory" })).toBe(false);
  expect(await verifyEnvelope({ ...signed, kind: "other" })).toBe(false);
  expect(await verifyEnvelope({ ...envelope, proof: undefined })).toBe(false);
  const legacy = { ...envelope, v: 1 };
  legacy.sig = await signEnvelope(legacy, key.nostrPrivKey);
  expect(await verifyEnvelope(legacy)).toBe(true); // Existing letters still arrive.
});
