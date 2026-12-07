// scripting.ts — Slide's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface SlideApp {
  next(): void;
  previous(): void;
  first(): void;
  last(): void;
  goTo(args: { card: number }): void;
  count(): number;
  current(): number;
}

export const verbs = {
  next: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    slide.next();
  }),

  previous: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    slide.previous();
  }),

  first: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    slide.first();
  }),

  last: verb(z.object({}), z.void(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    slide.last();
  }),

  goTo: verb(z.object({ card: z.number().int() }), z.void(), async ({ card }) => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    slide.goTo({ card });
  }),

  count: verb(z.object({}), z.number().int(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    return slide.count();
  }),

  current: verb(z.object({}), z.number().int(), async () => {
    const slide = (await loadAppModule("slide")) as SlideApp;
    return slide.current();
  }),
};
