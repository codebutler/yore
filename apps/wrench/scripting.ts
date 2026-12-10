// scripting.ts — Wrench's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface WrenchApp {
  newProject(): Promise<string>;
  content(): string | Promise<string>;
  save(): Promise<void>;
  openPath(args: { path: string }): Promise<string>;
  addControl(args: { type: string; name?: string; form?: string }): string | Promise<string>;
  setProperty(args: {
    object?: string;
    property: string;
    value: unknown;
    form?: string;
  }): void | Promise<void>;
  insertCode(args: { code: string; into?: string; line?: number }): number | Promise<number>;
  startProject(): void | Promise<void>;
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
    async (args) => {
      const wrench = (await loadAppModule("wrench")) as WrenchApp;
      return await wrench.addControl(args);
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
    async (args) => {
      const wrench = (await loadAppModule("wrench")) as WrenchApp;
      await wrench.setProperty(args);
    },
  ),

  insertCode: verb(
    z.object({
      code: z.string(),
      into: z.string().optional(),
      line: z.number().int().optional(),
    }),
    z.number().int(),
    async (args) => {
      const wrench = (await loadAppModule("wrench")) as WrenchApp;
      return await wrench.insertCode(args);
    },
  ),

  run: verb(z.object({}), z.void(), async () => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    await wrench.startProject();
  }),

  end: verb(z.object({}), z.void(), async () => {
    const wrench = (await loadAppModule("wrench")) as WrenchApp;
    await wrench.endProject();
  }),
};
