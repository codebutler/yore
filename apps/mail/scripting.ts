// scripting.ts — Mail's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface MailApp {
  openCompose(opts?: {
    to?: string;
    toName?: string;
    subject?: string;
    body?: string;
    draftId?: string;
    kind?: string;
  }): Promise<void>;
}

export const verbs = {
  compose: verb(
    z.object({
      to: z.string().optional(),
      toName: z.string().optional(),
      subject: z.string().optional(),
      body: z.string().optional(),
      draftId: z.string().optional(),
      kind: z.string().optional(),
    }),
    z.void(),
    async (args) => {
      const mail = (await loadAppModule("mail")) as MailApp;
      await mail.openCompose(args);
    },
  ),
};
