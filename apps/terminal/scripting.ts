// scripting.ts — Terminal's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface TerminalApp {
  openWith(opts?: { shell?: string }): Promise<unknown>;
}

export const verbs = {
  openWith: verb(z.object({ shell: z.string().optional() }), z.void(), async ({ shell }) => {
    const terminal = (await loadAppModule("terminal")) as TerminalApp;
    await terminal.openWith(shell !== undefined ? { shell } : {});
  }),
};
