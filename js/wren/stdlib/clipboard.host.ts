// The page-thread implementation of the Clipboard descriptor (clipboard.ts).
// The browser may prompt for permission the first time; a refusal aborts
// the calling fiber.

import { implement } from "../bindings/define.ts";
import { readClipboardText, writeClipboardText } from "../../../sdk/platform/clipboard.ts";
import { Clipboard } from "./clipboard.ts";

export const clipboardHost = implement(Clipboard, {
  read: async () => {
    const text = await readClipboardText();
    if (text === null) throw new Error("Clipboard read failed");
    return text;
  },
  write: async ({ text }) => {
    if (!(await writeClipboardText(text))) throw new Error("Clipboard write failed");
  },
});
