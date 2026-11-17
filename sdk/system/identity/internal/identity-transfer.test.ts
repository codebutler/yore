import { expect, test } from "bun:test";
import { bytesToHex } from "../../../std/hex.ts";
import { generateKeypair } from "./keys.ts";
import { openIdentityTransfer, sealIdentityTransfer } from "./identity-transfer.ts";

const passphrase = "correct horse battery staple for Yore";

test("identity transfer encrypts the private key and restores neighbor settings under the same public key", async () => {
  const keys = generateKeypair();
  const source = {
    identity: {
      ...keys,
      screenName: "Ada",
      profile: "A private profile",
      prefs: { "script-permissions": { brush: { allowed: true } } },
      createdTs: 1234,
    },
    neighbors: {
      pubkey: "retired-separate-key",
      hostname: "ada-mac",
      sharedPaths: ["/Shared", "/Pictures"],
      sharingEnabled: true,
      createdTs: 2345,
    },
  };
  const sealed = await sealIdentityTransfer(source, passphrase);
  expect(sealed).not.toContain(bytesToHex(keys.nostrPrivKey));
  expect(sealed).not.toContain(keys.nostrPubkey);
  expect(sealed).not.toContain("A private profile");
  const restored = await openIdentityTransfer(sealed, passphrase);
  expect(restored.identity).toEqual(source.identity);
  expect(restored.neighbors).toEqual({ ...source.neighbors, pubkey: keys.nostrPubkey });
  expect(source.neighbors.pubkey).toBe("retired-separate-key");
});

test("wrong passphrase and changed authenticated bytes never return an identity", async () => {
  const keys = generateKeypair();
  const sealed = await sealIdentityTransfer(
    { identity: { ...keys, screenName: null }, neighbors: null },
    passphrase,
  );
  {
    expect(openIdentityTransfer(sealed, "a different long passphrase")).rejects.toThrow();
    await Promise.resolve();
  }
  const changed: unknown = JSON.parse(sealed);
  if (
    changed === null ||
    typeof changed !== "object" ||
    !("ciphertext" in changed) ||
    typeof changed.ciphertext !== "string"
  ) {
    throw new Error("Identity transfer fixture is missing ciphertext");
  }
  changed.ciphertext = (changed.ciphertext[0] === "A" ? "B" : "A") + changed.ciphertext.slice(1);
  {
    expect(openIdentityTransfer(JSON.stringify(changed), passphrase)).rejects.toThrow();
    await Promise.resolve();
  }
  expect((await openIdentityTransfer(sealed, passphrase)).neighbors).toBeNull();
});

test("transfer refuses mismatched keys, unsupported preferences and unbounded KDF parameters", async () => {
  const keys = generateKeypair();
  const other = generateKeypair();
  {
    expect(
      sealIdentityTransfer(
        {
          identity: { ...keys, nostrPubkey: other.nostrPubkey, screenName: null },
          neighbors: null,
        },
        passphrase,
      ),
    ).rejects.toThrow("do not match");
    await Promise.resolve();
  }
  {
    expect(
      sealIdentityTransfer(
        {
          identity: {
            ...keys,
            screenName: null,
            prefs: { unsafe: { __proto__: null, value: Infinity } },
          },
          neighbors: null,
        },
        passphrase,
      ),
    ).rejects.toThrow("Unsupported identity preference");
    await Promise.resolve();
  }
  {
    expect(
      sealIdentityTransfer({ identity: { ...keys, screenName: null }, neighbors: null }, "short"),
    ).rejects.toThrow("passphrase");
    await Promise.resolve();
  }
  const sealed: unknown = JSON.parse(
    await sealIdentityTransfer(
      { identity: { ...keys, screenName: null }, neighbors: null },
      passphrase,
    ),
  );
  if (sealed === null || typeof sealed !== "object" || !("iterations" in sealed)) {
    throw new Error("Identity transfer fixture is missing KDF parameters");
  }
  sealed.iterations = 1;
  {
    expect(openIdentityTransfer(JSON.stringify(sealed), passphrase)).rejects.toThrow(
      "Unsupported identity transfer format",
    );
    await Promise.resolve();
  }
});
