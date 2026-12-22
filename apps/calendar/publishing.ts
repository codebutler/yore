import { Box, Checkbox, Radio, Text } from "../../sdk/gui/toolkit.ts";
import { alertDialog, confirmDialog, customDialog } from "../../sdk/system/dialog.ts";
import {
  mkdir,
  moveToTrash,
  readText,
  stat,
  uniqueName,
  write,
  folder as namedFolder,
} from "../../sdk/system/files.ts";
import { publicIdentity } from "../../sdk/system/identity.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import {
  fileSharing,
  setFileSharing,
  shareFolder,
  sharedFolders,
} from "../../sdk/system/sharing.ts";
import { shares } from "../../sdk/system/sync.ts";
import { now } from "../../sdk/std/time.ts";
import { serializeCalendar, type IcsOptions } from "./ics.ts";
import { getAllSync, type CalendarFolder } from "./store.ts";
import { traceCalendar } from "./debug.ts";
import { forgetPublication, stalePublicationIds } from "./publication-guards.ts";
import { propertyAt } from "../../sdk/std/record.ts";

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

/** The user's folder for sharing, as neighbors see it ("/Shared"). */
const publicFolder = () => namedFolder("shared").slice(namedFolder("home").length);

export function publicationIsShared(path: string): boolean {
  return (
    fileSharing.get() &&
    sharedFolders.get().some((root) => path.startsWith(`${namedFolder("home")}${root}/`))
  );
}

export async function publishCalendar(folder: CalendarFolder): Promise<boolean> {
  if (folder.pending || folder.subscription) return false;
  const group = `calendar-publish-${folder.id}`;
  const full = new Radio(true).group(group).text("Titles, times and places");
  const busy = new Radio().group(group).text("Busy times only");
  full.onChange((checked) => {
    if (checked) busy.checked(false);
  });
  busy.onChange((checked) => {
    if (checked) full.checked(false);
  });
  const notes = new Checkbox("Include notes");
  const needsSharing = !fileSharing.get() || !sharedFolders.get().length;
  const body = new Box()
    .flexCol()
    .gap(8)
    .minW(360)
    .children([
      new Text(`Publish “${folder.name}”`).weight(700),
      new Text(
        "Every neighbor on YoreNet who can see this desktop under /Neighbors can read this calendar. There is no per-person list.",
      )
        .size(12)
        .preWrap(),
      full,
      busy,
      notes,
      new Text(
        "Files over 900 KiB cannot be published (Neighbors has a 1 MiB read limit). Renaming this calendar leaves the published filename unchanged until you stop and publish again.",
      )
        .size(11)
        .preWrap(),
      ...(needsSharing
        ? [
            new Text(
              sharedFolders.get().length
                ? "File Sharing is off. Continue to turn it on."
                : "No folder is shared. Continue to turn on File Sharing and share " +
                    publicFolder() +
                    ".",
            )
              .size(12)
              .preWrap(),
          ]
        : []),
    ]);
  const ok = await customDialog({
    title: "Publish to Neighbors",
    body,
    okLabel: needsSharing
      ? fileSharing.get()
        ? `Share ${publicFolder()} & Publish`
        : "Turn On File Sharing & Publish"
      : "Publish",
    cancelLabel: "Cancel",
  }).result();
  if (ok !== true) return false;
  if ((await shares()).some((share) => share.localRoot === folder.path)) {
    const yes = await confirmDialog(
      "This calendar has other people's events. Publishing shows them to everyone on YoreNet who can see your shared folder.",
      { title: "Publish shared calendar", okLabel: "Publish" },
    );
    if (!yes) return false;
  }
  if (!fileSharing.get()) await setFileSharing(true);
  if (!sharedFolders.get().length) {
    await mkdir(namedFolder("shared"));
    await shareFolder(publicFolder());
  }
  const roots = sharedFolders.get();
  const root = roots.includes(publicFolder()) ? publicFolder() : roots[0];
  if (root === undefined) throw new Error("No shared folder is available for calendars");
  const dir = `${namedFolder("home")}${root}/Calendars`;
  const existing = await stat(dir);
  if (existing && existing.type !== "folder")
    throw new Error(`${dir} is a file. Move or rename it before publishing.`);
  if (!existing) await mkdir(dir);
  const filename = await uniqueName(dir, `${safeName(folder.name)}-${folder.id}.ics`);
  const path = `${dir}/${filename}`;
  const next: Record<string, Published> = {
    ...published(),
    [folder.id]: {
      path,
      detail: busy.isChecked() ? "busy" : "full",
      notes: notes.isChecked(),
    },
  };
  const nextSetting = next[folder.id];
  if (!nextSetting || !(await writePublication(folder, nextSetting, true))) return false;
  save(next);
  traceCalendar("published", { calendar: folder.id, path });
  return true;
}

export async function writePublication(
  folder: CalendarFolder,
  settings: Published,
  interactive = false,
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
    if (interactive)
      await alertDialog("This calendar is over 900 KiB and cannot be published to Neighbors.");
    else traceCalendar("publication too large", { calendar: folder.id, path: settings.path });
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
