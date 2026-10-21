// The desktop owns engine availability and each adapter's service dependencies.
import { createGeckoController } from "../sdk/lib/gecko/controller.ts";
import {
  provideEngineSession,
  provideWebContentSession,
} from "../sdk/gui/internal/engine-sessions.ts";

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
    // Gecko (Surf's browser engine) navigates: the session takes later loads,
    // back and forward, and reports its own loading progress.
    provideEngineSession("gecko", {
      label: "Gecko",
      start: async (canvas, load, events, signal, stage) =>
        (await import("../sdk/lib/gecko/session.ts")).startGecko(canvas, load, {
          signal,
          controller: createGeckoController(() => stage.owner()),
          status: events.status,
          overlay: events.overlay,
          title: events.title,
          location: events.location,
          newWindow: events.newWindow,
          console: events.console ?? (() => {}),
          popupLayer: stage.layer(),
        }),
    }),
    // A WebView on a renderer with no web content of its own (Skia) shows its
    // page with Gecko on a Canvas.
    provideWebContentSession({
      label: "Gecko",
      start: async (canvas, page, events, signal, stage) =>
        (await import("../sdk/lib/gecko/web-content.ts")).startGeckoWebContent(
          canvas,
          page,
          events,
          {
            signal,
            controller: createGeckoController(() => stage.owner()),
            popupLayer: stage.layer(),
          },
        ),
    }),
  ];
  return () => {
    for (const stop of stops.reverse()) stop();
  };
}
