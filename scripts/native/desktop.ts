#!/usr/bin/env bun
import type { NativeWorkerSurfaces } from "../../sdk/platform/native/webgl/worker-surfaces.ts";
import { notify } from "../../sdk/system/notify.ts";
import type { DesktopObstacleRect } from "../../sdk/platform/desktop-obstacles.ts";
// Native host capabilities for the one shared shell boot. Application source
// and assets load directly from this checkout; there is no app bundle here.
import type { SessionAction } from "../../sdk/platform/session.ts";
import { createNativeTextAccessibility } from "./text-accessibility.ts";
import { createExternalFileDrop } from "./external-file-drop.ts";
import { Database } from "bun:sqlite";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { UiEnvironmentServices } from "../../sdk/platform/ui-environment.ts";
import type { SkiaDesktopEnvironment } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import type { ControlBounds } from "../../sdk/platform/display.ts";
import type { KeySample, ScreensaverPointerActivity } from "../../sdk/platform/input.ts";
import type { NativeSkiaStatus, NativeSkiaWindow } from "../../sdk/platform/native/skia/ffi.ts";
import { serialize, deserialize } from "node:v8";
import type { IdentityPersistence } from "../../sdk/system/identity/internal/identity-persistence.ts";
import type { IdentityRecord } from "../../sdk/system/identity/internal/identity-storage.ts";
import type { NetFsIdentity } from "../../sdk/system/neighbors/identity.ts";
import { resolve, relative, sep, dirname, join } from "node:path";
import { type KeyValueStorage, type StorageHost } from "../../sdk/platform/storage-host.ts";
import type {
  ServiceDatabaseName,
  ServiceStorageHost,
  ServiceStorageTransaction,
  ServiceStoreName,
} from "../../sdk/platform/service-storage-host.ts";
import { themeAccent, themePreferences } from "../../sdk/platform/theme-palette.ts";
import { nativeShortcutModifiers } from "../../sdk/platform/native/native-sdl-shortcut-key.ts";
import { nativeWorkerHost } from "../../sdk/platform/native/worker-host.ts";
import { bindWorkerHost } from "../../sdk/platform/worker-host.ts";

/** Owns the actual native event timer and awaited teardown. A failed pump
 * stops admission immediately and remains a failure after resources close. */
export function createNativeDesktopLifetime(
  cleanups: Array<() => void | Promise<void>>,
  suspendListeners: Set<() => void>,
) {
  let active = true;
  let closing: Promise<void> | null = null;
  const terminalFailures: unknown[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let resolveClosed!: () => void;
  let rejectClosed!: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    resolveClosed = resolve;
    rejectClosed = reject;
  });
  // A startup failure can occur before callers receive the closed promise.
  void closed.catch(() => {});
  function dispose(): Promise<void> {
    if (closing) return closing;
    active = false;
    if (timer !== null) clearInterval(timer);
    timer = null;
    closing = Promise.resolve().then(async () => {
      const cleanupFailures: unknown[] = [];
      for (const listener of suspendListeners)
        try {
          listener();
        } catch (error) {
          cleanupFailures.push(error);
        }
      suspendListeners.clear();
      for (const cleanup of cleanups.splice(0).reverse())
        try {
          await cleanup();
        } catch (error) {
          cleanupFailures.push(error);
        }
      const failures = [
        ...terminalFailures,
        ...cleanupFailures.filter((error) => !terminalFailures.includes(error)),
      ];
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Native desktop shutdown failed");
    });
    closing.then(resolveClosed, rejectClosed);
    return closing;
  }
  return {
    closed,
    dispose,
    fail(error: unknown): Promise<void> {
      terminalFailures.push(error);
      return dispose();
    },
    get active() {
      return active;
    },
    startPump(pump: () => void): void {
      if (!active || timer !== null) throw new Error("Native desktop pump cannot start");
      timer = setInterval(() => {
        if (!active) return;
        try {
          pump();
        } catch (error) {
          terminalFailures.push(error);
          // closed reports the failure, including any teardown failures.
          void dispose().catch(() => {});
        }
      }, 4);
    },
  };
}

/** Preference reads occur for every painted color. Only actual host/storage
 * notifications perform I/O; painting reads the current immutable snapshot. */
export function createNativePreferences(
  storage: Pick<StorageHost, "local" | "onLocalChange">,
  initial: Pick<NativeSkiaStatus, "dark" | "reducedMotion">,
) {
  const listeners = new Set<() => void>();
  let disposed = false;
  let dark = initial.dark;
  let reducedMotion = initial.reducedMotion;
  const readAccent = () => themeAccent(storage.local.getItem("yore.accent"));
  let accent = readAccent();
  const snapshot = () => themePreferences(dark, reducedMotion, accent);
  let current = snapshot();
  const publish = () => {
    current = snapshot();
    // New subscriptions created by a callback begin with the next change.
    const callbacks = [...listeners];
    for (const callback of callbacks) {
      if (disposed) break;
      if (listeners.has(callback)) callback();
    }
  };
  const stop = storage.onLocalChange((key) => {
    if (disposed || (key !== null && key !== "yore.accent")) return;
    const next = readAccent();
    if (next === accent) return;
    accent = next;
    publish();
  });
  return {
    read() {
      if (disposed) throw new Error("Native preferences disposed");
      return current;
    },
    subscribe(callback: () => void) {
      if (disposed) throw new Error("Native preferences disposed");
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    updateOs(next: Pick<NativeSkiaStatus, "dark" | "reducedMotion">) {
      if (disposed) throw new Error("Native preferences disposed");
      if (next.dark === dark && next.reducedMotion === reducedMotion) return;
      dark = next.dark;
      reducedMotion = next.reducedMotion;
      publish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      stop();
    },
  };
}

export function createNativeStorage(directory: string): StorageHost & { dispose(): void } {
  const database = new Database(resolve(directory, "yore-preferences.sqlite3"), { create: true });
  try {
    database.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
  } catch (error) {
    database.close();
    throw error;
  }
  const listeners = new Set<(key: string | null) => void>();
  const sessionValues = new Map<string, string>();
  let disposed = false;
  function live() {
    if (disposed) throw new Error("Native storage disposed");
  }
  function changed(key: string | null) {
    for (const listener of listeners) listener(key);
  }
  const get = database.query<{ value: string }, [string]>(
    "SELECT value FROM preferences WHERE key=?",
  );
  const set = database.query(
    "INSERT INTO preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  );
  const remove = database.query("DELETE FROM preferences WHERE key=?");
  const local: KeyValueStorage = {
    get length() {
      live();
      return database
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM preferences")
        .get()!.count;
    },
    key(index) {
      live();
      if (!Number.isInteger(index) || index < 0) return null;
      return (
        database
          .query<{ key: string }, [number]>(
            "SELECT key FROM preferences ORDER BY rowid LIMIT 1 OFFSET ?",
          )
          .get(index)?.key ?? null
      );
    },
    getItem(key) {
      live();
      return get.get(String(key))?.value ?? null;
    },
    setItem(key, value) {
      live();
      key = String(key);
      value = String(value);
      if (get.get(key)?.value === value) return;
      set.run(key, value);
      changed(key);
    },
    removeItem(key) {
      live();
      key = String(key);
      if (!get.get(key)) return;
      remove.run(key);
      changed(key);
    },
    clear() {
      live();
      if (!local.length) return;
      database.exec("DELETE FROM preferences");
      changed(null);
    },
  };
  const session: KeyValueStorage = {
    get length() {
      live();
      return sessionValues.size;
    },
    key(index) {
      live();
      return [...sessionValues.keys()][index] ?? null;
    },
    getItem(key) {
      live();
      return sessionValues.get(String(key)) ?? null;
    },
    setItem(key, value) {
      live();
      sessionValues.set(String(key), String(value));
    },
    removeItem(key) {
      live();
      sessionValues.delete(String(key));
    },
    clear() {
      live();
      sessionValues.clear();
    },
  };
  return {
    local,
    session,
    onLocalChange(listener) {
      live();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async resetDatabases() {
      throw new Error("Factory reset requires a stopped session; use the native desktop launcher");
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      sessionValues.clear();
      database.close();
    },
  };
}

/** One profile-owned database for service records. The contract keeps the
 * Nostr and YoreWeb policies above this adapter; SQLite only supplies atomic
 * transactions and structured values. */
export function createNativeServiceStorage(
  directory: string,
): ServiceStorageHost & { dispose(): Promise<void> } {
  const database = new Database(resolve(directory, "yore-service-storage.sqlite3"), {
    create: true,
  });
  try {
    database.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS service_records (database_name TEXT NOT NULL, store_name TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL, PRIMARY KEY(database_name, store_name, key))",
    );
  } catch (error) {
    database.close();
    throw error;
  }
  const allowed: Record<ServiceDatabaseName, readonly ServiceStoreName[]> = {
    nostr: ["uploads"],
    web: ["kv", "kv-versions"],
  };
  const get = database.query<{ value: Uint8Array }, [string, string, string]>(
    "SELECT value FROM service_records WHERE database_name=? AND store_name=? AND key=?",
  );
  const put = database.query(
    "INSERT INTO service_records(database_name, store_name, key, value) VALUES(?,?,?,?) ON CONFLICT(database_name,store_name,key) DO UPDATE SET value=excluded.value",
  );
  const remove = database.query(
    "DELETE FROM service_records WHERE database_name=? AND store_name=? AND key=?",
  );
  const clear = database.query(
    "DELETE FROM service_records WHERE database_name=? AND store_name=?",
  );
  const entries = database.query<{ key: string; value: Uint8Array }, [string, string]>(
    "SELECT key,value FROM service_records WHERE database_name=? AND store_name=? ORDER BY key",
  );
  let disposed = false;
  let queue: Promise<unknown> = Promise.resolve();
  let closing: Promise<void> | null = null;
  return {
    transaction<T>(
      name: ServiceDatabaseName,
      stores: readonly ServiceStoreName[],
      mode: "readonly" | "readwrite",
      operation: (transaction: ServiceStorageTransaction) => Promise<T>,
    ): Promise<T> {
      if (disposed) return Promise.reject(new Error("Native service storage disposed"));
      if (!stores.length || stores.some((store) => !allowed[name].includes(store)))
        return Promise.reject(new TypeError(`Invalid ${name} service store`));
      const work = queue.then(async () => {
        database.exec(mode === "readwrite" ? "BEGIN IMMEDIATE" : "BEGIN");
        let admitting = true;
        const access = (store: ServiceStoreName, write = false) => {
          if (!admitting) throw new Error("Service transaction has ended");
          if (!stores.includes(store)) throw new TypeError(`Store ${store} is outside transaction`);
          if (write && mode !== "readwrite") throw new TypeError("Service transaction is readonly");
        };
        const api: ServiceStorageTransaction = {
          async get(store, key) {
            access(store);
            const row = get.get(name, store, key);
            if (!row) return null;
            const value = deserialize(row.value);
            return value === undefined ? null : value;
          },
          async put(store, key, value) {
            access(store, true);
            put.run(name, store, key, serialize(value));
          },
          async delete(store, key) {
            access(store, true);
            remove.run(name, store, key);
          },
          async clear(store) {
            access(store, true);
            clear.run(name, store);
          },
          async entries(store) {
            access(store);
            return entries.all(name, store).map((row) => [row.key, deserialize(row.value)]);
          },
        };
        try {
          const result = await operation(api);
          admitting = false;
          database.exec("COMMIT");
          return result;
        } catch (error) {
          admitting = false;
          try {
            database.exec("ROLLBACK");
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              "Service transaction and rollback failed",
            );
          }
          throw error;
        }
      });
      queue = work.catch(() => {});
      return work;
    },
    dispose(): Promise<void> {
      if (closing) return closing;
      disposed = true;
      closing = queue.then(() => database.close());
      return closing;
    },
  };
}

export function checkoutAssets(repository: string) {
  const root = resolve(repository);
  return {
    async read(path: string, signal?: AbortSignal) {
      if (signal?.aborted) throw signal.reason;
      const clean = path.startsWith("/") ? path.slice(1) : path;
      const file = resolve(root, clean),
        relation = relative(root, file);
      if (relation === ".." || relation.startsWith(".." + sep) || /^\w+:/.test(path))
        throw new Error(`Asset is outside checkout: ${path}`);
      return new Uint8Array(await readFile(file, { signal }));
    },
  };
}

/** Bun's structured serialization preserves nested identity preferences and byte
 * views. The format is explicit in each row; no JSON coercion of the secret key. */
export function createNativeIdentity(directory: string): IdentityPersistence & { dispose(): void } {
  const database = new Database(resolve(directory, "yore-identity.sqlite3"), { create: true });
  try {
    database.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, encoding TEXT NOT NULL, value BLOB NOT NULL)",
    );
  } catch (error) {
    database.close();
    throw error;
  }
  const get = database.query<{ encoding: string; value: Uint8Array }, [string]>(
    "SELECT encoding,value FROM records WHERE key=?",
  );
  const put = database.query(
    "INSERT INTO records(key,encoding,value) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET encoding=excluded.encoding,value=excluded.value",
  );
  let disposed = false;
  function live() {
    if (disposed) throw new Error("Native identity persistence disposed");
  }
  function read(key: string): unknown {
    live();
    const row = get.get(key);
    if (!row) return null;
    if (row.encoding !== "bun-v8-serialize-v1")
      throw new Error("Unsupported native identity encoding");
    return deserialize(row.value);
  }
  function write(key: string, record: unknown): void {
    live();
    put.run(key, "bun-v8-serialize-v1", serialize(record));
  }
  return {
    async getIdentity() {
      return read("identity") as IdentityRecord | null;
    },
    async setIdentity(record) {
      write("identity", record);
    },
    async readNeighborIdentity() {
      return read("neighbors") as NetFsIdentity | null;
    },
    async writeNeighborIdentity(record) {
      write("neighbors", record);
    },
    dispose() {
      if (disposed) return;
      database.close();
      disposed = true;
    },
  };
}

/** Creates only renderer/input/window capabilities. The shared shell bootstrap
 * owns application policy and calls startDesktop; no shell features live here.
 * Call after binding storage and identity, before importing shared startup. */
export interface NativeTrace {
  kind: string;
  time: number;
  [key: string]: string | number | boolean;
}

export async function createNativeRenderer(options: {
  trace?: (record: NativeTrace) => void;
  library: string;
  repository: string;
  width?: number;
  height?: number;
  preferences:
    | UiEnvironmentServices["preferences"]
    | ((window: NativeSkiaWindow) => UiEnvironmentServices["preferences"]);
  links: UiEnvironmentServices["links"];
  /** Verified ANGLE libraries; enables worker WebGL canvases. */
  angleDirectory?: string;
}) {
  const [binding, desktop, textModule, clockModule, keyboardModule, fontModule] = await Promise.all(
    [
      import("../../sdk/platform/native/skia/ffi.ts"),
      import("../../sdk/platform/renderer/skia-desktop-environment.ts"),
      import("../../sdk/platform/renderer/skia-text.ts"),
      import("../../sdk/platform/ui-scheduler.ts"),
      import("../../sdk/platform/ui-keyboard.ts"),
      import("../../sdk/platform/font-assets.ts"),
    ],
  );
  const cleanups: Array<() => void | Promise<void>> = [];
  let captureRequested = false;
  let capturedPng: Uint8Array | null = null;
  let disposing: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    if (disposing) return disposing;
    const operation = (async () => {
      const failures: unknown[] = [];
      for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
          const pending = cleanups[i]();
          if (pending) await pending;
          cleanups.splice(i, 1);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, "Native renderer cleanup failed");
    })();
    disposing = operation;
    void operation.then(
      () => {
        disposing = null;
      },
      () => {
        disposing = null;
      },
    );
    return operation;
  };
  try {
    const assets = checkoutAssets(options.repository);
    const faces = Object.fromEntries(
      await Promise.all(
        Object.values(fontModule.CORE_FONT_FACES).map(async (face) => {
          const bytes = await assets.read(face.path);
          return [
            face.id,
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
          ];
        }),
      ),
    );
    const stacks = Object.fromEntries(
      Object.entries(fontModule.CORE_FONT_ASSETS).map(([role, stack]) => [
        role,
        stack.map((face) => face.id),
      ]),
    );
    const fonts = { faces, stacks };
    const native = binding.createNativeSkia(
      options.library,
      options.trace
        ? (operation, duration) =>
            options.trace!({
              kind: "native-operation",
              time: performance.now(),
              operation,
              duration,
            })
        : undefined,
      { systemFontFallback: true },
    );
    cleanups.push(() => native.dispose());
    const window = native.createWindow(options.width ?? 1024, options.height ?? 720);
    const scheduler = new clockModule.ManualUiScheduler();
    cleanups.push(() => scheduler.dispose());
    const keyboard = new keyboardModule.UiKeyboard();
    cleanups.push(() => keyboard.dispose());
    const text = new textModule.SkiaText(native.kit, fonts);
    cleanups.push(async () => {
      await text.layoutsSettled();
      text.dispose();
    });
    let workerSurfaces: NativeWorkerSurfaces | undefined;
    if (options.angleDirectory) {
      const { createNativeWorkerSurfaces } =
        await import("../../sdk/platform/native/webgl/worker-surfaces.ts");
      const surfaces = createNativeWorkerSurfaces({
        library: options.library,
        angleDirectory: options.angleDirectory,
        window,
      });
      workerSurfaces = surfaces;
      cleanups.push(() => surfaces.dispose());
    }
    const host = await desktop.createSkiaDesktopEnvironment({
      kit: native.kit,
      effects: native.effects,
      workerSurfaces,
      editingHost: {
        keyboardPlatform: "mac",
        readClipboard: () => window.readClipboardText(),
        writeClipboard: (text) => window.writeClipboardText(text),
        readClipboardHtml: () => window.readClipboardHtml(),
        writeClipboardRich: (text, html) => window.writeClipboardRich(text, html),
        textInput: (rect, active) => window.textInput(rect, active),
      },
      text: { ownership: "supplied", value: text },
      services: {
        ownership: "supplied",
        value: {
          textInput: true,
          preferences:
            typeof options.preferences === "function"
              ? options.preferences(window)
              : options.preferences,
          links: options.links,
          assets,
          scheduler,
          keyboard: { push: keyboard.push, pushRoute: keyboard.pushRoute },
          fonts: {
            async ready(families) {
              fontModule.requireNativeFontRoles(fonts, families);
            },
          },
        },
      },
      presentation: {
        geometry: window.poll().geometry,
        acquireFrame(geometry) {
          const begin = performance.now();
          const frame = window.acquireFrame(geometry);
          if (!options.trace && !captureRequested) return frame;
          options.trace?.({
            kind: "frame-acquired",
            time: performance.now(),
            frame: frame.id,
            duration: performance.now() - begin,
          });
          return {
            surface: frame.surface,
            present() {
              const now = performance.now();
              options.trace?.({ kind: "paint-complete", time: now, frame: frame.id });
              if (captureRequested) {
                const snapshot = frame.surface.makeImageSnapshot();
                try {
                  capturedPng = snapshot.encodeToBytes();
                  if (!capturedPng) throw new Error("Native screenshot encoding failed");
                } finally {
                  snapshot.delete();
                }
              }
              frame.present();
              options.trace?.({
                kind: "frame-submitted",
                time: performance.now(),
                frame: frame.id,
                duration: performance.now() - now,
              });
            },
            release() {
              frame.release();
              {
                options.trace?.({
                  kind: "frame-released",
                  time: performance.now(),
                  frame: frame.id,
                });
              }
            },
          };
        },
      },
    });
    cleanups.push(async () => {
      const failures: unknown[] = [];
      try {
        host.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        await host.environment.retirement.settled();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Native host retirement failed");
    });
    const accessibility = createNativeTextAccessibility(host.renderer, window);
    cleanups.push(() => accessibility.dispose());
    return {
      accessibility,
      host,
      window,
      workerSurfaces,
      scheduler,
      keyboard,
      native,
      dispose,
      /** Explicit diagnostic export only. Normal frames never read GPU pixels. */
      screenshot(): Uint8Array {
        if (captureRequested) throw new Error("Native screenshot is already in progress");
        captureRequested = true;
        capturedPng = null;
        try {
          host.drawNow();
          if (!capturedPng) throw new Error("Native screenshot did not acquire a frame");
          return capturedPng;
        } finally {
          captureRequested = false;
          capturedPng = null;
        }
      },
    };
  } catch (initializationError) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [initializationError, cleanupError],
        "Native renderer initialization and rollback failed",
      );
    }
    throw initializationError;
  }
}

/** Exact retained control geometry, shared by native display capabilities and
 * diagnostics. No DOM selector approximation or cached rectangles. */
export function nativeControlBounds(
  host: SkiaDesktopEnvironment,
  id: string,
): ControlBounds | null {
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = host.inputRoots.snapshot();
    for (const root of snapshot.roots) {
      if (!root.current()) continue;
      const tree = host.renderer.tree(root.rootId);
      if (!tree.visible) continue;
      const pending = [tree.scene.rootId];
      while (pending.length) {
        const node = tree.scene.get(pending.pop()!);
        if (node.state.content.elementId === id) {
          const rect = tree.rect(node.id);
          if (root.current() && snapshot.current()) return rect;
          break;
        }
        pending.push(...node.children);
      }
    }
    if (snapshot.current()) return null;
  }
  throw new Error("Native control geometry did not settle");
}

export async function startNativeDesktop(options: {
  trace?: (record: NativeTrace) => void;
  library: string;
  profile: string;
  repository?: string;
  width?: number;
  height?: number;
  bootUser?: string;
  loggedOut?: boolean;
  onSessionEnd?: (action: SessionAction) => void | Promise<void>;
}) {
  const repository = options.repository ?? fileURLToPath(new URL("../../", import.meta.url));
  await mkdir(options.profile, { recursive: true, mode: 0o700 });
  const cleanups: Array<() => void | Promise<void>> = [];
  const suspendListeners = new Set<() => void>();
  const lifetime = createNativeDesktopLifetime(cleanups, suspendListeners);
  const { closed } = lifetime;
  const bootAbort = new AbortController();
  const bootStopped = new Promise<void>((resolve) =>
    bootAbort.signal.addEventListener("abort", () => resolve(), { once: true }),
  );
  const dispose = () => {
    bootAbort.abort();
    return lifetime.dispose();
  };
  try {
    const storage = createNativeStorage(options.profile);
    cleanups.push(() => storage.dispose());
    cleanups.push(bindWorkerHost(nativeWorkerHost));
    const { bindStorageHost } = await import("../../sdk/platform/storage-host.ts");
    cleanups.push(bindStorageHost(storage));
    const serviceStorage = createNativeServiceStorage(options.profile);
    cleanups.push(() => serviceStorage.dispose());
    const { bindServiceStorageHost } = await import("../../sdk/platform/service-storage-host.ts");
    cleanups.push(bindServiceStorageHost(serviceStorage));
    const identity = createNativeIdentity(options.profile);
    cleanups.push(() => identity.dispose());
    const { bindIdentityPersistence } =
      await import("../../sdk/system/identity/internal/identity-persistence.ts");
    cleanups.push(bindIdentityPersistence(identity));
    const [{ APP_TABLE }, { createNativeVfs }, { applicationVfs }, { bindFileSystem }] =
      await Promise.all([
        import("../../shell/app-table.ts"),
        import("../../sdk/system/files/internal/native-vfs.ts"),
        import("../../sdk/system/files/internal/vfs-instance.ts"),
        import("../../sdk/system/files/internal/files-binding.ts"),
      ]);
    const { currentIdentity } = await import("../../sdk/system/identity.ts");
    const files = createNativeVfs({
      rootDirectory: options.profile,
      catalog: APP_TABLE,
      participants: () => {
        const me = currentIdentity();
        return me ? [{ name: me.screenName || "You", pubkey: me.pubkey }] : [];
      },
    });
    cleanups.push(() => files.dispose());
    await files.init();
    const vfs = applicationVfs(files);
    cleanups.push(bindFileSystem({ ...vfs, invalidate: files.invalidate, mount: files.mount }));
    let preferences!: ReturnType<typeof createNativePreferences>;
    const libraryManifest = JSON.parse(
      await readFile(join(dirname(options.library), "manifest.json"), "utf8"),
    ) as { angle?: { cache?: string } };
    let angleDirectory: string | undefined;
    if (libraryManifest.angle?.cache) {
      const { verifyAngleArtifacts } = await import("../../sdk/platform/native/webgl/artifacts.ts");
      angleDirectory = await verifyAngleArtifacts(libraryManifest.angle.cache);
    }
    const renderer = await createNativeRenderer({
      trace: options.trace,
      library: options.library,
      angleDirectory,
      repository,
      width: options.width,
      height: options.height,
      preferences: (window) => {
        preferences = createNativePreferences(storage, window.poll());
        cleanups.push(() => preferences.dispose());
        return preferences;
      },
      links: {
        open(href) {
          void import("../../sdk/platform/link-opener.ts").then(({ openLink }) => openLink(href));
        },
      },
    });
    cleanups.push(() => renderer.dispose());
    const [{ createSdlAudio }, { bindAudioHost }] = await Promise.all([
      import("../../sdk/platform/native/audio/sdl.ts"),
      import("../../sdk/platform/audio-host.ts"),
    ]);
    const audioManifest = JSON.parse(
      await readFile(join(dirname(options.library), "manifest.json"), "utf8"),
    );
    const audio = createSdlAudio(audioManifest.sdl.path);
    cleanups.push(() => audio.dispose());
    cleanups.push(bindAudioHost(audio));
    const [{ bindSpeechAudio }, { createNativeSpeechAudio }] = await Promise.all([
      import("../../sdk/platform/speech.ts"),
      import("../../sdk/platform/native/audio/speech.ts"),
    ]);
    cleanups.push(bindSpeechAudio(() => createNativeSpeechAudio(audio)));
    const [{ bindAudioMedia }, { nativeAudioMedia }] = await Promise.all([
      import("../../sdk/platform/media.ts"),
      import("../../sdk/platform/native/audio/media.ts"),
    ]);
    cleanups.push(bindAudioMedia(nativeAudioMedia(audio, checkoutAssets(repository))));
    const [{ bindAudioTasks }, { nativeAudioTasks }, { bindAudioAssets }, { nativeAudioAssets }] =
      await Promise.all([
        import("../../sdk/platform/audio-task.ts"),
        import("../../sdk/platform/native/audio/tasks.ts"),
        import("../../sdk/platform/audio-assets.ts"),
        import("../../sdk/platform/native/audio/assets.ts"),
      ]);
    const repositoryUrl = new URL(
      "file://" + repository.replace(/\/+$/, "").split("/").map(encodeURIComponent).join("/") + "/",
    ).href;
    const audioTasks = nativeAudioTasks(audio, repositoryUrl);
    cleanups.push(() => audioTasks.dispose());
    cleanups.push(bindAudioTasks(audioTasks.create));
    const bundleReader = nativeAudioAssets(repositoryUrl);
    cleanups.push(bindAudioAssets(bundleReader));
    const { bindRuntimeBundles } = await import("../../sdk/platform/vendors/runtime-bundle.ts");
    const runtimeBundles = new Map<string, Promise<void>>();
    cleanups.push(
      bindRuntimeBundles((url) => {
        let pending = runtimeBundles.get(url);
        if (!pending) {
          pending = bundleReader(url).then((bytes) => {
            new Function(
              "window",
              "process",
              "require",
              "module",
              "exports",
              new TextDecoder().decode(bytes),
            ).call(globalThis, globalThis);
          });
          runtimeBundles.set(url, pending);
        }
        return pending;
      }),
    );

    const { restoreAudioPreferences } = await import("../../sdk/system/audio/internal/volume.ts");
    restoreAudioPreferences();
    const [{ bindLifecycleHost }, { bindInputObservers }, { mapSdlShortcutKey }] =
      await Promise.all([
        import("../../sdk/platform/lifecycle.ts"),
        import("../../sdk/platform/input.ts"),
        import("../../sdk/platform/native/native-sdl-shortcut-key.ts"),
      ]);
    const keyObservers = new Set<(sample: KeySample) => void>();
    const blurObservers = new Set<() => void>();
    const pointerObservers = new Set<(position: { x: number; y: number }) => void>();
    const visibilityObservers = new Set<(hidden: boolean) => void>();
    const activityObservers = new Set<() => void>();
    const idleObservers = new Set<() => void>();
    const awarenessObservers = new Set<() => void>();
    const saverPointers = new Set<ScreensaverPointerActivity>();
    const pointerShields = new Set<() => boolean>();
    let previousPointer: { x: number; y: number } | null = null;
    let hidden = renderer.window.poll().hidden;
    cleanups.push(
      bindLifecycleHost({
        isPageHidden: () => hidden,
        onPageHide(callback) {
          suspendListeners.add(callback);
          return () => {
            suspendListeners.delete(callback);
          };
        },
        onVisibilityChange(callback) {
          visibilityObservers.add(callback);
          return () => {
            visibilityObservers.delete(callback);
          };
        },
      }),
    );
    cleanups.push(
      bindInputObservers({
        onScreensaverPointerActivity(handlers) {
          saverPointers.add(handlers);
          return () => {
            saverPointers.delete(handlers);
          };
        },
        onContextMenuShield(shouldBlock) {
          pointerShields.add(shouldBlock);
          return () => {
            pointerShields.delete(shouldBlock);
          };
        },
        onUserActivity(callback) {
          activityObservers.add(callback);
          return () => {
            activityObservers.delete(callback);
          };
        },
        onIdleResetActivity(callback) {
          idleObservers.add(callback);
          return () => {
            idleObservers.delete(callback);
          };
        },
        onAwarenessActivity(callback) {
          awarenessObservers.add(callback);
          return () => {
            awarenessObservers.delete(callback);
          };
        },
        onGlobalKeys(callback) {
          keyObservers.add(callback);
          return () => {
            keyObservers.delete(callback);
          };
        },
        onWindowBlur(callback) {
          blurObservers.add(callback);
          return () => {
            blurObservers.delete(callback);
          };
        },
        onGlobalPointerPosition(callback) {
          pointerObservers.add(callback);
          return () => {
            pointerObservers.delete(callback);
          };
        },
        // Native has no admitted pointer-lock/exclusive-input surface yet.
        isAppInputCaptured: () => false,
      }),
    );
    const { bindDesktopObstacleHost } = await import("../../sdk/platform/desktop-obstacles.ts");
    cleanups.push(
      bindDesktopObstacleHost({
        read(kinds) {
          const result: DesktopObstacleRect[] = [];
          for (const root of renderer.host.inputRoots.snapshot().roots) {
            if (!root.current() || !root.measure().visible) continue;
            const tree = renderer.host.renderer.tree(root.rootId);
            if (root.role === "window" && kinds.includes("window"))
              result.push({
                id: `window:${root.rootId}`,
                kind: "window",
                // A window's tree is keyed by its frame widget, the root.
                frame:
                  tree.scene.get(root.rootId).kind === "application-window" ? root.rootId : null,
                ...root.measure().rect,
              });
            tree.scene.walk((node) => {
              const kind =
                node.state.paint.recipe === "desktop-icon"
                  ? "icon"
                  : node.state.content.elementId === "yore-taskbar"
                    ? "taskbar"
                    : null;
              if (!kind || !kinds.includes(kind)) return;
              const rect = tree.rect(node.id);
              if (rect.width > 0 && rect.height > 0)
                result.push({ id: `${kind}:${node.id}`, kind, frame: null, ...rect });
            });
          }
          return result;
        },
        punch() {
          throw new Error("Native obstacle punching is not implemented");
        },
      }),
    );
    const { bindClipboardHost } = await import("../../sdk/platform/clipboard.ts");
    cleanups.push(
      bindClipboardHost({
        async readText() {
          return renderer.window.readClipboardText();
        },
        async writeText(text) {
          return renderer.window.writeClipboardText(text);
        },
      }),
    );
    const { bindDisplayHost } = await import("../../sdk/platform/display.ts");
    const resizeSubscriptions = new Set<() => void>();
    const unbindDisplay = bindDisplayHost({
      onWindowResize(callback) {
        const off = renderer.host.environment.services.geometry.subscribe(callback);
        const dispose = () => {
          if (resizeSubscriptions.delete(dispose)) off();
        };
        resizeSubscriptions.add(dispose);
        return dispose;
      },
      controlBounds: (id) => nativeControlBounds(renderer.host, id),
    });
    cleanups.push(() => {
      for (const off of resizeSubscriptions) off();
      unbindDisplay();
    });
    const { createDesktopRuntime } = await import("../../shell/desktop-runtime.ts");
    const owner = await createDesktopRuntime({
      environment: renderer.host.environment,
      vfs,
      onSuspend(callback) {
        suspendListeners.add(callback);
        return () => {
          suspendListeners.delete(callback);
        };
      },
    });
    cleanups.push(() => owner.dispose());
    const { bindBootPresentation } = await import("../../sdk/platform/boot-presentation.ts");
    const { createRetainedBootPresentation } = await import("../../shell/boot-curtain.ts");
    const bootPresentation = createRetainedBootPresentation(renderer.host.environment);
    cleanups.push(() => bootPresentation.dispose());
    cleanups.push(bindBootPresentation(bootPresentation));
    let transition: Promise<void> | null = null;
    const { bindSessionHost } = await import("../../sdk/platform/session.ts");
    cleanups.push(
      bindSessionHost({
        endSession(action) {
          if (!options.onSessionEnd)
            return Promise.reject(
              new Error("Session restart requires the native desktop launcher"),
            );
          return (transition ??= Promise.resolve().then(async () => {
            await dispose();
            await options.onSessionEnd!(action);
          }));
        },
      }),
    );
    const { DesktopInputRouter } =
      await import("../../sdk/system/windows/internal/desktop-input-router.ts");
    const router = new DesktopInputRouter(renderer.host.inputRoots, owner.windows, {
      captureCancellation: () => renderer.keyboard.captureCancellation(),
      dispatch(sample) {
        return renderer.keyboard.dispatch({
          ...sample,
          ...sample.modifiers,
          inText: false,
          preventDefault() {},
          consume() {},
        });
      },
    });
    cleanups.push(() => router.dispose());
    let exportActive = false;
    const reportTransferError = (error: unknown) => {
      console.error("[native-file-transfer]", error);
      notify(`File transfer failed: ${error instanceof Error ? error.message : String(error)}`);
    };
    renderer.host.renderer.exportFile = (file) => {
      renderer.window.capture(false);
      let accepted: boolean;
      try {
        accepted = renderer.window.exportFiles(file.files);
      } catch (error) {
        renderer.window.capture(true);
        reportTransferError(error);
        return false;
      }
      if (accepted) exportActive = true;
      if (!accepted) {
        renderer.window.capture(true);
        reportTransferError(new Error("The OS could not accept this file export"));
      }
      return accepted;
    };
    cleanups.push(async () => {
      renderer.host.renderer.exportFile = undefined;
      // AppKit owns an accepted drag/promise until cancellation or the actual
      // write callback finishes. Keep its event pump alive while retiring it.
      while (exportActive && renderer.window.fileExportPending()) {
        renderer.window.poll();
        await Bun.sleep(4);
      }
    });
    const externalDrop = createExternalFileDrop({
      over: (x, y) => renderer.host.renderer.externalFileOver(x, y),
      accept: (x, y) => renderer.host.renderer.acceptExternalFileDrop(x, y),
      cancel: () => renderer.host.renderer.cancelExternalFileDrag(),
      onError: reportTransferError,
    });
    cleanups.push(() => externalDrop.dispose());
    let previous = renderer.window.poll();
    let inputFocused = previous.focused;
    let lastTick = performance.now();
    const admission = { current: () => lifetime.active };
    let buttons = 0;
    const pump = () => {
      audio.pump();
      const status = renderer.window.poll();
      if (exportActive) {
        try {
          exportActive = renderer.window.fileExportPending();
        } catch (error) {
          exportActive = false;
          reportTransferError(error);
        }
      }
      if (status.revision !== previous.revision)
        router.recoverGeometry(() => renderer.host.updateGeometry(status.geometry));
      preferences.updateOs(status);
      if (status.hidden !== hidden) {
        hidden = status.hidden;
        for (const callback of visibilityObservers) callback(hidden);
      }
      if (status.presentedFrame !== previous.presentedFrame)
        options.trace?.({
          kind: "frame-presented",
          time: performance.now(),
          frame: status.presentedFrame,
          nativeTime: status.presentedAt,
        });
      previous = status;
      const editingTarget = inputFocused ? renderer.host.renderer.editingTarget() : null;
      renderer.window.textInput(editingTarget?.caret ?? null, editingTarget !== null);
      renderer.accessibility.update(inputFocused);
      for (const { values: v, text } of renderer.window.events()) {
        const kind = v[0];
        if (kind === 17 || kind === 18 || kind === 19) {
          if (inputFocused) renderer.accessibility.event(v, text);
          continue;
        }
        if (kind >= 13 && kind <= 16) {
          if ([...pointerShields].some((block) => block())) {
            externalDrop.cancel();
            continue;
          }
          externalDrop.event(kind, v[2], v[3], text);
          continue;
        }
        if (kind === 2 || kind === 6) for (const callback of activityObservers) callback();
        if (kind === 2 || kind === 3 || kind === 5 || kind === 6)
          for (const callback of idleObservers) callback();
        if (kind === 3 || kind === 5 || kind === 6)
          for (const callback of awarenessObservers) callback();
        options.trace?.({
          kind: "input-received",
          time: performance.now(),
          event: kind,
          nativeTime: v[1],
          nativeNow: status.nativeNow,
          x: v[2],
          y: v[3],
        });
        const dispatchBegin = performance.now();
        if (kind === 1) {
          void dispose().catch(console.error);
          return;
        }
        if (kind === 10) {
          inputFocused = false;
          renderer.host.renderer.textInput({ type: "focus", focused: false });
          renderer.window.textInput(null);
          renderer.accessibility.update(false);
          externalDrop.cancel();
          for (const callback of blurObservers) callback();
          router.recoverGeometry(() => {});
          buttons = 0;
          continue;
        }
        if (kind === 11) {
          inputFocused = true;
          renderer.host.renderer.textInput({ type: "focus", focused: true });
          continue;
        }
        if (kind >= 2 && kind <= 5) {
          const shielded = [...pointerShields].some((block) => block());
          const oldPointer = previousPointer;
          if (kind !== 5) previousPointer = { x: v[2], y: v[3] };
          const pointerObserversAtDispatch = [...saverPointers];
          for (const observer of pointerObserversAtDispatch) {
            if (!saverPointers.has(observer)) continue;
            if (kind === 2)
              observer.onMove(
                oldPointer ? v[2] - oldPointer.x : 0,
                oldPointer ? v[3] - oldPointer.y : 0,
              );
            else if (kind === 3 || kind === 5) observer.onPress();
          }
          if (shielded || [...pointerShields].some((block) => block())) {
            if (buttons) {
              router.recoverGeometry(() => {});
              renderer.window.capture(false);
            }
            buttons = 0;
            continue;
          }
        }
        if (kind >= 2 && kind <= 4) {
          if (kind === 2 || kind === 3)
            for (const callback of pointerObservers) callback({ x: v[2], y: v[3] });
          const button = v[4] === 3 ? 2 : v[4] === 2 ? 1 : 0;
          const bit = button === 1 ? 4 : button === 2 ? 2 : 1;
          if (kind === 2) buttons = (v[5] & 1) | ((v[5] & 2) << 1) | ((v[5] & 4) >> 1);
          if (kind === 3) buttons |= bit;
          if (kind === 4) buttons &= ~bit;
          let capture: "confirmed" | "refused" | undefined;
          if (kind === 3) {
            try {
              renderer.window.capture(true);
              capture = "confirmed";
            } catch {
              capture = "refused";
            }
          }
          router.pointer(
            {
              type: kind === 2 ? "move" : kind === 3 ? "down" : "up",
              x: v[2],
              y: v[3],
              button,
              buttons,
              modifiers: nativeShortcutModifiers(v[8]),
              pointerType: "mouse",
              streamCapture: capture,
            },
            admission,
          );
          if (kind === 4 && buttons === 0) renderer.window.capture(false);
        } else if (kind === 5) {
          router.wheel(
            { x: v[2], y: v[3], deltaX: -v[10], deltaY: -v[11], unit: "line", lineStep: 16 },
            admission,
          );
        } else if (kind === 6 || kind === 7) {
          const mapped = mapSdlShortcutKey({
            phase: kind === 6 ? 1 : 2,
            location: v[15] as 0 | 1 | 2 | 3,
            scancode: v[7],
            keycode: v[6],
            raw: v[13],
            modifiers: v[8],
            repeat: v[9] !== 0,
          });
          if (mapped.status !== "mapped")
            throw new Error(`Unsupported native key: ${mapped.reason}`);
          let stopped = false;
          const sample = {
            ...mapped.value,
            ...mapped.value.modifiers,
            composing: renderer.host.renderer.editingTarget()?.composing ?? false,
            inText: renderer.host.renderer.editingTarget() !== null,
            preventDefault() {},
            stopPropagation() {
              stopped = true;
            },
            consume() {
              stopped = true;
            },
          };
          for (const callback of keyObservers) callback(sample);
          if (!stopped) router.key({ ...mapped.value, composing: sample.composing }, admission);
        } else if (kind === 8 || kind === 9) {
          if ([...pointerShields].some((block) => block())) continue;
          if (!inputFocused) continue;
          const offset = (count: number) => [...text].slice(0, Math.max(0, count)).join("").length;
          renderer.host.renderer.textInput(
            kind === 8
              ? { type: "text", text }
              : {
                  type: "preedit",
                  text,
                  start: offset(v[13]),
                  length: offset(v[13] + Math.max(0, v[14])) - offset(v[13]),
                },
          );
        }
        options.trace?.({
          kind: "input-dispatched",
          time: performance.now(),
          event: kind,
          duration: performance.now() - dispatchBegin,
        });
      }
      const now = performance.now();
      if (status.inFlight < 2) {
        const begin = performance.now();
        renderer.scheduler.advance(now - lastTick);
        options.trace?.({
          kind: "scheduler-advanced",
          time: performance.now(),
          duration: performance.now() - begin,
        });
        lastTick = now;
      }
    };
    const { runBootSession, revealDesktop } = await import("../../shell/boot-session.ts");
    const { startDesktop } = await import("../../shell/boot.ts");
    lifetime.startPump(pump);
    const signal = () => {
      void dispose().catch(console.error);
    };
    process.on("SIGINT", signal);
    process.on("SIGTERM", signal);
    cleanups.push(() => {
      process.off("SIGINT", signal);
      process.off("SIGTERM", signal);
    });
    let startingShell: Promise<void> | null = null;
    cleanups.push(async () => {
      await startingShell;
    });
    const ready = (async () => {
      await Promise.race([
        runBootSession({
          user: options.bootUser,
          loggedOut: options.loggedOut,
          signal: bootAbort.signal,
        }),
        bootStopped,
        closed,
      ]);
      if (!lifetime.active) return;
      startingShell = startDesktop(owner).then((desktop) => {
        owner.ownShell(desktop.dispose);
      });
      await startingShell;
      if (lifetime.active) await revealDesktop();
    })();
    void ready.catch(async (error) => {
      await lifetime.fail(error).catch(() => {});
    });
    return {
      owner,
      renderer,
      audio,
      ready,
      get active() {
        return lifetime.active;
      },
      closed,
      dispose,
      get transition() {
        return transition;
      },
    };
  } catch (initializationError) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [initializationError, cleanupError],
        "Native desktop initialization and rollback failed",
      );
    }
    throw initializationError;
  }
}

if (import.meta.main) {
  const argument = (name: string) => {
    const index = process.argv.indexOf(name);
    return index < 0 ? undefined : process.argv[index + 1];
  };
  const library = argument("--library"),
    profile = argument("--profile");
  if (!library || !profile)
    throw new Error(
      "Usage: bun scripts/native/desktop.ts --library <native-Skia.dylib> --profile <directory> [--deadline-ms <milliseconds>]",
    );
  const tracePath = argument("--trace");
  const records: NativeTrace[] = [];
  let dropped = 0;
  const trace = tracePath
    ? (record: NativeTrace) => {
        if (records.length >= 20000) {
          records.shift();
          dropped++;
        }
        records.push(record);
      }
    : undefined;
  const desktop = await startNativeDesktop({ library, profile, trace });
  const deadline = Number(argument("--deadline-ms") ?? 0);
  const deadlineTimer =
    deadline > 0
      ? setTimeout(() => {
          void desktop.dispose().catch(console.error);
        }, deadline)
      : null;
  try {
    await desktop.ready;
    await desktop.closed;
  } finally {
    if (deadlineTimer !== null) clearTimeout(deadlineTimer);
    if (tracePath)
      await writeFile(tracePath, JSON.stringify({ schema: 1, dropped, records }) + "\n");
  }
}
