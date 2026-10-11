import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { Window } from "../../../gui/toolkit.ts";
import { activityProp, setMusic } from "./activity.ts";
import { installGameActivityObserver } from "./game-activity.ts";

test("owned activity observer preserves game selection and music, ignores minimized/closed windows, and stops on disposal", () => {
  activityProp.set({ music: null, game: null });
  const callbacks = new Set<() => void>();
  const host = recordingEnvironment();
  const make = (app: string) => {
    const win = new Window();
    host.environment.mount(win);
    return win.configure({ app });
  };
  const normal = make("normal");
  const game = make("game");
  const beta = make("beta");
  const wallpaper = make("wallpaper");
  let windows = [normal, wallpaper, game, beta];
  const off = installGameActivityObserver({
    appsById: {
      normal: { label: "Normal", kind: "app" },
      game: { label: "Game", category: "game" },
      beta: { label: "Beta", category: "game-beta" },
      wallpaper: { label: "Wallpaper", kind: "wallpaper", category: "wallpaper" },
    },
    listSemanticWindows: () => windows,
    onWindowsChanged: (callback) => {
      callbacks.add(callback);
      return () => {
        callbacks.delete(callback);
      };
    },
  });
  const emit = () => {
    for (const callback of callbacks) callback();
  };
  try {
    setMusic({ title: "Track" });
    emit();
    expect(activityProp.get()).toEqual({
      music: { title: "Track" },
      game: { id: "game", label: "Game" },
    });
    const unchanged = activityProp.get();
    emit();
    expect(activityProp.get()).toBe(unchanged);
    game.applyFrameState({ minimized: true });
    emit();
    expect(activityProp.get().game?.id).toBe("beta");
    beta.applyFrameState({ closed: true });
    emit();
    expect(activityProp.get().game).toBeNull();
    beta.applyFrameState({ closed: false });
    windows = [normal, wallpaper];
    emit();
    expect(activityProp.get().game).toBeNull();
    const late = [...callbacks][0];
    off();
    off();
    expect(callbacks.size).toBe(0);
    windows = [beta];
    late();
    expect(activityProp.get().game).toBeNull();
    expect(activityProp.get().music).toEqual({ title: "Track" });
  } finally {
    off();
    for (const win of [normal, game, beta, wallpaper]) win.dispose();
    host.environment.dispose();
    activityProp.set({ music: null, game: null });
  }
});
