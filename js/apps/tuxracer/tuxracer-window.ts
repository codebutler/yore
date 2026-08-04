// tuxracer-window.ts — the DOM-owning driver for Tux Racer. The toolkit view
// (view.ts) builds the black stage host and hands it here via `.hostEl()`;
// everything that genuinely needs DOM — the WebGL game canvas, the HUD spans,
// the speedometer/touch-stick canvases, the loading overlay — lives here. The
// platform's engine-host handles getElementById shimming, focus, and canvas sizing;
// this driver coordinates the TuxRacer-specific boot/teardown lifecycle.
// DOM-free: all DOM creation uses platform seams (createEl); no DOM type references.

import { createEl, type El } from "../../../sdk/platform/dom.ts";
import { createEngineHost } from "../../../sdk/platform/engine-host.ts";

// The engine's DOM element ids that engine-host will shim (documented for reference).
const _GAME_IDS = [
  "game-canvas",
  "game-speed-canvas",
  "game-touch-stick-canvas",
  "game-points",
  "game-time-minutes",
  "game-time-seconds",
  "game-time-deciseconds",
  "game-speed-text",
];

// The classic style.css, verbatim — the game's own stylesheet styles a
// light-DOM #game tree; since the engine runs inside this window's shadow root,
// the HUD rules are adopted here (bare selectors — the shadow is the scope).
const _STAGE_CSS = `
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

function buildStage(): El {
  const stage = createEl("div");
  stage.addClass("stage");
  stage.attr("id", "game");

  const gameCanvas = createEl("canvas");
  gameCanvas.attr("id", "game-canvas");
  gameCanvas.addClass("game-canvas");
  gameCanvas.attr("tabindex", "-1");
  stage.append(gameCanvas);

  const timeWrapper = createEl("div");
  timeWrapper.attr("id", "game-time-wrapper");
  timeWrapper.addClass("hud-text");
  const timeImg = createEl("img");
  timeImg.attr("src", "vendor/tuxracer/assets/hud/time.webp");
  timeImg.addClass("hud-icon");
  timeImg.attr("alt", "");
  timeWrapper.append(timeImg);
  const timeMinutes = createEl("span");
  timeMinutes.attr("id", "game-time-minutes");
  timeMinutes.text("00");
  timeWrapper.append(timeMinutes);
  const colon = createEl("span");
  colon.text(":");
  timeWrapper.append(colon);
  const timeSeconds = createEl("span");
  timeSeconds.attr("id", "game-time-seconds");
  timeSeconds.text("00");
  timeWrapper.append(timeSeconds);
  const timeDeciseconds = createEl("span");
  timeDeciseconds.attr("id", "game-time-deciseconds");
  timeDeciseconds.text("00");
  timeWrapper.append(timeDeciseconds);
  stage.append(timeWrapper);

  const pointsWrapper = createEl("div");
  pointsWrapper.attr("id", "game-points-wrapper");
  pointsWrapper.addClass("hud-text");
  const pointsSpan = createEl("span");
  pointsSpan.attr("id", "game-points");
  pointsSpan.text("000");
  pointsWrapper.append(pointsSpan);
  const pointsImg = createEl("img");
  pointsImg.attr("src", "vendor/tuxracer/assets/hud/herring.webp");
  pointsImg.addClass("hud-icon");
  pointsImg.attr("alt", "");
  pointsWrapper.append(pointsImg);
  stage.append(pointsWrapper);

  const speedWrapper = createEl("div");
  speedWrapper.attr("id", "game-speed-wrapper");
  const speedCanvas = createEl("canvas");
  speedCanvas.attr("id", "game-speed-canvas");
  speedWrapper.append(speedCanvas);
  const speedText = createEl("span");
  speedText.attr("id", "game-speed-text");
  speedText.addClass("hud-text");
  speedText.text("000");
  speedWrapper.append(speedText);
  stage.append(speedWrapper);

  const touchCanvas = createEl("canvas");
  touchCanvas.attr("id", "game-touch-stick-canvas");
  stage.append(touchCanvas);

  const loadingOverlay = createEl("div");
  loadingOverlay.addClass("loading-overlay");
  const loadingSpan = createEl("span");
  loadingSpan.text("Loading…");
  loadingOverlay.append(loadingSpan);
  stage.append(loadingOverlay);

  return stage;
}

export interface TuxRacerDriver {
  boot(): Promise<void>;
  teardown(): void;
}

export function createTuxRacerDriver(hostEl: unknown): TuxRacerDriver {
  const stage = buildStage();

  // Adopt stylesheet into the stage element using structural typing.
  // Use casts to unknown to avoid DOM type references in nodom context.
  const stageNode = stage as unknown as {
    getRootNode(): { adoptedStyleSheets: unknown[] };
  };
  const root = stageNode.getRootNode();
  const sheet = (
    globalThis as unknown as { CSSStyleSheet: new () => { replaceSync(text: string): void } }
  ).CSSStyleSheet;
  const newSheet = new sheet();
  (newSheet as { replaceSync(text: string): void }).replaceSync(_STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), newSheet];

  // Mount stage into the host.
  const host = hostEl as unknown as { appendChild(node: unknown): void };
  host.appendChild(stage as unknown);

  // Create engine host for canvas and getElementById management.
  const engineHost = createEngineHost({
    canvasId: "game-canvas",
    sizing: "attr-driven",
    attach: stage,
  });

  let gameHandle: { stop(): void } | null = null;
  let booting = false;

  async function boot(): Promise<void> {
    if (gameHandle || booting) {
      // Already running — engine-host manages focus.
      return;
    }
    booting = true;
    const overlay = stage.query(".loading-overlay");

    try {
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
    engineHost.teardown?.();
  }

  return { boot, teardown };
}
