// Every FolderName, as a value: `FolderName` (files.ts) is only a type, and
// what must walk them all (the table an app worker is given) needs the list.
// Kept here rather than exported from files.ts, a Wren service whose exported
// constants become members.
import type { FolderName } from "../../files.ts";

// A record over the union, so a FolderName added without a row here fails
// the typecheck.
const NAMES: Readonly<Record<FolderName, true>> = {
  home: true,
  documents: true,
  desktop: true,
  downloads: true,
  music: true,
  movies: true,
  pictures: true,
  games: true,
  trash: true,
  shared: true,
  site: true,
  sync: true,
};

export const FOLDER_NAMES: readonly FolderName[] = Object.freeze(
  Object.keys(NAMES) as FolderName[],
);
