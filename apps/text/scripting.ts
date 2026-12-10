// scripting.ts — Text's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

interface TextApp {
  newDoc(args?: { text?: string }): Promise<string>;
  insertText(args: { text: string }): void | Promise<void>;
  appendLine(args: { text: string }): void | Promise<void>;
  setContent(args: { text: string }): void | Promise<void>;
  content(): string | Promise<string>;
  save(): Promise<void>;
}

export const verbs = {
  new: verb(z.object({ text: z.string().optional() }), z.string(), async (args) => {
    const text = (await loadAppModule("text")) as TextApp;
    return await text.newDoc(args);
  }),

  insertText: verb(z.object({ text: z.string() }), z.void(), async ({ text }) => {
    const app = (await loadAppModule("text")) as TextApp;
    await app.insertText({ text });
  }),

  appendLine: verb(z.object({ text: z.string() }), z.void(), async ({ text }) => {
    const app = (await loadAppModule("text")) as TextApp;
    await app.appendLine({ text });
  }),

  setContent: verb(z.object({ text: z.string() }), z.void(), async ({ text }) => {
    const app = (await loadAppModule("text")) as TextApp;
    await app.setContent({ text });
  }),

  content: verb(z.object({}), z.string(), async () => {
    const app = (await loadAppModule("text")) as TextApp;
    return await app.content();
  }),

  save: verb(z.object({}), z.void(), async () => {
    const app = (await loadAppModule("text")) as TextApp;
    await app.save();
  }),
};
