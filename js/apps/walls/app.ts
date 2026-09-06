// Walls windowed entry. Bare interior — balls bounce in the rectangle
// of the yore-window with no external obstacles, just locked-walls and
// captured territory.
//
// DOM-free (#627 Phase 3 §2): checked with the no-DOM lib by
// tsconfig.nodom.json. Not a toolkit app — it drives yore-window/toy-shell
// directly, same shape as the other toy games (see js/lib/toy-shell-types.ts
// for the shared host contract). Every window handle this file touches is
// opaque (`unknown`) — it never unwraps one itself.

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { isWindowMinimized } from "../../window-manager/window-el.ts";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.ts";
import type { ToyGameHandle, ToyGameState, ToyHost } from "../../lib/toy-shell-types.ts";
import { Spacer, Span, ToolButton } from "../../../sdk/gui/toolkit.ts";
import { createGame } from "./game.ts";

const TITLE = "Walls";
const APP_ID = "walls-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let levelEl: Span | null = null;
  let coverageEl: Span | null = null;
  let livesEl: Span | null = null;
  let dirBtn: ToolButton | null = null;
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

    const restartBtn = new ToolButton("New Game").onClick(() => game?.restart());
    dirBtn = new ToolButton("DIR ↕")
      .tooltip("Toggle wall direction (Space)")
      .onClick(() => game?.toggleDirection?.());
    toolbar.child(restartBtn).child(dirBtn);

    levelEl = new Span("LV 1");
    coverageEl = new Span("0% / 75%");
    livesEl = new Span("LIVES 3");
    statusbar.child(levelEl).child(coverageEl).child(new Spacer()).child(livesEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      minWidth: 360,
      minHeight: 320,
      width: 640,
      height: 480,
      body: wrapper,
    });

    host = makeWindowedHost({ area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
