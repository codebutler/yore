// retro-window.ts — the driver for Retro (the multi-system console emulator).
// The toolkit view (view.ts) declares the commands, the toolbar slot and the statusbar and hands
// this file the retained stage Box. It owns the game gallery and, per ROM, a
// Canvas running a console session (sdk/lib/retro.ts: the libretro core in its
// own worker), which it drives through the session's commands. A core cannot
// change games in place, so each ROM gets a fresh session and Canvas.
//
// DOM-FREE (#627 Phase 3 §5): checked with the no-DOM lib by
// tsconfig.nodom.json.

import { alertDialog } from "../../sdk/system/dialog.ts";
import {
  chooseDocument,
  noteDocumentRecent,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";
import { list, readBlob, stat, watch, type FileEntry } from "../../sdk/system/files.ts";
import { readLocalStorage } from "../../sdk/platform/storage.ts";
import { entryFilename } from "../../sdk/system/files/internal/file-handlers.ts";
import { ROM_EXTS, SYSTEMS, systemForFilename } from "./manifest.ts";
import { Box, Canvas, IconGrid, hexColor as hex, Text } from "../../sdk/gui/toolkit.ts";
import { startRetro, type RetroSession } from "../../sdk/lib/retro.ts";
import type { RetroView } from "./view.ts";

// One row of the manifest's SYSTEMS table.
interface SystemDef {
  label: string;
  core: string;
  exts: string[];
}

const COLORS = ["#3b5dc9", "#b13e53", "#257179", "#7b5e2a", "#5d275d"];
const SYSTEM_MARKS: Record<string, string> = {
  nes: "NES",
  snes: "SNES",
  gb: "GB",
  gba: "GBA",
  segaMD: "MD",
  segaMS: "SMS",
  segaGG: "GG",
};

interface Game {
  name: string;
  system: string;
  started: boolean;
  paused: boolean;
  muted: boolean;
}

export interface RetroDriver {
  loadRom(entry: unknown): Promise<void>;
  openRomPicker(): Promise<void>;
  teardown(): void;
}

export function createRetroDriver(view: RetroView): RetroDriver {
  const { stageHost: container, parentWindow, commands } = view;
  // Bad-ROM / missing-file alerts are about what THIS window was asked to
  // open, so they open as sheets on it.
  const stage = new Box().relative().fill();

  const grid = new IconGrid()
    .tileWidth(148)
    .gridAutoColumns(148)
    .gap(10)
    .p(14)
    .alignContent("start");
  const gallery = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .children([new Text("Games").size(20).foreground(hex("#f4f4f4")).padX(16).padY(12), grid]);
  stage.child(gallery);
  container.child(stage);
  let galleryRevision = 0;
  let disposed = false;

  async function refreshGallery(): Promise<void> {
    const revision = ++galleryRevision;
    let entries: FileEntry[] = [];
    const seedComplete = !!readLocalStorage("yore.games-seed-version");
    if (!seedComplete) {
      try {
        const response = await fetch("roms/manifest.json");
        if (!response.ok) throw new Error(`Game catalog: ${response.status}`);
        const rows = (await response.json()) as Array<{
          kind: string;
          file: string;
          name: string;
          title?: string;
        }>;
        entries = rows
          .filter((row) => row.kind === "rom" && !!systemForFilename(row.name))
          .map((row) => ({
            type: "file",
            path: `/Home/Games/${row.name}`,
            origName: row.name,
            title: row.title,
            file: row.file,
          }));
      } catch {
        // A broken catalog still leaves games the user put in Home/Games.
      }
    }
    try {
      const saved = (await list("/Home/Games")).filter(
        (entry) =>
          entry.type === "file" && !!entry.path && !!systemForFilename(entryFilename(entry)),
      );
      const bundled = new Set(entries.map((entry) => entry.path));
      entries.push(...saved.filter((entry) => !bundled.has(entry.path)));
    } catch {
      // The folder may not exist in an older or newly created home yet.
    }
    if (disposed || revision !== galleryRevision) return;
    grid.clear();
    entries.forEach((entry, index) => {
      const filename = entryFilename(entry);
      const system = systemForFilename(filename);
      if (!system) throw new Error(`Unsupported retro game file: ${filename}`);
      const title =
        typeof entry.title === "string" ? entry.title : filename.replace(/\.[^.]+$/, "");
      const definition = (SYSTEMS as Record<string, SystemDef>)[system];
      if (!definition) throw new Error(`Unsupported retro system: ${system}`);
      const color = COLORS[index % COLORS.length];
      const mark = SYSTEM_MARKS[system];
      if (!color || !mark)
        throw new RangeError(`Retro game index ${index} has incomplete metadata`);
      const label = definition.label;
      const cover = new Box()
        .flexCol()
        .justify("center")
        .items("center")
        .w("100%")
        .h(104)
        .background(hex(color))
        .children([
          new Text(mark).size(30).foreground(hex("#ffffff")),
          new Text(label).size(10).foreground(hex("#eeeeee")),
        ]);
      const tile = new Box()
        .flexCol()
        .clip()
        .cursor("pointer")
        .w("100%")
        .background(hex("#292d42"))
        .tooltip(`${title} — ${label}`)
        .onClick(() => void loadRom(entry))
        .children([
          cover,
          new Text(title).size(12).padX(8).padY(8).ellipsis().foreground(hex("#ffffff")),
        ]);
      grid.tile(tile, { id: entry.path! });
      grid.tileWidget(entry.path!)?.p(0).w("100%").items("stretch");
    });
    if (!entries.length) {
      grid.tile(
        new Text("No games found in Home/Games. Use Open ROM… to choose one.").foreground(
          hex("#c8c8c8"),
        ),
        { id: "empty" },
      );
    }
  }
  const gamesWatch = watch("/Home/Games", () => void refreshGallery());

  let screen: Canvas | null = null;
  let session: RetroSession | null = null;
  let starting: AbortController | null = null;
  let game: Game | null = null;

  /** Ends the running console and removes its screen. */
  function clearScreen(): void {
    starting?.abort();
    starting = null;
    void session?.dispose();
    session = null;
    if (!screen) return;
    stage.remove(screen);
    screen.dispose();
    screen = null;
  }

  /** A fresh screen filling the stage; its own resize reports carry its size
   *  to the session. */
  function newScreen(): Canvas {
    clearScreen();
    const next = new Canvas()
      .absolute()
      .inset(0)
      .w("100%")
      .h("100%")
      .opaque()
      .pixelated()
      .tabIndex(0)
      .capturesInput()
      .keepFocused()
      .noOutline();
    screen = next;
    stage.child(next);
    return next;
  }
  function refreshStatus(): void {
    if (!game) {
      view.setStatus("Choose a game");
    } else if (!game.started) {
      view.setStatus(`Loading ${game.name}…`);
    } else {
      const sys = (SYSTEMS as Record<string, SystemDef>)[game.system];
      if (!sys) throw new Error(`Unknown retro system: ${game.system}`);
      const bits = [game.name, `${sys.label} (${sys.core})`];
      if (game.paused) bits.push("Paused");
      if (game.muted) bits.push("Muted");
      view.setStatus(bits.join(" — "));
    }
  }

  // Open ROM… is the desktop's document dialog: ROMs only, with the games
  // opened lately on its Recent tab.
  const roms: DocumentCfg = {
    appLabel: "Retro",
    fileIcon: "px-gamepad",
    canCreate: false,
    fileAccept: ROM_EXTS.map((extension) => `.${extension}`).join(","),
    startFolder: "/Home",
    open: async (path) => {
      const entry = await stat(path);
      if (entry) await loadRom(entry);
    },
  };

  async function loadRom(entryVal: unknown): Promise<void> {
    const entry = entryVal as {
      path: string;
      file?: unknown;
      origName?: string;
      label?: string;
      name?: string;
    };
    const name = entry.origName || entry.label || entry.name || "game";
    const system = systemForFilename(entryFilename(entry));
    if (!system) {
      alertDialog(
        `“${name}” isn’t a ROM Retro recognises. Supported: ` +
          (Object.values(SYSTEMS) as SystemDef[])
            .map((s) => s.exts.map((e: string) => "." + e).join(" "))
            .join("  "),
        { parent: parentWindow, title: "Unknown ROM type" },
      );
      return;
    }
    let buf: ArrayBuffer;
    try {
      buf = await (await readBlob(entry.path)).arrayBuffer();
      noteDocumentRecent(roms, entry.path);
    } catch (e) {
      if (typeof entry.file === "string") {
        try {
          const response = await fetch(entry.file);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          buf = await response.arrayBuffer();
        } catch (fallbackError) {
          alertDialog(`Couldn’t read “${name}”: ${String(fallbackError)}`, {
            parent: parentWindow,
            title: "Retro",
          });
          return;
        }
      } else {
        alertDialog(
          `Couldn’t read “${name}”: ${String((e as { message?: unknown } | null)?.message || e)}`,
          { parent: parentWindow, title: "Retro" },
        );
        return;
      }
    }

    // A fresh session per game: a core cannot change games in place.
    gallery.display("none");

    game = { name, system, started: false, paused: false, muted: false };
    refreshStatus();
    updateButtons();

    const thisGame = game;
    const canvas = newScreen();
    const controller = new AbortController();
    starting = controller;
    try {
      const running = await startRetro(canvas, {
        core: (
          (SYSTEMS as Record<string, SystemDef>)[system] ??
          (() => {
            throw new Error(`Unknown retro system: ${system}`);
          })()
        ).core,
        rom: new Uint8Array(buf),
        fileName: entryFilename(entry),
        signal: controller.signal,
        onFailure: (message) => {
          if (game !== thisGame) return;
          view.setStatus(`${thisGame.name} — stopped: ${message}`);
        },
      });
      if (controller.signal.aborted || game !== thisGame) {
        void running.dispose();
        return;
      }
      starting = null;
      session = running;
      thisGame.started = true;
      refreshStatus();
      updateButtons();
    } catch (error) {
      if (controller.signal.aborted || game !== thisGame) return;
      starting = null;
      view.setStatus(`${thisGame.name} — couldn’t start`);
      alertDialog(
        `Couldn’t start “${name}”: ${error instanceof Error ? error.message : String(error)}`,
        {
          parent: parentWindow,
          title: "Retro",
        },
      );
    }
  }

  async function openRomPicker(): Promise<void> {
    await chooseDocument(roms, { parent: parentWindow });
  }

  const updateButtons = (): void => {
    const running = !!game?.started;
    for (const command of [
      commands.pause,
      commands.reset,
      commands.save,
      commands.load,
      commands.mute,
    ])
      command.enabled(running);
    commands.games.enabled(!!game);
    commands.pause.label(game?.paused ? "Resume" : "Pause").icon(game?.paused ? "play" : "pause");
    commands.mute
      .label(game?.muted ? "Unmute" : "Mute")
      .icon(game?.muted ? "volume-x" : "volume-2");
  };
  commands.games.onRun(() => {
    clearScreen();
    game = null;
    gallery.display("flex");
    refreshStatus();
    updateButtons();
    void refreshGallery();
  });
  commands.open.onRun(() => void openRomPicker());
  commands.pause.onRun(() => {
    if (!game) return;
    game.paused = !game.paused;
    if (game.paused) session?.pause();
    else session?.resume();
    refreshStatus();
    updateButtons();
  });
  commands.reset.onRun(() => {
    if (!game) return;
    if (game.paused) session?.resume();
    game.paused = false;
    session?.reset();
    refreshStatus();
    updateButtons();
  });
  commands.save.onRun(() => session?.saveState(1));
  commands.load.onRun(() => session?.loadState(1));
  commands.mute.onRun(() => {
    if (!game) return;
    game.muted = !game.muted;
    session?.setMuted(game.muted);
    refreshStatus();
    updateButtons();
  });
  commands.about.onRun(
    () =>
      void alertDialog(
        "Retro — multi-system console emulator.\n\n" +
          (Object.values(SYSTEMS) as SystemDef[])
            .map((s) => `${s.label}: ${s.exts.map((e: string) => "." + e).join(" ")}`)
            .join("\n") +
          "\n\nPowered by EmulatorJS + libretro cores (vendored).",
        { parent: parentWindow, title: "About Retro" },
      ),
  );

  refreshStatus();
  updateButtons();
  void refreshGallery();

  return {
    loadRom,
    openRomPicker,
    teardown(): void {
      disposed = true;
      gamesWatch.cancel();
      clearScreen();
      game = null;
    },
  };
}
