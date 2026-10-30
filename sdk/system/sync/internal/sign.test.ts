import { expect, test } from "bun:test";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { signPayload, verifyPayload } from "./sign.ts";

test("sync v2 signs nested clocks and entries independent of key order", async () => {
  const key = generateKeypair();
  const payload = {
    v: 2,
    pubkey: key.nostrPubkey,
    shareId: "shared",
    type: "chg",
    vectorClock: { z: 1, a: 2 },
    entries: [
      {
        path: "note.txt",
        type: "file",
        hash: "abc",
        size: 3,
        mtime: 4,
        peer: key.nostrPubkey,
        seq: 5,
      },
    ],
  };
  const sig = await signPayload(payload, key.nostrPrivKey);
  expect(await verifyPayload({ ...payload, sig })).toBe(true);
  expect(await verifyPayload({ ...payload, vectorClock: { a: 2, z: 1 }, sig })).toBe(true);
  expect(await verifyPayload({ ...payload, vectorClock: { a: 3, z: 1 }, sig })).toBe(false);
  expect(
    await verifyPayload({ ...payload, entries: [{ ...payload.entries[0], hash: "changed" }], sig }),
  ).toBe(false);
  const reasons: string[] = [];
  expect(
    await verifyPayload({ ...payload, vectorClock: { z: NaN }, sig }, (reason) =>
      reasons.push(reason),
    ),
  ).toBe(false);
  expect(reasons).toEqual(["non-canonical"]);
});
