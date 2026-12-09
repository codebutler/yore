// scripting.ts — Surf's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface SurfApp {
  show(opts?: { url?: string }): Promise<void>;
  openUrl(url: string): Promise<void>;
  open(args: { url: string }): Promise<void>;
  currentUrl(): string | null;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
}

export const verbs = {
  open: verb(z.object({ url: z.string() }), z.void(), async ({ url }) => {
    const surf = (await loadAppModule("surf")) as SurfApp;
    await surf.open({ url });
  }),

  openTab: verb(z.object({ url: z.string() }), z.void(), async ({ url }) => {
    const surf = (await loadAppModule("surf")) as SurfApp;
    await surf.openUrl(url);
  }),

  openWindow: verb(z.object({ url: z.string().optional() }), z.void(), async ({ url }) => {
    const surf = (await loadAppModule("surf")) as SurfApp;
    await surf.show(url !== undefined ? { url } : undefined);
  }),

  currentUrl: verb(z.object({}), z.string().nullable(), async () => {
    const surf = (await loadAppModule("surf")) as SurfApp;
    return surf.currentUrl();
  }),

  back: verb(z.object({}), z.void(), async () => {
    const surf = (await loadAppModule("surf")) as SurfApp;
    await surf.back();
  }),

  forward: verb(z.object({}), z.void(), async () => {
    const surf = (await loadAppModule("surf")) as SurfApp;
    await surf.forward();
  }),

  reload: verb(z.object({}), z.void(), async () => {
    const surf = (await loadAppModule("surf")) as SurfApp;
    await surf.reload();
  }),
};
