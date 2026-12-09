// scripting.ts — Chirp's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface ChirpApp {
  openDm(pubkey: string): Promise<void>;
}

export const verbs = {
  openDm: verb(z.object({ pubkey: z.string().min(1) }), z.void(), async ({ pubkey }) => {
    const chirp = (await loadAppModule("chirp")) as ChirpApp;
    await chirp.openDm(pubkey);
  }),
};
