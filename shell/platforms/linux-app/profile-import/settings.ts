// Which of a browser's settings are worth having here. What says how the user
// likes things is; what describes the other computer is not, nor what lets
// others into it.
import type {
  ProfileStorageSnapshot,
  validateProfileStorage,
} from "../../../../sdk/platform/profile-transfer.ts";
import type { ServiceStorageHost } from "../../../../sdk/platform/service-storage-host.ts";
import type { KeyValueStorage } from "../../../../sdk/platform/storage-host.ts";
import { withRealPaths, type RealPlaces } from "./places.ts";

/** Preferences of the whole system that are the user's taste. (One that ends
 *  in a dot stands for all that begin with it.) */
const TASTE = [
  "yore.accent",
  "yore.colorScheme",
  "yore.textCaretStyle",
  "yore.monospaceFont",
  "yore.monospaceFontSize",
  "yore.codeFont",
  "yore.codeFontSize",
  "yore.anim.scale",
  "yore.fx.",
  "yore.desktop.snap",
  "yore.desktop.picture",
  "yore.saver",
  "yore.tts.",
  "yore.nostr.",
  "yore.mail.",
];
/** Apps' own: how they are laid out and look. A setting that says what is
 *  loaded, run or let in (Buzz's scripts, where a system's disk is fetched
 *  from, a terminal's shell) is nobody's to bring, so one that is not named
 *  here stays in the archive. */
const LOOKS = [
  "yore-color-picker.recents",
  "yore-dock.",
  "yore-groove-state",
  "yore-pumpkin-mode",
  "yore-splitter.",
  "yore-table.",
  "yore-tool-palette.",
  "yore-toolbar.",
  "yore.atlas.",
  "yore.file-picker.view",
  "yore.filer.iconSize",
  "yore.files.showHidden",
  "yore.text.previewSplit",
  "yore.text.wordWrap",
];
/** Longer than any of them is. */
const LONGEST = 256 * 1024;

const isAmong = (key: string, names: readonly string[]): boolean =>
  names.some((name) => (name.endsWith(".") ? key.startsWith(name) : key === name));

const PICTURE = "yore.desktop.picture";

/** Whether every file a desktop picture names is here. */
async function hasPicture(value: string, exists: (path: string) => Promise<boolean>) {
  try {
    const { path, dark } = JSON.parse(value) as { path?: unknown; dark?: unknown };
    for (const each of [path, dark])
      if (each !== undefined && (typeof each !== "string" || !(await exists(each)))) return false;
    return true;
  } catch {
    return false;
  }
}

export interface SettingsTo {
  /** The preferences all apps share. */
  readonly system: Pick<KeyValueStorage, "get" | "set">;
  /** The apps' own (macos-app/brought-settings.ts). */
  readonly apps: Pick<KeyValueStorage, "get" | "set">;
  readonly places: RealPlaces;
  /** Whether what is set here already gives way. */
  readonly replace: boolean;
  readonly exists: (path: string) => Promise<boolean>;
}

/** Puts the settings in; how many were, and how many are not brought. */
export async function bringSettings(
  settings: ProfileStorageSnapshot["settings"],
  { system, apps, places, replace, exists }: SettingsTo,
): Promise<{ readonly brought: number; readonly left: number }> {
  let brought = 0;
  let left = 0;
  for (const [key, stored] of settings) {
    const to = isAmong(key, TASTE) ? system : isAmong(key, LOOKS) ? apps : null;
    if (!to || stored.length > LONGEST) {
      left++;
      continue;
    }
    if (!replace && to.get(key) !== null) continue;
    const value = withRealPaths(stored, places);
    if (key === PICTURE && !(await hasPicture(value, exists))) {
      left++;
      continue;
    }
    to.set(key, value);
    brought++;
  }
  return { brought, left };
}

/** Adds the rows services kept (posts read, chats, buddies) that are not here
 *  yet; how many were added. A row that is here stays as it is. */
export async function bringRows(
  databases: Awaited<ReturnType<typeof validateProfileStorage>>["databases"],
  host: ServiceStorageHost,
): Promise<number> {
  let brought = 0;
  for (const { name, stores } of databases) {
    // Parts of downloads: the rest of them is not there.
    if (name === "wire") continue;
    const filled = stores.filter(({ rows }) => rows.length > 0);
    if (!filled.length) continue;
    await host.transaction(
      name,
      filled.map((store) => store.name),
      "readwrite",
      async (tx) => {
        for (const store of filled)
          for (const [key, value] of store.rows) {
            if ((await tx.get(store.name, key)) != null) continue;
            await tx.put(store.name, key, value);
            brought++;
          }
      },
    );
  }
  return brought;
}
