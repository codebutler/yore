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
import { list, readBlob, stat, watch, folder } from "../../sdk/system/files.ts";
import { readLocalStorage } from "../../sdk/system/prefs/storage.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { ROM_EXTS, SYSTEMS, systemForFilename } from "./manifest.ts";
import {
  Box,
  Canvas,
  IconGrid,
  hexColor as hex,
  type KeyStrokeSample,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { startRetro, type RetroSession } from "../../sdk/lib/retro.ts";
import type { RetroTouchKey, RetroView } from "./view.ts";

class RetroInputCanvas extends Canvas {
  #keyListeners: Array<(sample: KeyStrokeSample) => unknown> = [];
  override onKeyStroke(handler: Parameters<Canvas["onKeyStroke"]>[0]): this {
    this.#keyListeners.push(handler);
    return super.onKeyStroke(handler);
  }
  sendVirtualKey(kind: "down" | "up", spec: RetroTouchKey): void {
    const sample: KeyStrokeSample = {
      kind,
      key: spec.key,
      code: spec.code,
      keyCode: spec.keyCode,
      location: 0,
      repeat: false,
      composing: false,
      inText: false,
      inLocalControl: false,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
    };
    for (const listener of this.#keyListeners) listener(sample);
  }
}

// Metadata remains opaque. These accessors preserve native property lookup,
// including primitive boxing and the original getter receiver and read order.
function romEntry(value: unknown) {
  if (value == null) throw new TypeError("Retro ROM entry is null or undefined");
  const source: unknown = Object(value);
  if (source === null || (typeof source !== "object" && typeof source !== "function"))
    throw new TypeError("Retro ROM metadata cannot be read");
  const field = (key: string): unknown => Reflect.get(source, key, value);
  return {
    get origName() {
      return field("origName");
    },
    get name() {
      return field("name");
    },
    get label() {
      return field("label");
    },
    get file() {
      return field("file");
    },
    get path() {
      return field("path");
    },
    get message() {
      return field("message");
    },
  };
}
function nativeRomString(value: unknown): string {
  // The legacy filename/diagnostic boundary deliberately uses native String:
  // keep its hint, receiver, Symbol support and original conversion failures.
  return String(value);
}
function romFilename(entry: ReturnType<typeof romEntry>): string {
  return nativeRomString(entry.origName || entry.name || entry.label || "").toLowerCase();
}
function displayRomName(value: unknown): string {
  // Display used template interpolation, whose Symbol failure differs from String.
  // oxlint-disable-next-line typescript/restrict-template-expressions
  return `${value}`;
}
function systemDefinition(system: string) {
  return Object.entries(SYSTEMS).find(([id]) => id === system)?.[1];
}
interface GalleryEntry {
  path: string;
  origName?: unknown;
  name?: unknown;
  label?: unknown;
  title?: unknown;
  file?: unknown;
}
interface CatalogRom {
  kind: "rom";
  name: string;
  title?: unknown;
  file?: unknown;
}
function hasGalleryPath<T extends { path?: string | null }>(
  entry: T,
): entry is T & { path: string } {
  return typeof entry.path === "string";
}
function catalogRom(value: unknown): value is CatalogRom {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "rom" &&
    "name" in value &&
    typeof value.name === "string"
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
  name: unknown;
  system: string;
  started: boolean;
  paused: boolean;
  muted: boolean;
}

export interface RetroDriver {
  loadRom(entry: unknown): Promise<void>;
  openRomPicker(): Promise<void>;
  teardown(): Promise<void>;
}

export function createRetroDriver(view: RetroView): RetroDriver {
  const { stageHost: container, parentWindow, commands } = view.handle;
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
  const isLive = () => !disposed;
  const retirement = new AsyncRetirement();
  const returnedJobs = new Set<Promise<unknown>>();
  const disposalJobs = new WeakMap<RetroSession, Promise<void>>();
  const failures: unknown[] = [];
  let teardownCompletion: Promise<void> | null = null;
  let loadRevision = 0;
  function returned<T>(completion: Promise<T>): Promise<T> {
    returnedJobs.add(completion);
    void completion.then(
      () => returnedJobs.delete(completion),
      () => returnedJobs.delete(completion),
    );
    return completion;
  }
  function disposeSession(previous: RetroSession): void {
    if (disposalJobs.has(previous)) return;
    try {
      const completion = previous.dispose();
      disposalJobs.set(previous, completion);
      retirement.own(completion);
    } catch (error) {
      failures.push(error);
    }
  }
  function requestGallery(): void {
    if (isLive()) retirement.own(refreshGallery());
  }

  async function refreshGallery(): Promise<void> {
    if (!isLive()) return;
    const revision = ++galleryRevision;
    const isCurrent = () => isLive() && revision === galleryRevision;
    let entries: GalleryEntry[] = [];
    const seedComplete = !!readLocalStorage("yore.games-seed-version");
    if (!seedComplete) {
      try {
        const response = await fetch("roms/manifest.json");
        if (!isCurrent()) return;
        if (!response.ok) throw new Error(`Game catalog: ${String(response.status)}`);
        const rows: unknown = await response.json();
        if (!isCurrent()) return;
        if (!Array.isArray(rows)) throw new TypeError("Game catalog is not an array");
        entries = rows
          .filter(catalogRom)
          .filter((row) => !!systemForFilename(row.name))
          .map((row) => ({
            type: "file",
            path: `${folder("games")}/${row.name}`,
            origName: row.name,
            title: row.title,
            file: row.file,
          }));
      } catch {
        // A broken catalog still leaves games the user put in Home/Games.
      }
    }
    if (!isCurrent()) return;
    try {
      const saved = (await list(folder("games"))).filter(
        (entry) =>
          entry.type === "file" &&
          typeof entry.path === "string" &&
          !!entry.path &&
          !!systemForFilename(romFilename(romEntry(entry))),
      );
      const bundled = new Set(entries.map((entry) => entry.path));
      for (const entry of saved)
        if (hasGalleryPath(entry) && !bundled.has(entry.path)) entries.push(entry);
    } catch {
      // The folder may not exist in an older or newly created home yet.
    }
    if (!isCurrent()) return;
    grid.clear();
    entries.forEach((entry, index) => {
      const filename = romFilename(romEntry(entry));
      const system = systemForFilename(filename);
      const definition = system ? systemDefinition(system) : undefined;
      if (!system || !definition) return;
      const title =
        typeof entry.title === "string" ? entry.title : filename.replace(/\.[^.]+$/, "");
      const color = COLORS[index % COLORS.length];
      const mark = SYSTEM_MARKS[system];
      if (!color || !mark)
        throw new RangeError(`Retro game index ${String(index)} has incomplete metadata`);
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
        .onClick(() => loadRom(entry))
        .children([
          cover,
          new Text(title).size(12).padX(8).padY(8).ellipsis().foreground(hex("#ffffff")),
        ]);
      grid.tile(tile, { id: entry.path });
      grid.tileWidget(entry.path)?.p(0).w("100%").items("stretch");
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
  const gamesWatch = watch(folder("games"), () => {
    requestGallery();
  });

  let screen: RetroInputCanvas | null = null;
  let session: RetroSession | null = null;
  let starting: AbortController | null = null;
  let game: Game | null = null;
  view.handle.onTouchKey((kind, spec) => {
    if (spec.code === "Escape") {
      if (kind === "down" && game) void commands.games.run();
      return;
    }
    screen?.sendVirtualKey(kind, spec);
  });

  /** Ends the running console and removes its screen. */
  function clearScreen(invalidate = true): void {
    if (invalidate) loadRevision++;
    const controller = starting;
    starting = null;
    try {
      controller?.abort();
    } catch (error) {
      failures.push(error);
    }
    const previous = session;
    session = null;
    if (previous) disposeSession(previous);
    const previousScreen = screen;
    screen = null;
    if (!previousScreen) return;
    try {
      stage.remove(previousScreen);
    } catch (error) {
      failures.push(error);
    }
    try {
      previousScreen.dispose();
    } catch (error) {
      failures.push(error);
    }
  }

  /** A fresh screen filling the stage; its own resize reports carry its size
   *  to the session. */
  function newScreen(): Canvas {
    clearScreen(false);
    const next = new RetroInputCanvas()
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
      view.handle.setStatus("Choose a game");
    } else if (!game.started) {
      view.handle.setStatus(`Loading ${displayRomName(game.name)}…`);
    } else {
      const sys = systemDefinition(game.system);
      if (!sys) throw new Error("Retro running system is unavailable");
      const bits = [
        displayRomName(game.name),
        session ? `${sys.label} (${session.core})` : sys.label,
      ];
      if (game.paused) bits.push("Paused");
      if (game.muted) bits.push("Muted");
      view.handle.setStatus(bits.join(" — "));
    }
  }

  // Open ROM… is the desktop's document dialog: ROMs only, with the games
  // opened lately on its Recent tab.
  const roms: DocumentCfg = {
    app: "retro",
    appLabel: "Retro",
    fileIcon: "px-gamepad",
    canCreate: false,
    fileAccept: ROM_EXTS.map((extension) => `.${extension}`).join(","),
    get startFolder() {
      return folder("home");
    },
    open: async (path) => {
      if (!isLive()) return;
      const entry = await stat(path);
      if (isLive() && entry) await loadRom(entry);
    },
  };

  function loadRom(entryVal: unknown): Promise<void> {
    if (!isLive()) return Promise.resolve();
    return returned(load(entryVal));
  }
  async function load(entryVal: unknown): Promise<void> {
    const revision = ++loadRevision;
    const isCurrent = () => isLive() && revision === loadRevision;
    const entry = romEntry(entryVal);
    const name = entry.origName || entry.label || entry.name || "game";
    const system = systemForFilename(romFilename(entry));
    const definition = system ? systemDefinition(system) : undefined;
    if (!system || !definition) {
      await alertDialog(
        `“${displayRomName(name)}” isn’t a ROM Retro recognises. Supported: ` +
          Object.values(SYSTEMS)
            .map((s) => s.exts.map((e: string) => "." + e).join(" "))
            .join("  "),
        { parent: parentWindow, title: "Unknown ROM type" },
      );
      return;
    }
    let buf: ArrayBuffer;
    try {
      const path = entry.path;
      if (typeof path !== "string") throw new TypeError("Retro ROM has no file path");
      const blob = await readBlob(path);
      if (!isCurrent()) return;
      buf = await blob.arrayBuffer();
      if (!isCurrent()) return;
      const recentPath = entry.path;
      if (typeof recentPath === "string") noteDocumentRecent(roms, recentPath);
    } catch (e) {
      if (!isCurrent()) throw e;
      if (typeof entry.file === "string") {
        try {
          const response = await fetch(entry.file);
          if (!isCurrent()) return;
          if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
          buf = await response.arrayBuffer();
        } catch (fallbackError) {
          if (!isCurrent()) throw fallbackError;
          await alertDialog(
            `Couldn’t read “${displayRomName(name)}”: ${nativeRomString(fallbackError)}`,
            {
              parent: parentWindow,
              title: "Retro",
            },
          );
          return;
        }
      } else {
        const reason = e == null ? e : romEntry(e).message || e;
        await alertDialog(`Couldn’t read “${displayRomName(name)}”: ${nativeRomString(reason)}`, {
          parent: parentWindow,
          title: "Retro",
        });
        return;
      }
    }

    if (!isCurrent()) return;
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
        core: definition.core,
        rom: new Uint8Array(buf),
        fileName: romFilename(entry),
        parent: parentWindow,
        signal: controller.signal,
        onFailure: (message) => {
          if (!isCurrent() || game !== thisGame) return;
          view.handle.setStatus(`${displayRomName(thisGame.name)} — stopped: ${message}`);
        },
      });
      if (controller.signal.aborted || !isCurrent() || game !== thisGame) {
        if (running) disposeSession(running);
        return;
      }
      if (!running) {
        commands.games.run();
        return;
      }
      starting = null;
      session = running;
      thisGame.started = true;
      refreshStatus();
      updateButtons();
    } catch (error) {
      // The SDK's canceled-start/cleanup errors share no stable identity;
      // retain the existing canceled-start policy rather than guess by message.
      if (controller.signal.aborted || !isCurrent() || game !== thisGame) return;
      starting = null;
      view.handle.setStatus(`${displayRomName(thisGame.name)} — couldn’t start`);
      await alertDialog(
        `Couldn’t start “${displayRomName(name)}”: ${error instanceof Error ? error.message : nativeRomString(error)}`,
        {
          parent: parentWindow,
          title: "Retro",
        },
      );
    }
  }

  function openRomPicker(): Promise<void> {
    if (!isLive()) return Promise.resolve();
    return returned(chooseRom());
  }
  async function chooseRom(): Promise<void> {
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
    view.handle.setPlaying(!!game);
    commands.pause.label(game?.paused ? "Resume" : "Pause").icon(game?.paused ? "play" : "pause");
    commands.mute
      .label(game?.muted ? "Unmute" : "Mute")
      .icon(game?.muted ? "volume-x" : "volume-2");
  };
  commands.games.onRun(() => {
    if (!isLive()) return;
    clearScreen();
    game = null;
    gallery.display("flex");
    refreshStatus();
    updateButtons();
    return returned(refreshGallery());
  });
  commands.open.onRun(() => openRomPicker());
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
  commands.about.onRun(() => {
    if (!isLive()) return;
    return alertDialog(
      "Retro — multi-system console emulator.\n\n" +
        Object.values(SYSTEMS)
          .map((s) => `${s.label}: ${s.exts.map((e: string) => "." + e).join(" ")}`)
          .join("\n") +
        "\n\nPowered by libretro's cores: in a browser as EmulatorJS builds them, on Linux the system's own.",
      { parent: parentWindow, title: "About Retro" },
    );
  });

  refreshStatus();
  updateButtons();
  requestGallery();

  return {
    loadRom,
    openRomPicker,
    teardown(): Promise<void> {
      if (teardownCompletion) return teardownCompletion;
      const settle: { resolve?: () => void; reject?: (error: unknown) => void } = {};
      const receipt = new Promise<void>((resolve, reject) => {
        settle.resolve = resolve;
        settle.reject = reject;
      });
      teardownCompletion = receipt;
      const resolve = settle.resolve,
        reject = settle.reject;
      if (!resolve || !reject) throw new Error("Retro teardown was not initialized");
      disposed = true;
      galleryRevision++;
      try {
        gamesWatch.cancel();
      } catch (error) {
        failures.push(error);
      }
      clearScreen();
      game = null;
      const settled = async () => {
        await Promise.resolve();
        while (returnedJobs.size) await Promise.allSettled(returnedJobs);
        await retirement.settled();
      };
      settled().then(
        () => {
          if (failures.length === 1) reject(failures[0]);
          else if (failures.length) reject(new AggregateError(failures, "Retro teardown failed"));
          else resolve();
        },
        (error: unknown) => {
          if (failures.length)
            reject(
              new AggregateError([...failures, error], "Retro teardown and retirement failed"),
            );
          else reject(error);
        },
      );
      return receipt;
    },
  };
}
