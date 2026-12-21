// Existing identity record validation over the desktop's persistence owner.
import type { ContactCard } from "./contact-card.ts";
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
  /** The user's My Card, published to YoreNet (absent: never set). */
  card?: ContactCard;
  prefs?: Record<string, string | boolean | Record<string, unknown>>;
  createdTs?: number;
}

/** The fields of the identity a field update may change. */
export interface IdentityPatch {
  screenName?: string | null;
  profile?: string;
  card?: ContactCard;
  /** Merged key by key onto the stored prefs. */
  prefs?: NonNullable<IdentityRecord["prefs"]>;
}

/** The record with the patch applied (prefs merged key by key). */
export function applyIdentityPatch(record: IdentityRecord, patch: IdentityPatch): IdentityRecord {
  return {
    ...record,
    ...(patch.screenName !== undefined ? { screenName: patch.screenName } : {}),
    ...(patch.profile !== undefined ? { profile: patch.profile } : {}),
    ...(patch.card !== undefined ? { card: patch.card } : {}),
    ...(patch.prefs ? { prefs: { ...record.prefs, ...patch.prefs } } : {}),
  };
}

/** Changes only the patch's fields on the stored identity, in one write
 *  where the persistence can (a store several apps share). */
export async function updateIdentityFields(patch: IdentityPatch): Promise<IdentityRecord | null> {
  const owner = identityPersistence();
  const revision = identityPersistenceRevision();
  if (owner.updateIdentity) {
    const result = await owner.updateIdentity(patch);
    assertIdentityPersistenceRevision(revision);
    return result;
  }
  const rec = await getIdentity();
  assertIdentityPersistenceRevision(revision);
  if (!rec) return null;
  const next = applyIdentityPatch(rec, patch);
  await setIdentity(next);
  return next;
}

/** Hears another process change the stored identity; nothing when the
 *  persistence has no other writer. */
export function onIdentityChange(listener: () => void): () => void {
  return identityPersistence().onIdentityChange?.(listener) ?? (() => {});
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
