// Unified atomic browser-to-native profile exporter (#2706).
// Streams all six storage sections plus owner and host-mount inventories into
// one authenticated `.yoreprofile` file, verifying consistency before and after
// streaming so any concurrent browser mutation cancels cleanly without leaving
// a partial or inconsistent archive.

import { downloadUrl } from "../../../platform/files.ts";
import {
  PROFILE_BUNDLE_SECTIONS,
  exportProfileBundle,
  inspectBrowserProfileOwners,
  validateBrowserHostMountInventory,
  type BrowserHomeBackend,
  type BrowserHostMountInventory,
  type BrowserProfileInventory,
  type ProfileBundleSection,
  type ProfileBundleSectionSummary,
} from "../../../platform/profile-bundle.ts";
import { exportProfileStorage } from "../../../platform/profile-transfer.ts";
import { serviceStorageHost } from "../../../platform/service-storage-host.ts";
import { storageHost } from "../../../platform/storage-host.ts";
import {
  exportDiskJournalTransfer,
  type DiskJournalChunk,
} from "../../files/internal/disk-journal-transfer.ts";
import { exportUserFsTransfer } from "../../files/internal/user-fs-transfer.ts";
import type { UserFsInventory } from "../../files/internal/user-fs-inventory.ts";
import {
  assertIdentityPersistenceRevision,
  identityPersistence,
  identityPersistenceRevision,
} from "../../identity/internal/identity-persistence.ts";
import { sealIdentityTransfer } from "../../identity/internal/identity-transfer.ts";
import {
  MAX_LOCAL_MEDIA_BYTES,
  exportLocalMediaTransfer,
  type LocalMediaEntry,
} from "../../nostr/internal/local-media-transfer.ts";
import {
  NDK_CACHE_DATABASE,
  NDK_CACHE_STORES,
  exportNdkCacheTransfer,
  type NdkCacheKey,
  type NdkCacheRow,
  type NdkCacheStore,
} from "../../nostr/internal/ndk-cache-transfer.ts";
import type { IdentityRecord } from "../../identity/internal/identity-storage.ts";
import { signProfileBundle } from "./bundle-signature.ts";
import type {
  ProfileExportProgress,
  ProfileExportReceipt,
  ProfileMigrationHost,
  ProfileMigrationStatus,
} from "../../profile-migration.ts";

const HOST_MOUNTS_DB = "yore-host-mounts";
const HOST_MOUNTS_STORE = "handles";
const MAX_FALLBACK_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const encoder = new TextEncoder();

export interface BundleByteWriter {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

interface SavePickerHandle {
  readonly name?: string;
  createWritable(): Promise<BundleByteWriter>;
}

type SavePickerHost = typeof globalThis & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<SavePickerHandle>;
};

export interface BrowserProfileExportDeps {
  readonly inspectOwners?: () => Promise<BrowserProfileInventory>;
  readonly inspectHostMounts?: () => Promise<BrowserHostMountInventory>;
  readonly homeBackend?: () => Promise<BrowserHomeBackend>;
  readonly inventoryHome?: () => Promise<UserFsInventory>;
  readonly exportStorage?: () => ReturnType<typeof exportProfileStorage>;
  readonly exportDiskJournal?: () => AsyncIterable<Uint8Array>;
  readonly exportLocalMedia?: (origin: string) => AsyncIterable<Uint8Array>;
  readonly exportNdkCache?: () => AsyncIterable<Uint8Array>;
  readonly origin?: () => string;
  readonly now?: () => number;
  readonly createBundleId?: () => string;
}

function defaultSuggestedFilename(timestamp: number): string {
  const date = new Date(timestamp);
  const yyyy = String(date.getUTCFullYear());
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `yore-profile-${yyyy}-${mm}-${dd}.yoreprofile`;
}

export function validateExportPassphrase(passphrase: string): void {
  if (typeof passphrase !== "string" || passphrase.length < 16 || passphrase.length > 1024)
    throw new TypeError("Use a unique identity transfer passphrase of 16 to 1024 characters");
}

function openExistingIdb(name: string, label: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => {
      request.transaction?.abort();
      reject(new Error(`${label} changed while opening it for export`));
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error(`${label} could not be opened`));
    };
  });
}

export async function readBrowserHostMountInventory(): Promise<BrowserHostMountInventory> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function")
    throw new Error("Browser folder grants cannot be inventoried");
  const names = await indexedDB.databases();
  if (!names.some((database) => database.name === HOST_MOUNTS_DB))
    return { schema: 1, owner: HOST_MOUNTS_DB, grants: [] };
  const database = await openExistingIdb(HOST_MOUNTS_DB, "Browser folder-grant store");
  try {
    if (!database.objectStoreNames.contains(HOST_MOUNTS_STORE))
      throw new Error("Browser folder-grant store has an unknown schema");
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction(HOST_MOUNTS_STORE, "readonly");
      const request = transaction.objectStore(HOST_MOUNTS_STORE).getAll();
      transaction.oncomplete = () => {
        resolve(request.result);
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error("Browser folder-grant inventory transaction failed"));
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error("Browser folder-grant inventory transaction failed"));
      };
    });
    return validateBrowserHostMountInventory({
      schema: 1,
      owner: HOST_MOUNTS_DB,
      grants: rows.map((value) => {
        if (!value || typeof value !== "object")
          throw new TypeError("Invalid browser folder-grant row");
        const row = value as Record<string, unknown>;
        return { key: row.key, name: row.name ?? null };
      }),
    });
  } finally {
    database.close();
  }
}

function readDiskStore<T>(
  db: IDBDatabase,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("chunks", "readonly");
    const request = run(tx.objectStore("chunks"));
    tx.oncomplete = () => {
      resolve(request.result);
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error("Linux disk read aborted"));
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error("Linux disk read failed"));
    };
  });
}

async function* browserDiskJournalChunks(): AsyncGenerator<DiskJournalChunk> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function")
    throw new Error("This browser cannot enumerate Linux disk databases");
  const databaseNames = (await indexedDB.databases()).map((entry) => entry.name);
  if (databaseNames.some((name) => typeof name !== "string" || !name))
    throw new Error("An IndexedDB owner has no name; Linux disk export is incomplete");
  const names = databaseNames
    .filter(
      (name): name is string => typeof name === "string" && name.startsWith("yore-linux-disk-"),
    )
    .sort();
  for (const name of names) {
    const mode = name.slice("yore-linux-disk-".length);
    if (mode !== "mmu" && mode !== "nommu") throw new Error("Unknown Linux disk mode: " + mode);
    const db = await openExistingIdb(name, "Linux disk database");
    try {
      if (!db.objectStoreNames.contains("chunks"))
        throw new Error("Linux disk database has no chunks store: " + name);
      const keys = await readDiskStore(db, (store) => store.getAllKeys());
      const paths = keys.filter((key): key is string => typeof key === "string");
      if (paths.length !== keys.length) throw new TypeError("Linux disk key is not a path");
      for (const key of paths.sort()) {
        const blob: unknown = await readDiskStore(db, (store) => store.get(key));
        if (!(blob instanceof Blob)) throw new TypeError("Linux disk chunk changed during export");
        yield { mode, path: key, blob };
      }
    } finally {
      db.close();
    }
  }
}

async function boundedMediaBlob(response: Response, mime: string): Promise<Blob> {
  const advertised = response.headers.get("content-length");
  if (advertised && Number(advertised) > MAX_LOCAL_MEDIA_BYTES)
    throw new TypeError("Local media response is too large");
  const reader = response.body?.getReader();
  if (!reader) return new Blob([], { type: mime });
  const parts: ArrayBuffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_LOCAL_MEDIA_BYTES) throw new TypeError("Local media response is too large");
      parts.push(next.value.slice().buffer);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return new Blob(parts, { type: mime });
}

async function* browserLocalMediaEntries(): AsyncGenerator<LocalMediaEntry> {
  if (typeof caches === "undefined" || typeof caches.keys !== "function")
    throw new Error("Cache Storage is unavailable");
  if (!(await caches.keys()).includes("yore-media-local-v1")) return;
  const cache = await caches.open("yore-media-local-v1");
  const requests = [...(await cache.keys())].sort((a, b) =>
    a.url < b.url ? -1 : a.url > b.url ? 1 : 0,
  );
  for (const request of requests) {
    const response = await cache.match(request);
    if (!response || !response.ok) throw new Error("Local media changed during export");
    const mime = response.headers.get("content-type") || "application/octet-stream";
    yield { url: request.url, mime, blob: await boundedMediaBlob(response, mime) };
  }
}

function readNdkPage(
  db: IDBDatabase,
  store: NdkCacheStore,
  after: IDBValidKey | null,
): Promise<{ keys: IDBValidKey[]; values: unknown[] }> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, "readonly");
    const object = transaction.objectStore(store);
    const range = after === null ? undefined : IDBKeyRange.lowerBound(after, true);
    const keys = object.getAllKeys(range, 64);
    const values = object.getAll(range, 64);
    transaction.oncomplete = () => {
      resolve({ keys: keys.result, values: values.result });
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("NDK cache read failed"));
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error("NDK cache read aborted"));
    };
  });
}

function isNdkCacheKey(value: unknown): value is NdkCacheKey {
  return (
    typeof value === "string" ||
    (Array.isArray(value) &&
      value.length === 2 &&
      value.every((part: unknown) => typeof part === "string"))
  );
}

function isNdkCacheValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function* browserNdkCacheRows(db: IDBDatabase): AsyncGenerator<NdkCacheRow> {
  if (Array.from(db.objectStoreNames).join("\0") !== NDK_CACHE_STORES.join("\0"))
    throw new Error("NDK cache has an unrecognized store schema");
  for (const store of NDK_CACHE_STORES) {
    let after: IDBValidKey | null = null;
    for (;;) {
      const next = await readNdkPage(db, store, after);
      if (next.keys.length !== next.values.length)
        throw new Error("NDK cache keys and rows changed during export");
      for (let index = 0; index < next.keys.length; index++) {
        const key = next.keys[index];
        const value = next.values[index];
        if (!isNdkCacheKey(key) || !isNdkCacheValue(value))
          throw new TypeError("NDK cache contains a nonportable key or row");
        yield { store, key, value };
      }
      if (next.keys.length < 64) break;
      const last = next.keys.at(-1);
      if (last === undefined) throw new Error("Full NDK cache page has no final key");
      after = last;
    }
  }
}

async function* browserNdkCacheStream(): AsyncGenerator<Uint8Array> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function")
    throw new Error("This browser cannot enumerate NDK cache owners");
  const databases = await indexedDB.databases();
  if (databases.some((entry) => !entry.name))
    throw new Error("An IndexedDB owner has no name; NDK cache export is incomplete");
  const present = databases.some((entry) => entry.name === NDK_CACHE_DATABASE);
  const db = present ? await openExistingIdb(NDK_CACHE_DATABASE, "NDK cache") : null;
  try {
    const source = db
      ? browserNdkCacheRows(db)
      : (async function* (): AsyncGenerator<NdkCacheRow> {})();
    yield* exportNdkCacheTransfer(!!db, db?.version ?? 0, source);
  } finally {
    db?.close();
  }
}

function bytesIterable(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  // oxlint-disable-next-line typescript/require-await -- Single-chunk async iterable.
  return (async function* () {
    if (bytes.byteLength > 0) yield bytes;
  })();
}

const SECTION_STEPS: Record<ProfileBundleSection, readonly [string, number]> = {
  storage: ["Packing preferences & service databases…", 0.2],
  "user-fs": ["Streaming Home files & version history…", 0.4],
  identity: ["Encrypting identity keys…", 0.65],
  "linux-disk": ["Streaming Linux disk journals…", 0.75],
  "local-media": ["Streaming local media uploads…", 0.85],
  "ndk-cache": ["Streaming NDK cache…", 0.92],
};

/** Stream one unified, consistency-fenced browser profile archive into `writer`.
 * On any error or concurrent mutation, aborts the writer and rethrows so no
 * partial archive is finalized. */
export async function writeBrowserProfileBundle(
  writer: BundleByteWriter,
  passphrase: string,
  options?: {
    readonly filename?: string;
    readonly onProgress?: (progress: ProfileExportProgress) => void;
    readonly deps?: BrowserProfileExportDeps;
  },
): Promise<ProfileExportReceipt> {
  validateExportPassphrase(passphrase);
  const deps = options?.deps;
  const now = deps?.now ?? (() => Date.now());
  const exportedAt = now();
  const filename = options?.filename ?? defaultSuggestedFilename(exportedAt);
  const progress = options?.onProgress;

  const inspectOwners = deps?.inspectOwners ?? (() => inspectBrowserProfileOwners());
  const inspectMounts = deps?.inspectHostMounts ?? (() => readBrowserHostMountInventory());
  const getHomeBackend =
    deps?.homeBackend ??
    (async () =>
      (await import("../../files/internal/browser-file-operations.ts")).browserHomeBackend);
  const getHomeInventory =
    deps?.inventoryHome ??
    (async () =>
      (await import("../../files/internal/browser-file-operations.ts")).inventoryBrowserHome());
  const getStorage =
    deps?.exportStorage ?? (() => exportProfileStorage(storageHost(), serviceStorageHost()));
  const getOrigin = deps?.origin ?? (() => location.origin);
  const bundleId = deps?.createBundleId ? deps.createBundleId() : crypto.randomUUID();

  try {
    progress?.({ step: "Inspecting browser storage owners…", fraction: 0.05 });
    const preflightOwners = await inspectOwners();
    const preflightUnknown = preflightOwners.owners.filter((owner) => owner.state === "unknown");
    if (preflightUnknown.length)
      throw new Error(
        `Unknown browser storage owner(s) cannot be safely migrated: ${preflightUnknown.map((o) => o.name).join(", ")}`,
      );

    const identityRev = identityPersistenceRevision();

    progress?.({ step: "Snapshotting preferences & services…", fraction: 0.12 });
    // Snapshot service databases before capturing the authoritative owner list:
    // on a fresh profile, opening declared service databases lazily initializes
    // their empty IndexedDB stores once.
    const beforeStorage = await getStorage();
    const beforeOwners = await inspectOwners();
    const unknown = beforeOwners.owners.filter((owner) => owner.state === "unknown");
    if (unknown.length)
      throw new Error(
        `Unknown browser storage owner(s) cannot be safely migrated: ${unknown.map((o) => o.name).join(", ")}`,
      );
    const ownerKeys = new Set(beforeOwners.owners.map((owner) => `${owner.kind}:${owner.name}`));
    if (!ownerKeys.has("indexeddb:yore-files") && !ownerKeys.has("indexeddb:yore-vfs"))
      throw new Error("Browser profile has no Home database to export");
    if (!ownerKeys.has("indexeddb:yore-identity"))
      throw new Error("Browser profile has no identity database to export");
    if (beforeStorage.settings.length !== beforeOwners.localSettingCount)
      throw new Error(
        "Browser settings changed during export preflight; retry while apps are idle",
      );

    const beforeHostMounts = await inspectMounts();
    const homeBackend = await getHomeBackend();
    const origin = getOrigin();

    progress?.({ step: "Indexing Home files & version history…", fraction: 0.16 });
    const homeInventory = await getHomeInventory();

    /** The one that is in the archive, once its section is written: it signs the whole. */
    let signer: IdentityRecord | null = null;
    const sectionStreams: Record<ProfileBundleSection, () => AsyncIterable<Uint8Array>> = {
      storage: () => bytesIterable(encoder.encode(JSON.stringify(beforeStorage))),
      "user-fs": () => exportUserFsTransfer(homeInventory),
      identity: () =>
        (async function* () {
          const owner = identityPersistence();
          const identity = await owner.getIdentity();
          assertIdentityPersistenceRevision(identityRev);
          if (!identity) throw new Error("This browser profile has no identity to transfer");
          const neighbors = await owner.readNeighborIdentity();
          assertIdentityPersistenceRevision(identityRev);
          const sealed = await sealIdentityTransfer({ identity, neighbors }, passphrase);
          signer = identity;
          yield encoder.encode(sealed);
        })(),
      "linux-disk": () =>
        deps?.exportDiskJournal
          ? deps.exportDiskJournal()
          : exportDiskJournalTransfer(browserDiskJournalChunks()),
      "local-media": () =>
        deps?.exportLocalMedia
          ? deps.exportLocalMedia(origin)
          : exportLocalMediaTransfer(origin, browserLocalMediaEntries()),
      "ndk-cache": () => (deps?.exportNdkCache ? deps.exportNdkCache() : browserNdkCacheStream()),
    };

    const verifyUnchanged = async () => {
      progress?.({ step: "Verifying snapshot consistency…", fraction: 0.96 });
      assertIdentityPersistenceRevision(identityRev);
      await homeInventory.verifyUnchanged();
      const [afterOwners, afterMounts, afterStorage] = await Promise.all([
        inspectOwners(),
        inspectMounts(),
        getStorage(),
      ]);
      if (JSON.stringify(afterOwners) !== JSON.stringify(beforeOwners))
        throw new Error(
          "Browser storage owners changed during export; close active apps and try again",
        );
      if (JSON.stringify(afterMounts) !== JSON.stringify(beforeHostMounts))
        throw new Error(
          "Browser host folder grants changed during export; close active apps and try again",
        );
      if (afterStorage.sha256 !== beforeStorage.sha256)
        throw new Error(
          "Preferences or service databases changed during export; close active apps and try again",
        );
    };

    let totalBytes = 0;
    let footerLine = "";
    for await (const chunk of exportProfileBundle(
      {
        bundleId,
        exportedAt,
        homeBackend,
        origin,
        inventory: beforeOwners,
        hostMounts: beforeHostMounts,
      },
      sectionStreams,
      {
        verifyBeforeEnd: verifyUnchanged,
        sign(bundle) {
          if (!signer) throw new Error("This browser profile has no identity to transfer");
          return signProfileBundle(signer, bundle);
        },
        onSection(section, phase) {
          if (phase === "start") {
            const [step, fraction] = SECTION_STEPS[section];
            progress?.({ step, fraction });
          }
        },
      },
    )) {
      totalBytes += chunk.byteLength;
      await writer.write(chunk);
      const decoded = new TextDecoder().decode(chunk);
      if (decoded.startsWith('["bundle-end",')) footerLine = decoded.trim();
    }

    await writer.close();
    progress?.({ step: "Profile archive saved.", fraction: 1 });

    const footer = JSON.parse(footerLine) as [
      "bundle-end",
      string,
      Record<ProfileBundleSection, ProfileBundleSectionSummary>,
      string,
    ];
    return {
      bundleId,
      filename,
      homeBackend,
      totalBytes,
      sha256: footer[3],
      ownerCount: beforeOwners.owners.length,
      localSettingCount: beforeOwners.localSettingCount,
      hostMountGrants: beforeHostMounts.grants,
      sections: Object.fromEntries(
        PROFILE_BUNDLE_SECTIONS.map((section) => [section, footer[2][section]]),
      ) as Record<ProfileBundleSection, ProfileBundleSectionSummary>,
    };
  } catch (error) {
    try {
      await writer.abort();
    } catch {
      // Preserve the primary export error.
    }
    throw error;
  }
}

function createBoundedDownloadWriter(filename: string): BundleByteWriter {
  const parts: ArrayBuffer[] = [];
  let size = 0;
  let aborted = false;
  return {
    write(bytes: Uint8Array): Promise<void> {
      if (aborted) return Promise.reject(new Error("Download writer was aborted"));
      size += bytes.byteLength;
      if (size > MAX_FALLBACK_DOWNLOAD_BYTES) {
        aborted = true;
        parts.length = 0;
        return Promise.reject(
          new Error(
            "This profile exceeds 256 MiB and requires a browser with File System Access (showSaveFilePicker) to stream directly to disk.",
          ),
        );
      }
      parts.push(bytes.slice().buffer);
      return Promise.resolve();
    },
    close(): Promise<void> {
      if (aborted) return Promise.reject(new Error("Download writer was aborted"));
      const blob = new Blob(parts, { type: "application/x-ndjson" });
      parts.length = 0;
      const url = URL.createObjectURL(blob);
      try {
        downloadUrl(url, filename);
      } finally {
        setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 60_000);
      }
      return Promise.resolve();
    },
    abort(): Promise<void> {
      aborted = true;
      parts.length = 0;
      return Promise.resolve();
    },
  };
}

/** Open the browser save destination (File System Access picker when present,
 * otherwise a bounded download writer) in the user gesture, then stream the
 * unified atomic archive. Returns null when the user cancels the save picker. */
export async function saveBrowserProfileBundle(
  passphrase: string,
  options?: {
    readonly onProgress?: (progress: ProfileExportProgress) => void;
    readonly deps?: BrowserProfileExportDeps;
  },
): Promise<ProfileExportReceipt | null> {
  validateExportPassphrase(passphrase);
  const now = options?.deps?.now ?? (() => Date.now());
  const suggestedName = defaultSuggestedFilename(now());
  const pickerHost = globalThis as SavePickerHost;
  let writer: BundleByteWriter;
  let filename = suggestedName;
  if (typeof pickerHost.showSaveFilePicker === "function") {
    let handle: SavePickerHandle;
    try {
      handle = await pickerHost.showSaveFilePicker({
        suggestedName,
        types: [
          {
            description: "Yore profile transfer archive",
            accept: { "application/x-ndjson": [".yoreprofile", ".ndjson"] },
          },
        ],
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return null;
      throw error;
    }
    if (handle.name) filename = handle.name;
    writer = await handle.createWritable();
  } else {
    writer = createBoundedDownloadWriter(suggestedName);
  }
  return writeBrowserProfileBundle(writer, passphrase, {
    filename,
    onProgress: options?.onProgress,
    deps: options?.deps,
  });
}

export async function inspectBrowserProfileStatus(
  deps?: Pick<BrowserProfileExportDeps, "inspectOwners" | "inspectHostMounts" | "homeBackend">,
): Promise<ProfileMigrationStatus> {
  const inspectOwners = deps?.inspectOwners ?? (() => inspectBrowserProfileOwners());
  const inspectMounts = deps?.inspectHostMounts ?? (() => readBrowserHostMountInventory());
  const getHomeBackend =
    deps?.homeBackend ??
    (async () =>
      (await import("../../files/internal/browser-file-operations.ts")).browserHomeBackend);
  const [inventory, hostMounts, homeBackend] = await Promise.all([
    inspectOwners(),
    inspectMounts(),
    getHomeBackend(),
  ]);
  return {
    canExport: true,
    canReauthorizeHostMounts: false,
    homeBackend,
    owners: inventory.owners,
    unknownOwners: inventory.owners.filter((owner) => owner.state === "unknown"),
    redownloadableCaches: inventory.owners.filter(
      (owner) => owner.state === "redownloadable-cache",
    ),
    localSettingCount: inventory.localSettingCount,
    browserHostMounts: hostMounts.grants,
    pendingHostMounts: [],
    authorizedHostMounts: [],
  };
}

export function createBrowserProfileMigrationHost(): ProfileMigrationHost {
  return {
    canExport: true,
    canReauthorizeHostMounts: false,
    inspectStatus: () => inspectBrowserProfileStatus(),
    exportBrowserProfile: (passphrase, options) => saveBrowserProfileBundle(passphrase, options),
  };
}
