// scripting.ts — Butler's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface ButlerApp {
  play(args: { animation: string }): Promise<unknown>;
  speak(args: { text: string }): Promise<unknown>;
  think(args: { text: string }): Promise<unknown>;
  moveTo(args: { x: number; y: number; speed?: number }): Promise<unknown>;
  gestureAt(args: { x: number; y: number }): Promise<unknown>;
  stop(): void;
  animations(): string[];
}

export const verbs = {
  play: verb(z.object({ animation: z.string() }), z.void(), async ({ animation }) => {
    const butler = (await loadAppModule("butler")) as ButlerApp;
    await butler.play({ animation });
  }),

  speak: verb(z.object({ text: z.string() }), z.void(), async ({ text }) => {
    const butler = (await loadAppModule("butler")) as ButlerApp;
    await butler.speak({ text });
  }),

  think: verb(z.object({ text: z.string() }), z.void(), async ({ text }) => {
    const butler = (await loadAppModule("butler")) as ButlerApp;
    await butler.think({ text });
  }),

  moveTo: verb(
    z.object({ x: z.number(), y: z.number(), speed: z.number().optional() }),
    z.void(),
    async (args) => {
      const butler = (await loadAppModule("butler")) as ButlerApp;
      await butler.moveTo(args);
    },
  ),

  gestureAt: verb(z.object({ x: z.number(), y: z.number() }), z.void(), async (args) => {
    const butler = (await loadAppModule("butler")) as ButlerApp;
    await butler.gestureAt(args);
  }),

  stop: verb(z.object({}), z.void(), async () => {
    const butler = (await loadAppModule("butler")) as ButlerApp;
    butler.stop();
  }),

  animations: verb(z.object({}), z.array(z.string()), async () => {
    const butler = (await loadAppModule("butler")) as ButlerApp;
    return butler.animations();
  }),
};
