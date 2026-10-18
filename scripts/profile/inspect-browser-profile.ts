/** Read-only preflight for browser-to-native profile migration. It lists
 * storage owners, not rows or values. An unrecognized owner must be resolved
 * before the caller can claim the transfer covered the whole profile. */

export type ProfileOwnerState =
  | "section-available"
  | "legacy-copy-check"
  | "reauthorization-required"
  | "transfer-required"
  | "unknown";

export interface BrowserProfileOwner {
  readonly kind: "indexeddb" | "cache";
  readonly name: string;
  readonly state: ProfileOwnerState;
}

export interface BrowserProfileInventory {
  readonly owners: readonly BrowserProfileOwner[];
  readonly localSettingCount: number;
  /** These owners are not covered by the staged data sections. */
  readonly uncovered: readonly BrowserProfileOwner[];
}

interface BrowserStorageCatalog {
  readonly indexedDB?: { databases(): Promise<readonly { name?: string }[]> };
  readonly caches?: { keys(): Promise<string[]> };
  readonly localStorage?: { readonly length: number };
}

const sectionDatabases = new Set([
  "yore-vfs",
  "yore-identity",
  "yore-netfs",
  "yore-nostr",
  "yore-netweb",
  "yore-program-beacon",
  "yore-program-chirp",
  "yore-program-wire",
  "yore-program-chat",
]);
const legacyDatabases = new Set(["yore-beacon", "yore-chirp", "wire", "yore-chat"]);

function stateFor(kind: BrowserProfileOwner["kind"], name: string): ProfileOwnerState {
  if (kind === "indexeddb") {
    if (sectionDatabases.has(name)) return "section-available";
    if (legacyDatabases.has(name)) return "legacy-copy-check";
    if (name === "yore-host-mounts") return "reauthorization-required";
    if (name.startsWith("yore-linux-disk-")) return "transfer-required";
    return "unknown";
  }
  if (name === "yore-media-local-v1") return "transfer-required";
  return "unknown";
}

/** Enumerate names without opening databases, caches, or stored values. */
export async function inspectBrowserProfileOwners(
  host: BrowserStorageCatalog = globalThis as BrowserStorageCatalog,
): Promise<BrowserProfileInventory> {
  if (
    typeof host.indexedDB?.databases !== "function" ||
    typeof host.caches?.keys !== "function" ||
    !host.localStorage
  )
    throw new Error("Browser storage owners cannot be enumerated; profile transfer is incomplete");
  const [databases, caches] = await Promise.all([host.indexedDB.databases(), host.caches.keys()]);
  const names = databases.map((db) => {
    if (typeof db.name !== "string" || !db.name)
      throw new Error("An IndexedDB owner has no name; profile transfer is incomplete");
    return db.name;
  });
  const owners: BrowserProfileOwner[] = [
    ...names.map((name) => ({
      kind: "indexeddb" as const,
      name,
      state: stateFor("indexeddb", name),
    })),
    ...caches.map((name) => ({ kind: "cache" as const, name, state: stateFor("cache", name) })),
  ].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const localSettingCount = host.localStorage.length;
  return {
    owners,
    localSettingCount,
    uncovered: owners.filter((owner) => owner.state !== "section-available"),
  };
}
