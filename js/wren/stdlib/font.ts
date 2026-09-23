// Font — the shape of the stdlib's immutable Font value, for the bindings
// that take or return one (Dialog.pickFont; Wrench's control.font and
// PrintDocument). Typing only: the class itself is hand-written Wren in
// font.wren (a value type needs a constructor and `with…` copies, which a
// value descriptor cannot say yet), over the same `fromMap_` / `toMap_` the
// generated code calls. Never emitted, never in STDLIB_SERVICES.

import { defineValue } from "../bindings/define.ts";
import { t } from "../bindings/types.ts";

export const Font = defineValue("Font", {
  description: "A font as one immutable value: face, size in pixels, and three styles.",
  fields: {
    name: t.string,
    size: t.num,
    bold: t.bool,
    italic: t.bool,
    underline: t.bool,
  },
});
