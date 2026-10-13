// retro-window.ts — the driver for Retro (the multi-system console emulator).
// The toolkit view (view.ts) builds the toolbar and statusbar chrome and hands
// this file the retained stage Box. It owns the game gallery and a fresh
// WebView per ROM (EmulatorJS can't hot-swap), driven through messages.
//
// DOM-FREE (#627 Phase 3 §5): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage, gallery, and frame are direct retained
// Widget composition. The renderer privately owns iframe creation/removal and
// verifies both origin and source window before delivering a message value to
// WebView. The guest document and EmulatorJS glue live under
// sdk/platform/vendors, wholly below the application boundary.

import { alertDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import { list, readBlob, stat, watch, type FileEntry } from "../../sdk/system/files.ts";
import { readLocalStorage } from "../../sdk/platform/storage.ts";
import { entryFilename } from "../../sdk/system/files/internal/file-handlers.ts";
import { SYSTEMS, systemForFilename } from "./manifest.ts";
import { Box, IconGrid, WebView, hexColor as hex, Text } from "../../sdk/gui/toolkit.ts";
import type { RetroView } from "./view.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";

// One row of the manifest's SYSTEMS table.
interface SystemDef {
  label: string;
  core: string;
  exts: string[];
}

function isMessageRecord(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof ArrayBuffer)
  );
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
  const { stageHost: container, parentWindow, buttons } = view;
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
      const system = systemForFilename(filename)!;
      const title =
        typeof entry.title === "string" ? entry.title : filename.replace(/\.[^.]+$/, "");
      const label = (SYSTEMS as Record<string, SystemDef>)[system].label;
      const cover = new Box()
        .flexCol()
        .justify("center")
        .items("center")
        .w("100%")
        .h(104)
        .background(hex(COLORS[index % COLORS.length]))
        .children([
          new Text(SYSTEM_MARKS[system]).size(30).foreground(hex("#ffffff")),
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

  let frame: WebView | null = null;
  let game: Game | null = null;

  function clearFrame(): void {
    if (!frame) return;
    stage.remove(frame);
    frame.dispose();
    frame = null;
  }

  function bootFrame(src: string, onMessage: (message: JsonValue) => void): WebView {
    clearFrame();
    const next = new WebView()
      .absolute()
      .inset(0)
      .fill()
      .noBorder()
      .display("block")
      .onMessage(onMessage)
      .source(src);
    frame = next;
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
      const bits = [game.name, `${sys.label} (${sys.core})`];
      if (game.paused) bits.push("Paused");
      if (game.muted) bits.push("Muted");
      view.setStatus(bits.join(" — "));
    }
  }

  function post(msg: JsonValue): void {
    frame?.postMessage(msg);
  }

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

    // Fresh iframe per load — EmulatorJS can't reload a game in place.
    gallery.display("none");

    game = { name, system, started: false, paused: false, muted: false };
    refreshStatus();
    updateButtons();

    // The handshake (player-ready → load → game-started) is scoped to this
    // retained frame. Replacing it disposes both its event route and renderer
    // attachment, so a stale document cannot deliver to the new game.
    const thisGame = game;
    const thisFrame = bootFrame("sdk/platform/vendors/emulatorjs/player.html", (data) => {
      if (!isMessageRecord(data)) return;
      if (data.type === "player-ready") {
        thisFrame.postMessageWithTransfer(
          { cmd: "load", core: thisGame.system, name: thisGame.name, rom: buf },
          [buf],
        );
      } else if (data.type === "game-started") {
        thisGame.started = true;
        refreshStatus();
        updateButtons();
      }
    });
  }

  async function openRomPicker(): Promise<void> {
    const path = await openFileDialog({
      title: "Open ROM",
      folder: "/Home",
      okLabel: "Open",
      parent: parentWindow,
    });
    if (!path) return;
    const entry = await stat(path);
    if (entry) await loadRom(entry);
  }

  const updateButtons = (): void => {
    const running = !!game?.started;
    for (const button of [buttons.pause, buttons.reset, buttons.save, buttons.load, buttons.mute])
      button.enabled(running);
    buttons.games.enabled(!!game);
    const pauseLabel = game?.paused ? "Resume" : "Pause";
    buttons.pause
      .iconName(game?.paused ? "play" : "pause")
      .tooltip(pauseLabel)
      .ariaLabel(pauseLabel);
    const muteLabel = game?.muted ? "Unmute" : "Mute";
    buttons.mute
      .iconName(game?.muted ? "volume-x" : "volume-2")
      .tooltip(muteLabel)
      .ariaLabel(muteLabel);
  };
  buttons.games.onClick(() => {
    clearFrame();
    game = null;
    gallery.display("flex");
    refreshStatus();
    updateButtons();
    void refreshGallery();
  });
  buttons.open.onClick(() => void openRomPicker());
  buttons.pause.onClick(() => {
    if (!game) return;
    game.paused = !game.paused;
    post({ cmd: game.paused ? "pause" : "resume" });
    refreshStatus();
    updateButtons();
  });
  buttons.reset.onClick(() => {
    if (!game) return;
    game.paused = false;
    post({ cmd: "reset" });
    refreshStatus();
    updateButtons();
  });
  buttons.save.onClick(() => post({ cmd: "save-state", slot: 1 }));
  buttons.load.onClick(() => post({ cmd: "load-state", slot: 1 }));
  buttons.mute.onClick(() => {
    if (!game) return;
    game.muted = !game.muted;
    post({ cmd: "set-muted", muted: game.muted });
    refreshStatus();
    updateButtons();
  });
  buttons.about.onClick(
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
      clearFrame();
      game = null;
    },
  };
}
