// retro-window.ts — the driver for Retro (the multi-system console emulator).
// The toolkit view (view.ts) builds the menubar (File / Emulation / Help) +
// statusbar chrome and hands this file the retained stage Box; this file owns
// the launch view and a fresh WebView per ROM (EmulatorJS can't
// hot-swap), driven entirely through WebView's same-origin message channel.
//
// DOM-FREE (#627 Phase 3 §5): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage, launch view, and frame are direct retained
// Widget composition. The renderer privately owns iframe creation/removal and
// verifies both origin and source window before delivering a message value to
// WebView. The guest document and EmulatorJS glue live under
// sdk/platform/vendors, wholly below the application boundary.

import { alertDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import { readBlob, stat } from "../../sdk/system/files.ts";
import { entryFilename } from "../../sdk/system/files/internal/file-handlers.ts";
import { SYSTEMS, systemForFilename } from "./manifest.ts";
import {
  Box,
  Menu,
  WebView,
  Icon,
  hexColor as hex,
  rgbColor as rgb,
  type Window,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";

// One row of manifest.js's SYSTEMS table (checkJs:false — typed at the seam).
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

/** The menubar's menus; the driver fills each as it opens. */
export interface RetroMenus {
  readonly file: Menu;
  readonly emulation: Menu;
  readonly help: Menu;
}

const RECENT_KEY = "yore.retro.recent";
const MAX_RECENT = 8;

function loadRecents(): string[] {
  try {
    const v = JSON.parse(readLocalStorage(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((p: unknown) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecents(paths: string[]): void {
  writeLocalStorage(RECENT_KEY, JSON.stringify(paths.slice(0, MAX_RECENT)));
}

interface Game {
  name: string;
  system: string;
  started: boolean;
  paused: boolean;
  muted: boolean;
}

export interface RetroSink {
  setStatus(text: string): void;
}

export interface RetroDriver {
  loadRom(entry: unknown): Promise<void>;
  openRomPicker(): Promise<void>;
  teardown(): void;
}

export function createRetroDriver(
  container: Box,
  parentWindow: Window,
  sink: RetroSink,
  menus: RetroMenus,
): RetroDriver {
  // Bad-ROM / missing-file alerts are about what THIS window was asked to
  // open, so they open as sheets on it.
  const stage = new Box().relative().fill();

  // Build the launch view (no cartridge) inside the stage.
  const launch = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .foreground(hex("#9a9a9a"))
    .noSelect();
  const list = new Box().m(0).mT(14).p(0).size(14).align("center");
  for (const sys of Object.values(SYSTEMS) as SystemDef[]) {
    list.child(
      new Box()
        .marginY(2)
        .children([
          new Text(`${sys.label} `).style("inline"),
          new Text(sys.exts.map((e: string) => "." + e).join(" "))
            .style("inline")
            .foreground(hex("#6e6e6e")),
        ]),
    );
  }
  launch.children([
    new Icon("gamepad")
      .w(48)
      .h(48)
      .background(rgb(85, 85, 85)),
    new Text("No cartridge loaded").style("inline").size(20).foreground(hex("#c8c8c8")),
    new Text("File > Open ROM… to start a game").style("inline").size(15),
    list,
  ]);
  stage.child(launch);
  container.child(stage);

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
      sink.setStatus("No game loaded");
    } else if (!game.started) {
      sink.setStatus(`Loading ${game.name}…`);
    } else {
      const sys = (SYSTEMS as Record<string, SystemDef>)[game.system];
      const bits = [game.name, `${sys.label} (${sys.core})`];
      if (game.paused) bits.push("Paused");
      if (game.muted) bits.push("Muted");
      sink.setStatus(bits.join(" — "));
    }
  }

  function post(msg: JsonValue): void {
    frame?.postMessage(msg);
  }

  function rememberRecent(path: string): void {
    const rest = loadRecents().filter((p) => p !== path);
    saveRecents([path, ...rest]);
  }

  async function loadRom(entryVal: unknown): Promise<void> {
    const entry = entryVal as {
      path: string;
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
      alertDialog(
        `Couldn’t read “${name}”: ${String((e as { message?: unknown } | null)?.message || e)}`,
        { parent: parentWindow, title: "Retro" },
      );
      return;
    }

    // Fresh iframe per load — EmulatorJS can't reload a game in place.
    launch.display("none");

    game = { name, system, started: false, paused: false, muted: false };
    refreshStatus();
    if (entry.path) rememberRecent(entry.path);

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

  async function openRecent(path: string): Promise<void> {
    let entry: Awaited<ReturnType<typeof stat>> | null = null;
    try {
      entry = await stat(path);
    } catch {
      // fall through to the missing-file handling below
    }
    if (!entry) {
      saveRecents(loadRecents().filter((p) => p !== path));
      alertDialog(`“${path}” is gone — removed from Recent ROMs.`, {
        parent: parentWindow,
        title: "Retro",
      });
      return;
    }
    await loadRom(entry);
  }

  // File lists the recent ROMs as it opens.
  menus.file.onOpen(() => {
    const file = menus.file.clear();
    file.add(new Menu("Open ROM…").onClick(() => void openRomPicker()));
    const recents = loadRecents();
    if (!recents.length) return;
    file.add(new Menu().separator());
    for (const p of recents)
      file.add(new Menu(p.split("/").pop() ?? p).onClick(() => void openRecent(p)));
    file
      .add(new Menu().separator())
      .add(new Menu("Clear Recent ROMs").onClick(() => saveRecents([])));
  });

  // Emulation's items follow the game as the menu opens.
  const pause = new Menu("Pause").onClick(() => {
    if (!game) return;
    game.paused = !game.paused;
    post({ cmd: game.paused ? "pause" : "resume" });
    refreshStatus();
  });
  const reset = new Menu("Reset").onClick(() => {
    if (!game) return;
    game.paused = false;
    post({ cmd: "reset" });
    refreshStatus();
  });
  const saveState = new Menu("Save State").onClick(() => post({ cmd: "save-state", slot: 1 }));
  const loadState = new Menu("Load State").onClick(() => post({ cmd: "load-state", slot: 1 }));
  const mute = new Menu("Mute").indicator("check").onClick(() => {
    if (!game) return;
    game.muted = !game.muted;
    post({ cmd: "set-muted", muted: game.muted });
    refreshStatus();
  });
  menus.emulation
    .add(pause)
    .add(reset)
    .add(new Menu().separator())
    .add(saveState)
    .add(loadState)
    .add(new Menu().separator())
    .add(mute)
    .onOpen(() => {
      const running = !!game?.started;
      pause.text(game?.paused ? "Resume" : "Pause");
      for (const item of [pause, reset, saveState, loadState, mute]) item.enabled(running);
      mute.checked(!!game?.muted);
    });

  menus.help.add(
    new Menu("About Retro").onClick(
      () =>
        void alertDialog(
          "Retro — multi-system console emulator.\n\n" +
            (Object.values(SYSTEMS) as SystemDef[])
              .map((s) => `${s.label}: ${s.exts.map((e: string) => "." + e).join(" ")}`)
              .join("\n") +
            "\n\nPowered by EmulatorJS + libretro cores (vendored).",
          { parent: parentWindow, title: "About Retro" },
        ),
    ),
  );

  refreshStatus();

  return {
    loadRom,
    openRomPicker,
    teardown(): void {
      clearFrame();
      game = null;
    },
  };
}
