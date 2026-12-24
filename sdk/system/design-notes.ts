// Design notes: what the owner thinks of a thing on the screen, saved with
// where it is. The mode that takes them is the shell's (`shell/design-notes/`);
// the list of them is the Design Notes app's. A note is two files in one
// folder of the user's Documents: readable JSON, and a picture beside it.
//
// A tool for whoever builds Yore, not for programs: TypeScript only.

import { desktopProbe } from "../platform/desktop-probe.ts";
import { downloadUrl } from "../platform/files.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import {
  folder,
  list,
  mkdir,
  moveToTrash,
  readBlob,
  readTexts,
  stat,
  uniqueName,
  watch,
  writeBlob,
  writeText,
} from "./files.ts";
import { noteName, noteText, parseNote, type DesignNote } from "./design-notes/internal/note.ts";
import { encodeTransferZip } from "./files/internal/transfer-zip-encode.ts";
import type { FileDragExport } from "../platform/renderer/file-transfer-contract.ts";

export type { DesignNote } from "./design-notes/internal/note.ts";

/** A note and its files. */
export interface SavedDesignNote {
  readonly path: string;
  /** Its picture's path, or null when it has none. */
  readonly picture: string | null;
  readonly note: DesignNote;
}

/** Whether notes can be taken where this program runs: the desktop can say
 *  what is under the pointer. */
export function designNotesAvailable(): boolean {
  return desktopProbe() !== null;
}

const ENABLED_KEY = "yore.designNotes.enabled";

/** Whether the key takes notes on this computer: once the app was opened. */
export function designNotesEnabled(): boolean {
  return readLocalStorage(ENABLED_KEY) === "1";
}

export function enableDesignNotes(): void {
  writeLocalStorage(ENABLED_KEY, "1");
}

// Not a bus topic: a script may send those, and the mode takes the whole
// desktop's pointer and keys.
let startMode: (() => void) | null = null;

/** Starts taking notes, as the key does. */
export function takeDesignNotes(): void {
  startMode?.();
}

/** Hears of `takeDesignNotes`: the shell, which owns the mode. */
export function onTakeDesignNotes(start: () => void): () => void {
  startMode = start;
  return () => {
    if (startMode === start) startMode = null;
  };
}

/** The key that takes notes, as a command's shortcut spells it. */
export const DESIGN_NOTES_KEY = "ctrl+alt+shift+enter";

/** The folder the notes are in. It may not exist yet. */
export function designNotesFolder(): string {
  return `${folder("documents")}/Design Notes`;
}

/** Saves a note, and its picture as PNG bytes if there is one. */
export async function saveDesignNote(
  note: Omit<DesignNote, "picture">,
  picture: Uint8Array | null,
): Promise<SavedDesignNote> {
  const parent = designNotesFolder();
  if (!(await stat(parent))) await mkdir(parent);
  const file = await uniqueName(parent, `${noteName(note)}.json`);
  const pictureName = picture ? file.replace(/\.json$/, ".png") : null;
  // The picture first: a note never names one that was not saved.
  if (picture && pictureName) await writeBlob(`${parent}/${pictureName}`, picture);
  const saved: DesignNote = { ...note, picture: pictureName };
  const path = `${parent}/${file}`;
  await writeText(path, noteText(saved));
  return { path, picture: pictureName && `${parent}/${pictureName}`, note: saved };
}

/** Every note, the newest first. */
export async function designNotes(): Promise<readonly SavedDesignNote[]> {
  const parent = designNotesFolder();
  if (!(await stat(parent))) return [];
  const names = (await list(parent)).map((entry) => entry.name ?? "");
  const files = names.filter((name) => name.endsWith(".json"));
  const texts = await readTexts(files.map((name) => `${parent}/${name}`));
  return files
    .flatMap((name, index): SavedDesignNote[] => {
      const source = texts[index];
      const note = source ? parseNote(source) : null;
      if (!note) return [];
      const picture =
        note.picture !== null && names.includes(note.picture) ? `${parent}/${note.picture}` : null;
      return [{ path: `${parent}/${name}`, picture, note }];
    })
    .sort((a, b) => b.note.time.localeCompare(a.note.time));
}

/** Changes what a note says, or whether it is done. */
export async function editDesignNote(
  path: string,
  change: Partial<Pick<DesignNote, "text" | "done">>,
): Promise<void> {
  const [source] = await readTexts([path]);
  const note = source ? parseNote(source) : null;
  if (!note) throw new Error("This note is gone. Take it again.");
  await writeText(path, noteText({ ...note, ...change }));
}

/** Moves a note and its picture to the Trash. */
export async function deleteDesignNote(saved: SavedDesignNote): Promise<void> {
  await moveToTrash(saved.path);
  if (saved.picture) await moveToTrash(saved.picture);
}

/** Hears of every change to the notes until `signal` aborts. */
export function watchDesignNotes(changed: () => void, signal: AbortSignal): void {
  watch(designNotesFolder(), changed, { signal });
}

const URL_MS = 60_000;

/** Downloads every note and picture as one ZIP. */
export async function exportDesignNotes(): Promise<void> {
  const files: FileDragExport[] = [];
  const add = async (path: string, mime: string): Promise<void> => {
    const bytes = new Uint8Array(await (await readBlob(path)).arrayBuffer());
    files.push({ name: path.slice(path.lastIndexOf("/") + 1), mime, bytes });
  };
  for (const { path, picture } of await designNotes()) {
    await add(path, "application/json");
    if (picture) await add(picture, "image/png");
  }
  const zip = await encodeTransferZip([{ name: "Design Notes", children: files }]);
  const url = URL.createObjectURL(new Blob([zip.bytes.slice().buffer], { type: zip.mime }));
  const day = new Date().toISOString().slice(0, 10);
  downloadUrl(url, `Yore design notes ${day}.zip`);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, URL_MS);
}
