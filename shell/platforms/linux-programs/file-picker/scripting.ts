// What the desktop's portal asks the file picker (shell/platforms/
// linux-desktop/portal.ts).
import { z } from "../../../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../../../sdk/system/apps.ts";
import { verb } from "../../../../sdk/system/scripting/verb.ts";
import type { create } from "./index.ts";

const picker = async () =>
  (await loadAppModule("file-picker")) as unknown as ReturnType<typeof create>;

export const verbs = {
  choose: verb(
    z.object({
      id: z.string(),
      mode: z.enum(["file", "files", "folder", "save"]),
      title: z.string().optional(),
      okLabel: z.string().optional(),
      folder: z.string().optional(),
      name: z.string().optional(),
      filters: z.array(z.object({ label: z.string(), accept: z.string() })).optional(),
    }),
    z.array(z.string()).nullable(),
    async (request) => (await picker()).choose(request),
  ),
  cancel: verb(z.object({ id: z.string() }), z.void(), async ({ id }) => {
    (await picker()).cancel(id);
  }),
};
