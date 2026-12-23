// What the desktop's portal asks the Print dialog (shell/platforms/
// linux-desktop/print-portal.ts).
import { z } from "../../../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../../../sdk/system/apps.ts";
import { verb } from "../../../../sdk/system/scripting/verb.ts";
import type { create } from "./index.ts";

const dialog = async () =>
  (await loadAppModule("print-dialog")) as unknown as ReturnType<typeof create>;

const orientation = z.enum(["portrait", "landscape"]);

export const verbs = {
  ask: verb(
    z.object({
      id: z.string(),
      title: z.string().optional(),
      name: z.string(),
      orientation: orientation.optional(),
      paper: z.string().optional(),
      isMade: z.boolean(),
    }),
    z
      .object({
        choice: z.object({
          printer: z.string().nullable(),
          copies: z.number(),
          pages: z
            .array(z.object({ first: z.number(), last: z.number() }))
            .readonly()
            .nullable(),
          paper: z.string(),
          orientation,
          twoSided: z.enum(["off", "long-edge", "short-edge"]),
          color: z.boolean(),
        }),
        path: z.string().nullable(),
      })
      .nullable(),
    async (request) => (await dialog()).ask(request),
  ),
  cancel: verb(z.object({ id: z.string() }), z.void(), async ({ id }) => {
    (await dialog()).cancel(id);
  }),
};
