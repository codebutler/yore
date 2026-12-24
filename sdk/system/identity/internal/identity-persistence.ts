import type { IdentityPatch, IdentityRecord } from "./identity-storage.ts";
import type { NetFsIdentity } from "../../neighbors/identity.ts";

/** Existing identity records; key generation and migration stay in system policy. */
export interface IdentityPersistence {
  getIdentity(): Promise<IdentityRecord | null>;
  setIdentity(record: IdentityRecord): Promise<unknown>;
  readNeighborIdentity(): Promise<NetFsIdentity | null>;
  writeNeighborIdentity(record: NetFsIdentity): Promise<void>;
  /** Stores what `change` makes of the record as it is stored now (null: there
   *  is none), and resolves with it. Nobody else writes in between. Absent:
   *  read, change and write. */
  updateNeighborIdentity?(
    change: (stored: NetFsIdentity | null) => NetFsIdentity,
  ): Promise<NetFsIdentity>;
  /** Changes only the patch's fields (its prefs merged key by key) on the
   *  stored record, in one write: a store several processes share keeps
   *  another's change to a different field. Resolves with the stored record,
   *  or null when there is none. Absent: read, merge and set. */
  updateIdentity?(patch: IdentityPatch): Promise<IdentityRecord | null>;
  /** Makes the user somebody else: `record`'s keys, name and card, and this
   *  computer's own prefs. Who the user was is kept (`earlierIdentities`).
   *  Programs that run go on as who they were until they are started again.
   *  Absent: a store that keeps nobody. */
  replaceIdentity?(record: IdentityRecord): Promise<void>;
  earlierIdentities?(): Promise<readonly IdentityRecord[]>;
  /** Hears another process change the stored identity (absent: a store no
   *  other process writes). */
  onIdentityChange?(listener: () => void): () => void;
}

let selected: IdentityPersistence | null = null;
let revision = 0;

export function identityPersistence(): IdentityPersistence {
  if (!selected) throw new Error("Identity persistence is not initialized");
  return selected;
}

export function identityPersistenceRevision(): number {
  return revision;
}

export function assertIdentityPersistenceRevision(expected: number): void {
  if (!selected || revision !== expected) throw new Error("Identity persistence lifetime ended");
}

export function bindIdentityPersistence(host: IdentityPersistence): () => void {
  if (selected) throw new Error("Identity persistence is already initialized");
  selected = host;
  revision++;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (selected === host) {
      selected = null;
      revision++;
    }
  };
}
