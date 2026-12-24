// What an installer left in a place's Start menu, and the pictures of its
// programs. A program wrote all of it: names and pictures are data here, and
// no link on its drive is followed.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DRIVE_C, driveParts, onDrive } from "../../../../sdk/platform/native/linux/wine/drive.ts";
import { parseShortcut } from "../../../../sdk/platform/native/linux/wine/shortcuts.ts";
import { compressedPngBytesFromRgba } from "../../../../sdk/platform/pixels-png.ts";
import {
  decodeIcoFile,
  peIcon,
} from "../../../../sdk/system/files/internal/plugins/pe-icons/pe-resources.ts";
import { holdFile } from "../shelf/held.ts";
import type { MenuProgram, Place } from "./places.ts";
import { USER } from "./wine.ts";

const MENU = ["Microsoft", "Windows", "Start Menu"];
const MENUS = [
  ["ProgramData", ...MENU],
  ["users", USER, "AppData", "Roaming", ...MENU],
];
/** More than an installer brings, and more than a menu can show. */
const [MOST_PROGRAMS, MOST_ENTRIES, DEEPEST] = [64, 4096, 6];
const MOST_LETTERS = 60;
const [SHORTCUT_BYTES, PICTURE_BYTES] = [64 * 1024, 64 * 1024 * 1024];

/** What takes a program away again. That is Remove here, or the place's own
 *  list of programs. */
const isUninstaller = (target: string) =>
  /^(?:msiexec|un(?:ins(?:t(?:all)?)?|wise)[^\\]*)\.exe$/i.test(target);

/** What the Start menu calls a shortcut's file. An installer chose the name: it
 *  is one line, reads in the direction it is written in, and fits a menu. */
export function menuName(file: string): string {
  const letters = [
    ...file
      .replace(/\.lnk$/i, "")
      .replace(/\p{Bidi_Control}/gu, "")
      .replace(/[\p{Cc}\s]+/gu, " ")
      .trim(),
  ];
  if (!letters.some((letter) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(letter))) return "Program";
  return letters.length > MOST_LETTERS
    ? `${letters.slice(0, MOST_LETTERS).join("").trimEnd()}…`
    : letters.join("");
}

const read = async (path: string, most: number) => {
  const file = await holdFile(path);
  try {
    const info = await file.stat();
    return info.isFile() && info.size <= most ? new Uint8Array(await file.readFile()) : null;
  } finally {
    await file.close();
  }
};

/** The picture in a program or an icon file, as a PNG. */
async function pictureIn(path: string): Promise<Uint8Array | null> {
  const bytes = await read(path, PICTURE_BYTES);
  const icon = bytes && (peIcon(bytes) ?? decodeIcoFile(bytes));
  if (!icon) return null;
  if ("png" in icon) return icon.png;
  const { width, height, rgba } = icon.image;
  return compressedPngBytesFromRgba(width, height, rgba);
}

/** Keeps the picture of the file at `path` in the place; its path there. */
async function keepPicture(place: Place, path: string): Promise<string | null> {
  const picture = await pictureIn(path).catch(() => null);
  if (!picture) return null;
  const folder = join(place.at, "icons");
  await mkdir(folder, { recursive: true });
  // Named by what is in it: the desktop keeps a picture it has read.
  const mark = createHash("sha256").update(picture).digest("hex").slice(0, 16);
  const kept = join(folder, `${mark}.png`);
  await writeFile(kept, picture);
  return kept;
}

/** The picture of the program a place is for. */
export const placePicture = (place: Place) => keepPicture(place, place.path);

/** The programs in the Start menu of a place, over the base `base`. */
export async function menuPrograms(
  place: Place,
  base: string,
): Promise<{ readonly programs: readonly MenuProgram[] }> {
  const drives = [join(place.at, "changes"), base];
  const programs = new Map<string, MenuProgram>();
  let seen = 0;
  const walk = async (folder: string, on: readonly string[], deep: number): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (programs.size >= MOST_PROGRAMS || ++seen > MOST_ENTRIES) return;
      const [path, parts] = [join(folder, entry.name), [...on, entry.name]];
      if (entry.isDirectory() && deep < DEEPEST) await walk(path, parts, deep + 1);
      if (!entry.isFile() || !/\.lnk$/i.test(entry.name)) continue;
      const bytes = await read(path, SHORTCUT_BYTES);
      const shortcut = bytes && parseShortcut(bytes);
      const target = shortcut?.target.split("\\").at(-1) ?? "";
      if (!shortcut || !/\.exe$/i.test(target) || isUninstaller(target)) continue;
      const pictured = driveParts(shortcut.icon.replace(/,-?\d+$/, "") || shortcut.target);
      const file = pictured && (await onDrive(drives, pictured));
      const where = `C:\\${parts.join("\\")}`;
      const id = createHash("sha256").update(where.toLowerCase()).digest("hex").slice(0, 12);
      programs.set(id, {
        id,
        name: menuName(entry.name),
        shortcut: where,
        // How Wine calls the windows of a program.
        windowId: target.toLowerCase(),
        icon: file ? await keepPicture(place, file) : null,
      });
    }
  };
  for (const menu of MENUS) {
    // Only what was changed: the base has no programs of anybody's.
    const folder = await onDrive([join(place.at, "changes")], menu);
    if (folder) await walk(folder, spelled(place, folder), 0);
  }
  const all = [...programs.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { programs: all };
}

/** The parts of a folder on drive C:, as they are written there. */
const spelled = (place: Place, folder: string) =>
  folder
    .slice(join(place.at, "changes", DRIVE_C).length + 1)
    .split("/")
    .filter(Boolean);
