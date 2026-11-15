import { promiseFrom } from "../../sdk/std/promise.ts";
// Tools Butler can call, defined via Vercel AI SDK's tool() helper.
// streamText() handles all of:
//   - injecting tool signatures into the model's chat template
//   - parsing tool_call blocks from the streamed output
//   - dispatching to execute()
//   - feeding tool results back as 'tool' messages
//   - the multi-step loop (capped via stopWhen: stepCountIs(N))
// Schema validation runs through Zod 4 — both signature checks for the
// model and runtime validation of arguments before execute() fires.

import { tool, z } from "../../vendor/ai/ai.mjs";
import { now } from "../../sdk/std/time.ts";

export const TOOLS = {
  get_time: tool({
    description: "Return the current date and time as a human-readable string.",
    // Use the mockable, era-pinned clock (now() is fixed to 2003 to match
    // Butler's early-2000s persona) — NOT real `new Date()`, which returns
    // the actual year and contradicts the system prompt, confusing the model
    // into "the date isn't available" spirals.
    inputSchema: z.object({}),
    execute: () => promiseFrom(() => new Date(now()).toString()),
  }),

  list_apps: tool({
    description:
      "List every app available on this Yore computer, with id, human label, description, and search keywords. Call this first if you are unsure which id to pass to open_app — match the user's request against the label, description, and keywords (e.g. 'browser' → surf, 'word processor' → doc).",
    inputSchema: z.object({}),
    execute: async () => {
      const { APPS } = await import("../../sdk/system/apps.ts");
      const entries = Object.entries(APPS)
        .filter(([, m]) => m.kind === "app")
        .map(([id, m]) => ({
          id,
          label: m.label,
          description: (m as { description?: string }).description || null,
          keywords: (m as { keywords?: string[] }).keywords || [],
        }));
      return JSON.stringify(entries);
    },
  }),

  list_open: tool({
    description:
      "List what is CURRENTLY OPEN on the desktop — each running app with its open windows: {id, title, minimized}. Call this to see the current state before opening or editing something, so you don't open a second window or duplicate work. Pass a window's id or title as tell_app's `window` argument to drive that exact window. Returns [] when nothing is open.",
    inputSchema: z.object({}),
    execute: async () => {
      const { listRunningProcesses, appWindows } = await import("../../sdk/system/apps.ts");
      const { ensureWindowId } = await import("../../sdk/wren/app-dispatch.ts");
      const open = listRunningProcesses()
        .filter((p) => p.id !== "butler" && p.windowCount > 0)
        .map((p) => {
          const windows = appWindows(p.id).map((w) => ({
            id: ensureWindowId(w),
            title: w.label() || w.name() || p.label,
            minimized: w.isMinimized(),
          }));
          return { app: p.id, label: p.label, windows };
        });
      return JSON.stringify(open);
    },
  }),

  open_app: tool({
    description: "Launch a Yore app by id. If you do not know the exact id, call list_apps first.",
    inputSchema: z.object({
      app: z.string().describe("The app id (not the human label). Use list_apps to look up."),
    }),
    execute: async ({ app }) => {
      const { openApp, APPS } = await import("../../sdk/system/apps.ts");
      if (!(APPS as Record<string, unknown>)[app])
        return `Error: no such app "${app}". Call list_apps to see valid ids.`;
      try {
        await openApp(app);
        return `Opened ${app}.`;
      } catch (e) {
        // Retain native template coercion (including Symbol failure) for foreign errors.
        // oxlint-disable-next-line typescript/restrict-template-expressions
        return `Error opening ${app}: ${e instanceof Error ? e.message : e}`;
      }
    },
  }),

  // ── Cross-app scripting bridge ────────────────────────────────────────
  // See docs/cross-app-scripting.md. Apps that declare a `verbs:` block
  // in their manifest become driveable through tell_app; this gives the
  // LLM the same automation surface every Wren script gets, without
  // having to write Wren.

  list_app_dictionary: tool({
    description:
      "List every app's scriptable surface — declared verbs (with arg schemas) and events. Use this BEFORE tell_app to discover what verbs an app exposes and what args they expect. Also returns the Standard Suite (launch / activate / quit / show / hide / windows) which every app supports via tell_app.",
    inputSchema: z.object({}),
    execute: async () => {
      const { APPS } = await import("../../sdk/system/apps.ts");
      const { listDictionaries } = await import("../../sdk/system/scripting/dictionary.ts");
      const dicts = listDictionaries(APPS);
      const standardSuite = [
        "launch",
        "activate",
        "quit",
        "kill",
        "show",
        "hide",
        "isVisible",
        "isRunning",
        "windows",
        "windowCount",
      ];
      return JSON.stringify({
        standardSuite: {
          description: "Verbs available on every windowed app via tell_app.",
          verbs: standardSuite,
        },
        apps: dicts.map((d) => ({
          appId: d.appId,
          label: d.label,
          description: d.description,
          verbs: Object.fromEntries(
            Object.entries(d.verbs).map(([name, decl]) => [
              name,
              {
                description: decl.description,
                args: Object.fromEntries(
                  Object.entries(decl.args).map(([n, s]) => {
                    const spec = s as { type: string; optional?: boolean };
                    return [n, spec.optional ? `${spec.type}?` : spec.type];
                  }),
                ),
              },
            ]),
          ),
          events: Object.fromEntries(
            Object.entries(d.events).map(([_name, decl]) => [decl.topic, decl.description]),
          ),
        })),
      });
    },
  }),

  tell_app: tool({
    description:
      "Invoke a verb on an app (e.g. tell_app('mail', 'compose', {to: 'alice'}) or tell_app('filer', 'showDesktop')). Use list_app_dictionary first to find available verbs and their arg shapes. Standard Suite verbs (launch / activate / quit / show / hide / windows / windowCount / isVisible / isRunning) work on every app. App-specific verbs need to appear in the dictionary. By default a verb acts on the app's frontmost window (un-minimizing and raising it so the user sees the result); pass `window` to act on a specific window when several are open.",
    inputSchema: z.object({
      app: z
        .string()
        .describe("The app id (lowercase — 'mail', 'buzz', 'filer'). Use list_apps to look up."),
      verb: z.string().describe("The verb name (e.g. 'compose', 'showDesktop', 'launch')."),
      args: z
        .record(z.string(), z.any())
        .optional()
        .describe("Verb arguments as a JSON object. Omit for no-arg verbs."),
      window: z
        .string()
        .optional()
        .describe(
          "Target a specific window: its id or title as returned by list_open. Omit to act on the app's frontmost window.",
        ),
    }),
    execute: async ({ app, verb, args, window: windowSel }) => {
      const registry = await import("../../sdk/system/apps.ts");
      const { activateWindow } = await import("../../sdk/system/windows/internal/index.ts");
      const { restoreWindow } = await import("../../sdk/system/windows.ts");
      const { frontmostAppWindow } = await import("../../sdk/system/windows/toolkit-app.ts");
      const { createAppDispatcher } = await import("../../sdk/wren/app-dispatch.ts");
      const dictionary = await import("../../sdk/system/scripting/dictionary.ts");
      const { safeJsonable } = await import("../../sdk/system/scripting.ts");
      const dispatch = createAppDispatcher({
        registry,
        wm: { activateWindow, restoreWindow, frontmostWindow: frontmostAppWindow },
        serialize: safeJsonable,
        dictionary: {
          getVerbDecl: dictionary.getVerbDecl,
          validateArgs: dictionary.validateArgs,
        },
      });
      try {
        const result = await dispatch.tell(
          app,
          verb,
          args || null,
          windowSel ? { window: windowSel } : null,
        );
        if (result == null) return `OK: ${app}.${verb} succeeded.`;
        return JSON.stringify(result);
      } catch (e) {
        const code = (e as { code?: string } | null | undefined)?.code || "UNKNOWN";
        const message = e instanceof Error ? e.message : String(e);
        return `Error: ${code}: ${message || String(e)}`;
      }
    },
  }),
};
