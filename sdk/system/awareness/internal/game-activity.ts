import { activityProp } from "./activity.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import type { Dispose } from "../../../std/signal.ts";

/** The existing game-window observer, explicitly owned by a desktop session. */
export function installGameActivityObserver({
  appsById,
  listSemanticWindows,
  onWindowsChanged,
}: {
  appsById: Readonly<
    Record<string, { label: string; category?: string; kind?: string } | undefined>
  >;
  listSemanticWindows: () => Window[];
  onWindowsChanged: (callback: () => void) => Dispose;
}): Dispose {
  // Game detection: any non-minimized window whose app entry sits in the
  // 'game' or 'game-beta' listing categories. Includes the windowed game
  // twins (snake-app etc.) and Egg — anything under /Apps/Games (+ /Beta).
  // Fullscreen game wallpapers (kind:'game', category:'wallpaper') don't
  // count: there's no window for them, and they're a different "mode".
  function detectGame(): { id: string; label: string } | null {
    for (const win of listSemanticWindows()) {
      const state = windowSystem(win).frameState();
      if (state.minimized || state.closed) continue;
      const id = win.app();
      if (!id) continue;
      const entry = appsById[id] as { label: string; kind?: string; category?: string } | undefined;
      const cat = entry && (entry.category || entry.kind);
      if (cat === "game" || cat === "game-beta") {
        return { id, label: entry!.label };
      }
    }
    return null;
  }

  function gamesEqual(
    a: { id: string; label?: string } | null,
    b: { id: string; label?: string } | null,
  ) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.id === b.id;
  }

  let active = true;
  const off = onWindowsChanged(() => {
    if (!active) return;
    const cur = activityProp.get();
    const next = detectGame();
    if (gamesEqual(next, cur.game)) return;
    activityProp.set({ ...cur, game: next });
  });

  return () => {
    if (!active) return;
    active = false;
    off();
  };
}
