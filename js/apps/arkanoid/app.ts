// Arkanoid windowed entry. No desktop windows to use as bricks — the
// game generates its own brick grid inside the cb-window.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`. Not
// a toolkit app — it drives cb-window/toy-shell directly, same shape as the
// other 7 toy games (see js/lib/toy-shell-types.ts for the shared cast seam).

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import * as ToyShellRaw from "../../lib/toy-shell.js";
import type {
  CreateGameFn,
  ToyGameHandle,
  ToyGameState,
  ToyHost,
  ToyShellModule,
} from "../../lib/toy-shell-types.ts";
import { importCss } from "../../css-import.js";
import { createGame as createGameRaw } from "./game.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

const TITLE = "Arkanoid";
const APP_ID = "arkanoid-app";

export function create() {
  let win: HTMLElement | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: HTMLElement | null = null;
  let pauseBtn: HTMLButtonElement | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID) as unknown as HTMLElement | null;
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show(): Promise<void> {
    await ensureMounted();
    showWindowGroup(win);
    if (!game && host) {
      game = createGame(host, { bricks: true, onState: applyState });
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
    scoreEl = null;
    pauseBtn = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (scoreEl) scoreEl.textContent = "SCORE " + state.score;
    if (pauseBtn) {
      pauseBtn.textContent =
        state.phase === "gameover" ? "New Game" : state.paused ? "Resume" : "Pause";
    }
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
    pauseBtn = document.createElement("button");
    pauseBtn.className = "cb-toolbar-btn";
    pauseBtn.textContent = "Pause";
    toolbar.append(restartBtn, pauseBtn);

    scoreEl = document.createElement("span");
    scoreEl.textContent = "SCORE 0";
    statusbar.appendChild(scoreEl);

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
    pauseBtn.addEventListener("click", () => game?.togglePause?.());

    host = ToyShell.makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
