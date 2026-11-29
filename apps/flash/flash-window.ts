// Flash file loading, recents, dialogs and menu actions. The app view owns
// catalog navigation; the retained FlashConsole owns only the Ruffle player.

import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import {
  chooseDocument,
  forgetDocumentRecent,
  noteDocumentRecent,
  storedDocumentRecents,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";
import { Menu, type Window } from "../../sdk/gui/toolkit.ts";
import type { FlashCommands } from "./view.ts";
import { literalCaption } from "../../sdk/gui/menu.ts";
import { entryFilename } from "../../sdk/system/files/internal/file-handlers.ts";
import { readBlob, stat, folder } from "../../sdk/system/files.ts";
import type { FlashConsole, FlashConsoleState } from "./player.ts";

const MOVIE_EXTS = ["swf", "spl"];

export interface FlashSink {
  setStatus(text: string): void;
  backToCatalog(): void;
}

export interface FlashDriver {
  loadMovie(entry: unknown): Promise<void>;
  openMoviePicker(): Promise<void>;
  backToCatalog(): void;
  isPlaying(): boolean;
  teardown(): void;
}

function isMovieFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return MOVIE_EXTS.some((extension) => lower.endsWith("." + extension));
}

export function createFlashDriver(
  player: FlashConsole,
  sink: FlashSink,
  parentWindow: Window,
  commands: FlashCommands,
  recentsMenu: Menu,
): FlashDriver {
  // Every alert here answers "what happened to the movie THIS window tried to
  // open" — a sheet on that window, not a desktop-wide modal.
  const retirement = mountedEnvironmentOf(parentWindow)?.retirement;
  const ownCompletion = (completion: Promise<unknown>): void => {
    if (retirement) retirement.own(completion);
    else
      completion.catch((error: unknown) => {
        console.warn("[flash] movie action failed:", error);
      });
  };
  let state: FlashConsoleState = { name: null, started: false };

  // Open Movie… is the desktop's document dialog: movies only, with the
  // movies opened lately on its Recent tab and in Open Recent.
  const movies: DocumentCfg = {
    app: "flash",
    appLabel: "Flash",
    fileIcon: "px-zap",
    canCreate: false,
    fileAccept: MOVIE_EXTS.map((extension) => `.${extension}`).join(","),
    get startFolder() {
      return folder("home");
    },
    open: async (path) => {
      const entry = await stat(path);
      if (entry) await loadMovie(entry);
    },
  };

  // Open Recent is off with nothing to list.
  function refreshRecents(): void {
    commands.openRecent.enabled(storedDocumentRecents(movies).length > 0);
  }

  function clearRecents(): void {
    forgetDocumentRecent(movies);
    refreshRecents();
  }

  function rememberRecent(path: string): void {
    noteDocumentRecent(movies, path);
    refreshRecents();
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
      ownCompletion(
        alertDialog(`“${name}” isn’t a Flash movie Flash recognises. Supported: .swf .spl`, {
          parent: parentWindow,
          title: "Unknown movie type",
        }),
      );
      return;
    }
    try {
      const bytes = new Uint8Array(await (await readBlob(entry.path)).arrayBuffer());
      rememberRecent(entry.path);
      player.loadMovie(bytes, name);
    } catch (error) {
      ownCompletion(
        alertDialog(
          `Couldn’t read “${name}”: ${String(
            (error as { message?: unknown } | null)?.message || error,
          )}`,
          { parent: parentWindow, title: "Flash" },
        ),
      );
    }
  }

  async function openMoviePicker(): Promise<void> {
    await chooseDocument(movies, { parent: parentWindow });
  }

  async function openRecent(path: string): Promise<void> {
    let entry: Awaited<ReturnType<typeof stat>> | null = null;
    try {
      entry = await stat(path);
    } catch {
      // Continue into the missing-file handling.
    }
    if (!entry) {
      forgetDocumentRecent(movies, path);
      refreshRecents();
      ownCompletion(
        alertDialog(`“${path}” is gone — removed from Recent Movies.`, {
          parent: parentWindow,
          title: "Flash",
        }),
      );
      return;
    }
    await loadMovie(entry);
  }

  function backToCatalog(): void {
    sink.backToCatalog();
  }

  commands.open.onRun(() => void openMoviePicker());
  commands.rewind.onRun(() => player.rewind());
  commands.play.onRun(() => player.play());
  commands.pause.onRun(() => player.pause());
  commands.about.onRun(
    () =>
      void alertDialog(
        "Flash — plays .swf Flash movies and games.\n\n" +
          "Browse the Internet Archive’s curated Flash Games collection, or " +
          "open your own .swf files.\n\n" +
          "Powered by Ruffle (vendored), a Flash Player emulator.",
        { parent: parentWindow, title: "About Flash" },
      ),
  );
  // The recents are listed as the submenu opens.
  recentsMenu.onOpen(() => {
    const menu = recentsMenu.clear();
    const recents = storedDocumentRecents(movies);
    for (const path of recents)
      menu.add(
        new Menu(literalCaption(path.split("/").pop() ?? path)).onClick(
          () => void openRecent(path),
        ),
      );
    if (recents.length)
      menu.add(new Menu().separator()).add(new Menu("Clear Recent Movies").onClick(clearRecents));
  });
  refreshRecents();

  player
    .onStatus((message) => {
      sink.setStatus(message);
    })
    .onState((next) => {
      state = next;
      for (const command of [commands.rewind, commands.play, commands.pause])
        command.enabled(next.started);
      commands.catalog.enabled(next.name !== null);
    });

  return {
    loadMovie,
    openMoviePicker,
    backToCatalog,
    isPlaying: () => state.name !== null,
    teardown(): void {
      state = { name: null, started: false };
    },
  };
}
