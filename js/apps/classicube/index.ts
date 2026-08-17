// ClassiCube — the open-source Minecraft Classic engine (classicube.net),
// compiled to WebAssembly and vendored under vendor/classicube/. Single
// yore-window that boots into ClassiCube's launcher; Singleplayer generates a
// voxel world you can build in. Worlds + settings persist to IndexedDB inside
// the engine (CCFS) — ClassiCube uses its own filesystem, not emscripten's
// MEMFS, so there's no VFS mirror here.
//
// This is a sdk/gui toolkit app: index.ts (lifecycle, DOM-free) + view.ts (the
// window UI, DOM-free) + engine.ts (the wasm host, ALSO DOM-free — it drives
// the DOM only through sdk/platform/engine-host.ts and the existing host boundary
// handles, checked by the same no-DOM gate as this file — see its own
// header). index.ts treats the view's `screenHost` as an opaque value and
// hands it straight to engine.ts through the local `ClassicubeEngineModule`
// structural type below (host typed `unknown`, matching view.ts's opaque
// `screenHost`; the dynamic `import("./engine.ts")` result is re-typed
// through this structural shape since a dynamic import can't itself express
// "same DOM-free contract, checked independently").
//
// The app holds the shared emscripten emulator slot (only one classic-glue
// SDL/emscripten engine — DOOM/ScummVM/TIC-80/ClassiCube — can run at a time;
// they share emscripten's window globals). The slot is claimed SYNCHRONOUSLY
// at the top of show(), before any await, so two near-simultaneous launches
// can't both boot an engine.

import { toolkitApp } from "../../gui-app.ts";
import { alertDialog } from "../../dialog.ts";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.ts";
import { buildClassicubeView, type ClassicubeView } from "./view.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

// Structural shape of engine.ts as consumed from this DOM-free file — a
// dynamic `import("./engine.ts")` result is typed `any` by TS, so this
// structural interface is what keeps the call sites below type-checked;
// `host` is `Host`, matching view.ts's opaque `screenHost` and engine.ts's
// own `BootEngineOptions`.
interface ClassicubeEngineModule {
  getInstance(): unknown;
  bootEngine(opts: { host: Host; onStatus?: (text: string) => void }): Promise<unknown>;
  shutdownEngine(): Promise<void>;
}

export function create() {
  let view: ClassicubeView | null = null;

  const app = toolkitApp<ClassicubeView>(
    {
      app: "classicube",
      title: "ClassiCube",
      singleton: true,
      width: 860,
      height: 560,
      minWidth: 420,
      minHeight: 320,
    },
    (chrome) => {
      view = buildClassicubeView(chrome);
      return view;
    },
    {
      onShow: () => void boot(),
      onQuit: () => void teardown(),
    },
  );

  // Boot the wasm host into the view's stage (no-op when already running). The
  // slot is already held (claimed in show() below). engine.ts is DOM-free
  // itself (dynamically imported so the two modules load independently);
  // its exports are re-typed through `ClassicubeEngineModule` here since a
  // dynamic `import()` result is otherwise `any`.
  async function boot(): Promise<void> {
    if (!view) return;
    const engine = (await import("./engine.ts")) as unknown as ClassicubeEngineModule;
    if (engine.getInstance()) return; // already running (re-show)

    const v = view;
    v.state.set("idle");
    v.statusText.set("Loading ClassiCube…");
    try {
      await engine.bootEngine({
        host: v.screenHost,
        onStatus: (t: string) => {
          if (t) v.statusText.set(t);
        },
      });
      v.state.set("ready");
    } catch (err) {
      console.warn("[classicube] boot failed:", err);
      const msg = (err as { message?: string } | undefined)?.message ?? err;
      v.state.set("error");
      v.statusText.set("ClassiCube failed to start: " + msg);
      releaseSlot("classicube");
    }
  }

  async function teardown(): Promise<void> {
    const engine = await import("./engine.ts").catch(() => null);
    try {
      await engine?.shutdownEngine();
    } catch (e) {
      console.warn("[classicube] teardown failed:", e);
    }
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
      void teardown();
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
            { title: "Can't start ClassiCube", parent: null },
          );
          return;
        }
        throw e;
      }
      await app.show();
    },
  };
}
