import { propertyAt } from "../std/record.ts";
/** Durable, transactional storage for shared services and programs. Store
 * names and keys are logical identifiers; only host adapters know IndexedDB
 * or SQLite. A program database (Beacon, Chirp, Wire, chat history) is
 * declared here like a service's, so every host can bind it (#1829). */
export type ServiceDatabaseName = "nostr" | "web" | "beacon" | "chirp" | "wire" | "chat";
export type ServiceStoreName =
  | "uploads"
  | "kv"
  | "kv-versions"
  | "mine"
  | "seen"
  | "read"
  | "meta"
  | "media"
  | "profiles"
  | "partials"
  | "buddies"
  | "messages"
  | "roomMeta"
  | "warnings";

export const STORES: Readonly<Record<ServiceDatabaseName, readonly ServiceStoreName[]>> = {
  nostr: ["uploads"],
  web: ["kv", "kv-versions"],
  beacon: ["mine", "seen", "read", "meta"],
  chirp: ["mine", "seen", "media", "meta", "profiles"],
  wire: ["partials"],
  chat: ["buddies", "messages", "roomMeta", "warnings"],
};

/** A key whose string order is the order of its parts, for prefix scans and
 *  sorted reads: strings joined by NUL, each number a non-negative integer
 *  zero-padded to 16 digits (`orderedKey("room:a", 1700000000000)`). */
export function orderedKey(...parts: (string | number)[]): string {
  return parts
    .map((part) => {
      if (typeof part === "string") {
        if (part.includes("\0")) throw new TypeError("An ordered key part cannot contain NUL");
        return part;
      }
      if (!Number.isSafeInteger(part) || part < 0)
        throw new TypeError("An ordered key number must be a non-negative integer");
      return String(part).padStart(16, "0");
    })
    .join("\0");
}

/** A timestamp as an ordered key part, from untrusted data (a peer's
 *  message, an old row): floored into [0, MAX_SAFE_INTEGER], or null when it
 *  is not a finite number. orderedKey itself refuses anything else. */
export function orderedKeyTime(ts: unknown): number | null {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(ts)));
}

/** The prefix of every key `orderedKey(...parts, …)` makes. */
export function orderedKeyPrefix(...parts: (string | number)[]): string {
  return orderedKey(...parts) + "\0";
}

export function validateServiceStores(
  database: ServiceDatabaseName,
  stores: readonly ServiceStoreName[],
): void {
  const supported = propertyAt(STORES, database);
  if (!stores.length || !supported || stores.some((store) => !supported.includes(store)))
    throw new TypeError(`Invalid ${database} service store`);
}

export function validateServiceRow(store: ServiceStoreName, key: string, value: unknown): void {
  if (
    store === "uploads" &&
    (typeof value !== "object" || value === null || (value as { id?: unknown }).id !== key)
  )
    throw new TypeError("Upload row id does not match its storage key");
}

export interface ServiceStorageTransaction {
  get(store: ServiceStoreName, key: string): Promise<unknown>;
  put(store: ServiceStoreName, key: string, value: unknown): Promise<void>;
  delete(store: ServiceStoreName, key: string): Promise<void>;
  clear(store: ServiceStoreName): Promise<void>;
  /** Every row of `store`, in key order; with `prefix`, only the rows whose
   *  key starts with it (chat's messages of one room). */
  entries(store: ServiceStoreName, prefix?: string): Promise<[string, unknown][]>;
}

export interface ServiceStorageHost {
  /** Browser exports must refuse if a legacy program database failed its
   * one-time copy or dropped rows. Other hosts need no extra check. */
  assertExportComplete?(): Promise<void>;
  /** The transaction handle is valid only while its callback is running.
   * Await its operations directly; browser IndexedDB commits when a callback
   * yields to unrelated asynchronous work with no pending store request. */
  transaction<T>(
    database: ServiceDatabaseName,
    stores: readonly ServiceStoreName[],
    mode: "readonly" | "readwrite",
    operation: (transaction: ServiceStorageTransaction) => Promise<T>,
  ): Promise<T>;
}

let current: ServiceStorageHost | null = null;

export function serviceStorageHost(): ServiceStorageHost {
  if (!current) throw new Error("Service storage is not bound");
  return current;
}

export function bindServiceStorageHost(host: ServiceStorageHost): () => void {
  if (current) throw new Error("Service storage is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
