import type { IdentityRecord } from "./identity-storage.ts";
import type { NetFsIdentity } from "../../neighbors/identity.ts";

/** Existing identity records; key generation and migration stay in system policy. */
export interface IdentityPersistence {
  getIdentity(): Promise<IdentityRecord | null>;
  setIdentity(record: IdentityRecord): Promise<unknown>;
  readNeighborIdentity(): Promise<NetFsIdentity | null>;
  writeNeighborIdentity(record: NetFsIdentity): Promise<void>;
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
