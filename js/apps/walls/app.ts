// Walls windowed entry. Bare interior — balls bounce in the rectangle
// of the cb-window with no external obstacles, just locked-walls and
// captured territory.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`. Not
// a toolkit app — it drives cb-window/toy-shell directly, same shape as the
// other 7 toy games (see js/lib/toy-shell-types.ts for the shared cast seam).

import { importCss } from "../../css-import.ts";
// The toy-shell layout (.toy-shell flex column + .toy-area canvas host)
// lives in lib/toy-shell.css. toy-shell.js adopts it into the *global*
// document, which doesn't cross into an isolated window's shadow root —
// so adopt it into this window's shadow root too via the manifest `styles`.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { tooltip } from "../../tooltip.ts";
import * as ToyShellRaw from "../../lib/toy-shell.ts";
import type {
  CreateGameFn,
  ToyGameHandle,
  ToyGameState,
  ToyHost,
  ToyShellModule,
} from "../../lib/toy-shell-types.ts";
import { createGame as createGameRaw } from "./game.ts";
import { createEl, wrapEl, type El } from "../../../sdk/platform/dom.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

const TITLE = "Walls";
const APP_ID = "walls-app";

export function create() {
  let win: El | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let levelEl: El | null = null;
  let coverageEl: El | null = null;
  let livesEl: El | null = null;
  let dirBtn: El | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID) as HTMLElement | null;
    return !!(w && !wrapEl(w).hasClass("minimized"));
  }

  async function show(): Promise<void> {
    await ensureMounted();
    showWindowGroup(win!.raw);
    if (!game && host) {
      game = createGame(host, { onState: applyState });
      host.requestQuit = () => hide();
    }
  }

  function hide(): void {
    if (win) hideWindowGroup(win.raw);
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
    if (levelEl) levelEl.text("LV " + state.level);
    if (coverageEl) coverageEl.text(state.coveragePct + "% / " + state.targetPct + "%");
    if (livesEl) livesEl.text("LIVES " + state.lives);
    if (dirBtn) dirBtn.text(state.direction === "v" ? "DIR ↕" : "DIR ↔");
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
    dirBtn = createEl("button");
    dirBtn.addClass("cb-toolbar-btn");
    tooltip(dirBtn.raw, "Toggle wall direction (Space)");
    dirBtn.text("DIR ↕");
    toolbar.append(restartBtn.raw, dirBtn.raw);

    levelEl = createEl("span");
    levelEl.text("LV 1");
    coverageEl = createEl("span");
    coverageEl.text("0% / 75%");
    livesEl = createEl("span");
    livesEl.text("LIVES 3");
    const spacer = createEl("span");
    spacer.addClass("spacer");
    statusbar.append(levelEl.raw, coverageEl.raw, spacer.raw, livesEl.raw);

    win = wrapEl(
      (await mountWindow({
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
      })) as HTMLElement,
    );

    restartBtn.on("click", () => game?.restart());
    dirBtn.on("click", () => game?.toggleDirection?.());

    host = ToyShell.makeWindowedHost({ root: area, win: win!.raw, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
