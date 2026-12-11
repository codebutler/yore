// scripting.ts — Slide's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface SlideApp {
  next(): void | Promise<void>;
  previous(): void | Promise<void>;
  first(): void | Promise<void>;
  last(): void | Promise<void>;
  goTo(args: { card: number }): void | Promise<void>;
  count(): number | Promise<number>;
  current(): number | Promise<number>;
}

export const verbs = {
  next: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    await slide.next();
  }),

  previous: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    await slide.previous();
  }),

  first: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    await slide.first();
  }),

  last: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    await slide.last();
  }),

  goTo: verb(z.object({ card: z.number().int() }), z.void(), async ({ card }) => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    await slide.goTo({ card });
  }),

  count: verb(z.object({}), z.number().int(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    return await slide.count();
  }),

  current: verb(z.object({}), z.number().int(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    return await slide.current();
  }),
};
