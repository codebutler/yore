// Invaders windowed entry. No walls; bullets and bombs travel freely
// between the player and the alien fleet.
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
import { createEl, wrapEl, wrapUnknown, type El } from "../../../sdk/platform/dom.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

const TITLE = "Invaders";
const APP_ID = "invaders-app";

export function create() {
  let win: HTMLElement | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: El | null = null;
  let livesEl: El | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID);
    if (!w) return false;
    const winEl = wrapUnknown(w);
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
    livesEl = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (scoreEl) scoreEl.text("SCORE " + state.score);
    if (livesEl) livesEl.text("LIVES " + state.lives);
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
    wrapEl(toolbar).append(restartBtn);

    scoreEl = createEl("span");
    scoreEl.text("SCORE 0");
    livesEl = createEl("span");
    livesEl.text("LIVES 3");
    const spacer = createEl("span");
    spacer.addClass("spacer");
    wrapEl(statusbar).append(scoreEl);
    wrapEl(statusbar).append(spacer);
    wrapEl(statusbar).append(livesEl);

    win = (await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellSheet],
      minWidth: 360,
      minHeight: 360,
      width: 640,
      height: 480,
      body: wrapper,
    })) as unknown as HTMLElement;

    restartBtn.on("click", () => game?.restart());

    host = ToyShell.makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
