// What other apps may ask of DOSBox (docs/app-isolation.md § 4).

import { z } from "../../../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../../../sdk/system/apps.ts";
import { verb } from "../../../../sdk/system/scripting/verb.ts";

interface DosboxApp {
  openFile(entry: { path: string; name?: string; origName?: string }): Promise<void>;
}

export const verbs = {
  openProgram: verb(
    z.object({
      path: z.string().min(1),
      name: z.string().optional(),
      origName: z.string().optional(),
    }),
    z.void(),
    async (entry) => {
      const dosbox = (await loadAppModule("dosbox")) as DosboxApp;
      await dosbox.openFile(entry);
    },
  ),
};
