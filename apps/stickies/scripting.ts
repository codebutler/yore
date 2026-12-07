// scripting.ts — Stickies' cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

const stickyRecordSchema = z.object({
  path: z.string(),
  name: z.string().optional(),
  text: z.string(),
  color: z.string(),
  pinned: z.boolean(),
});

interface StickiesApp {
  newNote(args?: { text?: string }): Promise<string>;
  count(): Promise<number>;
  notes(): Promise<Array<z.infer<typeof stickyRecordSchema>>>;
}

export const verbs = {
  newNote: verb(z.object({ text: z.string().optional() }), z.string(), async (args) => {
    const stickies = (await loadAppModule("stickies")) as StickiesApp;
    return await stickies.newNote(args);
  }),

  count: verb(z.object({}), z.number().int(), async () => {
    const stickies = (await loadAppModule("stickies")) as StickiesApp;
    return await stickies.count();
  }),

  notes: verb(z.object({}), z.array(stickyRecordSchema), async () => {
    const stickies = (await loadAppModule("stickies")) as StickiesApp;
    return await stickies.notes();
  }),
};
