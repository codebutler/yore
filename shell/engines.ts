// The desktop owns engine availability and each adapter's service dependencies.
import { registerEngineFactory } from "../sdk/platform/engine-factories.ts";
import { createClassicubeEngine } from "../sdk/platform/vendors/classicube.ts";
import { createTuxRacerEngine } from "../sdk/platform/vendors/tuxracer.ts";
import { createGeckoEngine } from "../sdk/platform/vendors/gecko.ts";
import { createGeckoController } from "../sdk/lib/gecko/controller.ts";
import { engineOwner } from "../sdk/gui/internal/engine-services.ts";
import { provideEngineSession } from "../sdk/gui/internal/engine-sessions.ts";
import { startDoom } from "../sdk/lib/doom.ts";

export function installEngines(): () => void {
  const stops = [
    // DOOM runs in its own worker on a Canvas; an EngineSurface("doom") has
    // no network (the DOOM app supplies its YoreNet match itself).
    provideEngineSession("doom", {
      label: "DOOM",
      start: (canvas, load, events, signal) =>
        startDoom(
          canvas.pixelated().onRightClick(() => {}),
          {
            arguments: load.arguments,
            files: load.files,
            signal,
            onFailure: (message) => events.status(`Error: ${message}`),
          },
        ),
    }),
    registerEngineFactory("classicube", {
      label: "ClassiCube",
      exclusive: true,
      create: createClassicubeEngine,
    }),
    registerEngineFactory("tuxracer", { label: "Tux Racer", create: createTuxRacerEngine }),
    registerEngineFactory("gecko", {
      label: "Gecko",
      create: (canvas, handlers) =>
        createGeckoEngine(
          canvas,
          handlers,
          createGeckoController(() => engineOwner(handlers.surfaceId)),
        ),
    }),
  ];
  return () => {
    for (const stop of stops.reverse()) stop();
  };
}
