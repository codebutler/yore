// Solitaire — classic patience card games (Klondike, FreeCell, Spider,
// Pyramid) on the sdk/gui toolkit. Fully DOM-free (#627 Phase 4): the four
// game modules are pure rule modules over the CardTable widget the view
// builds; this file owns the game lifecycle — load/switch/persist, undo,
// mute, the Spider difficulty cycle, the lifetime-stats popover state, and
// the resume toast. (The old solitaire-window.ts DOM driver is absorbed —
// the widget owns every element.)

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { notify } from "../../sdk/system/notify.ts";
import { makeHistory } from "../../sdk/lib/cards/history.ts";
import { isMuted, setMuted, play as sfx } from "../../sdk/lib/cards/sfx.ts";
import {
  getMeta,
  setMeta,
  getState,
  setState,
  recordWin,
  recordLoss,
} from "../../sdk/lib/cards/persist.ts";
import { GAME_ORDER, GAME_LABELS, isGameId, cycleDifficulty, formatStatsValue } from "./store.ts";
import { buildSolitaireView, type SolitaireView, type StatsRow } from "./view.ts";
import * as klondike from "./games/klondike.ts";
import * as freecell from "./games/freecell.ts";
import * as spider from "./games/spider.ts";
import * as pyramid from "./games/pyramid.ts";
import type { GameCtx, GameHandle, GameModule } from "./games/types.ts";

// Keyed by plain string (not GameId) to match how it's indexed below —
// `loadGame`/`selectGame` take arbitrary ids from persisted meta/scripting,
// not just the known GameId set.
const GAMES: Record<string, GameModule> = {
  klondike,
  freecell,
  spider,
  pyramid,
};

export function create(context: AppFactoryContext) {
  let view: SolitaireView | null = null;
  let activeGameId: string | null = null;
  let activeHandle: GameHandle | null = null;
  let resumeToast: (() => void) | null = null;

  function statsRows(): StatsRow[] {
    const stats = getMeta().stats || {};
    return GAME_ORDER.map((id) => ({
      name: GAME_LABELS[id],
      value: formatStatsValue(stats[id] as Parameters<typeof formatStatsValue>[0]),
    }));
  }

  function difficultyFor(): number | null {
    if (activeGameId === "spider" && activeHandle?.getDifficulty)
      return activeHandle.getDifficulty();
    return null;
  }

  function refreshChrome(): void {
    if (!view) return;
    view.setActiveGame(activeGameId ?? "");
    view.setCanUndo(!!(activeHandle && activeHandle.canUndo && activeHandle.canUndo()));
    view.setDifficulty(difficultyFor());
    if (view.isStatsVisible()) view.setStatsRows(statsRows());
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
        if (view?.isStatsVisible()) view.setStatsRows(statsRows());
      },
      onLose(): void {
        recordLoss(gameId);
        if (view?.isStatsVisible()) view.setStatsRows(statsRows());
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
    if (!view || !GAMES[gameId]) return;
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
    view.table.w(min.w).h(min.h);
    const ctx = makeCtx(gameId);
    const wasRestored = !!ctx.restore;
    activeHandle = mod.mount(view.table, ctx);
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

  return toolkitApp<SolitaireView>(
    context,
    {
      app: "solitaire",
      title: "Solitaire",
      label: "Solitaire",
      singleton: true,
      minimized: true,
      minWidth: 480,
      minHeight: 400,
      width: 640,
      height: 620,
    },
    (window) => {
      view = buildSolitaireView(window, {
        onSelectGame: (id) => {
          if (!GAMES[id] || id === activeGameId) return;
          dismissResumeToast();
          saveActive();
          loadGame(id);
        },
        onNew: () => {
          if (!activeHandle) return;
          dismissResumeToast();
          activeHandle.newGame();
          saveActive();
          refreshChrome();
          sfx("deal");
        },
        onUndo: () => {
          if (!activeHandle) return;
          if (activeHandle.undo && activeHandle.undo()) {
            saveActive();
            refreshChrome();
          }
        },
        onToggleMute: () => {
          setMuted(!isMuted());
          return isMuted();
        },
        onStats: () => {
          if (!view) return;
          if (view.isStatsVisible()) {
            view.setStatsVisible(false);
          } else {
            view.setStatsRows(statsRows());
            view.setStatsVisible(true);
          }
        },
        onDifficulty: () => {
          if (activeGameId !== "spider" || !activeHandle?.setDifficulty) return;
          activeHandle.setDifficulty(cycleDifficulty(activeHandle.getDifficulty!()));
          saveActive();
          refreshChrome();
        },
      });
      const meta = getMeta();
      loadGame(isGameId(meta.lastGame) ? meta.lastGame : "klondike");
      view.setMuted(isMuted());
      return view;
    },
    {
      onQuit: (v) => {
        dismissResumeToast();
        try {
          activeHandle?.unmount?.();
        } catch {
          /* ignore */
        }
        activeHandle = null;
        activeGameId = null;
        v.setStatsVisible(false);
        v.dispose();
        view = null;
      },
    },
  );
}
