// ClassiCube — the open-source Minecraft Classic engine (classicube.net),
// compiled to WebAssembly and vendored under vendor/classicube/. Single
// yore-window that boots into ClassiCube's launcher; Singleplayer generates a
// voxel world you can build in. Worlds and settings are ordinary files in
// /Home/Library/ClassiCube (the engine session seeds them into the client and
// writes its saves back).
//
// This is a fully retained sdk/gui app. engine.ts composes EngineSurface into
// the view; the shell's "classicube" engine session (sdk/lib/classicube.ts)
// runs the client in its own worker on every renderer.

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
      onShow: () => {
        boot();
      },
      onQuit: () => {
        teardown();
      },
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
    onQuit() {
      teardown();
      return app.onQuit();
    },
  };
}
