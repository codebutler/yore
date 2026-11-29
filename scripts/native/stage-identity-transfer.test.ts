import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair } from "../../sdk/system/identity/internal/keys.ts";
import { sealIdentityTransfer } from "../../sdk/system/identity/internal/identity-transfer.ts";
import { createNativeIdentity } from "./desktop.ts";
import { stageIdentityTransfer } from "./stage-identity-transfer.ts";

test("encrypted browser identity stages exact key bytes and neighbor settings without activation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-identity-stage-"));
  const source = join(directory, "encrypted.json");
  const destination = join(directory, "new-profile");
  const passphrase = "a long unique transfer passphrase";
  const keys = generateKeypair();
  const identity = {
    ...keys,
    screenName: "Ada",
    profile: "Hello",
    prefs: { grants: { brush: true } },
  };
  const neighbors = {
    pubkey: keys.nostrPubkey,
    hostname: "ada-mac",
    sharedPaths: ["/Shared"],
    sharingEnabled: false,
  };
  try {
    const envelope = await sealIdentityTransfer({ identity, neighbors }, passphrase);
    await writeFile(source, envelope);
    {
      expect(
        stageIdentityTransfer(source, "wrong passphrase for this file", destination),
      ).rejects.toThrow();
      await Promise.resolve();
    }
    {
      expect(stat(destination)).rejects.toThrow();
      await Promise.resolve();
    }
    await stageIdentityTransfer(source, passphrase, destination);
    const staged = createNativeIdentity(destination);
    try {
      expect(await staged.getIdentity()).toEqual(identity);
      expect(await staged.readNeighborIdentity()).toEqual(neighbors);
    } finally {
      staged.dispose();
    }
    const receipt: unknown = JSON.parse(
      await readFile(join(destination, "identity-import-receipt.json"), "utf8"),
    );
    expect(receipt).toMatchObject({ schema: 1, section: "identity", pubkey: keys.nostrPubkey });
    expect(receipt).not.toHaveProperty("nostrPrivKey");
    {
      expect(stageIdentityTransfer(source, passphrase, destination)).rejects.toThrow();
      await Promise.resolve();
    }
    expect(await readFile(source, "utf8")).toBe(envelope);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
