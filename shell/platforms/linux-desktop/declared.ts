// What one of Yore's apps says of itself beyond its `.desktop` file, in the
// file that names (`X-Yore-Dictionary`): what a script may ask of it, the
// documents it makes (New ▸) and what it does with a file (its right-click
// menu). `scripts/native/linux/desktop-files.ts` writes it.
import { readFileSync } from "node:fs";
import type { DesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import type { AppCreateSpec, AppManifest } from "../../../sdk/system/apps.ts";
import type {
  FileActionSpec,
  OpenerMatcher,
} from "../../../sdk/system/files/internal/file-handlers.ts";
import { askCreate } from "../../../sdk/system/scripting/internal/app-requests.ts";

export type Declared = Pick<
  AppManifest,
  "verbs" | "events" | "scriptClass" | "creates" | "fileActions"
>;

type Table = Record<string, unknown>;
const table = (value: unknown): Table | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Table) : null;
const tables = (value: unknown): Table[] =>
  (Array.isArray(value) ? value : []).map(table).filter((each) => each !== null);

/** Where the desktop's own word for a folder is here. */
function placed(matcher: OpenerMatcher, neighbors: string | null): OpenerMatcher | null {
  if (typeof matcher === "string" || matcher.under == null) return matcher;
  const under = [matcher.under].flat().flatMap((path) => {
    if (path !== "/Neighbors" && !path.startsWith("/Neighbors/")) return [path];
    return neighbors === null ? [] : [neighbors + path.slice("/Neighbors".length)];
  });
  return under.length ? { ...matcher, under } : null;
}

function creates(id: string, value: unknown): AppCreateSpec[] {
  return tables(value).flatMap(({ label, type, defaultName, defaultRecord, byApp }) => {
    if (typeof label !== "string" || typeof type !== "string") return [];
    const record = table(defaultRecord);
    return [
      {
        label,
        type,
        ...(typeof defaultName === "string" ? { defaultName } : {}),
        ...(record ? { defaultRecord: record } : {}),
        ...(byApp === true
          ? { create: (folder: string, extras: Table) => askCreate(id, label, folder, extras) }
          : {}),
      },
    ];
  });
}

function fileActions(value: unknown, neighbors: string | null): FileActionSpec[] {
  return tables(value).flatMap(({ id, label, icon, match }) => {
    if (typeof id !== "string" || typeof label !== "string") return [];
    const matchers = [match]
      .flat()
      .filter((each) => typeof each === "string" || table(each) !== null)
      .flatMap((each) => placed(each as OpenerMatcher, neighbors) ?? []);
    if (!matchers.length) return [];
    return [{ id, label, ...(typeof icon === "string" ? { icon } : {}), match: matchers }];
  });
}

/** What the app of `entry`, called `id` here, declares; nothing for a program
 *  that is not Yore's. `neighbors`: where their folders are mounted. */
export function declaredBy(
  entry: DesktopEntry,
  id: string,
  neighbors: string | null = null,
): Declared {
  const path = entry.extra["X-Yore-Dictionary"];
  if (!path || !entry.id.startsWith("computer.yore.")) return {};
  try {
    const said = table(JSON.parse(readFileSync(path, "utf8"))) ?? {};
    const verbs = table(said["verbs"]);
    const events = table(said["events"]);
    const makes = creates(id, said["creates"]);
    const acts = fileActions(said["fileActions"], neighbors);
    return {
      ...(verbs ? { verbs } : {}),
      ...(events ? { events } : {}),
      ...(typeof said["scriptClass"] === "string" ? { scriptClass: said["scriptClass"] } : {}),
      ...(makes.length ? { creates: makes } : {}),
      ...(acts.length ? { fileActions: acts } : {}),
    } as Declared;
  } catch (error) {
    console.warn(`[linux-desktop] ${path} could not be read:`, error);
    return {};
  }
}
