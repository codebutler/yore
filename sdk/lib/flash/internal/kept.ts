// What Flash movies keep (their SharedObjects), in shared-objects.json in
// Flash's data folder: each .sol file as base64, by the name Ruffle gives it.
import * as vfs from "../../../system/files.ts";
import {
  readLocalStorage,
  readLocalStoragePrefix,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import { ensureVfsDir } from "../../wasm-fs.ts";

/** Flash's data folder (asked at call time). */
const folder = (): string => vfs.appDataFolder("flash");
const file = (): string => `${folder()}/shared-objects.json`;

const LEGACY_IMPORTED = "yore.flash.legacyImported";
/** Movies change what they keep often: it is written this long after, ms. */
const WRITE_AFTER = 1000;

/** A SharedObject Ruffle kept in localStorage: base64 of a .sol file, whose
 *  bytes start 00 BF. */
export function isSharedObjectValue(value: string): boolean {
  return value.startsWith("AL8");
}

export interface KeptByMovies {
  readonly entries: ReadonlyMap<string, string>;
  /** `null` forgets it. */
  keep(name: string, value: string | null): void;
  /** Resolves once all of it is written. */
  flush(): Promise<void>;
}

export async function keptByMovies(): Promise<KeptByMovies> {
  const entries = new Map<string, string>();
  try {
    const text = await (await vfs.readBlob(file())).text();
    for (const [key, value] of Object.entries(JSON.parse(text) as Record<string, unknown>))
      if (typeof value === "string") entries.set(key, value);
  } catch {
    // Nothing is kept yet.
  }
  if (!readLocalStorage(LEGACY_IMPORTED)) {
    // The page-hosted player kept them in the page's own localStorage.
    for (const [key, value] of Object.entries(readLocalStoragePrefix("")))
      if (!key.startsWith("yore.") && isSharedObjectValue(value) && !entries.has(key))
        entries.set(key, value);
    writeLocalStorage(LEGACY_IMPORTED, "1");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let writes = Promise.resolve();
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    const snapshot = JSON.stringify(Object.fromEntries(entries));
    writes = writes.then(async () => {
      try {
        await ensureVfsDir(folder());
        await vfs.writeBlob(file(), new TextEncoder().encode(snapshot));
      } catch (error) {
        console.warn("[flash] could not save SharedObjects", error);
      }
    });
  };
  return {
    entries,
    keep(name, value) {
      if (value === null) entries.delete(name);
      else entries.set(name, value);
      clearTimeout(timer);
      timer = setTimeout(write, WRITE_AFTER);
    },
    async flush() {
      if (timer) write();
      await writes;
    },
  };
}
