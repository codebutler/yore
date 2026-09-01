// retro-window.ts — the driver for Retro (the multi-system console emulator).
// The toolkit view (view.ts) builds the menubar (File / Emulation / Help) +
// statusbar chrome and hands this file the empty stage Box;
// this file owns the launch view and the per-game EmulatorJS iframe (loaded
// fresh per ROM — EmulatorJS can't hot-swap) driven entirely over
// postMessage.
//
// DOM-FREE (#627 Phase 3 §5): checked with the no-DOM lib by
// tsconfig.nodom.json. Its stage and launch view are direct Widget composition.
// The iframe itself —
// element creation, mount/removal, and the postMessage handshake's origin +
// source-window verification — is owned by `sdk/platform/iframe-host.ts`'s
// `PlayerFrameHost`, the new "ContentFrame/iframe" platform capability this
// file and flash-window.ts are the first consumers of (design docs live in
// that module's header + the epic's capability-hosts spec §5). player.ts (the
// GUEST half, running inside the iframe as its own compilation root) is a
// separate DOM-typed driver in its own right — registered independently in
// tsconfig.drivers.json — but now shares its postMessage/remote-fetch-guard
// plumbing with the same platform module.

import { alertDialog } from "../../dialog.ts";
import { pickPath } from "../../file-picker.ts";
import { readBlob, stat } from "../../vfs/index.ts";
import { entryFilename } from "../../file-handlers.ts";
import { SYSTEMS, systemForFilename } from "./manifest.ts";
import { Box, Icon, Span, rHex, rRgb } from "../../../sdk/gui/toolkit.ts";
import { adoptElementWhenRooted, elementWindow } from "../../../sdk/platform/dom.ts";
import { createPlayerFrameHost, type FramePost } from "../../../sdk/platform/iframe-host.ts";

// One row of manifest.js's SYSTEMS table (checkJs:false — typed at the seam).
interface SystemDef {
  label: string;
  core: string;
  exts: string[];
}

// The sdk/gui/menu.ts `MenuItem` shape this driver produces, restated
// locally (a structural subset) so this DOM driver stays independent of an
// app-facing import per the driver-file convention.
export interface RetroMenuItem {
  label?: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
  indicator?: string;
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

// The iframe is created inside the platform frame host, so its one placement
// rule remains at that DOM-owner boundary. The app-owned stage is all Widgets.
const STAGE_CSS = `
.retro-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
`;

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

export function createRetroDriver(container: Box, sink: RetroSink): RetroDriver {
  const stage = new Box().relative().fill();
  const stageElement = stage.__deprecated_el;
  adoptElementWhenRooted(stageElement, STAGE_CSS);

  // Build the launch view (no cartridge) inside the stage.
  const launch = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(6)
    .color("#9a9a9a")
    .noSelect();
  const list = new Box().m("14px 0 0").p(0).size(14).align("center");
  for (const sys of Object.values(SYSTEMS) as SystemDef[]) {
    list.child(
      new Box()
        .mY(2)
        .children([
          new Span(`${sys.label} `),
          new Span(sys.exts.map((e: string) => "." + e).join(" ")).color(rHex("#6e6e6e")),
        ]),
    );
  }
  launch.children([
    new Icon("gamepad")
      .w(48)
      .h(48)
      .bg(rRgb(85, 85, 85)),
    new Span("No cartridge loaded").size(20).color(rHex("#c8c8c8")),
    new Span("File > Open ROM… to start a game").size(15),
    list,
  ]);
  stage.child(launch);
  container.child(stage);

  const frames = createPlayerFrameHost(stageElement, "retro-frame");
  let framePost: FramePost | null = null;
  let game: Game | null = null;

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

  function post(msg: unknown): void {
    framePost?.post(msg);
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

    // The handshake (player-ready → load → game-started) is scoped per boot
    // by the frame host itself: a stale callback from a replaced iframe can
    // never fire again (see PlayerFrameHost.boot's doc comment).
    const thisGame = game;
    framePost = frames.boot("js/apps/retro/player.html", (data) => {
      const msg = data as { type?: string } | null;
      if (msg?.type === "player-ready") {
        framePost?.post({ cmd: "load", core: thisGame.system, name: thisGame.name, rom: buf }, [
          buf,
        ]);
      } else if (msg?.type === "game-started") {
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
      parent: elementWindow(stageElement),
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
      frames.teardown();
      framePost = null;
      game = null;
    },
  };
}
