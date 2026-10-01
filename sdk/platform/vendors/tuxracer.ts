// Renderer-injected native surface for the vendored TuxRacer.js engine.
//
// The app owns only a retained EngineSurface registration. This adapter owns
// the native canvas, the seven id-addressed HUD nodes, shadow-root stylesheet
// adoption, and the engine-host wiring the vendor requires. No native node or
// DOM type crosses back into apps/tuxracer.

import { adoptElementWhenRooted } from "../renderer/dom/dom.ts";
import { createEngineHostOnCanvas } from "../renderer/dom/engine-host.ts";
import type { EngineSurfaceEngine, EngineSurfaceHandlers } from "../renderer/dom/engine-surface.ts";

const STAGE_CSS = `
.tuxracer-game-canvas {
  display: block; position: absolute; inset: 0; width: 100%; height: 100%;
}
#game-touch-stick-canvas {
  display: block; position: absolute; inset: 0; width: 100%; height: 100%;
  pointer-events: auto;
}
.tuxracer-hud-text {
  font-family: Verdana, sans-serif; font-size: 2rem; font-weight: 700;
  color: #fff; -webkit-text-stroke: 0.1rem black;
}
.tuxracer-hud-icon { max-height: 2rem; max-width: 2rem; }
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
`;

interface TuxRacerHandle {
  stop(): void;
}

function span(id: string, text: string): HTMLSpanElement {
  const element = document.createElement("span");
  element.id = id;
  element.textContent = text;
  return element;
}

export function createTuxRacerEngine(
  canvas: HTMLCanvasElement,
  handlers: EngineSurfaceHandlers,
): EngineSurfaceEngine {
  const host = canvas.parentElement;
  if (!host) throw new Error("tuxracer surface has no renderer host");
  const overlay = canvas.nextElementSibling;
  adoptElementWhenRooted(host, STAGE_CSS);
  canvas.classList.add("tuxracer-game-canvas");

  const timeMinutes = span("game-time-minutes", "00");
  const timeSeconds = span("game-time-seconds", "00");
  const timeDeciseconds = span("game-time-deciseconds", "00");
  const points = span("game-points", "000");
  const speedCanvas = document.createElement("canvas");
  speedCanvas.id = "game-speed-canvas";
  const speedText = span("game-speed-text", "000");
  speedText.classList.add("tuxracer-hud-text");
  const touchCanvas = document.createElement("canvas");
  touchCanvas.id = "game-touch-stick-canvas";

  const timeWrapper = document.createElement("div");
  timeWrapper.id = "game-time-wrapper";
  timeWrapper.classList.add("tuxracer-hud-text");
  const timeImage = document.createElement("img");
  timeImage.src = "vendor/tuxracer/assets/hud/time.webp";
  timeImage.classList.add("tuxracer-hud-icon");
  timeImage.alt = "";
  timeWrapper.append(
    timeImage,
    timeMinutes,
    document.createTextNode(":"),
    timeSeconds,
    timeDeciseconds,
  );
  host.insertBefore(timeWrapper, overlay);

  const pointsWrapper = document.createElement("div");
  pointsWrapper.id = "game-points-wrapper";
  pointsWrapper.classList.add("tuxracer-hud-text");
  const pointsImage = document.createElement("img");
  pointsImage.src = "vendor/tuxracer/assets/hud/herring.webp";
  pointsImage.classList.add("tuxracer-hud-icon");
  pointsImage.alt = "";
  pointsWrapper.append(points, pointsImage);
  host.insertBefore(pointsWrapper, overlay);

  const speedWrapper = document.createElement("div");
  speedWrapper.id = "game-speed-wrapper";
  speedWrapper.append(speedCanvas, speedText);
  host.insertBefore(speedWrapper, overlay);
  host.insertBefore(touchCanvas, overlay);

  const engineHost = createEngineHostOnCanvas(canvas, {
    canvasId: "game-canvas",
    sizing: "attr-driven",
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

  let game: TuxRacerHandle | null = null;
  let booting: Promise<void> | null = null;
  let disposed = false;

  async function load(): Promise<void> {
    if (disposed) return;
    if (game) {
      engineHost.focus();
      handlers.onOverlay(null);
      return;
    }
    if (booting) return booting;
    handlers.onOverlay("Loading…");
    booting = (async () => {
      await engineHost.boot({ mode: "self-managed" });
      // EngineSurface sizes its native canvas before creating the injected
      // engine. TuxRacer initializes its perspective matrix only inside the
      // first "backing store differs from CSS size" branch; if those already
      // match, its first draw multiplies an undefined projection matrix. Force
      // that first vendor resize exactly as the old default 300x150 canvas did.
      canvas.width = 1;
      canvas.height = 1;
      const { startGame } = await import("../../../vendor/tuxracer/tuxracer.mjs");
      game = (await startGame({ assetBase: "vendor/tuxracer/" })) as TuxRacerHandle;
      if (disposed) {
        game.stop();
        game = null;
        return;
      }
      handlers.onOverlay(null);
      handlers.onStatus("Ready");
    })().finally(() => {
      booting = null;
    });
    return booting;
  }

  return {
    load: () => load(),
    reload: () => load(),
    resize: async () => {},
    dispose() {
      if (disposed) return;
      disposed = true;
      game?.stop();
      game = null;
      void engineHost.teardown({
        suppressErrorsMatching: "tuxracer.mjs",
        suppressErrorsMs: 2500,
      });
    },
  };
}
