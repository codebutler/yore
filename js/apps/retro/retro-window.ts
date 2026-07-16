// retro-window.ts — the DOM-owning driver for Retro (the multi-system console
// emulator). The toolkit view (view.ts) builds the menubar (File / Emulation /
// Help) + statusbar chrome and hands this file the empty stage host via
// `.hostEl()`; everything genuinely DOM — the launch view, the per-game
// EmulatorJS iframe (player.html, swapped in fresh per ROM since EmulatorJS can't
// hot-swap), the postMessage handshake, and the recents/menu logic — lives here.
// Same seam as tuxracer-window.ts: a typed `.ts` driver reached from index.ts.
// DOM-typed: checked with the real `dom` lib by tsconfig.drivers.json (whose
// `files` list also exempts it from the no-DOM gate), zero `any` — the
// `.hostEl()` element is cast once at entry. player.ts is a separate DOM-typed
// driver in its own right (it's loaded as a module script by player.html and
// reads EmulatorJS's window globals) — registered independently in
// tsconfig.drivers.json since it's a standalone compilation root, not reached
// via import from this file.

import { alertDialog } from "../../dialog.js";
import { pickPath } from "../../file-picker.js";
import { readBlob, stat } from "../../vfs/index.js";
import { entryFilename } from "../../file-handlers.js";
import { SYSTEMS, systemForFilename } from "./manifest.js";
import { WINDOW_SEL } from "../../window-manager/window-el.js";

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

const RECENT_KEY = "cb.retro.recent";
const MAX_RECENT = 8;

function loadRecents(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((p: unknown) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecents(paths: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(paths.slice(0, MAX_RECENT)));
  } catch {
    // Quota / private mode — recents are a nicety, not state.
  }
}

// The classic style.css stage/launch/frame rules, verbatim (bare selectors — the
// shadow root is the scope). The stage host itself is styled by the view; these
// cover the launch view + the per-game iframe.
const STAGE_CSS = `
.retro-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.retro-launch {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: #9a9a9a;
  user-select: none;
}
.retro-launch[hidden] { display: none; }
.retro-launch-glyph {
  width: 48px;
  height: 48px;
  background-color: #555;
}
.retro-launch-title {
  font-size: 20px;
  color: #c8c8c8;
}
.retro-launch-hint {
  font-size: 15px;
}
.retro-launch-systems {
  margin: 14px 0 0;
  padding: 0;
  list-style: none;
  font-size: 14px;
  text-align: center;
}
.retro-launch-systems li {
  margin: 2px 0;
}
.retro-launch-systems .retro-sys-exts {
  color: #6e6e6e;
}
`;

const styledRoots = new WeakSet<Node>();
function ensureStyles(rootNode: ShadowRoot | Document | null): void {
  if (!rootNode || styledRoots.has(rootNode)) return;
  styledRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  rootNode.adoptedStyleSheets = [...(rootNode.adoptedStyleSheets || []), sheet];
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

export function createRetroDriver(host: unknown, sink: RetroSink): RetroDriver {
  const stage = host as HTMLElement;
  ensureStyles(stage.getRootNode() as ShadowRoot | Document | null);

  // Build the launch view (no cartridge) inside the stage.
  const launch = document.createElement("div");
  launch.className = "retro-launch";
  const glyph = document.createElement("span");
  glyph.className = "px-icon px-gamepad retro-launch-glyph";
  const title = document.createElement("div");
  title.className = "retro-launch-title";
  title.textContent = "No cartridge loaded";
  const hint = document.createElement("div");
  hint.className = "retro-launch-hint";
  hint.textContent = "File > Open ROM… to start a game";
  const list = document.createElement("ul");
  list.className = "retro-launch-systems";
  for (const sys of Object.values(SYSTEMS) as SystemDef[]) {
    const li = document.createElement("li");
    li.append(`${sys.label} `);
    const exts = document.createElement("span");
    exts.className = "retro-sys-exts";
    exts.textContent = sys.exts.map((e: string) => "." + e).join(" ");
    li.append(exts);
    list.append(li);
  }
  launch.append(glyph, title, hint, list);
  stage.append(launch);

  let frame: HTMLIFrameElement | null = null;
  let game: Game | null = null;
  let onMessage: ((e: MessageEvent) => void) | null = null;

  function getWin(): HTMLElement | null {
    // Resolve the light-DOM cb-window from the shadow-hosted stage: the stage's
    // root node is the shadow root, whose .host is cb-body (light DOM).
    return (stage.getRootNode() as ShadowRoot | null)?.host?.closest?.(WINDOW_SEL) ?? null;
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

  function post(msg: unknown, transfer?: Transferable[]): void {
    frame?.contentWindow?.postMessage(msg, location.origin, transfer || []);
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
    launch.setAttribute("hidden", "");
    frame?.remove();
    frame = document.createElement("iframe");
    frame.className = "retro-frame";
    frame.src = "js/apps/retro/player.html";
    const myFrame = frame;
    stage.append(frame);

    game = { name, system, started: false, paused: false, muted: false };
    refreshStatus();
    if (entry.path) rememberRecent(entry.path);

    // The handshake (player-ready → load → game-started) is per-iframe: a fresh
    // listener per load, the old one (bound to the replaced frame's
    // contentWindow) is dropped.
    if (onMessage) window.removeEventListener("message", onMessage);
    const thisGame = game;
    onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin) return;
      if (e.source !== myFrame.contentWindow) return;
      if (e.data?.type === "player-ready") {
        myFrame.contentWindow!.postMessage(
          { cmd: "load", core: thisGame.system, name: thisGame.name, rom: buf },
          location.origin,
          [buf],
        );
      } else if (e.data?.type === "game-started") {
        thisGame.started = true;
        refreshStatus();
      }
    };
    window.addEventListener("message", onMessage);
  }

  async function openRomPicker(): Promise<void> {
    const path = await pickPath({
      title: "Open ROM",
      mode: "file",
      startPath: "/Home",
      okLabel: "Open",
      parent: getWin(),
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
      if (onMessage) window.removeEventListener("message", onMessage);
      onMessage = null;
      frame?.remove();
      frame = null;
      game = null;
    },
  };
}
