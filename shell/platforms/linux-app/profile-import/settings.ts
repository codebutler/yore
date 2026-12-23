// Which of a browser's settings are worth having here: those that say how the
// user likes things to look and sound. An archive may be anybody's, so none
// comes that says what is loaded or run, whom this computer talks to, or that
// makes a protection weaker (the lock, permissions, the network, sharing,
// Sync): a setting that is not named here stays in the archive.
import type {
  ProfileStorageSnapshot,
  validateProfileStorage,
} from "../../../../sdk/platform/profile-transfer.ts";
import type {
  ServiceDatabaseName,
  ServiceStorageHost,
  ServiceStoreName,
} from "../../../../sdk/platform/service-storage-host.ts";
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
  "yore.tts.engine",
  "yore.tts.rate",
  "yore.tts.alerts",
  // Which letters were filed, and what a draft was to be.
  "yore.mail.filed.",
  "yore.mail.draftKind.",
];
/** Apps' own: how they are laid out and look. */
const LOOKS = [
  "yore-color-picker.recents",
  "yore-dock.",
  "yore-groove-state",
  "yore-pumpkin-mode",
  "yore-splitter.",
  "yore-table.",
  "yore-tool-palette.",
  "yore-toolbar.",
  "yore.atlas.edition",
  "yore.atlas.layersOpen",
  "yore.atlas.map",
  "yore.file-picker.view",
  "yore.filer.iconSize",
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

const SAVER = "yore.saver";

const recordIn = (text: string | null): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
  } catch {
    return {};
  }
};

/** The archive's choice of savers with everything else about them this
 *  computer's: when one starts, and whether it locks. Null when it chose none
 *  there is here: with no saver to play, the screen would not lock either. */
function saverSetting(
  stored: string,
  now: string | null,
  savers: readonly string[],
): string | null {
  const chosen = recordIn(stored)["enabled"];
  if (!chosen || typeof chosen !== "object") return null;
  const theirs = new Map(Object.entries(chosen));
  const enabled = Object.fromEntries(savers.map((id) => [id, theirs.get(id) !== false]));
  if (!Object.values(enabled).includes(true)) return null;
  return JSON.stringify({ ...recordIn(now), enabled });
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
  /** The savers there are here. */
  readonly savers: readonly string[];
}

/** Puts the settings in; how many were, and how many are not brought. */
export async function bringSettings(
  settings: ProfileStorageSnapshot["settings"],
  { system, apps, places, replace, exists, savers }: SettingsTo,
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
    const value =
      key === SAVER ? saverSetting(stored, to.get(key), savers) : withRealPaths(stored, places);
    if (value === null || (key === PICTURE && !(await hasPicture(value, exists)))) {
      left++;
      continue;
    }
    to.set(key, value);
    brought++;
  }
  return { brought, left };
}

/** What services kept that is only read again. Not: the rooms' records in chat,
 *  which say who is in charge of a room; what the pages of the user's site
 *  kept, which are not brought either; and parts of downloads, the rest of
 *  which is not there. */
const ROWS: Readonly<Partial<Record<ServiceDatabaseName, readonly ServiceStoreName[]>>> = {
  nostr: ["uploads"],
  beacon: ["mine", "seen", "read", "meta"],
  chirp: ["mine", "seen", "media", "meta", "profiles"],
  chat: ["buddies", "messages", "warnings"],
};

/** Adds the rows services kept (posts read, chats, buddies) that are not here
 *  yet; how many were added. A row that is here stays as it is. */
export async function bringRows(
  databases: Awaited<ReturnType<typeof validateProfileStorage>>["databases"],
  host: ServiceStorageHost,
): Promise<number> {
  let brought = 0;
  for (const { name, stores } of databases) {
    const wanted = ROWS[name] ?? [];
    const filled = stores.filter((store) => store.rows.length > 0 && wanted.includes(store.name));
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
