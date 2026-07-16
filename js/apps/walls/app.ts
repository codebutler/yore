// Walls windowed entry. Bare interior — balls bounce in the rectangle
// of the cb-window with no external obstacles, just locked-walls and
// captured territory.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`. Not
// a toolkit app — it drives cb-window/toy-shell directly, same shape as the
// other 7 toy games (see js/lib/toy-shell-types.ts for the shared cast seam).

import { importCss } from "../../css-import.js";
// The toy-shell layout (.toy-shell flex column + .toy-area canvas host)
// lives in lib/toy-shell.css. toy-shell.js adopts it into the *global*
// document, which doesn't cross into an isolated window's shadow root —
// so adopt it into this window's shadow root too via the manifest `styles`.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { tooltip } from "../../tooltip.js";
import * as ToyShellRaw from "../../lib/toy-shell.js";
import type {
  CreateGameFn,
  ToyGameHandle,
  ToyGameState,
  ToyHost,
  ToyShellModule,
} from "../../lib/toy-shell-types.ts";
import { createGame as createGameRaw } from "./game.js";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

const TITLE = "Walls";
const APP_ID = "walls-app";

export function create() {
  let win: HTMLElement | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let levelEl: HTMLElement | null = null;
  let coverageEl: HTMLElement | null = null;
  let livesEl: HTMLElement | null = null;
  let dirBtn: HTMLButtonElement | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID) as unknown as HTMLElement | null;
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show(): Promise<void> {
    await ensureMounted();
    showWindowGroup(win);
    if (!game && host) {
      game = createGame(host, { onState: applyState });
      host.requestQuit = () => hide();
    }
  }

  function hide(): void {
    if (win) hideWindowGroup(win);
  }

  function onQuit(): void {
    if (game) {
      game.destroy();
      game = null;
    }
    if (host) {
      host.teardown();
      host = null;
    }
    win = null;
    levelEl = coverageEl = livesEl = dirBtn = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (levelEl) levelEl.textContent = "LV " + state.level;
    if (coverageEl) coverageEl.textContent = state.coveragePct + "% / " + state.targetPct + "%";
    if (livesEl) livesEl.textContent = "LIVES " + state.lives;
    if (dirBtn) dirBtn.textContent = state.direction === "v" ? "DIR ↕" : "DIR ↔";
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = ToyShell.buildToyShell();

    const restartBtn = document.createElement("button");
    restartBtn.className = "cb-toolbar-btn";
    restartBtn.textContent = "New Game";
    dirBtn = document.createElement("button");
    dirBtn.className = "cb-toolbar-btn";
    tooltip(dirBtn, "Toggle wall direction (Space)");
    dirBtn.textContent = "DIR ↕";
    toolbar.append(restartBtn, dirBtn);

    levelEl = document.createElement("span");
    levelEl.textContent = "LV 1";
    coverageEl = document.createElement("span");
    coverageEl.textContent = "0% / 75%";
    livesEl = document.createElement("span");
    livesEl.textContent = "LIVES 3";
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    statusbar.append(levelEl, coverageEl, spacer, livesEl);

    win = (await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellSheet],
      minWidth: 360,
      minHeight: 320,
      width: 640,
      height: 480,
      body: wrapper,
    })) as unknown as HTMLElement;

    restartBtn.addEventListener("click", () => game?.restart());
    dirBtn.addEventListener("click", () => game?.toggleDirection?.());

    host = ToyShell.makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
