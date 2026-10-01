import { getProc } from "../../sdk/system/apps.ts";
// ClassiCube — the open-source Minecraft Classic engine (classicube.net),
// compiled to WebAssembly and vendored under vendor/classicube/. Single
// yore-window that boots into ClassiCube's launcher; Singleplayer generates a
// voxel world you can build in. Worlds + settings persist to IndexedDB inside
// the engine (CCFS) — ClassiCube uses its own filesystem, not emscripten's
// MEMFS, so there's no VFS mirror here.
//
// This is a fully retained sdk/gui app. engine.ts composes EngineSurface into
// the view; sdk/platform/vendors/classicube.ts owns all native engine details.
//
// Only one classic-glue SDL/emscripten engine — DOOM/ScummVM/TIC-80/
// ClassiCube — can run at a time (they share emscripten's window globals).
// The EngineSurface claims that slot when the engine starts and tells the
// user to quit the other one when it is taken.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildClassicubeView, type ClassicubeView } from "./view.ts";
import { createClassicubeDriver, type ClassicubeDriver } from "./engine.ts";

export function create(context: AppFactoryContext) {
  let view: ClassicubeView | null = null;
  let driver: ClassicubeDriver | null = null;

  const app = toolkitApp<ClassicubeView>(
    context,
    {
      app: "classicube",
      title: "ClassiCube",
      singleton: true,
      width: 860,
      height: 560,
      minWidth: 420,
      minHeight: 320,
    },
    (window) => {
      view = buildClassicubeView(window);
      driver = createClassicubeDriver(view.screenHost, {
        onStatus: (text) => {
          if (text) view?.statusText.set(text);
        },
        onReady: () => view?.state.set("ready"),
        onError: (message) => {
          view?.state.set("error");
          view?.statusText.set("ClassiCube failed to start: " + message.replace(/^Error:\s*/, ""));
        },
        // The surface itself says which engine to quit (and the desktop
        // alerts): take the loading panel down so it is not said twice.
        onBusy: () => view?.state.set("ready"),
      });
      return view;
    },
    {
      onShow: () => boot(),
      onQuit: () => teardown(),
    },
  );

  // Boot the wasm host into the view's stage (no-op when already running).
  // engine.ts is DOM-free
  // itself (dynamically imported so the two modules load independently);
  // its exports are re-typed through `ClassicubeEngineModule` here since a
  // dynamic `import()` result is otherwise `any`.
  function boot(): void {
    if (!view || !driver) return;
    view.state.set("idle");
    view.statusText.set("Loading ClassiCube…");
    driver.boot();
  }

  function teardown(): void {
    driver?.teardown();
    driver = null;
    view = null;
  }

  return {
    ...app,
    // Tear the engine down unconditionally on quit. toolkitApp's own onQuit
    // gates the hook on appWindows() being non-empty, but the registry has
    // usually removed the singleton window by the time onQuit runs — so the
    // engine (and the emulator slot) would leak, blocking the next launch.
    // ClassiCube is a singleton with one engine, so an unconditional teardown
    // is correct.
    onQuit(): void {
      teardown();
      app.onQuit();
    },
  };
}
