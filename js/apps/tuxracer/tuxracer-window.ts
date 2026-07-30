// tuxracer-window.ts — the DOM-owning driver for Tux Racer. The toolkit view
// (view.ts) builds the black stage host and hands it here via `.hostEl()`;
// everything that genuinely needs DOM — the WebGL game canvas, the HUD spans,
// the speedometer/touch-stick canvases, the loading overlay, the getElementById
// shim the engine needs, and the RAF-loop lifecycle — lives here. Same seam as
// cam/cam-window.ts + machines/screen-host.ts: a typed `.ts` driver reached from
// index.ts. DOM-typed driver: checked with the real `dom` lib by
// tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — the `.hostEl()` element arrives as `unknown` and is
// cast once at entry.
//
// The vendored TuxRacer.js WebGL2 engine (vendor/tuxracer/) resolves its DOM by
// element id (document.getElementById), which can't pierce the window's shadow
// root — so while booting we shim document.getElementById to resolve the game's
// ids against the shadow root, then restore it.

import { installCanvasRefocus } from "../../wasm-canvas.ts";

// The engine's DOM element ids (see the stage markup below).
const GAME_IDS = [
  "game-canvas",
  "game-speed-canvas",
  "game-touch-stick-canvas",
  "game-points",
  "game-time-minutes",
  "game-time-seconds",
  "game-time-deciseconds",
  "game-speed-text",
];

// The classic template.html stage, verbatim (ids/classes the engine expects).
const STAGE_HTML = `
  <div class="stage" id="game">
    <canvas id="game-canvas" class="game-canvas" tabindex="-1"></canvas>
    <div id="game-time-wrapper" class="hud-text">
      <img src="vendor/tuxracer/assets/hud/time.webp" class="hud-icon" alt="" />
      <span id="game-time-minutes">00</span>:<span id="game-time-seconds">00</span><span id="game-time-deciseconds">00</span>
    </div>
    <div id="game-points-wrapper" class="hud-text">
      <span id="game-points">000</span>
      <img src="vendor/tuxracer/assets/hud/herring.webp" class="hud-icon" alt="" />
    </div>
    <div id="game-speed-wrapper">
      <canvas id="game-speed-canvas"></canvas>
      <span id="game-speed-text" class="hud-text">000</span>
    </div>
    <canvas id="game-touch-stick-canvas"></canvas>
    <div class="loading-overlay"><span>Loading…</span></div>
  </div>`;

// The classic style.css, verbatim — the game's own stylesheet styles a
// light-DOM #game tree; since the engine runs inside this window's shadow root,
// the HUD rules are adopted here (bare selectors — the shadow is the scope).
const STAGE_CSS = `
yore-body { padding: 0; }
.stage {
  position: relative; width: 100%; height: 100%; background: #000;
  overflow: hidden; -webkit-user-select: none; user-select: none;
}
.game-canvas {
  display: block; position: absolute; inset: 0; width: 100%; height: 100%;
}
#game-touch-stick-canvas {
  display: block; position: absolute; inset: 0; width: 100%; height: 100%;
  pointer-events: auto;
}
.hud-text {
  font-family: Verdana, sans-serif; font-size: 2rem; font-weight: 700;
  color: #fff; -webkit-text-stroke: 0.1rem black;
}
.hud-icon { max-height: 2rem; max-width: 2rem; }
#game-points-wrapper { position: absolute; top: 5px; right: 5px; }
#game-time-wrapper { position: absolute; top: 5px; left: 5px; }
#game-time-wrapper *, #game-points-wrapper * { vertical-align: middle; }
#game-time-deciseconds {
  margin-left: 0.2rem; font-size: 1.1rem; font-weight: bolder;
  -webkit-text-stroke: 0.07rem black; vertical-align: text-top;
}
#game-speed-wrapper {
  position: absolute; bottom: 0; right: 0; width: 200px; height: 200px;
  display: flex; align-items: center; justify-content: center;
}
#game-speed-canvas { position: absolute; display: block; width: 100%; height: 100%; }
#game-speed-text { font-size: 3rem; -webkit-text-stroke: 0.15rem black; }
.loading-overlay {
  position: absolute; inset: 0; display: flex; align-items: center;
  justify-content: center; color: #fff; font-size: 1.5em; background: #69c; z-index: 1;
}
.loading-overlay[hidden] { display: none; }`;

// Adopt the stage CSS into the host's shadow root exactly once per root.
const styledRoots = new WeakSet<Node>();
function ensureStyles(host: HTMLElement): void {
  const root = host.getRootNode() as ShadowRoot | Document | null;
  if (!root || styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
}

export interface TuxRacerDriver {
  boot(): Promise<void>;
  teardown(): void;
}

export function createTuxRacerDriver(hostEl: unknown): TuxRacerDriver {
  const host = hostEl as HTMLElement;
  ensureStyles(host);
  host.innerHTML = STAGE_HTML;

  let gameHandle: { stop(): void } | null = null;
  let booting = false;
  let origGetElementById: typeof document.getElementById | null = null;

  function installIdShim(): void {
    origGetElementById = document.getElementById.bind(document);
    document.getElementById = ((id: string) =>
      GAME_IDS.includes(id)
        ? host.querySelector("#" + id)
        : origGetElementById!(id)) as typeof document.getElementById;
  }
  function restoreIdShim(): void {
    if (origGetElementById) document.getElementById = origGetElementById;
    origGetElementById = null;
  }

  async function boot(): Promise<void> {
    if (gameHandle || booting) {
      // Already running — just re-grab canvas focus on re-show.
      host.querySelector<HTMLCanvasElement>(".game-canvas")?.focus({ preventScroll: true });
      return;
    }
    booting = true;
    const canvas = host.querySelector<HTMLCanvasElement>(".game-canvas");
    const overlay = host.querySelector<HTMLElement>(".loading-overlay");

    // STAGE_HTML always contains .game-canvas — assert rather than guard.
    installCanvasRefocus(canvas!, { isLive: () => !!gameHandle });
    canvas?.focus({ preventScroll: true });

    installIdShim();
    try {
      const { startGame } = await import("../../../vendor/tuxracer/tuxracer.mjs");
      gameHandle = await startGame({ assetBase: "vendor/tuxracer/" });
      if (overlay) overlay.hidden = true;
    } catch (err) {
      console.warn("[tuxracer] boot failed:", err);
      const span = overlay?.querySelector("span");
      if (span)
        span.textContent =
          "Failed to load: " + String((err as { message?: unknown } | null)?.message || err);
    } finally {
      restoreIdShim();
      booting = false;
    }
  }

  function teardown(): void {
    try {
      gameHandle?.stop();
    } catch (e) {
      console.warn("[tuxracer] stop failed:", e);
    }
    // The engine's stop() only cancels the RAF loop — it leaves the looping
    // background music (howler.js Howls independent of the game loop) playing.
    // The bundled howler exposes its global as globalThis.Howler; unload() stops
    // every sound and frees the buffers (a fresh launch re-inits its own Howls).
    try {
      (globalThis as { Howler?: { unload?: () => void } }).Howler?.unload?.();
    } catch (e) {
      console.warn("[tuxracer] audio teardown failed:", e);
    }
    gameHandle = null;
    restoreIdShim();
  }

  return { boot, teardown };
}
