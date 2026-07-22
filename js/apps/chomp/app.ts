// Chomp windowed entry. No walls (empty obstacle set in app mode), so
// the whole window is one open arena.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`. Not
// a toolkit app — it drives cb-window/toy-shell directly, same shape as the
// other 7 toy games (see js/lib/toy-shell-types.ts for the shared cast seam).

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import * as ToyShellRaw from "../../lib/toy-shell.ts";
import type {
  CreateGameFn,
  ToyGameHandle,
  ToyGameState,
  ToyHost,
  ToyShellModule,
} from "../../lib/toy-shell-types.ts";
import { importCss } from "../../css-import.ts";
import { createGame as createGameRaw } from "./game.ts";
import { createEl, wrapEl, type El } from "../../../sdk/platform/dom.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

const TITLE = "Chomp";
const APP_ID = "chomp-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: El | null = null;
  let pauseBtn: El | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID) as unknown;
    if (!w) return false;
    const winEl = wrapEl(w as HTMLElement);
    return !winEl.hasClass("minimized");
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
    scoreEl = null;
    pauseBtn = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (scoreEl) scoreEl.text(state.score + " / " + state.total);
    if (pauseBtn) {
      pauseBtn.text(
        state.phase === "won"
          ? "Play Again"
          : state.phase === "gameover"
            ? "New Game"
            : state.paused
              ? "Resume"
              : "Pause",
      );
    }
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = ToyShell.buildToyShell();

    const restartBtn = createEl("button");
    restartBtn.addClass("cb-toolbar-btn");
    restartBtn.text("New Game");
    pauseBtn = createEl("button");
    pauseBtn.addClass("cb-toolbar-btn");
    pauseBtn.text("Pause");
    wrapEl(toolbar).append(restartBtn);
    wrapEl(toolbar).append(pauseBtn);

    scoreEl = createEl("span");
    scoreEl.text("0 / 0");
    wrapEl(statusbar).append(scoreEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellSheet],
      minWidth: 320,
      minHeight: 280,
      width: 640,
      height: 480,
      body: wrapper,
    });
    // Game cells are 40px — 640×480 gives a 16×12 playfield.

    restartBtn.on("click", () => game?.restart());
    pauseBtn.on("click", () => game?.togglePause?.());

    host = ToyShell.makeWindowedHost({
      root: area,
      win: win as HTMLElement,
      pointerEvents: "none",
    });
  }

  return { show, hide, isVisible, onQuit };
}
