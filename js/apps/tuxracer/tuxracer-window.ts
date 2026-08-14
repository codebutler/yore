// tuxracer-window.ts — the DOM-owning driver for Tux Racer. The toolkit view
// (view.ts) builds the black stage host and hands it here via `.hostEl()`;
// everything the vendored TuxRacer.js WebGL2 engine needs — the game canvas,
// the HUD spans, the speedometer/touch-stick canvases, the loading overlay —
// lives here, built with sdk/platform/dom.ts's `El`. The engine resolves ALL
// of its DOM (the canvas plus seven HUD elements) via `document.getElementById`
// and never receives a `Module.canvas` injection — not a classic/modularize
// emscripten glue, so sdk/platform/engine-host.ts's "self-managed" boot mode
// wires the shared getElementById/specialHTMLTargets shim (canvas id +
// `extraIds` for the HUD), the canvas-rect adapter, and the boot-time focus
// grab + refocus guard without loading any script itself; this driver
// dynamic-imports vendor/tuxracer/tuxracer.mjs and calls startGame() directly.
//
// DOM-free (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Never a `.raw` read — the one unavoidable unknown→El
// bridge, mounting the built stage into the opaque `.hostEl()` handout, goes
// through `mountHostChild`, a platform helper.

import { createEl, mountHostChild } from "../../../sdk/platform/dom.ts";
import { createEngineHost } from "../../../sdk/platform/engine-host.ts";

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

export interface TuxRacerDriver {
  boot(): Promise<void>;
  teardown(): void;
}

export function createTuxRacerDriver(hostEl: unknown): TuxRacerDriver {
  const stage = createEl("div");
  stage.addClass("stage");
  stage.attr("id", "game");
  // The stage is built detached (not yet under `hostEl`) — adoptWhenRooted
  // retries until it lands in a real root, unlike a one-shot `adopt()`.
  stage.adoptWhenRooted(STAGE_CSS);

  // HUD elements the engine resolves by id (`document.getElementById`)
  // beyond the canvas itself — built up front so they can be registered as
  // `extraIds` on the engine host below, then appended into the stage in the
  // same order as the classic markup.
  const timeMinutes = createEl("span");
  timeMinutes.attr("id", "game-time-minutes");
  timeMinutes.text("00");
  const timeSeconds = createEl("span");
  timeSeconds.attr("id", "game-time-seconds");
  timeSeconds.text("00");
  const timeDeciseconds = createEl("span");
  timeDeciseconds.attr("id", "game-time-deciseconds");
  timeDeciseconds.text("00");
  const points = createEl("span");
  points.attr("id", "game-points");
  points.text("000");
  const speedCanvas = createEl("canvas");
  speedCanvas.attr("id", "game-speed-canvas");
  const speedText = createEl("span");
  speedText.attr("id", "game-speed-text");
  speedText.addClass("hud-text");
  speedText.text("000");
  const touchCanvas = createEl("canvas");
  touchCanvas.attr("id", "game-touch-stick-canvas");

  // Engine host: owns the WebGL <canvas> (id "game-canvas") and shims
  // `document.getElementById` for it AND the seven HUD ids above (TuxRacer.js
  // resolves all eight this way — see the module header). "self-managed"
  // mode: no glue script to load, since the ES module below is dynamic-
  // imported by this driver's own boot(). "attr-driven" sizing: the canvas
  // fills the stage via CSS (`.game-canvas` above), never probed to a fixed
  // resolution by the engine.
  const engineHost = createEngineHost({
    canvasId: "game-canvas",
    sizing: "attr-driven",
    attach: stage,
    tabIndex: -1,
    extraIds: {
      "game-speed-canvas": speedCanvas,
      "game-points": points,
      "game-time-minutes": timeMinutes,
      "game-time-seconds": timeSeconds,
      "game-time-deciseconds": timeDeciseconds,
      "game-speed-text": speedText,
      "game-touch-stick-canvas": touchCanvas,
    },
  });
  engineHost.canvasEl().addClass("game-canvas");

  // HUD wrappers — appended in the same DOM order as the classic markup
  // (canvas first via createEngineHost above, then time/points/speed
  // wrappers, the touch-stick canvas, and finally the loading overlay).
  const timeWrapper = createEl("div");
  timeWrapper.attr("id", "game-time-wrapper");
  timeWrapper.addClass("hud-text");
  const timeImg = createEl("img");
  timeImg.attr("src", "vendor/tuxracer/assets/hud/time.webp");
  timeImg.addClass("hud-icon");
  timeImg.attr("alt", "");
  timeWrapper.append(timeImg);
  timeWrapper.append(timeMinutes);
  const colon = createEl("span");
  colon.text(":");
  timeWrapper.append(colon);
  timeWrapper.append(timeSeconds);
  timeWrapper.append(timeDeciseconds);
  stage.append(timeWrapper);

  const pointsWrapper = createEl("div");
  pointsWrapper.attr("id", "game-points-wrapper");
  pointsWrapper.addClass("hud-text");
  pointsWrapper.append(points);
  const pointsImg = createEl("img");
  pointsImg.attr("src", "vendor/tuxracer/assets/hud/herring.webp");
  pointsImg.addClass("hud-icon");
  pointsImg.attr("alt", "");
  pointsWrapper.append(pointsImg);
  stage.append(pointsWrapper);

  const speedWrapper = createEl("div");
  speedWrapper.attr("id", "game-speed-wrapper");
  speedWrapper.append(speedCanvas);
  speedWrapper.append(speedText);
  stage.append(speedWrapper);

  stage.append(touchCanvas);

  const loadingOverlay = createEl("div");
  loadingOverlay.addClass("loading-overlay");
  const loadingSpan = createEl("span");
  loadingSpan.text("Loading…");
  loadingOverlay.append(loadingSpan);
  stage.append(loadingOverlay);

  mountHostChild(hostEl, stage);

  let gameHandle: { stop(): void } | null = null;
  let booting = false;

  async function boot(): Promise<void> {
    if (gameHandle || booting) {
      // Already running (or starting) — just re-grab canvas focus on re-show.
      engineHost.focus();
      return;
    }
    booting = true;
    const overlay = stage.query(".loading-overlay");

    try {
      // Wires the getElementById/specialHTMLTargets shim (canvas + the seven
      // HUD ids), the canvas-rect adapter, and grabs focus + installs the
      // refocus guard — all before the engine's own getElementById calls run.
      await engineHost.boot({ mode: "self-managed" });
      const { startGame } = await import("../../../vendor/tuxracer/tuxracer.mjs");
      gameHandle = await startGame({ assetBase: "vendor/tuxracer/" });
      if (overlay) {
        overlay.setHidden(true);
      }
    } catch (err) {
      console.warn("[tuxracer] boot failed:", err);
      if (overlay) {
        const span = overlay.query("span");
        if (span) {
          span.text(
            "Failed to load: " + String((err as { message?: unknown } | null)?.message || err),
          );
        }
      }
    } finally {
      booting = false;
    }
  }

  function teardown(): void {
    try {
      gameHandle?.stop();
    } catch (e) {
      console.warn("[tuxracer] stop failed:", e);
    }
    gameHandle = null;
    // Belt-and-suspenders: a stale HUD resize tick can run right after stop()
    // while the window is tearing down, which has thrown arc(-2) from
    // vendor/tuxracer/tuxracer.mjs in multi-app open/close sequences.
    engineHost
      .teardown({
        suppressErrorsMatching: "tuxracer.mjs",
        suppressErrorsMs: 2500,
      })
      .catch((e: unknown) => {
        console.warn("[tuxracer] engine-host teardown failed:", e);
      });
  }

  return { boot, teardown };
}
