// The desktop's font faces as a program names them — a pure leaf, shared by
// Wrench (the Properties window's Font row, its controls) and the Wren
// stdlib (Dialog.pickFont, Font values).

/** The faces the Font editor offers: the toolkit's semantic families (there
 *  is no arbitrary font-family), labelled by the face each one renders. "" is
 *  the window's own face. Wrench stores it as `fontName`. */
export const FONT_FAMILIES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "", label: "VT323 (default)" },
  { value: "display", label: "Bitcount" },
  { value: "code", label: "Monaspace Krypton" },
  { value: "classic-mono", label: "Courier" },
  { value: "serif", label: "Instrument Serif" },
  { value: "workbench", label: "Workbench" },
  { value: "technical", label: "Share Tech Mono" },
  { value: "chat", label: "Cairo" },
  { value: "handwriting", label: "Comic Neue" },
];
