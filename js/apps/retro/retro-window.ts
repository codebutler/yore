// retro-window.ts — the driver for Retro (the multi-system console emulator).
// The toolkit view (view.ts) builds the menubar (File / Emulation / Help) +
// statusbar chrome and hands this file the retained stage Box; this file owns
// the launch view and a fresh retained ContentFrame per ROM (EmulatorJS can't
// hot-swap), driven entirely through WebView's same-origin message channel.
//
// DOM-FREE (#627 Phase 3 §5): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage, launch view, and frame are direct retained
// Widget composition. The renderer privately owns iframe creation/removal and
// verifies both origin and source window before delivering a message value to
// ContentFrame. player.ts (the GUEST half, running inside the iframe as its own
// compilation root) remains registered independently in tsconfig.drivers.json
// and shares its postMessage/remote-fetch guard with flash/player.ts.

import { alertDialog } from "../../dialog.ts";
import { pickPath } from "../../file-picker.ts";
import { readBlob, stat } from "../../vfs/index.ts";
import { entryFilename } from "../../file-handlers.ts";
import { SYSTEMS, systemForFilename } from "./manifest.ts";
import {
  Box,
  ContentFrame,
  Icon,
  Span,
  hexColor as hex,
  rgbColor as rgb,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import type { WebViewMessage } from "../../../sdk/platform/renderer/types.ts";

// One row of manifest.js's SYSTEMS table (checkJs:false — typed at the seam).
interface SystemDef {
  label: string;
  core: string;
  exts: string[];
}

function isMessageRecord(
  value: WebViewMessage,
): value is { readonly [key: string]: WebViewMessage } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof ArrayBuffer)
  );
}

// The sdk/gui/menu.ts `MenuItem` shape this driver produces, restated
// locally (a structural subset) so this DOM driver stays independent of an
// app-facing import per the driver-file convention.
export interface RetroMenuItem {
  label?: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
  indicator?: "check" | "radio";
  current?: boolean;
}

const RECENT_KEY = "yore.retro.recent";
const MAX_RECENT = 8;

// No-DOM app code (tsconfig.nodom.json's webworker lib has no `localStorage`),
// so the global is read through a minimal structural cast — same pattern as
// executor/wine/terminal's stores — rather than `any`.
const g = globalThis as {
  localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
};

function loadRecents(): string[] {
  try {
    const v = JSON.parse(g.localStorage?.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((p: unknown) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecents(paths: string[]): void {
  try {
    g.localStorage?.setItem(RECENT_KEY, JSON.stringify(paths.slice(0, MAX_RECENT)));
  } catch {
    // Quota / private mode — recents are a nicety, not state.
  }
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
  fileMenuItems(): RetroMenuItem[];
  emulationMenuItems(): RetroMenuItem[];
  helpMenuItems(): RetroMenuItem[];
  teardown(): void;
}

export function createRetroDriver(
  container: Box,
  parentWindow: Window,
  sink: RetroSink,
): RetroDriver {
  const stage = new Box().relative().fill();

  // Build the launch view (no cartridge) inside the stage.
  const launch = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .color(hex("#9a9a9a"))
    .noSelect();
  const list = new Box().m(0).mT(14).p(0).size(14).align("center");
  for (const sys of Object.values(SYSTEMS) as SystemDef[]) {
    list.child(
      new Box()
        .marginY(2)
        .children([
          new Span(`${sys.label} `),
          new Span(sys.exts.map((e: string) => "." + e).join(" ")).color(hex("#6e6e6e")),
        ]),
    );
  }
  launch.children([
    new Icon("gamepad")
      .w(48)
      .h(48)
      .bg(rgb(85, 85, 85)),
    new Span("No cartridge loaded").size(20).color(hex("#c8c8c8")),
    new Span("File > Open ROM… to start a game").size(15),
    list,
  ]);
  stage.child(launch);
  container.child(stage);

  let frame: ContentFrame | null = null;
  let game: Game | null = null;

  function clearFrame(): void {
    if (!frame) return;
    stage.remove(frame);
    frame.dispose();
    frame = null;
  }

  function bootFrame(src: string, onMessage: (message: WebViewMessage) => void): ContentFrame {
    clearFrame();
    const next = new ContentFrame()
      .absolute()
      .inset(0)
      .fill()
      .noBorder()
      .display("block")
      .onMessage(onMessage)
      .src(src);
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

  function post(msg: WebViewMessage): void {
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
        { title: "Unknown ROM type" },
      );
      return;
    }
    let buf: ArrayBuffer;
    try {
      buf = await (await readBlob(entry.path)).arrayBuffer();
    } catch (e) {
      alertDialog(
        `Couldn’t read “${name}”: ${String((e as { message?: unknown } | null)?.message || e)}`,
        { title: "Retro" },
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
    const thisFrame = bootFrame("js/apps/retro/player.html", (data) => {
      if (!isMessageRecord(data)) return;
      if (data.type === "player-ready") {
        thisFrame.postMessage(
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
    const path = await pickPath({
      title: "Open ROM",
      mode: "file",
      startPath: "/Home",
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
      alertDialog(`“${path}” is gone — removed from Recent ROMs.`, { title: "Retro" });
      return;
    }
    await loadRom(entry);
  }

  function fileMenuItems(): RetroMenuItem[] {
    const items: RetroMenuItem[] = [{ label: "Open ROM…", action: () => void openRomPicker() }];
    const recents = loadRecents();
    if (recents.length) {
      items.push({ separator: true });
      for (const p of recents) {
        items.push({ label: p.split("/").pop(), action: () => void openRecent(p) });
      }
      items.push({ separator: true });
      items.push({ label: "Clear Recent ROMs", action: () => saveRecents([]) });
    }
    return items;
  }

  function emulationMenuItems(): RetroMenuItem[] {
    const running = !!game?.started;
    return [
      {
        label: game?.paused ? "Resume" : "Pause",
        disabled: !running,
        action: () => {
          if (!game) return;
          game.paused = !game.paused;
          post({ cmd: game.paused ? "pause" : "resume" });
          refreshStatus();
        },
      },
      {
        label: "Reset",
        disabled: !running,
        action: () => {
          if (!game) return;
          game.paused = false;
          post({ cmd: "reset" });
          refreshStatus();
        },
      },
      { separator: true },
      {
        label: "Save State",
        disabled: !running,
        action: () => post({ cmd: "save-state", slot: 1 }),
      },
      {
        label: "Load State",
        disabled: !running,
        action: () => post({ cmd: "load-state", slot: 1 }),
      },
      { separator: true },
      {
        label: "Mute",
        indicator: "check",
        current: !!game?.muted,
        disabled: !running,
        action: () => {
          if (!game) return;
          game.muted = !game.muted;
          post({ cmd: "set-muted", muted: game.muted });
          refreshStatus();
        },
      },
    ];
  }

  function helpMenuItems(): RetroMenuItem[] {
    return [
      {
        label: "About Retro",
        action: () =>
          alertDialog(
            "Retro — multi-system console emulator.\n\n" +
              (Object.values(SYSTEMS) as SystemDef[])
                .map((s) => `${s.label}: ${s.exts.map((e: string) => "." + e).join(" ")}`)
                .join("\n") +
              "\n\nPowered by EmulatorJS + libretro cores (vendored).",
            { title: "About Retro" },
          ),
      },
    ];
  }

  refreshStatus();

  return {
    loadRom,
    openRomPicker,
    fileMenuItems,
    emulationMenuItems,
    helpMenuItems,
    teardown(): void {
      clearFrame();
      game = null;
    },
  };
}
