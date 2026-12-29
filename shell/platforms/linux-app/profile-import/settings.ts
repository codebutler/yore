// Which of a browser's settings and records are brought.
//
// The rule for all of it: an archive brings the user's own content and taste.
// Whatever gives somebody rights, runs by itself, lowers a protection or speaks
// for another person does not come in unasked. An archive is a file, and a file
// may be anybody's: whoever sent it chose every name, date and word in it.
//
// So settings and records are named here one by one. One that is not named
// stays in the archive, and a new one does until somebody has judged it by the
// rule.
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
import { isRecord } from "../../../../sdk/std/record.ts";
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
];
/** Of the user's letters, which come only with their own archive: which were
 *  filed, and what a draft was to be. */
const OF_LETTERS = ["yore.mail.filed.", "yore.mail.draftKind."];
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
  /** Whether its letters come, with which were read of them. */
  readonly own: boolean;
}

/** Puts the settings in; how many were, and how many are not brought. */
export async function bringSettings(
  settings: ProfileStorageSnapshot["settings"],
  { system, apps, places, replace, exists, savers, own }: SettingsTo,
): Promise<{ readonly brought: number; readonly left: number }> {
  let brought = 0;
  let left = 0;
  for (const [key, stored] of settings) {
    const isTaste = isAmong(key, TASTE) || (own && isAmong(key, OF_LETTERS));
    const to = isTaste ? system : isAmong(key, LOOKS) ? apps : null;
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

interface OwnRows {
  readonly database: ServiceDatabaseName;
  readonly store: ServiceStoreName;
  /** Whether a row is `key`'s own word (absent: a row is the user's only). */
  readonly isOf?: (row: Record<string, unknown>, key: string) => boolean;
}

/** What services kept of the user's own. It is brought only with an archive
 *  that is proven to be theirs, since a chat is also what others said.
 *
 *  Not here: what others posted, their pictures and profiles (Beacon's and
 *  Chirp's `seen`, `profiles`, `media`), which come again from where they came;
 *  when something was looked at last (`meta`); who is in charge of a room
 *  (`roomMeta`), which the room says itself; what the pages of the user's site
 *  kept (`web`), as the pages are set aside; parts of downloads (`wire`). */
const OWN_ROWS: readonly OwnRows[] = [
  { database: "nostr", store: "uploads" },
  { database: "beacon", store: "mine", isOf: (row, key) => row["author"] === key },
  { database: "beacon", store: "read" },
  { database: "chirp", store: "mine", isOf: (row, key) => row["author"] === key },
  { database: "chat", store: "messages" },
  { database: "chat", store: "warnings", isOf: (row, key) => row["signer"] === key },
];

/** The apps that keep rows brought here: they may not run meanwhile. */
export const appsWithRows = (databases: Databases): string[] =>
  Object.entries({ beacon: "beacon", chirp: "chirp", chat: "buzz" }).flatMap(([name, app]) =>
    databases.some((one) => one.name === name && one.stores.some(({ rows }) => rows.length > 0))
      ? [app]
      : [],
  );

type Databases = Awaited<ReturnType<typeof validateProfileStorage>>["databases"];
type Rows = Databases[number]["stores"][number]["rows"];

const rowsOf = (databases: Databases, database: ServiceDatabaseName, store: ServiceStoreName) =>
  databases.find((one) => one.name === database)?.stores.find((one) => one.name === store)?.rows ??
  [];

/** Adds rows that are not here yet; how many. A row that is here stays. */
async function add(
  host: ServiceStorageHost,
  database: ServiceDatabaseName,
  store: ServiceStoreName,
  rows: Rows,
): Promise<number> {
  if (!rows.length) return 0;
  let added = 0;
  await host.transaction(database, [store], "readwrite", async (tx) => {
    for (const [key, value] of rows) {
      if ((await tx.get(store, key)) != null) continue;
      await tx.put(store, key, value);
      added++;
    }
  });
  return added;
}

/** Brings what services kept of the user, whose key is `key`. */
export async function bringRows(
  databases: Databases,
  host: ServiceStorageHost,
  key: string,
): Promise<number> {
  let brought = 0;
  for (const { database, store, isOf } of OWN_ROWS) {
    const rows = rowsOf(databases, database, store).filter(
      ([, value]) => !isOf || (isRecord(value) && isOf(value, key)),
    );
    brought += await add(host, database, store, rows);
  }
  return brought;
}

const PUBKEY = /^[0-9a-f]{64}$/;
/** Longer is no name. */
const NAME_LENGTH = 40;

/** A name on one line, with nothing in it that turns the text around it. */
const shownName = (name: string) => name.replace(/[\p{C}\p{Z}]+/gu, " ").trim();

export interface ArchivedBuddy {
  readonly pubkey: string;
  /** What the user is shown: never the whole of what the archive says. */
  readonly name: string;
  readonly row: unknown;
}

/** Whom the archive calls buddies. One may see when the user is free, and
 *  more: they are the user's only if the archive is, or the user says so. */
export function buddiesIn(databases: Databases): ArchivedBuddy[] {
  return rowsOf(databases, "chat", "buddies").flatMap(([pubkey, row]) => {
    if (!PUBKEY.test(pubkey) || !isRecord(row)) return [];
    const said = typeof row["screenName"] === "string" ? shownName(row["screenName"]) : "";
    const name = `${said.slice(0, NAME_LENGTH) || "no name"} (${pubkey.slice(0, 8)}…)`;
    return [{ pubkey, name, row }];
  });
}

export const bringBuddies = (
  buddies: readonly ArchivedBuddy[],
  host: ServiceStorageHost,
): Promise<number> =>
  add(
    host,
    "chat",
    "buddies",
    buddies.map(({ pubkey, row }) => [pubkey, row]),
  );
