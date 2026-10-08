// The desktop owns engine availability and each adapter's service dependencies.
import { registerEngineFactory } from "../sdk/platform/engine-factories.ts";
import { createDoomEngine } from "../sdk/platform/vendors/doom.ts";
import { createClassicubeEngine } from "../sdk/platform/vendors/classicube.ts";
import { createTuxRacerEngine } from "../sdk/platform/vendors/tuxracer.ts";
import { createGeckoEngine } from "../sdk/platform/vendors/gecko.ts";
import { createGeckoController } from "../sdk/lib/gecko/controller.ts";
import { engineOwner } from "../sdk/gui/internal/engine-services.ts";

export function installEngines(): () => void {
  const stops = [
    registerEngineFactory("doom", { label: "DOOM", exclusive: true, create: createDoomEngine }),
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
