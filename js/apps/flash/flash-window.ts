// flash-window.ts — the DOM-owning driver for Flash. The toolkit view
// (view.ts) builds the menubar (File / Movie / Help) + statusbar chrome and
// hands this file the empty stage host via `.hostEl()`; everything genuinely
// DOM — the launch view, the per-movie Ruffle iframe (player.html, swapped in
// fresh per movie since Ruffle can't hot-swap), the postMessage handshake,
// and the recents/menu logic — lives here. Same seam as retro-window.ts. DOM-
// typed: checked with the real `dom` lib by tsconfig.drivers.json (whose
// `files` list also exempts it from the no-DOM gate), zero `any` — the
// `.hostEl()` element is cast once at entry. player.js stays a classic .js
// script (it's loaded by player.html and reads Ruffle's window globals).

import { alertDialog } from "../../dialog.js";
import { pickPath } from "../../file-picker.js";
import { readBlob, stat } from "../../vfs/index.js";
import { entryFilename } from "../../file-handlers.js";
import { WINDOW_SEL } from "../../window-manager/window-el.js";

const MOVIE_EXTS = ["swf", "spl"];

// The js/menu.js item shape this driver produces (menus are .js — untyped).
export interface FlashMenuItem {
  label?: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
  indicator?: string;
  current?: boolean;
}

const RECENT_KEY = "cb.flash.recent";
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

function isMovieFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return MOVIE_EXTS.some((e) => lower.endsWith("." + e));
}

// The classic style.css stage/launch/frame rules, verbatim (bare selectors —
// the shadow root is the scope). The stage host itself is styled by the
// view; these cover the launch view + the per-movie iframe.
const STAGE_CSS = `
.flash-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.flash-launch {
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
.flash-launch[hidden] { display: none; }
.flash-launch-glyph {
  width: 48px;
  height: 48px;
  background-color: #555;
}
.flash-launch-title {
  font-size: 20px;
  color: #c8c8c8;
}
.flash-launch-hint {
  font-size: 15px;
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

interface Movie {
  name: string;
  started: boolean;
}

export interface FlashSink {
  setStatus(text: string): void;
}

export interface FlashDriver {
  loadMovie(entry: unknown): Promise<void>;
  openMoviePicker(): Promise<void>;
  fileMenuItems(): FlashMenuItem[];
  movieMenuItems(): FlashMenuItem[];
  helpMenuItems(): FlashMenuItem[];
  teardown(): void;
}

export function createFlashDriver(host: unknown, sink: FlashSink): FlashDriver {
  const stage = host as HTMLElement;
  ensureStyles(stage.getRootNode() as ShadowRoot | Document | null);

  // Build the launch view (no movie) inside the stage.
  const launch = document.createElement("div");
  launch.className = "flash-launch";
  const glyph = document.createElement("span");
  glyph.className = "px-icon px-zap flash-launch-glyph";
  const title = document.createElement("div");
  title.className = "flash-launch-title";
  title.textContent = "No movie loaded";
  const hint = document.createElement("div");
  hint.className = "flash-launch-hint";
  hint.textContent = "File > Open Movie… to start a .swf";
  launch.append(glyph, title, hint);
  stage.append(launch);

  let frame: HTMLIFrameElement | null = null;
  let movie: Movie | null = null;
  let onMessage: ((e: MessageEvent) => void) | null = null;

  function getWin(): HTMLElement | null {
    // Resolve the light-DOM cb-window from the shadow-hosted stage: the
    // stage's root node is the shadow root, whose .host is cb-body (light
    // DOM).
    return (stage.getRootNode() as ShadowRoot | null)?.host?.closest?.(WINDOW_SEL) ?? null;
  }

  function refreshStatus(): void {
    if (!movie) {
      sink.setStatus("No movie loaded");
    } else if (!movie.started) {
      sink.setStatus(`Loading ${movie.name}…`);
    } else {
      sink.setStatus(movie.name);
    }
  }

  function post(msg: unknown, transfer?: Transferable[]): void {
    frame?.contentWindow?.postMessage(msg, location.origin, transfer || []);
  }

  function rememberRecent(path: string): void {
    const rest = loadRecents().filter((p) => p !== path);
    saveRecents([path, ...rest]);
  }

  async function loadMovie(entryVal: unknown): Promise<void> {
    const entry = entryVal as {
      path: string;
      origName?: string;
      label?: string;
      name?: string;
    };
    const name = entry.origName || entry.label || entry.name || "movie";
    if (!isMovieFilename(entryFilename(entry))) {
      alertDialog(`“${name}” isn’t a Flash movie Flash recognises. Supported: .swf .spl`, {
        title: "Unknown movie type",
      });
      return;
    }
    let buf: ArrayBuffer;
    try {
      buf = await (await readBlob(entry.path)).arrayBuffer();
    } catch (e) {
      alertDialog(
        `Couldn’t read “${name}”: ${String((e as { message?: unknown } | null)?.message || e)}`,
        { title: "Flash" },
      );
      return;
    }

    // Fresh iframe per load — Ruffle can't reload a movie in place.
    launch.setAttribute("hidden", "");
    frame?.remove();
    frame = document.createElement("iframe");
    frame.className = "flash-frame";
    frame.src = "js/apps/flash/player.html";
    const myFrame = frame;
    stage.append(frame);

    movie = { name, started: false };
    refreshStatus();
    if (entry.path) rememberRecent(entry.path);

    // The handshake (player-ready → load → movie-started) is per-iframe: a
    // fresh listener per load, the old one (bound to the replaced frame's
    // contentWindow) is dropped.
    if (onMessage) window.removeEventListener("message", onMessage);
    const thisMovie = movie;
    onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin) return;
      if (e.source !== myFrame.contentWindow) return;
      if (e.data?.type === "player-ready") {
        myFrame.contentWindow!.postMessage(
          { cmd: "load", name: thisMovie.name, swf: buf },
          location.origin,
          [buf],
        );
      } else if (e.data?.type === "movie-started") {
        thisMovie.started = true;
        refreshStatus();
      } else if (e.data?.type === "movie-error") {
        alertDialog(String(e.data.message || "Ruffle couldn’t play this movie."), {
          title: "Flash",
        });
      }
    };
    window.addEventListener("message", onMessage);
  }

  async function openMoviePicker(): Promise<void> {
    const path = await pickPath({
      title: "Open Movie",
      mode: "file",
      startPath: "/Home",
      okLabel: "Open",
      parent: getWin(),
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
      // fall through to the missing-file handling below
    }
    if (!entry) {
      saveRecents(loadRecents().filter((p) => p !== path));
      alertDialog(`“${path}” is gone — removed from Recent Movies.`, { title: "Flash" });
      return;
    }
    await loadMovie(entry);
  }

  function fileMenuItems(): FlashMenuItem[] {
    const items: FlashMenuItem[] = [{ label: "Open Movie…", action: () => void openMoviePicker() }];
    const recents = loadRecents();
    if (recents.length) {
      items.push({ separator: true });
      for (const p of recents) {
        items.push({ label: p.split("/").pop(), action: () => void openRecent(p) });
      }
      items.push({ separator: true });
      items.push({ label: "Clear Recent Movies", action: () => saveRecents([]) });
    }
    return items;
  }

  function movieMenuItems(): FlashMenuItem[] {
    const running = !!movie?.started;
    return [
      { label: "Rewind", disabled: !running, action: () => post({ cmd: "rewind" }) },
      { label: "Play", disabled: !running, action: () => post({ cmd: "play" }) },
      { label: "Pause", disabled: !running, action: () => post({ cmd: "pause" }) },
    ];
  }

  function helpMenuItems(): FlashMenuItem[] {
    return [
      {
        label: "About Flash",
        action: () =>
          alertDialog(
            "Flash — plays .swf Flash movies and games.\n\n" +
              "Powered by Ruffle (vendored), a Flash Player emulator.",
            { title: "About Flash" },
          ),
      },
    ];
  }

  refreshStatus();

  return {
    loadMovie,
    openMoviePicker,
    fileMenuItems,
    movieMenuItems,
    helpMenuItems,
    teardown(): void {
      if (onMessage) window.removeEventListener("message", onMessage);
      onMessage = null;
      frame?.remove();
      frame = null;
      movie = null;
    },
  };
}
