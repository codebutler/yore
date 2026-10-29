import { expect, test } from "bun:test";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { sign } from "../../identity.ts";
import type { Program } from "../../program/internal/program.ts";
import { systemTranscript, verifySystem } from "../../identity/internal/system-signature.ts";
import { OFFER_TAG, PROTOCOL_VERSION, offerFields } from "./protocol.ts";

test("a system signed shell offer binds caller, host, key, name and request", async () => {
  const keypair = generateKeypair();
  const offer = {
    v: PROTOCOL_VERSION,
    reqId: "req-1",
    pubkey: keypair.nostrPubkey,
    screenName: "Ada",
  };
  const fields = offerFields(offer, "client", "host");
  const sig = bytesToHex(
    await signBytes(keypair.nostrPrivKey, systemTranscript(OFFER_TAG, fields)),
  );
  const check = (o: typeof offer, from: string, to: string, pubkey = o.pubkey) =>
    verifySystem(pubkey, OFFER_TAG, offerFields(o, from, to), sig);
  expect(await check(offer, "client", "host")).toBe(true);
  expect(await check(offer, "attacker", "host")).toBe(false);
  expect(await check(offer, "client", "other-host")).toBe(false);
  expect(await check({ ...offer, screenName: "Eve" }, "client", "host")).toBe(false);
  expect(await check({ ...offer, reqId: "req-2" }, "client", "host")).toBe(false);
  expect(await check(offer, "client", "host", generateKeypair().nostrPubkey)).toBe(false);
  const old = bytesToHex(
    await signBytes(
      keypair.nostrPrivKey,
      new TextEncoder().encode(JSON.stringify(["yore-shell-offer-v2", ...fields])),
    ),
  );
  expect(await verifySystem(offer.pubkey, OFFER_TAG, fields, old)).toBe(false);
  await expect(
    sign(systemTranscript(OFFER_TAG, fields), { program: {} as Program }),
  ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
});
