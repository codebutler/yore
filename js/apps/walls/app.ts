// Walls windowed entry. Bare interior — balls bounce in the rectangle
// of the yore-window with no external obstacles, just locked-walls and
// captured territory.
//
// DOM-free (#627 Phase 3 §2): checked with the no-DOM lib by
// tsconfig.nodom.json. Not a toolkit app — it drives yore-window/toy-shell
// directly, same shape as the other toy games (see js/lib/toy-shell-types.ts
// for the shared host contract). Every window handle this file touches is
// opaque (`unknown`) — it never unwraps one itself.

import { importCss } from "../../css-import.ts";
// The toy-shell layout (.toy-shell flex column + .toy-area canvas host)
// lives in lib/toy-shell.ts. toy-shell.ts adopts it into the *global*
// document, which doesn't cross into an isolated window's shadow root —
// so adopt it into this window's shadow root too via the manifest `styles`.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { isWindowMinimized } from "../../window-manager/window-el.ts";
import { tooltip } from "../../tooltip.ts";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.ts";
import type { ToyGameHandle, ToyGameState, ToyHost } from "../../lib/toy-shell-types.ts";
import { createGame } from "./game.ts";
import { createEl, type El } from "../../../sdk/platform/dom.ts";

const TITLE = "Walls";
const APP_ID = "walls-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let levelEl: El | null = null;
  let coverageEl: El | null = null;
  let livesEl: El | null = null;
  let dirBtn: El | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID);
    return !!w && !isWindowMinimized(w);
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
    const { wrapper, toolbar, area, statusbar } = buildToyShell();

    const restartBtn = createEl("button");
    restartBtn.addClass("yore-toolbar-btn");
    restartBtn.text("New Game");
    dirBtn = createEl("button");
    dirBtn.addClass("yore-toolbar-btn");
    tooltip(dirBtn, "Toggle wall direction (Space)");
    dirBtn.text("DIR ↕");
    toolbar.append(restartBtn);
    toolbar.append(dirBtn);

    levelEl = createEl("span");
    levelEl.text("LV 1");
    coverageEl = createEl("span");
    coverageEl.text("0% / 75%");
    livesEl = createEl("span");
    livesEl.text("LIVES 3");
    const spacer = createEl("span");
    spacer.addClass("spacer");
    statusbar.append(levelEl);
    statusbar.append(coverageEl);
    statusbar.append(spacer);
    statusbar.append(livesEl);

    win = await mountWindow({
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
    });

    restartBtn.on("click", () => game?.restart());
    dirBtn.on("click", () => game?.toggleDirection?.());

    host = makeWindowedHost({ area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
