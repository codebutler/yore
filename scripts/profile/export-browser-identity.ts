// Called from a browser user gesture after this module has loaded. The save
// picker runs before any IndexedDB read or passphrase derivation, and the file
// receives only authenticated ciphertext. No secret enters a URL or console.
import {
  assertIdentityPersistenceRevision,
  identityPersistence,
  identityPersistenceRevision,
} from "../../sdk/system/identity/internal/identity-persistence.ts";
import { sealIdentityTransfer } from "../../sdk/system/identity/internal/identity-transfer.ts";

interface SaveHandle {
  createWritable(): Promise<{
    write(data: string): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}

/** Save one encrypted identity section. The caller must gather a unique,
 * confirmed passphrase through a UI; this function never prompts or logs it. */
export async function saveBrowserIdentityTransfer(passphrase: string): Promise<void> {
  const host = globalThis as typeof globalThis & {
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<SaveHandle>;
  };
  if (!host.showSaveFilePicker)
    throw new Error("This browser cannot save an encrypted identity transfer file");
  const handle = await host.showSaveFilePicker({
    suggestedName: "yore-identity-encrypted.json",
    types: [{ description: "Encrypted Yore identity", accept: { "application/json": [".json"] } }],
  });
  const writer = await handle.createWritable();
  try {
    const owner = identityPersistence();
    const revision = identityPersistenceRevision();
    const identity = await owner.getIdentity();
    assertIdentityPersistenceRevision(revision);
    if (!identity) throw new Error("This browser profile has no identity to transfer");
    const neighbors = await owner.readNeighborIdentity();
    assertIdentityPersistenceRevision(revision);
    const sealed = await sealIdentityTransfer({ identity, neighbors }, passphrase);
    await writer.write(sealed);
    await writer.close();
  } catch (error) {
    try {
      await writer.abort();
    } catch {
      // Keep the original failure. A save provider may have closed already.
    }
    throw error;
  }
}
