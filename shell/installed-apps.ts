import { promiseFrom } from "../sdk/std/promise.ts";
// Discover app files once, decode their formats, and reconcile one registry.
// Providers own file production and decoding; this service owns app IDs.
import {
  APPS,
  killApp,
  retireApp,
  registerProvidedApp,
  unregisterProvidedApp,
  type AppManifest,
} from "../sdk/system/apps.ts";
import { list, patch, stat, watch, type FileEntry } from "../sdk/system/files.ts";
import { decodeWrapFile } from "./wrap-app-provider.ts";
import { installedAppsRoot, installedStorePath } from "../sdk/system/apps/installed-paths.ts";
import { propertyAt } from "../sdk/std/record.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

type Decoded = {
  revision: unknown;
  rows: Array<[string, AppManifest]>;
  presentation?: Record<string, unknown>;
};
type Decoder = {
  id: string;
  accepts(entry: FileEntry): boolean;
  decode(entry: FileEntry): Promise<Decoded>;
};
type Installation = { revision: unknown; ids: string[] };

const decoders: readonly Decoder[] = [
  {
    id: "native",
    accepts: (entry) => entry.type !== "alias" && !!entry.appManifest,
    decode(entry) {
      return promiseFrom(() => {
        const id = entry.appId;
        const manifest = entry.appManifest;
        if (typeof id !== "string" || !manifest || typeof manifest !== "object")
          throw new Error(`Invalid native app file: ${String(entry.path)}`);
        return { revision: manifest, rows: [[id, manifest as AppManifest]] };
      });
    },
  },
  {
    id: "wap",
    accepts: (entry) => entry.type === "wap",
    decode: decodeWrapFile,
  },
];

type LocatedFileEntry = FileEntry & { path: string };
function hasEntryPath(entry: FileEntry): entry is LocatedFileEntry {
  return !!entry.path;
}

async function filesUnder(path: string): Promise<LocatedFileEntry[]> {
  const files: LocatedFileEntry[] = [];
  for (const entry of await list(path)) {
    if (!hasEntryPath(entry)) continue;
    if (entry.type === "folder") files.push(...(await filesUnder(entry.path)));
    else files.push(entry);
  }
  return files;
}

async function updatePresentation(entry: FileEntry, desired: Record<string, unknown>) {
  const backing =
    entry.writable === false && entry.path?.startsWith("/Apps/")
      ? installedStorePath(entry.path)
      : null;
  const path =
    backing && (await stat(backing)) ? backing : entry.writable === false ? null : entry.path;
  const changed = Object.entries(desired).some(([key, value]) => {
    const current = entry[key] ?? null;
    return JSON.stringify(current) !== JSON.stringify(value);
  });
  if (changed && path) await patch(path, desired);
}

/** Start one installed-file session. All app ownership is released on stop. */
export async function startInstalledApps(): Promise<() => Promise<void>> {
  const installed = new Map<string, Installation>();
  const failures = new Map<string, string>();
  let pending = false;
  const hasPendingScan = () => pending;
  let running: Promise<void> | null = null;
  let disposed = false;

  function remove(path: string, ids: readonly string[]) {
    for (const id of ids) {
      killApp(id);
      unregisterProvidedApp(id, path);
    }
    installed.delete(path);
  }

  async function scanOnce() {
    const files = [...(await filesUnder("/Apps")), ...(await filesUnder("/System"))];
    const candidates = files
      .map((entry) => ({ entry, decoder: decoders.find((decoder) => decoder.accepts(entry)) }))
      .filter((item): item is { entry: LocatedFileEntry; decoder: Decoder } => !!item.decoder)
      .sort(
        (a, b) =>
          decoders.indexOf(a.decoder) - decoders.indexOf(b.decoder) ||
          a.entry.path.localeCompare(b.entry.path),
      );
    const seen = new Set(candidates.map(({ entry }) => entry.path));
    for (const [path, old] of installed) if (!seen.has(path)) remove(path, old.ids);

    const claimed = new Map<string, string>();
    for (const { entry, decoder } of candidates) {
      const path = entry.path;
      const applied: string[] = [];
      const previous = installed.get(path);
      try {
        const result = await decoder.decode(entry);
        if (!result.rows.length) throw new Error("No app entries declared.");
        const ids = new Set<string>();
        for (const [id] of result.rows) {
          if (ids.has(id) || (claimed.has(id) && claimed.get(id) !== path))
            throw new Error(`Duplicate app id ${id}.`);
          if (propertyAt(APPS, id) && !installed.get(path)?.ids.includes(id))
            throw new Error(`App id ${id} belongs to another app.`);
          ids.add(id);
        }
        for (const id of ids) claimed.set(id, path);
        if (previous?.revision !== result.revision) {
          for (const id of previous?.ids ?? []) {
            if (!ids.has(id)) {
              killApp(id);
              unregisterProvidedApp(id, path);
            }
          }
          for (const [id, manifest] of result.rows) {
            registerProvidedApp(id, { ...manifest, shipped: entry.shipped === true }, path);
            applied.push(id);
          }
          installed.set(path, { revision: result.revision, ids: [...ids] });
        }
        if (result.presentation) await updatePresentation(entry, result.presentation);
        failures.delete(path);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (failures.get(path) !== message) console.error(`[installed-apps] ${path}: ${message}`);
        failures.set(path, message);
        const owned = new Set([...applied, ...(installed.get(path)?.ids ?? previous?.ids ?? [])]);
        if (owned.size) remove(path, [...owned]);
        if (decoder.id === "wap") {
          try {
            await updatePresentation(entry, {
              appId: null,
              launchable: false,
              appError: message,
            });
          } catch {
            // The file may have moved during discovery; the next scan retries.
          }
        } else {
          throw error;
        }
      }
    }
  }

  function scan(): Promise<void> {
    if (running) {
      pending = true;
      return running;
    }
    running = (async () => {
      do {
        pending = false;
        if (!disposed) await scanOnce();
      } while (hasPendingScan() && !disposed);
    })().finally(() => {
      running = null;
    });
    return running;
  }

  const appsWatch = watch(
    "/Apps",
    () => void scan().catch((error: unknown) => console.error(error)),
  );
  const installedWatch = watch(
    installedAppsRoot(),
    () => void scan().catch((error: unknown) => console.error(error)),
  );
  const stop = async () => {
    if (disposed) return;
    disposed = true;
    appsWatch.cancel();
    installedWatch.cancel();
    await running?.catch(() => {});
    // The desktop is closing: let each running app finish quitting (its last
    // saves) before its registration goes. A file removed while the desktop
    // runs still ends its apps at once (remove).
    await Promise.all(
      [...installed.values()].flatMap((old) =>
        old.ids.map((id) =>
          retireApp(id).catch((error: unknown) =>
            console.error("[installed-apps] quit on shutdown failed:", id, error),
          ),
        ),
      ),
    );
    for (const [path, old] of installed) remove(path, old.ids);
  };
  try {
    await scan();
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
