// scripting.ts — Filer's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface FilerApp {
  showDesktop(): void;
  openFile(entry: { path: string }): Promise<void>;
}

export const verbs = {
  showDesktop: verb(z.object({}), z.void(), async () => {
    const filer = (await loadAppModule("filer")) as FilerApp;
    filer.showDesktop();
  }),

  openFolder: verb(z.object({ path: z.string().min(1) }), z.void(), async ({ path }) => {
    const filer = (await loadAppModule("filer")) as FilerApp;
    await filer.openFile({ path });
  }),
};
