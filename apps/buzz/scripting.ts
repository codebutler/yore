// scripting.ts — Buzz's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface BuzzApp {
  openIm(pubkey: string): void;
  openRoom(slug: string, password?: string | null, opts?: { topic?: string }): Promise<void>;
}

export const verbs = {
  openIm: verb(z.object({ pubkey: z.string().min(1) }), z.void(), async ({ pubkey }) => {
    const buzz = (await loadAppModule("buzz")) as BuzzApp;
    buzz.openIm(pubkey);
  }),

  openRoom: verb(
    z.object({
      slug: z.string().min(1),
      password: z.string().nullable().optional(),
      topic: z.string().optional(),
    }),
    z.void(),
    async ({ slug, password, topic }) => {
      const buzz = (await loadAppModule("buzz")) as BuzzApp;
      await buzz.openRoom(slug, password ?? null, topic ? { topic } : undefined);
    },
  ),
};
