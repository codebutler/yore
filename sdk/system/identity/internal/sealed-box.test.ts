import { expect, test } from "bun:test";
import { getPublicKey } from "../../../../vendor/noble-secp/noble-secp.mjs";
import { generateKeypair } from "./keys.ts";
import { openSealed, sealFor, SealError } from "./sealed-box.ts";

const label = "yore-mail-letter-sealed-v1";
const plain = new TextEncoder().encode("a private letter");

function keyWithParity(parity: number) {
  for (;;) {
    const key = generateKeypair();
    if (getPublicKey(key.nostrPrivKey, true)[0] === parity) return key;
  }
}

for (const parity of [2, 3]) {
  test(`sealed box round-trips for ${parity === 2 ? "even" : "odd"} full-point Y`, async () => {
    const key = keyWithParity(parity);
    const box = await sealFor(key.nostrPubkey, plain, label, [3, key.nostrPubkey]);
    expect(await openSealed(key.nostrPrivKey, box, label, [3, key.nostrPubkey])).toEqual(plain);
  });
}

test("wrong recipient and changed authenticated data cannot open", async () => {
  const bob = generateKeypair();
  const carol = generateKeypair();
  const box = await sealFor(bob.nostrPubkey, plain, label, [3, bob.nostrPubkey]);
  for (const [key, candidate, variantLabel, fields] of [
    [carol, box, label, [3, bob.nostrPubkey]],
    [bob, box, "other-label", [3, bob.nostrPubkey]],
    [bob, box, label, [4, bob.nostrPubkey]],
    [bob, box, label, [3, carol.nostrPubkey]],
    [bob, { ...box, iv: "0".repeat(24) }, label, [3, bob.nostrPubkey]],
    [
      bob,
      { ...box, ct: box.ct.slice(0, -1) + (box.ct.endsWith("A") ? "B" : "A") },
      label,
      [3, bob.nostrPubkey],
    ],
    [bob, { ...box, epk: carol.nostrPubkey }, label, [3, bob.nostrPubkey]],
  ] as const) {
    {
      expect(openSealed(key.nostrPrivKey, candidate, variantLabel, fields)).rejects.toBeInstanceOf(
        SealError,
      );
      await Promise.resolve();
    }
  }
  {
    expect(
      openSealed(bob.nostrPrivKey, { ...box, ct: box.ct + "=" }, label, [3, bob.nostrPubkey]),
    ).rejects.toThrow("open failed");
    await Promise.resolve();
  }
});

test("each seal uses a new ephemeral key and IV", async () => {
  const bob = generateKeypair();
  const first = await sealFor(bob.nostrPubkey, plain, label, [3, bob.nostrPubkey]);
  const second = await sealFor(bob.nostrPubkey, plain, label, [3, bob.nostrPubkey]);
  expect(first.epk).not.toBe(second.epk);
  expect(first.iv).not.toBe(second.iv);
  expect(first.ct).not.toBe(second.ct);
});

test("a public x-coordinate with no curve point is refused", async () => {
  const bob = generateKeypair();
  const box = await sealFor(bob.nostrPubkey, plain, label, [3, bob.nostrPubkey]);
  {
    expect(
      openSealed(bob.nostrPrivKey, { ...box, epk: "0".repeat(64) }, label, [3, bob.nostrPubkey]),
    ).rejects.toBeInstanceOf(SealError);
    await Promise.resolve();
  }
});

test("large letters have no protocol size cap", async () => {
  const bob = generateKeypair();
  const large = new Uint8Array(120_000).fill(65);
  const box = await sealFor(bob.nostrPubkey, large, label, [3, bob.nostrPubkey]);
  expect(await openSealed(bob.nostrPrivKey, box, label, [3, bob.nostrPubkey])).toEqual(large);
});
