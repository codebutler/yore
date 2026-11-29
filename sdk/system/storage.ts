import { readLocalStorage } from "../platform/storage.ts";

export interface StoragePersistenceHost {
  persisted(): Promise<boolean | null>;
  persist(): Promise<boolean | null>;
}

let host: StoragePersistenceHost | null = null;

export function bindStoragePersistence(provider: StoragePersistenceHost): () => void {
  if (host) throw new Error("Storage persistence is already bound");
  host = provider;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    host = null;
  };
}

export const nativeStoragePersistence: StoragePersistenceHost = {
  persisted: () => Promise.resolve(true),
  persist: () => Promise.resolve(true),
};

/** Null means the host could not check or request protection. */
export async function persisted(): Promise<boolean | null> {
  try {
    return (await host?.persisted()) ?? null;
  } catch {
    return null;
  }
}

/** Call directly from a user action so the browser can present its permission prompt. */
export async function requestPersistence(): Promise<boolean | null> {
  let granted: boolean | null = null;
  try {
    granted = (await host?.persist()) ?? null;
  } catch {
    // The storage manager can reject in restricted browser contexts.
  }
  if (readLocalStorage("yore.storage.debug") === "1") {
    console.debug("[storage] Persistence request", granted ?? "unavailable");
  }
  return granted;
}
