import {
  mkdir,
  moveToTrash,
  readText,
  stat,
  uniqueName,
  write,
  folder as namedFolder,
} from "../../../system/files.ts";
import { publicIdentity } from "../../../system/identity.ts";
import { getAppValue, setAppValue } from "../../../system/prefs.ts";
import {
  fileSharing,
  setFileSharing,
  shareFolder,
  sharedFolders,
} from "../../../system/sharing.ts";
import { now } from "../../../std/time.ts";
import { serializeCalendar, type IcsOptions } from "./ics.ts";
import { getAllSync, type CalendarFolder } from "./store.ts";
import { traceCalendar } from "./debug.ts";
import { forgetPublication, stalePublicationIds } from "./publication-guards.ts";
import { propertyAt } from "../../../std/record.ts";

export interface Published {
  path: string;
  detail: "full" | "busy";
  notes: boolean;
}
export function published(): Record<string, Published> {
  const raw = getAppValue("calendar", "published");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, Published> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    if (
      typeof v.path === "string" &&
      (v.detail === "full" || v.detail === "busy") &&
      typeof v.notes === "boolean"
    )
      result[id] = { path: v.path, detail: v.detail, notes: v.notes };
  }
  return result;
}

const save = (value: Record<string, Published>) => {
  setAppValue(
    "calendar",
    "published",
    Object.fromEntries(
      Object.entries(value).map(([id, v]) => [
        id,
        { path: v.path, detail: v.detail, notes: v.notes },
      ]),
    ),
  );
};
const safeName = (name: string) => name.replace(/[/\\:*?"<>|\n\r\t]+/g, " ").trim() || "Calendar";

/** The user's folder for sharing, as neighbors see it ("/Shared", "/Public"
 *  on Linux). */
export const publicFolder = () => namedFolder("shared").slice(namedFolder("home").length);

export function publicationIsShared(path: string): boolean {
  return (
    fileSharing.get() &&
    sharedFolders.get().some((root) => path.startsWith(`${namedFolder("home")}${root}/`))
  );
}

/**
 * Publishes `folder` to Neighbors and returns "" or why it could not be.
 * Turns on File Sharing and shares that folder first when nothing is shared;
 * the caller has asked the user (Calendar's Publish sheet says so).
 */
export async function publishCalendar(
  folder: CalendarFolder,
  options: { busyOnly: boolean; notes: boolean },
): Promise<string> {
  if (folder.pending || folder.subscription) return "Only a calendar of your own can be published.";
  if (!fileSharing.get()) await setFileSharing(true);
  if (!sharedFolders.get().length) {
    await mkdir(namedFolder("shared"));
    await shareFolder(publicFolder());
  }
  const roots = sharedFolders.get();
  const root = roots.includes(publicFolder()) ? publicFolder() : roots[0];
  if (root === undefined) return "No shared folder is available for calendars.";
  const dir = `${namedFolder("home")}${root}/Calendars`;
  const existing = await stat(dir);
  if (existing && existing.type !== "folder")
    return `${dir} is a file. Move or rename it before publishing.`;
  if (!existing) await mkdir(dir);
  const filename = await uniqueName(dir, `${safeName(folder.name)}-${folder.id}.ics`);
  const path = `${dir}/${filename}`;
  const setting: Published = {
    path,
    detail: options.busyOnly ? "busy" : "full",
    notes: options.notes,
  };
  if (!(await writePublication(folder, setting)))
    return "This calendar is over 900 KiB and cannot be published to Neighbors.";
  save({ ...published(), [folder.id]: setting });
  traceCalendar("published", { calendar: folder.id, path });
  return "";
}

export async function writePublication(
  folder: CalendarFolder,
  settings: Published,
): Promise<boolean> {
  const t = now();
  const owner = await publicIdentity();
  const options: IcsOptions = {
    ...settings,
    horizon: { start: t - 31 * 86400000, end: t + 366 * 86400000 },
    ownerPubkey: owner.pubkey,
  };
  const body = serializeCalendar(
    folder,
    getAllSync().filter((event) => event.calendarId === folder.id),
    options,
  );
  if (new TextEncoder().encode(body).length > 900 * 1024) {
    traceCalendar("publication too large", { calendar: folder.id, path: settings.path });
    return false;
  }
  if ((await readText(settings.path).catch(() => "")) === body) return true;
  await write(settings.path, { type: "txt", creator: "calendar", body, versioning: false });
  traceCalendar("republished", { path: settings.path, bytes: body.length });
  return true;
}

export async function republishAll(folders: CalendarFolder[]): Promise<void> {
  const settings = published();
  for (const id of stalePublicationIds(settings, folders)) {
    try {
      await stopPublishing(id);
    } catch (error) {
      traceCalendar("orphan cleanup failed", { calendar: id, error: String(error) });
    }
  }
  for (const folder of folders) {
    const setting = propertyAt(settings, folder.id);
    if (setting && !folder.subscription) {
      try {
        await writePublication(folder, setting);
      } catch (error) {
        traceCalendar("republish failed", { calendar: folder.id, error: String(error) });
      }
    }
  }
}

export async function stopPublishing(id: string): Promise<void> {
  const settings = published();
  await forgetPublication(id, settings, moveToTrash, () => {
    save(settings);
  });
}
