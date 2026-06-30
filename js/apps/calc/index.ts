// Calc — a four-function calculator built on the sdk/gui fluent widget toolkit.
//
// A normal pc app: it mounts a cb-window and hands the toolkit a WindowChrome
// (mount root + title + key routing) built from that window. All UI is declared
// with typed fluent widgets in ./calc.ts; there is no CSS in app code. The app
// is plain TypeScript — sw.js transpiles the .ts on fetch, no build step.
//
// Cross-app scripting: the manifest declares `press` / `display` / `clear`
// verbs; the create() instance exports the matching methods (app-dispatch.js
// calls mod[verb]). They drive the frontmost open window's engine, or a
// detached engine when none is open so scripts work headless.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { appWindows } from "../../app-registry.js";
import { mountCalc, Engine, dispatchKey } from "./calc.ts";
import type { WindowChrome } from "../../../sdk/gui/toolkit.ts";

interface CbWindow {
  setTitle(title: string): void;
  setKeyHandler(fn: (e: KeyboardEvent) => boolean | void): void;
}

// The cb-window element carries the per-window engine on `_calc` (mirrors the
// `_instance` convention) so the scriptable verbs can find it.
type CalcWindow = Element & { _calc?: Engine; dataset: DOMStringMap };

function badArgs(message: string): Error {
  const err = new Error(message);
  (err as Error & { code?: string }).code = "BAD_ARGS";
  return err;
}

export function create() {
  // The engine the scriptable verbs target: the active window's engine if it's
  // still open, else the frontmost open calc window's, else a detached engine
  // so scripting keeps working with no window open.
  let activeEngine: Engine | null = null;
  let scriptEngine: Engine | null = null;

  function targetEngine(): Engine {
    const wins = appWindows("calc") as CalcWindow[];
    if (activeEngine && wins.some((w) => w._calc === activeEngine && w.isConnected)) {
      return activeEngine;
    }
    for (let i = wins.length - 1; i >= 0; i--) {
      const eng = wins[i]._calc;
      if (eng) {
        activeEngine = eng;
        return eng;
      }
    }
    return (scriptEngine ||= new Engine());
  }

  function isVisible() {
    return appWindows("calc").some((w) => !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await mountWindow({
      app: "calc",
      title: "Calc",
      minimized: true,
      noResize: true,
      noMaximize: true,
      body: () => {
        const mount = document.createElement("div");
        mount.className = "calc-mount";
        return mount;
      },
      setup(win: CbWindow & CalcWindow, root: ParentNode) {
        const mount = root.querySelector(".calc-mount");
        if (!(mount instanceof HTMLElement)) return;
        const chrome: WindowChrome = {
          root: mount,
          setTitle: (title) => win.setTitle(title),
          onKey: (handler) =>
            win.setKeyHandler((e) =>
              handler({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey }),
            ),
        };
        const eng = mountCalc(chrome);
        win._calc = eng;
        activeEngine = eng;
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    for (const w of appWindows("calc")) hideWindowGroup(w);
  }

  // ── Scriptable verbs (cross-app scripting, see manifest.verbs) ──
  //   Calc.press({key: "2"})  Calc.press({key: "+"})  Calc.press({key: "="})
  //   Calc.display()  → "4"
  //   Calc.clear()
  function press(args?: { key?: unknown }) {
    const raw = args?.key;
    if (typeof raw !== "string" || raw.length === 0) {
      throw badArgs('Calc.press: arg "key" must be a non-empty string');
    }
    if (!dispatchKey(targetEngine(), raw)) {
      throw badArgs(`Calc.press: unrecognised key "${raw}"`);
    }
  }

  function display(): string {
    return targetEngine().display.get();
  }

  function clear(): void {
    targetEngine().clear();
  }

  return { show, hide, isVisible, press, display, clear };
}
