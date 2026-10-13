import { expect, test } from "bun:test";
import { bytesToHex } from "../std/hex.ts";
import { generateKeypair, signBytes } from "./identity/internal/keys.ts";
import { createProof, verifyProof } from "./proof.ts";

test("JWS proof covers nested content and keeps the original signed bytes", async () => {
  const key = generateKeypair();
  const payload = {
    v: 1,
    type: "yore.test",
    signer: key.nostrPubkey,
    body: { text: "Hello", style: { bold: true } },
  };
  const proof = await createProof(payload, async (bytes) =>
    bytesToHex(await signBytes(key.nostrPrivKey, bytes)),
  );
  const checked = await verifyProof(JSON.stringify(proof));
  expect(checked.valid).toBe(true);
  expect(checked.payloadText).toBe(JSON.stringify(payload));
  const changed = { ...payload, body: { ...payload.body, text: "Changed" } };
  const changedPayload = btoa(JSON.stringify(changed))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const changedResult = await verifyProof({ ...proof, payload: changedPayload });
  expect(changedResult.valid).toBe(false);
  expect(changedResult.payload).toEqual(changed);
  const changedSignature = (proof.signature[0] === "A" ? "B" : "A") + proof.signature.slice(1);
  expect((await verifyProof({ ...proof, signature: changedSignature })).valid).toBe(false);
  expect(
    (
      await verifyProof(
        `{"protected":"${proof.protected}","payload":"${proof.payload}","signature":"${proof.signature}","signature":"${proof.signature}"}`,
      )
    ).valid,
  ).toBe(false);
});
