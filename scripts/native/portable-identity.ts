import { promiseFrom } from "../../sdk/std/promise.ts";
import type { SqliteFileHost } from "../../sdk/system/files/internal/backends/sqlite-host.ts";
import type { IdentityPersistence } from "../../sdk/system/identity/internal/identity-persistence.ts";
import {
  applyIdentityPatch,
  type IdentityPatch,
  type IdentityRecord,
} from "../../sdk/system/identity/internal/identity-storage.ts";
import type { NetFsIdentity } from "../../sdk/system/neighbors/identity.ts";
import { createSqliteRecordStore } from "./record-store-core.ts";
import { decodePortableValue, encodePortableValue } from "./portable-value-codec.ts";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function preferences(value: unknown): boolean {
  return (
    record(value) &&
    Object.values(value).every(
      (item) => typeof item === "string" || typeof item === "boolean" || record(item),
    )
  );
}

// These checks establish the persistence contract's field types. Secret-key
// length/public-key validation and key generation remain in system identity.
function identity(value: unknown): value is IdentityRecord {
  if (!record(value)) return false;
  const key = value.nostrPrivKey;
  return (
    key instanceof Uint8Array &&
    key.buffer instanceof ArrayBuffer &&
    typeof value.nostrPubkey === "string" &&
    (value.screenName === null || typeof value.screenName === "string") &&
    (value.profile === undefined || typeof value.profile === "string") &&
    (value.createdTs === undefined || typeof value.createdTs === "number") &&
    (value.prefs === undefined || preferences(value.prefs))
  );
}

function identityPatch(value: unknown): value is IdentityPatch {
  return (
    record(value) &&
    (value.screenName === undefined ||
      value.screenName === null ||
      typeof value.screenName === "string") &&
    (value.profile === undefined || typeof value.profile === "string") &&
    (value.prefs === undefined || preferences(value.prefs))
  );
}

/** The rows of who the user was before `replaceIdentity`, by public key. */
const EARLIER = "earlier:";

function neighbors(value: unknown): value is NetFsIdentity {
  if (!record(value)) return false;
  const paths = value.sharedPaths;
  return (
    typeof value.pubkey === "string" &&
    typeof value.hostname === "string" &&
    Array.isArray(paths) &&
    paths.every((path: unknown) => typeof path === "string") &&
    typeof value.sharingEnabled === "boolean" &&
    (value.createdTs === undefined || typeof value.createdTs === "number")
  );
}

/** Portable native identity owner. Existing Bun V8 rows require an explicit
 * migration; opening this owner never treats unsupported data as a missing key. */
export function createPortableIdentity(options: {
  path: string;
  host: SqliteFileHost;
  /** Several processes share the file (standalone apps): the first keypair
   *  stored stays, and a write of a different one is dropped, in the same
   *  transaction, so two apps creating the identity at once keep one. */
  keepStoredKeypair?: boolean;
}): IdentityPersistence & { dispose(): void; disposeAsync(): Promise<void> } {
  const records = createSqliteRecordStore<unknown>({
    ...options,
    table: "records",
    valueType: "BLOB",
    encoding: "yore-native-value-v1",
    name: "Portable identity persistence",
    encode: encodePortableValue,
    decode(value) {
      if (!(value instanceof Uint8Array)) throw new TypeError("Expected portable identity bytes");
      return decodePortableValue(value);
    },
  });
  // Inspect every existing row before admitting writes, including a row whose
  // key this version does not use. A codec mismatch cannot become an overwrite.
  try {
    records.transaction("readonly", (tx) => {
      for (const [key, value] of tx.entries([])) validate(key, value);
    });
  } catch (error) {
    records.dispose();
    throw error;
  }
  function validate(key: string, value: unknown): void {
    if ((key === "identity" || key.startsWith(EARLIER)) && !identity(value))
      throw new TypeError("Invalid portable identity record");
    if (key === "neighbors" && !neighbors(value))
      throw new TypeError("Invalid portable neighbor identity record");
  }
  function read(key: string): unknown {
    return records.transaction("readonly", (tx) => tx.get([], key));
  }
  function write(key: string, value: unknown): void {
    // Validate the data snapshot, not caller-owned accessors or mutable views.
    const snapshot = decodePortableValue(encodePortableValue(value));
    validate(key, snapshot);
    records.transaction("readwrite", (tx) => {
      if (options.keepStoredKeypair && key === "identity" && identity(snapshot)) {
        const stored = tx.get([], key);
        if (identity(stored) && stored.nostrPubkey !== snapshot.nostrPubkey) return;
      }
      tx.put([], key, snapshot);
    });
  }
  return {
    getIdentity() {
      return promiseFrom(() => {
        const value = read("identity");
        if (value === null) return null;
        if (!identity(value)) throw new TypeError("Invalid portable identity record");
        return value;
      });
    },
    setIdentity(value) {
      return promiseFrom(() => {
        write("identity", value);
      });
    },
    updateIdentity(patch) {
      return promiseFrom(() => {
        const snapshot = decodePortableValue(encodePortableValue(patch));
        if (!identityPatch(snapshot)) throw new TypeError("Invalid identity patch");
        return records.transaction("readwrite", (tx) => {
          const stored = tx.get([], "identity");
          if (stored === null) return null;
          if (!identity(stored)) throw new TypeError("Invalid portable identity record");
          const next = applyIdentityPatch(stored, snapshot);
          validate("identity", next);
          tx.put([], "identity", next);
          return next;
        });
      });
    },
    replaceIdentity(value) {
      return promiseFrom(() => {
        const next = decodePortableValue(encodePortableValue(value));
        if (!identity(next)) throw new TypeError("Invalid portable identity record");
        records.transaction("readwrite", (tx) => {
          const stored = tx.get([], "identity");
          if (stored !== null && !identity(stored))
            throw new TypeError("Invalid portable identity record");
          if (stored?.nostrPubkey === next.nostrPubkey) return;
          if (stored) tx.put([], EARLIER + stored.nostrPubkey, stored);
          tx.delete([], EARLIER + next.nostrPubkey);
          // What a program may do was allowed on this computer, by its user.
          const { prefs: _theirs, ...who } = next;
          tx.put([], "identity", { ...who, ...(stored?.prefs ? { prefs: stored.prefs } : {}) });
        });
      });
    },
    earlierIdentities() {
      return promiseFrom(() =>
        records.transaction("readonly", (tx) =>
          tx
            .entries([])
            .filter(([key]) => key.startsWith(EARLIER))
            .map(([, value]) => value)
            .filter(identity),
        ),
      );
    },
    readNeighborIdentity() {
      return promiseFrom(() => {
        const value = read("neighbors");
        if (value === null) return null;
        if (!neighbors(value)) throw new TypeError("Invalid portable neighbor identity record");
        return value;
      });
    },
    writeNeighborIdentity(value) {
      return promiseFrom(() => {
        write("neighbors", value);
      });
    },
    updateNeighborIdentity(change) {
      return promiseFrom(() =>
        records.transaction("readwrite", (tx) => {
          const stored = tx.get([], "neighbors");
          if (stored !== null && !neighbors(stored))
            throw new TypeError("Invalid portable neighbor identity record");
          const next = decodePortableValue(encodePortableValue(change(stored)));
          if (!neighbors(next)) throw new TypeError("Invalid portable neighbor identity record");
          tx.put([], "neighbors", next);
          return next;
        }),
      );
    },
    dispose: () => {
      records.dispose();
    },
    disposeAsync: () => records.disposeAsync(),
  };
}
