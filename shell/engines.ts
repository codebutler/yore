// The desktop's engines: what its `sessions` host service offers an
// EngineSurface or a WebView (shell/desktop-host-services.ts). The desktop
// owns engine availability and each adapter's service dependencies; every
// engine and Gecko's controller load the first time a surface starts one.
import type {
  EngineSessionFactory,
  EngineSessionStage,
  WebContentSessionFactory,
} from "../sdk/gui/internal/engine-sessions.ts";

/** Gecko's disc, network and prompts, for the window the stage is in now. */
const geckoController = async (stage: EngineSessionStage) =>
  (await import("../sdk/lib/gecko/controller.ts")).createGeckoController(() => stage.owner());

/** The desktop's engine session factories, by identity. */
export const DESKTOP_ENGINES: ReadonlyMap<string, EngineSessionFactory> = new Map<
  string,
  EngineSessionFactory
>([
  // DOOM runs in its own worker on a Canvas; an EngineSurface("doom") has
  // no network (the DOOM app supplies its YoreNet match itself).
  [
    "doom",
    {
      label: "DOOM",
      start: async (canvas, load, events, signal) => {
        const { startDoom } = await import("../sdk/lib/doom.ts");
        return startDoom(
          canvas.pixelated().onRightClick(() => {}),
          {
            arguments: load.arguments,
            files: load.files,
            signal,
            onFailure: (message) => {
              events.status(`Error: ${message}`);
            },
          },
        );
      },
    },
  ],
  [
    "classicube",
    {
      label: "ClassiCube",
      start: async (canvas, _load, events, signal) =>
        (await import("../sdk/lib/classicube.ts")).startClassicube(canvas, {
          signal,
          onStatus: events.status,
          onTitle: events.title,
          onFailure: (message) => {
            events.status(`Error: ${message}`);
          },
        }),
    },
  ],
  [
    "aftertalk",
    {
      label: "AfterTalk",
      start: async (canvas, load, events, signal, stage) =>
        (await import("../sdk/lib/aftertalk.ts")).startAfterTalk(canvas, {
          url: load.url,
          signal,
          ownerWindow: () => stage.owner(),
          onStatus: events.status,
          onTitle: events.title,
          onFailure: (message) => {
            events.status(`Error: ${message}`);
          },
        }),
    },
  ],
  // Tux Racer draws its HUD on a layer over the game.
  [
    "tuxracer",
    {
      label: "Tux Racer",
      start: async (canvas, _load, events, signal, stage) =>
        (await import("../sdk/lib/tuxracer.ts")).startTuxracer(canvas, stage.layer(), {
          signal,
          onFailure: (message) => {
            events.status(`Error: ${message}`);
          },
        }),
    },
  ],
  // Gecko (Surf's browser engine) navigates: the session takes later loads,
  // back and forward, and reports its own loading progress.
  [
    "gecko",
    {
      label: "Gecko",
      start: async (canvas, load, events, signal, stage) =>
        (await import("../sdk/lib/gecko/session.ts")).startGecko(canvas, load, {
          signal,
          controller: await geckoController(stage),
          status: events.status,
          overlay: events.overlay,
          stopped: events.stopped,
          title: events.title,
          location: events.location,
          newWindow: events.newWindow,
          console: events.console ?? (() => {}),
          popupLayer: stage.layer(),
        }),
    },
  ],
]);

/** A WebView on a renderer with no web content of its own (Skia) shows its
 *  page with Gecko on a Canvas. */
export const DESKTOP_WEB_CONTENT: WebContentSessionFactory = {
  label: "Gecko",
  start: async (canvas, page, events, signal, stage) =>
    (await import("../sdk/lib/gecko/web-content.ts")).startGeckoWebContent(canvas, page, events, {
      signal,
      controller: await geckoController(stage),
      popupLayer: stage.layer(),
    }),
};
