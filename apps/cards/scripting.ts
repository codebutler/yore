// scripting.ts — Cards' cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface CardsApp {
  openContact(args: { pubkey: string }): Promise<string | null>;
  addContact(args: {
    name: string;
    body?: string;
    buddiesPubkey?: string;
    mailPubkey?: string;
  }): Promise<string>;
  focusCard(id: string): Promise<void>;
}

export const verbs = {
  openContact: verb(
    z.object({ pubkey: z.string().min(1) }),
    z.string().nullable(),
    async ({ pubkey }) => {
      const cards = (await loadAppModule("cards")) as CardsApp;
      return await cards.openContact({ pubkey });
    },
  ),

  addContact: verb(
    z.object({
      name: z.string(),
      body: z.string().optional(),
      buddiesPubkey: z.string().optional(),
      mailPubkey: z.string().optional(),
    }),
    z.string(),
    async (args) => {
      const cards = (await loadAppModule("cards")) as CardsApp;
      return await cards.addContact(args);
    },
  ),

  focusCard: verb(z.object({ id: z.string().min(1) }), z.void(), async ({ id }) => {
    const cards = (await loadAppModule("cards")) as CardsApp;
    await cards.focusCard(id);
  }),
};
