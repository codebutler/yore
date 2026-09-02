// DOM-free Flash application driver. The retained FlashConsole owns the
// native catalog and Ruffle player; this file owns VFS loading, recents,
// dialogs, and menu actions.

import { alertDialog } from "../../dialog.ts";
import { entryFilename } from "../../file-handlers.ts";
import { pickPath } from "../../file-picker.ts";
import { readBlob, stat } from "../../vfs/index.ts";
import type { FlashConsole, FlashConsoleState } from "../../../sdk/gui/toolkit.ts";

const MOVIE_EXTS = ["swf", "spl"];
const RECENT_KEY = "yore.flash.recent";
const MAX_RECENT = 8;

const storage = globalThis as {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
};

export interface FlashMenuItem {
  label?: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
}

export interface FlashSink {
  setStatus(text: string): void;
}

export interface FlashDriver {
  loadMovie(entry: unknown): Promise<void>;
  openMoviePicker(): Promise<void>;
  backToCatalog(): void;
  isPlaying(): boolean;
  fileMenuItems(): FlashMenuItem[];
  movieMenuItems(): FlashMenuItem[];
  helpMenuItems(): FlashMenuItem[];
  teardown(): void;
}

function loadRecents(): string[] {
  try {
    const value = JSON.parse(storage.localStorage?.getItem(RECENT_KEY) || "[]");
    return Array.isArray(value)
      ? value.filter((path: unknown): path is string => typeof path === "string")
      : [];
  } catch {
    return [];
  }
}

function saveRecents(paths: string[]): void {
  try {
    storage.localStorage?.setItem(RECENT_KEY, JSON.stringify(paths.slice(0, MAX_RECENT)));
  } catch {
    // Recents are optional in private/quota-constrained storage.
  }
}

function isMovieFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return MOVIE_EXTS.some((extension) => lower.endsWith("." + extension));
}

export function createFlashDriver(player: FlashConsole, sink: FlashSink): FlashDriver {
  let state: FlashConsoleState = { name: null, started: false };

  function rememberRecent(path: string): void {
    saveRecents([path, ...loadRecents().filter((recent) => recent !== path)]);
  }

  async function loadMovie(entryValue: unknown): Promise<void> {
    const entry = entryValue as {
      path?: string;
      origName?: string;
      label?: string;
      name?: string;
    } | null;
    if (!entry?.path) return;
    const name = entry.origName || entry.label || entry.name || "movie";
    if (!isMovieFilename(entryFilename(entry))) {
      alertDialog(`“${name}” isn’t a Flash movie Flash recognises. Supported: .swf .spl`, {
        title: "Unknown movie type",
      });
      return;
    }
    try {
      const bytes = new Uint8Array(await (await readBlob(entry.path)).arrayBuffer());
      rememberRecent(entry.path);
      player.loadMovie(bytes, name);
    } catch (error) {
      alertDialog(
        `Couldn’t read “${name}”: ${String(
          (error as { message?: unknown } | null)?.message || error,
        )}`,
        { title: "Flash" },
      );
    }
  }

  async function openMoviePicker(): Promise<void> {
    const path = await pickPath({
      title: "Open Movie",
      mode: "file",
      startPath: "/Home",
      okLabel: "Open",
    });
    if (!path) return;
    const entry = await stat(path);
    if (entry) await loadMovie(entry);
  }

  async function openRecent(path: string): Promise<void> {
    let entry: Awaited<ReturnType<typeof stat>> | null = null;
    try {
      entry = await stat(path);
    } catch {
      // Continue into the missing-file handling.
    }
    if (!entry) {
      saveRecents(loadRecents().filter((recent) => recent !== path));
      alertDialog(`“${path}” is gone — removed from Recent Movies.`, { title: "Flash" });
      return;
    }
    await loadMovie(entry);
  }

  function backToCatalog(): void {
    player.backToCatalog();
  }

  function fileMenuItems(): FlashMenuItem[] {
    const items: FlashMenuItem[] = [{ label: "Open Movie…", action: () => void openMoviePicker() }];
    if (state.name) items.push({ label: "Back to Catalog", action: backToCatalog });
    const recents = loadRecents();
    if (recents.length) {
      items.push({ separator: true });
      for (const path of recents) {
        items.push({ label: path.split("/").pop(), action: () => void openRecent(path) });
      }
      items.push({ separator: true });
      items.push({ label: "Clear Recent Movies", action: () => saveRecents([]) });
    }
    return items;
  }

  function movieMenuItems(): FlashMenuItem[] {
    return [
      { label: "Rewind", disabled: !state.started, action: () => player.rewind() },
      { label: "Play", disabled: !state.started, action: () => player.play() },
      { label: "Pause", disabled: !state.started, action: () => player.pause() },
    ];
  }

  function helpMenuItems(): FlashMenuItem[] {
    return [
      {
        label: "About Flash",
        action: () =>
          alertDialog(
            "Flash — plays .swf Flash movies and games.\n\n" +
              "Browse the Internet Archive’s curated Flash Games collection, or " +
              "open your own .swf files.\n\n" +
              "Powered by Ruffle (vendored), a Flash Player emulator.",
            { title: "About Flash" },
          ),
      },
    ];
  }

  player
    .onOpenFileRequested(() => void openMoviePicker())
    .onStatus((message) => sink.setStatus(message))
    .onState((next) => {
      state = next;
    });

  return {
    loadMovie,
    openMoviePicker,
    backToCatalog,
    isPlaying: () => state.name !== null,
    fileMenuItems,
    movieMenuItems,
    helpMenuItems,
    teardown(): void {
      state = { name: null, started: false };
    },
  };
}
