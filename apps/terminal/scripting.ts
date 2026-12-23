// scripting.ts — Terminal's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface TerminalApp {
  openWith(opts?: { shell?: string; peer?: string }): Promise<unknown>;
}

export const verbs = {
  openWith: verb(
    z.object({ shell: z.string().optional(), peer: z.string().optional() }),
    z.void(),
    async ({ shell, peer }) => {
      const terminal = (await loadAppModule("terminal")) as TerminalApp;
      await terminal.openWith({
        ...(shell === undefined ? {} : { shell }),
        ...(peer === undefined ? {} : { peer }),
      });
    },
  ),
};
