// scripting.ts — Help's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface HelpPage {
  topic?: string;
  app?: string;
  wrenClass?: string;
}

interface HelpApp {
  show(page?: HelpPage): Promise<void>;
}

export const verbs = {
  open: verb(
    z.object({
      topic: z.string().optional(),
      app: z.string().optional(),
      wrenClass: z.string().optional(),
    }),
    z.void(),
    async (page) => {
      const help = (await loadAppModule("help")) as HelpApp;
      await help.show(page);
    },
  ),
};
