import { createDiffieHellmanGroup, hkdfSync } from "node:crypto";
import { expect, test } from "bun:test";
import { beginAgreement, readExchange, seal, unseal, writeExchange } from "./secret-exchange.ts";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);

test("both sides come to one key, in either group", () => {
  for (const [group, length] of [
    ["modp1024", 128],
    ["modp1536", 192],
  ] as const) {
    const ours = beginAgreement(group);
    const theirs = beginAgreement(group);
    expect(ours.publicKey.length).toBeLessThanOrEqual(length);
    const key = ours.agree(theirs.publicKey);
    expect(key).toEqual(theirs.agree(ours.publicKey));
    expect(key.length).toBe(16);
  }
});

test("the prompter's group is the known one", () => {
  const known = createDiffieHellmanGroup("modp5");
  known.generateKeys();
  const ours = beginAgreement("modp1536");
  const secret = known.computeSecret(ours.publicKey);
  const none = new Uint8Array();
  expect(ours.agree(known.getPublicKey())).toEqual(
    new Uint8Array(hkdfSync("sha256", secret, none, none, 16)),
  );
});

test("a key that agrees on nothing is refused", () => {
  const ours = beginAgreement("modp1536");
  for (const theirs of [new Uint8Array(), new Uint8Array([0]), new Uint8Array([1])])
    expect(() => ours.agree(theirs)).toThrow();
});

test("a password another program sealed is read", () => {
  // From the tests of oo7 0.7.1 (server/src/gnome/secret_exchange.rs).
  const key = new Uint8Array([
    204, 53, 139, 40, 55, 167, 183, 240, 191, 252, 186, 174, 28, 36, 229, 26,
  ]);
  const heard = readExchange(
    "[sx-aes-1]\npublic=AQ==\nsecret=DBeLBvEgGuGygDm+XnkxyQ==\niv=8e3N+gx553PgQlfTKRK3JA==\n",
  );
  expect(heard?.sealed && text(unseal(key, heard.sealed))).toBe("password");
  const sealed = seal(key, bytes("пароль ✓"));
  expect(text(unseal(key, sealed))).toBe("пароль ✓");
  expect(seal(key, bytes("пароль ✓")).data).not.toEqual(sealed.data);
});

test("an exchange is written as it is read", () => {
  const publicKey = new Uint8Array([1, 2, 3]);
  const sealed = { iv: new Uint8Array(16).fill(7), data: new Uint8Array(16).fill(9) };
  expect(writeExchange(publicKey)).toBe("[sx-aes-1]\npublic=AQID\n");
  expect(readExchange(writeExchange(publicKey))).toEqual({ publicKey });
  expect(readExchange(writeExchange(publicKey, sealed))).toEqual({ publicKey, sealed });
  for (const none of [
    "",
    "public=AQID",
    "[sx-aes-1]\n",
    "[sx-aes-1]\npublic=\n",
    "[sx-aes-2]\npublic=AQID",
  ])
    expect(readExchange(none)).toBeNull();
});
