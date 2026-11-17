// Existing identity record validation over the desktop's persistence owner.
import {
  identityPersistence,
  identityPersistenceRevision,
  assertIdentityPersistenceRevision,
} from "./identity-persistence.ts";

export interface IdentityRecord {
  nostrPrivKey: Uint8Array<ArrayBuffer>;
  nostrPubkey: string;
  screenName: string | null;
  profile?: string;
  prefs?: Record<string, string | boolean | Record<string, unknown>>;
  createdTs?: number;
}

export async function getIdentity(): Promise<IdentityRecord | null> {
  const owner = identityPersistence();
  const revision = identityPersistenceRevision();
  const rec = await owner.getIdentity();
  assertIdentityPersistenceRevision(revision);
  if (!rec) return null;
  // Reject anything that isn't a 32-byte secp secret (stale shapes).
  const priv: unknown = rec.nostrPrivKey;
  if (
    !priv ||
    !(priv instanceof Uint8Array) ||
    priv.byteLength !== 32 ||
    typeof rec.nostrPubkey !== "string" ||
    !/^[0-9a-f]{64}$/i.test(rec.nostrPubkey)
  ) {
    return null;
  }
  return rec;
}

export async function setIdentity(rec: IdentityRecord): Promise<unknown> {
  const owner = identityPersistence();
  const revision = identityPersistenceRevision();
  const result = await owner.setIdentity(rec);
  assertIdentityPersistenceRevision(revision);
  return result;
}
