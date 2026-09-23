// Font — a font as one immutable value: face, size (pixels) and three
// styles. Wrench controls read and set it (`Title.font =
// Title.font.withBold(true)`); Dialog.pickFont returns one; PrintDocument
// lines carry one. Built in the VM (constructors and `with…` copies are VM
// members); crosses the wire as a Map. Immutable, so `x.font.withBold(true)`
// can never be mistaken for changing x's font in place. Descriptor only
// (pure); the prose is docs/wren/desktop/font.md.
//
//   var f = Font.new("serif", 18)
//   f = f.withBold(true).withSize(24)
//
// `name` is one of the desktop's faces ("" is the default, "display",
// "code", "serif", …).

import { ctor, defineValue, method, prop } from "../bindings/define.ts";
import { t } from "../bindings/types.ts";

const fields = {
  name: t.string,
  size: t.num,
  bold: t.bool,
  italic: t.bool,
  underline: t.bool,
} as const;

/** The shape a copy returns (a value cannot name itself). */
const shape = defineValue("Font", { description: "A font.", fields });

/** A `with…` copy: every field as it is, but one. */
const copy = (field: keyof typeof fields, type: (typeof fields)[typeof field], what: string) =>
  method({ [field]: type } as { [K in typeof field]: typeof type }, t.value(shape), what, {
    wren: "return Font.new(name, size, bold, italic, underline)",
  });

export const Font = defineValue("Font", {
  description: "A font as one immutable value: face, size in pixels, and three styles.",
  fields,
  fieldDocs: {
    name: 'The face: "" for the default, or one of the desktop\'s faces.',
    size: "The size in pixels.",
    bold: "true when the text is bold.",
    italic: "true when the text is italic.",
    underline: "true when the text is underlined.",
  },
  constructors: {
    new: [
      ctor({ name: t.string, size: t.num }, "A Font in face name at size pixels, no styles.", {
        wren: `
          Ensure.positiveNum(size, "size")
          setMap_({"name": name, "size": size, "bold": false, "italic": false, "underline": false})
        `,
      }),
      ctor(
        { name: t.string, size: t.num, bold: t.bool, italic: t.bool, underline: t.bool },
        "A Font with every part given.",
        {
          wren: `
            Ensure.positiveNum(size, "size")
            setMap_({"name": name, "size": size, "bold": bold, "italic": italic, "underline": underline})
          `,
        },
      ),
    ],
  },
  props: {
    toString: prop(t.string, "The face, the size and the styles that are on.", {
      readOnly: true,
      wren: {
        get: `
          var styles = (bold ? " bold" : "") + (italic ? " italic" : "") + (underline ? " underline" : "")
          return "%(name == "" ? "default" : name) %(size)px%(styles)"
        `,
      },
    }),
  },
  methods: {
    withName: copy("name", t.string, "A copy in face name."),
    withSize: copy("size", t.num, "A copy at size pixels."),
    withBold: copy("bold", t.bool, "A copy, bold or not."),
    withItalic: copy("italic", t.bool, "A copy, italic or not."),
    withUnderline: copy("underline", t.bool, "A copy, underlined or not."),
    "==": method(
      { other: t.any },
      t.bool,
      "Whether other is a Font with the same face, size and styles.",
      {
        wren: `
        return other is Font && other.name == name && other.size == size &&
          other.bold == bold && other.italic == italic && other.underline == underline
      `,
      },
    ),
    "!=": method({ other: t.any }, t.bool, "Whether == is not.", {
      wren: "return !(this == other)",
    }),
  },
});
