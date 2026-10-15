// The desktop owns engine availability and each adapter's service dependencies.
import { registerEngineFactory } from "../sdk/platform/engine-factories.ts";
import { createGeckoEngine } from "../sdk/platform/vendors/gecko.ts";
import { createGeckoController } from "../sdk/lib/gecko/controller.ts";
import { engineOwner } from "../sdk/gui/internal/engine-services.ts";
import { provideEngineSession } from "../sdk/gui/internal/engine-sessions.ts";

export function installEngines(): () => void {
  const stops = [
    // DOOM runs in its own worker on a Canvas; an EngineSurface("doom") has
    // no network (the DOOM app supplies its YoreNet match itself).
    provideEngineSession("doom", {
      label: "DOOM",
      start: async (canvas, load, events, signal) => {
        const { startDoom } = await import("../sdk/lib/doom.ts");
        return startDoom(
          canvas.pixelated().onRightClick(() => {}),
          {
            arguments: load.arguments,
            files: load.files,
            signal,
            onFailure: (message) => events.status(`Error: ${message}`),
          },
        );
      },
    }),
    provideEngineSession("classicube", {
      label: "ClassiCube",
      start: async (canvas, _load, events, signal) =>
        (await import("../sdk/lib/classicube.ts")).startClassicube(canvas, {
          signal,
          onStatus: events.status,
          onTitle: events.title,
          onFailure: (message) => events.status(`Error: ${message}`),
        }),
    }),
    // Tux Racer draws its HUD on a layer over the game.
    provideEngineSession("tuxracer", {
      label: "Tux Racer",
      start: async (canvas, _load, events, signal, stage) =>
        (await import("../sdk/lib/tuxracer.ts")).startTuxracer(canvas, stage.layer(), {
          signal,
          onFailure: (message) => events.status(`Error: ${message}`),
        }),
    }),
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
