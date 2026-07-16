// Mines windowed entry. Solid minefield filling the window.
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
// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");
import { createGame as createGameRaw } from "./game.js";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

const TITLE = "Mines";
const APP_ID = "mines-app";

export function create() {
  let win: HTMLElement | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let mineCountEl: HTMLElement | null = null;
  let timerEl: HTMLElement | null = null;
  let stateEl: HTMLElement | null = null;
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
    mineCountEl = null;
    timerEl = null;
    stateEl = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (mineCountEl) {
      const v = mineCountEl.querySelector(".mines-stat-val");
      if (v) v.textContent = String(state.remaining).padStart(3, "0");
    }
    if (timerEl) {
      const v = timerEl.querySelector(".mines-stat-val");
      if (v) v.textContent = String(state.seconds).padStart(3, "0");
    }
    if (stateEl) {
      stateEl.textContent =
        state.phase === "won" ? "CLEARED" : state.phase === "lost" ? "BOOM" : "";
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
    toolbar.append(restartBtn);

    mineCountEl = document.createElement("span");
    mineCountEl.className = "mines-stat";
    const mineIcon = document.createElement("span");
    mineIcon.className = "px-icon px-bomb";
    const mineVal = document.createElement("span");
    mineVal.className = "mines-stat-val";
    mineVal.textContent = "000";
    mineCountEl.append(mineIcon, " ", mineVal);
    timerEl = document.createElement("span");
    timerEl.className = "mines-stat";
    const clockIcon = document.createElement("span");
    clockIcon.className = "px-icon px-clock";
    const timerVal = document.createElement("span");
    timerVal.className = "mines-stat-val";
    timerVal.textContent = "000";
    timerEl.append(clockIcon, " ", timerVal);
    stateEl = document.createElement("span");
    stateEl.textContent = "";
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    statusbar.append(mineCountEl, timerEl, spacer, stateEl);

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
    // 40px game cells — 640×480 gives 16×12 = 192 cells (~23 mines).

    restartBtn.addEventListener("click", () => game?.restart());

    host = ToyShell.makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
