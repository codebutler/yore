// Mines windowed entry. Solid minefield filling the window.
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
import { importCss } from "../../css-import.ts";
// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");
import { createGame } from "./game.ts";
import { createEl, type El } from "../../../sdk/platform/dom.ts";

const TITLE = "Mines";
const APP_ID = "mines-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let mineValEl: El | null = null;
  let timerValEl: El | null = null;
  let stateEl: El | null = null;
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
    mineValEl = null;
    timerValEl = null;
    stateEl = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (mineValEl) mineValEl.text(String(state.remaining).padStart(3, "0"));
    if (timerValEl) timerValEl.text(String(state.seconds).padStart(3, "0"));
    if (stateEl) {
      stateEl.text(state.phase === "won" ? "CLEARED" : state.phase === "lost" ? "BOOM" : "");
    }
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  // A labelled statusbar stat: `<span class="mines-stat"><icon> <val></span>`.
  // The bare space between icon and value is the visual gap (`.mines-stat` has
  // no CSS of its own) — kept as an explicit space span so it survives.
  function stat(icon: string): { el: El; val: El } {
    const el = createEl("span");
    el.addClass("mines-stat");
    const iconEl = createEl("span");
    iconEl.addClass("px-icon");
    iconEl.addClass(icon);
    const gap = createEl("span");
    gap.text(" ");
    const val = createEl("span");
    val.addClass("mines-stat-val");
    val.text("000");
    el.append(iconEl);
    el.append(gap);
    el.append(val);
    return { el, val };
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = buildToyShell();

    const restartBtn = createEl("button");
    restartBtn.addClass("yore-toolbar-btn");
    restartBtn.text("New Game");
    toolbar.append(restartBtn);

    const mine = stat("px-bomb");
    mineValEl = mine.val;
    const timer = stat("px-clock");
    timerValEl = timer.val;
    stateEl = createEl("span");
    stateEl.text("");
    const spacer = createEl("span");
    spacer.addClass("spacer");
    statusbar.append(mine.el);
    statusbar.append(timer.el);
    statusbar.append(spacer);
    statusbar.append(stateEl);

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
    // 40px game cells — 640×480 gives 16×12 = 192 cells (~23 mines).

    restartBtn.on("click", () => game?.restart());

    host = makeWindowedHost({ area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
