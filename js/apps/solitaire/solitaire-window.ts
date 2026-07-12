// solitaire-window.ts — the DOM-owning driver for Solitaire. The toolkit view
// (view.ts) builds the menu strip (game buttons + difficulty + stats + undo +
// new + mute) and hands this file the empty board host element (via
// Widget.hostEl); everything genuinely DOM — the felt board, every card/pile,
// the pointer/drag interaction, and the lifetime-stats popover — lives here or
// inside the game modules (games/*.js, unchanged). Same seam as cam/machines/
// burst: a typed .ts driver reached from index.ts. DOM-typed: checked with the
// real `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it
// from the no-DOM gate), zero `any`. Menu wiring, keyboard shortcuts, and reactive chrome
// state stay in index.ts/view.ts; this file owns game load/undo/persist/mute
// and the difficulty selector, mirroring the classic index.js.

import * as klondike from "./games/klondike.js";
import * as freecell from "./games/freecell.js";
import * as spider from "./games/spider.js";
import * as pyramid from "./games/pyramid.js";
import { makeHistory } from "../../card-engine/history.js";
import { isMuted, setMuted, play as sfx } from "../../card-engine/sfx.js";
import {
  getMeta,
  setMeta,
  getState,
  setState,
  recordWin,
  recordLoss,
} from "../../card-engine/persist.js";
import { notify } from "../../notify.js";
import { GAME_ORDER, GAME_LABELS, isGameId, cycleDifficulty, formatStatsValue } from "./store.ts";

// Structural slice of a games/*.js module + its mounted handle (checkJs:false).
interface GameHandle {
  serialize(): unknown;
  unmount(): void;
  newGame(): void;
  canUndo?(): boolean;
  undo?(): boolean;
  getDifficulty?(): number;
  setDifficulty?(n: number): void;
}
interface GameModule {
  MIN_W?: number;
  MIN_H?: number;
  mount(board: HTMLElement, ctx: GameCtx): GameHandle;
}
interface GameCtx {
  history: ReturnType<typeof makeHistory>;
  markDirty(): void;
  onWin(): void;
  onLose(): void;
  restore: unknown;
}

const GAMES: Record<string, GameModule> = {
  klondike,
  freecell,
  spider,
  pyramid,
} as unknown as Record<string, GameModule>;

// The classic style.css board rules, verbatim minus the `.solitaire-app`/
// `.solitaire-menu*` chrome (now toolkit widgets). The felt gradient lived on
// `.solitaire-app` (the whole window) in the classic app; here it moves to the
// toolkit Window's bg (view.ts), so `.solitaire-board` keeps only position/
// overflow/padding. The card/pile/stats/pyramid class names are produced by the
// game modules + card-engine, so the sheet travels with the driver. Adopted
// into the shadow root, WeakSet-guarded against a re-show re-adopting.
const SOLITAIRE_CSS = `
.solitaire-board {
  position: relative;
  flex: 0 0 auto;
  overflow: hidden;
  padding: 14px;
  box-sizing: content-box;
}
.pile {
  position: absolute;
  box-sizing: border-box;
  border: 1px dashed rgb(var(--c-accent) / 0.35);
  border-radius: 4px;
  background: rgb(var(--c-accent) / 0.03);
}
.pile.pile-trick { border: none; background: transparent; }
.pile.pile-hand { border: none; background: transparent; }
.pile-label {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: 'VT323', monospace;
  font-size: 26px;
  color: rgb(var(--c-fg) / 0.35);
  pointer-events: none;
}
.card {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid rgb(20 30 60 / 0.55);
  border-radius: 4px;
  background: #fdfdfb;
  cursor: var(--cursor-pointer);
  font-family: 'Geist Mono', 'VT323', monospace;
  font-weight: 500;
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  transition: box-shadow 0.12s ease;
  touch-action: none;
}
.solitaire-board .pile { touch-action: none; }
.card.red    { color: #b8202a; }
.card.black  { color: #0d0f1a; }
.card.dragging { box-shadow: 0 6px 14px rgb(0 0 0 / 0.35); cursor: var(--cursor-grabbing); }
.card.selected { outline: 2px solid rgb(var(--c-accent) / 1); outline-offset: 1px; }
.card.covered { cursor: var(--cursor-default); }
@media (prefers-color-scheme: dark) {
  .card { background: #efeee8; border-color: rgb(220 230 245 / 0.4); }
  .card.red { color: #c63a44; }
  .card.black { color: #0d0f1a; }
}
.card-corner {
  position: absolute;
  font-size: 11px;
  line-height: 1.05;
  text-align: center;
  white-space: pre-line;
  font-weight: 700;
  padding: 2px 3px 0;
}
.card-corner.tl { top: 0; left: 0; }
.card-corner.br { bottom: 0; right: 0; transform: rotate(180deg); transform-origin: center; }
.card-pip {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28px;
  pointer-events: none;
}
.card.down { background: transparent; }
.card.down .card-back {
  position: absolute;
  inset: 2px;
  background:
    repeating-linear-gradient(45deg,
      rgb(var(--c-accent) / 0.55) 0 4px,
      rgb(var(--c-accent) / 0.85) 4px 8px),
    repeating-linear-gradient(-45deg,
      rgb(var(--c-accent) / 0.0) 0 6px,
      rgb(var(--c-accent) / 0.18) 6px 12px),
    rgb(var(--c-accent) / 0.6);
  border-radius: 3px;
}
.solitaire-stats-panel {
  position: absolute;
  top: 38px;
  right: 8px;
  z-index: 1000;
  min-width: 200px;
  padding: 8px 10px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  box-shadow: 0 4px 12px rgb(0 0 0 / 0.25);
  font-family: 'VT323', monospace;
  font-size: 15px;
  color: rgb(var(--c-fg));
}
.solitaire-stats-title {
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.7);
  margin-bottom: 4px;
}
.solitaire-stats-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 0;
}
.solitaire-stats-name { color: rgb(var(--c-fg) / 0.85); }
.solitaire-stats-val  { color: rgb(var(--c-fg)); font-feature-settings: "tnum"; }
.pyramid-status {
  font-family: 'VT323', monospace;
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.9);
  pointer-events: none;
}
`;

const adoptedRoots = new WeakSet<Node>();
function adoptSheet(rootNode: ShadowRoot | Document | null): void {
  if (!rootNode || adoptedRoots.has(rootNode)) return;
  adoptedRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(SOLITAIRE_CSS);
  rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
}

export interface SolitaireChromeState {
  activeGame: string;
  canUndo: boolean;
  /** Spider's suit count (1/2/4) when Spider is active, else null (button hidden). */
  difficulty: number | null;
}

export interface SolitaireDriverOpts {
  onChrome(state: SolitaireChromeState): void;
}

export interface SolitaireDriver {
  boot(): void;
  selectGame(id: string): void;
  newGame(): void;
  undo(): void;
  cycleDifficulty(): void;
  toggleMute(): boolean;
  isMuted(): boolean;
  toggleStats(): void;
  unmount(): void;
}

// Mount the Solitaire board into `host` (the empty board Box handed over by the
// view) and return the driver. Mirrors the classic index.js wireUp.
export function createSolitaireDriver(host: unknown, opts: SolitaireDriverOpts): SolitaireDriver {
  const board = host as HTMLElement;
  const root = board.getRootNode() as ShadowRoot | Document | null;
  adoptSheet(root);
  board.className = "solitaire-board";

  let activeGameId: string | null = null;
  let activeHandle: GameHandle | null = null;
  let resumeToast: (() => void) | null = null;

  // Stats popover — appended to the shadow root (like the classic app) so the
  // adopted sheet reaches it and it floats over the board.
  const statsPanel = document.createElement("div");
  statsPanel.className = "solitaire-stats-panel";
  statsPanel.hidden = true;
  if (root && root.appendChild) root.appendChild(statsPanel);

  function difficultyFor(): number | null {
    if (activeGameId === "spider" && activeHandle?.getDifficulty)
      return activeHandle.getDifficulty();
    return null;
  }

  function refreshChrome(): void {
    opts.onChrome({
      activeGame: activeGameId ?? "",
      canUndo: !!(activeHandle && activeHandle.canUndo && activeHandle.canUndo()),
      difficulty: difficultyFor(),
    });
    if (!statsPanel.hidden) renderStatsPanel();
  }

  function makeCtx(gameId: string): GameCtx {
    return {
      history: makeHistory(200),
      markDirty(): void {
        saveActive();
        refreshChrome();
      },
      onWin(): void {
        recordWin(gameId);
        if (!statsPanel.hidden) renderStatsPanel();
      },
      onLose(): void {
        recordLoss(gameId);
        if (!statsPanel.hidden) renderStatsPanel();
      },
      restore: getState(gameId),
    };
  }

  function saveActive(): void {
    if (!activeHandle || !activeGameId) return;
    try {
      setState(activeGameId, activeHandle.serialize());
    } catch (e) {
      console.warn("[solitaire] serialize failed:", e);
    }
  }

  function loadGame(gameId: string): void {
    if (!GAMES[gameId]) return;
    if (activeHandle) {
      try {
        activeHandle.unmount();
      } catch {
        /* ignore */
      }
      activeHandle = null;
    }
    activeGameId = gameId;
    setMeta({ lastGame: gameId });
    const mod = GAMES[gameId];
    const min = mod.MIN_W && mod.MIN_H ? { w: mod.MIN_W, h: mod.MIN_H } : { w: 600, h: 460 };
    board.style.width = min.w + "px";
    board.style.height = min.h + "px";
    const ctx = makeCtx(gameId);
    const wasRestored = !!ctx.restore;
    activeHandle = mod.mount(board, ctx);
    if (wasRestored) showResumeToast();
    refreshChrome();
  }

  function showResumeToast(): void {
    dismissResumeToast();
    resumeToast = notify("Resumed last game", {
      timeout: 5000,
      actions: [
        {
          label: "New deal",
          onClick: (): void => {
            if (activeHandle) {
              activeHandle.newGame();
              saveActive();
              refreshChrome();
            }
          },
        },
      ],
    });
  }
  function dismissResumeToast(): void {
    if (resumeToast) {
      resumeToast();
      resumeToast = null;
    }
  }

  function renderStatsPanel(): void {
    const meta = getMeta();
    const stats = meta.stats || {};
    statsPanel.replaceChildren();
    const title = document.createElement("div");
    title.className = "solitaire-stats-title";
    title.textContent = "Lifetime stats";
    statsPanel.appendChild(title);
    for (const id of GAME_ORDER) {
      const row = document.createElement("div");
      row.className = "solitaire-stats-row";
      const name = document.createElement("span");
      name.className = "solitaire-stats-name";
      name.textContent = GAME_LABELS[id];
      const val = document.createElement("span");
      val.className = "solitaire-stats-val";
      val.textContent = formatStatsValue(stats[id]);
      row.appendChild(name);
      row.appendChild(val);
      statsPanel.appendChild(row);
    }
  }

  return {
    boot(): void {
      const meta = getMeta();
      loadGame(isGameId(meta.lastGame) ? meta.lastGame : "klondike");
    },
    selectGame(id: string): void {
      if (!GAMES[id] || id === activeGameId) return;
      dismissResumeToast();
      saveActive();
      loadGame(id);
    },
    newGame(): void {
      if (!activeHandle) return;
      dismissResumeToast();
      activeHandle.newGame();
      saveActive();
      refreshChrome();
      sfx("deal");
    },
    undo(): void {
      if (!activeHandle) return;
      if (activeHandle.undo && activeHandle.undo()) {
        saveActive();
        refreshChrome();
      }
    },
    cycleDifficulty(): void {
      if (activeGameId !== "spider" || !activeHandle?.setDifficulty) return;
      activeHandle.setDifficulty(cycleDifficulty(activeHandle.getDifficulty!()));
      saveActive();
      refreshChrome();
    },
    toggleMute(): boolean {
      setMuted(!isMuted());
      return isMuted();
    },
    isMuted(): boolean {
      return isMuted();
    },
    toggleStats(): void {
      if (statsPanel.hidden) {
        renderStatsPanel();
        statsPanel.hidden = false;
        // Dismiss on the next outside pointerdown. e.target retargets to the
        // shadow host at the document level, so walk the composed path.
        setTimeout(() => {
          const off = (ev: Event): void => {
            const path = ev.composedPath();
            // Ignore clicks inside the panel or on the trophy toggle (tagged by
            // the view) — the trophy's own click handles closing.
            if (
              path.includes(statsPanel) ||
              path.some((n) => (n as Element | null)?.classList?.contains?.("solitaire-stats-btn"))
            )
              return;
            statsPanel.hidden = true;
            document.removeEventListener("pointerdown", off, true);
          };
          document.addEventListener("pointerdown", off, true);
        }, 0);
      } else {
        statsPanel.hidden = true;
      }
    },
    unmount(): void {
      dismissResumeToast();
      try {
        activeHandle?.unmount?.();
      } catch {
        /* ignore */
      }
      activeHandle = null;
      activeGameId = null;
      try {
        statsPanel.remove();
      } catch {
        /* ignore */
      }
    },
  };
}
