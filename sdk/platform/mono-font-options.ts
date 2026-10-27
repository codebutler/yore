export type MonoFontId = "spleen" | "departure" | "iosevka" | "krypton";

/** The default terminal face: Spleen, an 8×16 console font in the line of
 *  Linux and BSD text consoles. */
export const DEFAULT_MONO_FONT: MonoFontId = "spleen";
export const DEFAULT_CODE_FONT: MonoFontId = "departure";

export const MONO_FONT_OPTIONS: readonly { value: MonoFontId; label: string }[] = [
  { value: "spleen", label: "Spleen" },
  { value: "departure", label: "Departure Mono" },
  { value: "iosevka", label: "Iosevka Term Slab" },
  { value: "krypton", label: "Monaspace Krypton" },
];

export function parseMonoFontId(
  value: string | null | undefined,
  fallback: MonoFontId = DEFAULT_MONO_FONT,
): MonoFontId {
  return MONO_FONT_OPTIONS.some((option) => option.value === value)
    ? (value as MonoFontId)
    : fallback;
}
