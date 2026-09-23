// Dialog — the desktop's dialog boxes, as the Wren stdlib's `Dialog` class.
// Every call pauses the script until the user answers and returns the
// answer (null for Cancel). Descriptor only (pure); the implementation is
// dialog.host.ts, the prose docs/wren/desktop/dialog.md.

import { defineService, method } from "../bindings/define.ts";
import { t } from "../bindings/types.ts";
import { Font } from "./font.ts";

const title = t.optional(t.string);

/** A title, as a String or in a Map (`{"title": …}`). */
const titled = t.optional(t.oneOf(t.string, t.record({ title })));

export const Dialog = defineService("Dialog", {
  description:
    "Asks the user something in a dialog box and returns the answer. The script waits until they answer.",
  methods: {
    alert: method(
      { message: t.string, options: titled },
      t.void,
      'Shows message with an OK button. options is the title: a String, or {"title": …}.',
    ),
    confirm: method(
      { message: t.string, options: titled },
      t.bool,
      "Asks message with OK and Cancel: true for OK, false otherwise.",
    ),
    prompt: method(
      {
        message: t.string,
        options: t.optional(t.oneOf(t.string, t.record({ title, default: t.optional(t.string) }))),
      },
      t.optional(t.string),
      'Asks for a line of text; null on Cancel. options is the starting text, or {"title": …, "default": …}.',
    ),
    show: method(
      {
        message: t.string,
        options: t.optional(
          t.record({
            title,
            buttons: t.optional(t.list(t.string)),
            icon: t.optional(t.enum(["info", "warning", "error", "question"])),
          }),
        ),
      },
      t.optional(t.string),
      "Shows message with buttons of your own; returns the label of the one chosen, or null (Escape).",
    ),
    openFile: method(
      {
        options: t.optional(
          t.record({
            title,
            folder: t.optional(t.path),
            kinds: t.optional(t.list(t.enum(["note", "image", "music", "movie", "file"]))),
          }),
        ),
      },
      t.optional(t.path),
      'The desktop\'s file picker; returns the chosen file\'s path, or null. options: {"title": …, "folder": …, "kinds": ["image", …]}.',
    ),
    saveFile: method(
      {
        options: t.optional(
          t.record({ title, folder: t.optional(t.path), name: t.optional(t.string) }),
        ),
      },
      t.optional(t.path),
      "The desktop's Save As picker; returns the path to write to, or null.",
    ),
    pickColor: method(
      { color: t.optional(t.color) },
      t.optional(t.color),
      'A colour picker starting at color; returns "#rrggbb", or null.',
    ),
    pickFont: method(
      { font: t.optional(t.value(Font)) },
      t.optional(t.value(Font)),
      "A font picker starting at font; returns the Font chosen, or null.",
    ),
  },
});
