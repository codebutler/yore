// The desktop's font faces as a program names them — a pure leaf, shared by
// Wrench (the Properties window's Font row, its controls) and the Wren
// stdlib (Dialog.pickFont, Font values).

/** The faces the Font editor offers: the toolkit's semantic families (there
 *  is no arbitrary font-family). The code family follows the system monospace
 *  preference. "" is the window's own face. Wrench stores it as `fontName`. */
export const FONT_FAMILIES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "", label: "VT323 (default)" },
  { value: "display", label: "Bitcount" },
  { value: "code", label: "System monospace" },
  { value: "classic-mono", label: "Courier" },
  { value: "serif", label: "Instrument Serif" },
  { value: "heading", label: "Chakra Petch" },
  { value: "technical", label: "Share Tech Mono" },
  { value: "chat", label: "Cairo" },
  { value: "handwriting", label: "Comic Neue" },
];
