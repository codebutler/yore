// Clipboard — the system clipboard, as the Wren stdlib's `Clipboard` class.
// Descriptor only (pure); the implementation is clipboard.host.ts, the prose
// docs/wren/desktop/clipboard.md.

import { defineService, method } from "../bindings/define.ts";
import { t } from "../bindings/types.ts";

export const Clipboard = defineService("Clipboard", {
  description: "Reads and replaces the text on the system clipboard.",
  methods: {
    read: method({}, t.string, "The text on the clipboard."),
    write: method({ text: t.string }, t.void, "Replaces the clipboard's contents with text."),
  },
});
