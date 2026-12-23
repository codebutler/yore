// What Berrrywine asks of the engine for 16-bit programs.

import { z } from "../../../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../../../sdk/system/apps.ts";
import { verb } from "../../../../sdk/system/scripting/verb.ts";
import type { create } from "./index.ts";

export const verbs = {
  openProgram: verb(
    // `demo`: the catalog's name for it, which has what it is started with.
    z.object({ path: z.string().min(1), demo: z.string().optional() }),
    z.void(),
    async ({ path, demo }) => {
      const app = (await loadAppModule("berrrywine-classic")) as ReturnType<typeof create>;
      app.openProgram(path, demo);
    },
  ),
};
