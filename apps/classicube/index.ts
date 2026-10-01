import { getProc } from "../../sdk/system/apps.ts";
// ClassiCube — the open-source Minecraft Classic engine (classicube.net),
// compiled to WebAssembly and vendored under vendor/classicube/. Single
// yore-window that boots into ClassiCube's launcher; Singleplayer generates a
// voxel world you can build in. Worlds + settings persist to IndexedDB inside
// the engine (CCFS) — ClassiCube uses its own filesystem, not emscripten's
// MEMFS, so there's no VFS mirror here.
//
// This is a fully retained sdk/gui app. engine.ts composes EngineSurface into
// the view; sdk/platform/renderer/dom/vendors/classicube.ts owns all native engine details.
//
// The app holds the shared emscripten emulator slot (only one classic-glue
// SDL/emscripten engine — DOOM/ScummVM/TIC-80/ClassiCube — can run at a time;
// they share emscripten's window globals). The slot is claimed SYNCHRONOUSLY
// at the top of show(), before any await, so two near-simultaneous launches
// can't both boot an engine.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { acquireSlot, EngineBusyError } from "../../sdk/lib/emscripten.ts";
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
      });
      return view;
    },
    {
      onShow: () => boot(),
      onQuit: () => teardown(),
    },
  );

  // Boot the wasm host into the view's stage (no-op when already running). The
  // slot is already held (claimed in show() below). engine.ts is DOM-free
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
    async show(): Promise<void> {
      // Claim the emulator slot SYNCHRONOUSLY (before any await). No-op if we
      // already hold it (re-show of the running engine); throws EngineBusyError
      // if another engine holds it.
      try {
        acquireSlot("classicube", "ClassiCube");
      } catch (e) {
        if (e instanceof EngineBusyError) {
          await alertDialog(
            `Only one game engine can run at a time. Quit ${e.holderLabel} first.`,
            { title: "Can't start ClassiCube", parent: null, signal: getProc("classicube").signal },
          );
          return;
        }
        throw e;
      }
      await app.show();
    },
  };
}
