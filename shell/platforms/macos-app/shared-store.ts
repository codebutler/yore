// The Yore-wide store every standalone app shares, in
// `~/Library/Application Support/Yore/`: the system preferences (the
// Settings panels' values: accent, appearance, speech, …) in
// `settings.sqlite3` and the identity keypair in `identity.sqlite3`. An app's
// own state and drafts stay in its own folder (`Yore/<app id>/`).
//
// Several apps open the files at once, each from its own process: both are
// SQLite in WAL mode, and a connection waits up to 5 s for another's write
// instead of failing "database is locked". `watch` hears another process's
// commit by polling `PRAGMA data_version` (it changes only for commits made
// through other connections), so an accent changed in one app repaints the
// others within a second.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createPortableIdentity } from "../../../scripts/native/portable-identity.ts";
import { createSqliteRecordStore } from "../../../scripts/native/record-store-core.ts";
import { createNativeStoragePolicy } from "../../../sdk/platform/native/storage.ts";
import type {
  KeyValueStorage,
  StorageChange,
  StorageHost,
} from "../../../sdk/platform/storage-host.ts";
import type {
  SqliteDatabase,
  SqliteFileHost,
} from "../../../sdk/system/files/internal/backends/sqlite-host.ts";
import type { IdentityPersistence } from "../../../sdk/system/identity/internal/identity-persistence.ts";

const BUSY_TIMEOUT_MS = 5000;
const WATCH_INTERVAL_MS = 500;

/** The Settings values every app shares (the rest of an app's storage is its
 *  own): the storage keys of the services the Settings panels and the
 *  Appearance/Sound settings write. Debug flags, window positions and app
 *  settings stay per app. A new system setting's key is added here. */
export const SYSTEM_PREFERENCE_KEYS: ReadonlySet<string> = new Set([
  // Appearance
  "yore.accent",
  "yore.colorScheme",
  "yore.textCaretStyle",
  "yore.anim.scale",
  "yore.desktop.picture",
  "yore.desktop.snap",
  "yore.fx.open",
  "yore.fx.close",
  "yore.fx.wobbly",
  "yore.fx.genie",
  "yore.fx.cyber",
  "yore.fx.cyberSounds",
  "yore.fx.burn",
  // Fonts
  "yore.monospaceFont",
  "yore.monospaceFontSize",
  "yore.codeFont",
  "yore.codeFontSize",
  // Sound
  "yore-volume",
  "yore-muted",
  // Speech
  "yore.tts.engine",
  "yore.tts.rate",
  "yore.tts.alerts",
  // Screen saver
  "yore.saver",
  // YoreNet, Nostr and the virtual network
  "yore.yorenet.autoConnect",
  "yore.yorenet.turnServer",
  "yore.nostr.relays",
  "yore.nostr.blossomServers",
  "yore.vnet.config",
  "yore.vnet.enabled",
  "yore.vnet.reach",
  "yore.vnet.wan",
  "yore.vnet.uplinkOffered",
  // Sharing
  "yore.netweb.serving",
  "yore.shellServer.serving",
  "yore.remoteDesktop.serving",
]);

export function isSystemPreference(key: string): boolean {
  return SYSTEM_PREFERENCE_KEYS.has(key);
}

export interface SharedYoreStore {
  /** The system preferences. */
  readonly preferences: StorageHost;
  /** The identity keypair (and the neighbor identity). */
  readonly identity: IdentityPersistence;
  /** Calls `onChange` when another process wrote the store. */
  watch(onChange: () => void): () => void;
  dispose(): void;
}

/** A host whose connections wait for each other's writes, and the databases
 *  it opened (for `data_version`). */
function waitingHost(sqlite: SqliteFileHost, opened: SqliteDatabase[]): SqliteFileHost {
  return {
    ...sqlite,
    open(path, options) {
      const database = sqlite.open(path, options);
      try {
        // Before anything that locks: the switch to WAL and the schema
        // creation race when two apps start on an empty folder.
        database.exec(`PRAGMA busy_timeout=${String(BUSY_TIMEOUT_MS)}`);
      } catch (error) {
        database.close();
        throw error;
      }
      opened.push(database);
      return database;
    },
  };
}

function dataVersion(database: SqliteDatabase): number {
  const value = database.query("PRAGMA data_version").get()?.["data_version"];
  if (typeof value !== "number") throw new TypeError("Unexpected PRAGMA data_version result");
  return value;
}

/** Opens (creating when absent) the shared store in `root`. The SQLite
 *  realization is the toolchain's (Bun's, or ScriptC's static one). */
export function openSharedYoreStore(root: string, sqlite: SqliteFileHost): SharedYoreStore {
  mkdirSync(root, { recursive: true });
  const settingsDatabases: SqliteDatabase[] = [];
  const records = createSqliteRecordStore<string>({
    path: join(root, "settings.sqlite3"),
    host: waitingHost(sqlite, settingsDatabases),
    table: "preferences",
    valueType: "TEXT",
    name: "Shared Yore settings",
    encode: (value) => value,
    decode: (value) => {
      if (typeof value !== "string") throw new TypeError("Invalid preference value");
      return value;
    },
  });
  const opened = settingsDatabases[0];
  if (!opened) throw new Error("The shared settings database did not open");
  const settings: SqliteDatabase = opened;
  const preferences = createNativeStoragePolicy(records);
  let identity: ReturnType<typeof createPortableIdentity>;
  try {
    identity = createPortableIdentity({
      path: join(root, "identity.sqlite3"),
      host: waitingHost(sqlite, []),
      keepStoredKeypair: true,
    });
  } catch (error) {
    preferences.dispose();
    throw error;
  }
  const watchers = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let seen = 0;
  let disposed = false;
  function poll() {
    let version: number;
    try {
      version = dataVersion(settings);
    } catch (error) {
      console.error("[shared-store] could not read the settings' data version", error);
      return;
    }
    if (version === seen) return;
    seen = version;
    for (const watcher of watchers) {
      if (watchers.has(watcher)) watcher();
    }
  }
  return {
    preferences,
    identity,
    watch(onChange) {
      if (disposed) throw new Error("Shared Yore store disposed");
      if (!watchers.size) {
        seen = dataVersion(settings);
        timer = setInterval(poll, WATCH_INTERVAL_MS);
      }
      watchers.add(onChange);
      return () => {
        watchers.delete(onChange);
        if (!watchers.size && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      watchers.clear();
      if (timer) clearInterval(timer);
      timer = null;
      try {
        preferences.dispose();
      } finally {
        identity.dispose();
      }
    },
  };
}

/** An app's storage with the system preferences routed to the shared store:
 *  a Settings value it writes reaches every app, its own keys stay in its
 *  profile, and another app's change is heard as an outside change of every
 *  key (`{ key: null, origin: "external" }`). `clear()` clears the app's own
 *  storage only. Disposing it stops listening; the stores stay the caller's. */
export function withSharedPreferences(
  app: StorageHost,
  shared: Pick<SharedYoreStore, "preferences" | "watch">,
): StorageHost & { dispose(): void } {
  const system = shared.preferences.local;
  const own = app.local;
  const listeners = new Set<(change: StorageChange) => void>();
  const emit = (change: StorageChange) => {
    for (const listener of listeners) {
      if (listeners.has(listener)) listener(change);
    }
  };
  const stops = [
    app.onLocalChange(emit),
    shared.preferences.onLocalChange(emit),
    shared.watch(() => {
      emit({ key: null, origin: "external" });
    }),
  ];
  const storeFor = (key: unknown) => (isSystemPreference(String(key)) ? system : own);
  const local: KeyValueStorage = {
    get: (key) => storeFor(key).get(key),
    set: (key, value) => {
      storeFor(key).set(key, value);
    },
    delete: (key) => {
      storeFor(key).delete(key);
    },
    clear: () => {
      own.clear();
    },
    entries(prefix = "") {
      return [
        ...own.entries(prefix).filter(([key]) => !isSystemPreference(key)),
        ...system.entries(prefix).filter(([key]) => isSystemPreference(key)),
      ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    },
  };
  return {
    local,
    session: app.session,
    onLocalChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      listeners.clear();
      for (const stop of stops.splice(0)) stop();
    },
  };
}
