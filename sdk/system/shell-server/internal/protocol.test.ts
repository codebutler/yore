import { expect, test } from "bun:test";
import { generateKeypair, signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { offerTranscript } from "./protocol.ts";

test("a signed shell offer fails for another caller, host, key or name", async () => {
  const keypair = generateKeypair();
  const offer = { v: 2, reqId: "req-1", pubkey: keypair.nostrPubkey, screenName: "Ada" };
  const sig = await signBytes(keypair.nostrPrivKey, offerTranscript(offer, "client", "host"));
  const check = (o: typeof offer, from: string, to: string, pubkey = o.pubkey) =>
    verifyBytes(pubkey, offerTranscript(o, from, to), sig);
  expect(await check(offer, "client", "host")).toBe(true);
  expect(await check(offer, "attacker", "host")).toBe(false);
  expect(await check(offer, "client", "other-host")).toBe(false);
  expect(await check({ ...offer, screenName: "Eve" }, "client", "host")).toBe(false);
  expect(await check({ ...offer, reqId: "req-2" }, "client", "host")).toBe(false);
  expect(await check(offer, "client", "host", generateKeypair().nostrPubkey)).toBe(false);
});
