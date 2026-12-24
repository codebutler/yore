// scripting.ts — Wrench's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface WrenchApp {
  newProject(): Promise<string>;
  content(): string | Promise<string>;
  save(): Promise<void>;
  openPath(args: { path: string }): Promise<string>;
  // The last argument of what changes or starts a project: the script's name.
  addControl(
    args: { type: string; name?: string; form?: string },
    by?: string,
  ): string | Promise<string>;
  setProperty(
    args: {
      object?: string;
      property: string;
      value: unknown;
      form?: string;
    },
    by?: string,
  ): void | Promise<void>;
  insertCode(
    args: { code: string; into?: string; line?: number },
    by?: string,
  ): number | Promise<number>;
  startProject(by?: string): Promise<void>;
  endProject(): void | Promise<void>;
}

export const verbs = {
  new: verb(z.object({}), z.string(), async () => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    return await wrench.newProject();
  }),

  content: verb(z.object({}), z.string(), async () => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    return await wrench.content();
  }),

  save: verb(z.object({}), z.void(), async () => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    await wrench.save();
  }),

  open: verb(z.object({ path: z.string() }), z.string(), async ({ path }) => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    return await wrench.openPath({ path });
  }),

  addControl: verb(
    z.object({
      type: z.string(),
      name: z.string().optional(),
      form: z.string().optional(),
    }),
    z.string(),
    async (args, by) => {
      const wrench = (await loadAppModule("wrench")) as WrenchApp;
      return await wrench.addControl(args, by);
    },
  ),

  setProperty: verb(
    z.object({
      object: z.string().optional(),
      property: z.string(),
      value: z.unknown(),
      form: z.string().optional(),
    }),
    z.void(),
    async (args, by) => {
      const wrench = (await loadAppModule("wrench")) as WrenchApp;
      await wrench.setProperty(args, by);
    },
  ),

  insertCode: verb(
    z.object({
      code: z.string(),
      into: z.string().optional(),
      line: z.number().int().optional(),
    }),
    z.number().int(),
    async (args, by) => {
      const wrench = (await loadAppModule("wrench")) as WrenchApp;
      return await wrench.insertCode(args, by);
    },
  ),

  run: verb(z.object({}), z.void(), async (_args, by) => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    await wrench.startProject(by);
  }),

  end: verb(z.object({}), z.void(), async () => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    await wrench.endProject();
  }),
};
