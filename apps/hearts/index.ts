// Hearts — single-game windowed app on the sdk/gui toolkit. Fully DOM-free
// (#627 Phase 4): hearts.ts is a pure rule module over the CardTable widget
// the view builds (the old hearts-window.ts DOM driver is absorbed); this
// file wires the game to the view's overlay window and owns persistence.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { makeHistory } from "../../sdk/lib/cards/history.ts";
import { play as sfx } from "../../sdk/lib/cards/sfx.ts";
import { getState, setState, recordWin, recordLoss } from "../../sdk/lib/cards/persist.ts";
import { GAME_ID, muted, toggleMuted } from "./store.ts";
import * as hearts from "./hearts.ts";
import { buildHeartsView, type HeartsView } from "./view.ts";

export function create(context: AppFactoryContext) {
  let view: HeartsView | null = null;
  let handle: hearts.HeartsHandle | null = null;

  function saveState(): void {
    if (!handle) return;
    try {
      setState(GAME_ID, handle.serialize());
    } catch (e) {
      console.warn("[hearts] serialize failed:", e);
    }
  }

  return toolkitApp<HeartsView>(
    context,
    {
      app: "hearts",
      title: "Hearts",
      label: "Hearts",
      singleton: true,
      minimized: true,
      minWidth: 480,
      minHeight: 380,
      width: 768,
      height: 600,
    },
    (window) => {
      view = buildHeartsView(window, {
        onNew: () => {
          if (!handle) return;
          handle.newGame();
          saveState();
          sfx("deal");
        },
        onToggleMute: () => toggleMuted(),
        onPassClick: () => handle?.passClick(),
        onNewMatch: () => {
          view?.hideMatchOver();
          handle?.newGame();
          saveState();
        },
      });
      view.table.w(hearts.MIN_W).h(hearts.MIN_H);
      handle = hearts.mount(
        view.table,
        {
          history: makeHistory(200),
          markDirty: () => saveState(),
          onWin: () => recordWin(GAME_ID),
          onLose: () => recordLoss(GAME_ID),
          restore: getState(GAME_ID),
        },
        {
          setPassVisible: (on) => view?.setPassVisible(on),
          setPassEnabled: (on) => view?.setPassEnabled(on),
          setScoreRows: (rows) => view?.setScoreRows(rows),
          showMatchOver: (rows) => view?.showMatchOver(rows),
        },
      );
      view.setMuted(muted());
      return view;
    },
    {
      onQuit: (v) => {
        handle?.unmount();
        handle = null;
        v.dispose();
        view = null;
      },
    },
  );
}
