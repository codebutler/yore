// Tools Butler can call, defined via Vercel AI SDK's tool() helper.
// streamText() handles all of:
//   - injecting tool signatures into the model's chat template
//   - parsing tool_call blocks from the streamed output
//   - dispatching to execute()
//   - feeding tool results back as 'tool' messages
//   - the multi-step loop (capped via stopWhen: stepCountIs(N))
// Schema validation runs through Zod 4 — both signature checks for the
// model and runtime validation of arguments before execute() fires.

import { tool, z } from "../../../vendor/web-llm/web-llm.mjs";

export const TOOLS = {
  get_time: tool({
    description: "Return the current date and time as a human-readable string.",
    inputSchema: z.object({}),
    execute: async () => new Date().toString(),
  }),

  list_apps: tool({
    description:
      "List every app available on this pc, with id, human label, description, and search keywords. Call this first if you are unsure which id to pass to open_app — match the user's request against the label, description, and keywords (e.g. 'browser' → surf, 'word processor' → doc).",
    inputSchema: z.object({}),
    execute: async () => {
      const { APPS } = await import("../../app-registry.js");
      const entries = Object.entries(APPS)
        .filter(([, m]) => m.kind === "app")
        .map(([id, m]) => ({
          id,
          label: m.label,
          description: m.description || null,
          keywords: m.keywords || [],
        }));
      return JSON.stringify(entries);
    },
  }),

  open_app: tool({
    description:
      "Launch a pc app by id. If you do not know the exact id, call list_apps first.",
    inputSchema: z.object({
      app: z
        .string()
        .describe("The app id (not the human label). Use list_apps to look up."),
    }),
    execute: async ({ app }) => {
      const { openApp, APPS } = await import("../../app-registry.js");
      if (!APPS[app])
        return `Error: no such app "${app}". Call list_apps to see valid ids.`;
      try {
        await openApp(app);
        return `Opened ${app}.`;
      } catch (e) {
        return `Error opening ${app}: ${e?.message ?? e}`;
      }
    },
  }),
};
