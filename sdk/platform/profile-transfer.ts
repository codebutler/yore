import { requiredValue as checkedInvariant } from "./required-value.ts";
import { isUnknownArray } from "../std/array.ts";
import {
  STORES,
  type ServiceDatabaseName,
  type ServiceStorageHost,
  type ServiceStoreName,
} from "./service-storage-host.ts";
import type { StorageHost } from "./storage-host.ts";

/** The first portable profile section: preferences and service databases.
 * Files, versions, Cache Storage and engine journals require their own
 * sections before this becomes a complete browser-to-native migration. */
export const PROFILE_STORAGE_SCHEMA = 1;

type PortableValue =
  | ["null"]
  | ["undefined"]
  | ["boolean", boolean]
  | ["number", number | "-0"]
  | ["string", string]
  | ["bytes", string]
  | ["array-buffer", string]
  | ["blob", string, string]
  | ["file", string, string, number, string]
  | ["array", PortableValue[]]
  | ["object" | "object-null", [string, PortableValue][]];

export interface ProfileStorageSnapshot {
  readonly schema: 1;
  readonly settings: readonly (readonly [string, string])[];
  readonly databases: readonly {
    readonly name: ServiceDatabaseName;
    readonly stores: readonly {
      readonly name: ServiceStoreName;
      readonly rows: readonly {
        readonly key: string;
        readonly value: PortableValue;
        readonly sha256: string;
      }[];
    }[];
  }[];
  readonly sha256: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

const encoder = new TextEncoder();

async function hash(value: unknown): Promise<string> {
  const bytes = encoder.encode(JSON.stringify(value));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(parts.join(""));
}

function unbase64(text: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text))
    throw new TypeError("Invalid profile bytes");
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function encodeValue(value: unknown, seen: Set<object>, depth = 0): Promise<PortableValue> {
  if (depth > 128) throw new TypeError("Profile value is too deep");
  if (value === null) return ["null"];
  if (value === undefined) return ["undefined"];
  if (typeof value === "boolean") return ["boolean", value];
  if (typeof value === "string") return ["string", value];
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Profile value contains a non-finite number");
    return ["number", Object.is(value, -0) ? "-0" : value];
  }
  if (typeof value !== "object") throw new TypeError("Unsupported profile value");
  if (seen.has(value)) throw new TypeError("Profile value contains a cyclic or shared object");
  seen.add(value);
  if (value instanceof Uint8Array) return ["bytes", base64(value)];
  if (value instanceof ArrayBuffer) return ["array-buffer", base64(new Uint8Array(value))];
  if (typeof File !== "undefined" && value instanceof File)
    return [
      "file",
      value.name,
      value.type,
      value.lastModified,
      base64(new Uint8Array(await value.arrayBuffer())),
    ];
  if (value instanceof Blob)
    return ["blob", value.type, base64(new Uint8Array(await value.arrayBuffer()))];
  if (isUnknownArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      throw new TypeError("Unsupported profile array shape");
    const values: PortableValue[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor))
        throw new TypeError("Unsupported profile array shape");
      values.push(await encodeValue(descriptor.value, seen, depth + 1));
    }
    return ["array", values];
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Unsupported profile object type");
  if (Reflect.ownKeys(value).length !== Object.keys(value).length)
    throw new TypeError("Profile object has hidden or symbolic properties");
  const entries: [string, PortableValue][] = [];
  for (const key of Object.keys(value).sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor))
      throw new TypeError("Profile value has an accessor");
    entries.push([key, await encodeValue(descriptor.value, seen, depth + 1)]);
  }
  return [prototype === null ? "object-null" : "object", entries];
}

function decodeValue(value: unknown, depth = 0): unknown {
  if (depth > 128) throw new TypeError("Profile value is too deep");
  if (!isUnknownArray(value)) throw new TypeError("Invalid profile value");
  const [kind, data, extra] = value;
  switch (kind) {
    case "null":
    case "undefined":
      if (value.length !== 1) break;
      return kind === "null" ? null : undefined;
    case "boolean":
      if (value.length === 2 && typeof data === "boolean") return data;
      break;
    case "number":
      if (value.length === 2 && data === "-0") return -0;
      if (value.length === 2 && typeof data === "number" && Number.isFinite(data)) return data;
      break;
    case "string":
      if (value.length === 2 && typeof data === "string") return data;
      break;
    case "bytes":
    case "array-buffer":
      if (value.length === 2 && typeof data === "string") {
        const bytes = unbase64(data);
        return kind === "bytes" ? bytes : bytes.buffer;
      }
      break;
    case "blob":
      if (value.length === 3 && typeof data === "string" && typeof extra === "string")
        return new Blob([unbase64(extra).buffer], { type: data });
      break;
    case "file":
      if (
        value.length === 5 &&
        typeof data === "string" &&
        typeof extra === "string" &&
        typeof value[3] === "number" &&
        Number.isFinite(value[3]) &&
        typeof value[4] === "string"
      )
        return new File([unbase64(value[4]).buffer], data, {
          type: extra,
          lastModified: value[3],
        });
      break;
    case "array":
      if (value.length === 2 && isUnknownArray(data))
        return data.map((part) => decodeValue(part, depth + 1));
      break;
    case "object":
    case "object-null": {
      if (value.length !== 2 || !isUnknownArray(data)) break;
      const result: Record<string, unknown> =
        kind === "object-null" ? (Object.create(null) as Record<string, unknown>) : {};
      let previous: string | null = null;
      for (const entry of data) {
        if (!isUnknownArray(entry) || entry.length !== 2 || typeof entry[0] !== "string")
          throw new TypeError("Invalid profile object entry");
        if (previous !== null && entry[0] <= previous)
          throw new TypeError("Unsorted or duplicate profile object key");
        Object.defineProperty(result, entry[0], {
          value: decodeValue(entry[1], depth + 1),
          enumerable: true,
          configurable: true,
          writable: true,
        });
        previous = entry[0];
      }
      return result;
    }
  }
  throw new TypeError("Invalid profile value");
}

function manifest(snapshot: Omit<ProfileStorageSnapshot, "sha256">) {
  return [
    snapshot.schema,
    snapshot.settings,
    snapshot.databases.map((db) => [
      db.name,
      db.stores.map((store) => [store.name, store.rows.map((row) => [row.key, row.sha256])]),
    ]),
  ];
}

/** Collect rows within each IndexedDB transaction, then read Blobs and hash
 * them after the transaction closes. Awaiting Blob I/O inside it would let
 * IndexedDB auto-commit before the next request. */
export async function exportProfileStorage(
  storage: StorageHost,
  services: ServiceStorageHost,
): Promise<ProfileStorageSnapshot> {
  await services.assertExportComplete?.();
  const settings = storage.local.entries().sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const databases: ProfileStorageSnapshot["databases"][number][] = [];
  for (const name of Object.keys(STORES) as ServiceDatabaseName[]) {
    const names = STORES[name];
    const raw = await services.transaction(name, names, "readonly", async (tx) => {
      const rows = [];
      for (const store of names) rows.push(await tx.entries(store));
      return rows;
    });
    const stores: ProfileStorageSnapshot["databases"][number]["stores"][number][] = [];
    for (let index = 0; index < names.length; index++) {
      const rows = [];
      for (const [key, value] of checkedInvariant(raw[index], "required raw[index]")) {
        const portable = await encodeValue(value, new Set());
        rows.push({ key, value: portable, sha256: await hash([key, portable]) });
      }
      stores.push({ name: checkedInvariant(names[index], "required names[index]"), rows });
    }
    databases.push({ name, stores });
  }
  const source = { schema: PROFILE_STORAGE_SCHEMA, settings, databases } as const;
  return { ...source, sha256: await hash(manifest(source)) };
}

/** Reject corruption or an unsupported schema before changing any destination
 * store. The returned values are newly decoded and safe to hand to a host. */
export async function validateProfileStorage(source: unknown): Promise<{
  settings: [string, string][];
  databases: {
    name: ServiceDatabaseName;
    stores: { name: ServiceStoreName; rows: [string, unknown][] }[];
  }[];
}> {
  const snapshot = source;
  if (
    !isObject(snapshot) ||
    snapshot.schema !== PROFILE_STORAGE_SCHEMA ||
    !isUnknownArray(snapshot.settings) ||
    !isUnknownArray(snapshot.databases) ||
    typeof snapshot.sha256 !== "string"
  )
    throw new TypeError("Invalid profile storage schema");
  const settings: [string, string][] = [];
  let priorSetting: string | null = null;
  for (const entry of snapshot.settings) {
    if (
      !isUnknownArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string" ||
      (priorSetting !== null && entry[0] <= priorSetting)
    )
      throw new TypeError("Invalid or duplicate profile setting");
    settings.push([entry[0], entry[1]]);
    priorSetting = entry[0];
  }
  const names = Object.keys(STORES) as ServiceDatabaseName[];
  if (snapshot.databases.length !== names.length) throw new TypeError("Missing profile database");
  const databases = [];
  const manifestDatabases: [ServiceDatabaseName, [ServiceStoreName, [string, string][]][]][] = [];
  for (let index = 0; index < names.length; index++) {
    const db = snapshot.databases[index];
    const name = checkedInvariant(names[index], "required names[index]");
    if (
      !isObject(db) ||
      db.name !== name ||
      !isUnknownArray(db.stores) ||
      db.stores.length !== STORES[name].length
    )
      throw new TypeError("Invalid profile database");
    const stores = [];
    const manifestStores: [ServiceStoreName, [string, string][]][] = [];
    for (let storeIndex = 0; storeIndex < STORES[name].length; storeIndex++) {
      const store = db.stores[storeIndex];
      const storeName = STORES[name][storeIndex];
      if (storeName === undefined) throw new TypeError("Invalid profile store index");
      if (!isObject(store) || store.name !== storeName || !isUnknownArray(store.rows))
        throw new TypeError("Invalid profile store");
      const rows: [string, unknown][] = [];
      const manifestRows: [string, string][] = [];
      let priorKey: string | null = null;
      for (const row of store.rows) {
        if (
          !isObject(row) ||
          typeof row.key !== "string" ||
          typeof row.sha256 !== "string" ||
          (priorKey !== null && row.key <= priorKey) ||
          row.sha256 !== (await hash([row.key, row.value]))
        )
          throw new TypeError("Invalid or corrupt profile row");
        rows.push([row.key, decodeValue(row.value)]);
        manifestRows.push([row.key, row.sha256]);
        priorKey = row.key;
      }
      stores.push({ name: storeName, rows });
      manifestStores.push([storeName, manifestRows]);
    }
    databases.push({ name, stores });
    manifestDatabases.push([name, manifestStores]);
  }
  if (snapshot.sha256 !== (await hash([snapshot.schema, snapshot.settings, manifestDatabases])))
    throw new TypeError("Corrupt profile storage manifest");
  return { settings, databases };
}

/** Only call this for a fresh, private staging profile. An existing setting or
 * service row is a hard error, rather than a merge that could overwrite data. */
export async function importProfileStorage(
  source: unknown,
  storage: StorageHost,
  services: ServiceStorageHost,
): Promise<void> {
  const decoded = await validateProfileStorage(source);
  if (storage.local.entries().length) throw new Error("Profile destination has settings");
  for (const db of decoded.databases) {
    const names = STORES[db.name];
    await services.transaction(db.name, names, "readonly", async (tx) => {
      for (const store of names)
        if ((await tx.entries(store)).length)
          throw new Error("Profile destination has service rows");
    });
  }
  for (const db of decoded.databases) {
    await services.transaction(db.name, STORES[db.name], "readwrite", async (tx) => {
      for (const store of db.stores)
        for (const [key, value] of store.rows) await tx.put(store.name, key, value);
    });
  }
  for (const [key, value] of decoded.settings) storage.local.set(key, value);
}
