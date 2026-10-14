export type MonoFontId = "iosevka" | "krypton";

export const MONO_FONT_OPTIONS: readonly { value: MonoFontId; label: string }[] = [
  { value: "iosevka", label: "Iosevka Term Slab" },
  { value: "krypton", label: "Monaspace Krypton" },
];

export function parseMonoFontId(value: string | null | undefined): MonoFontId {
  return value === "krypton" ? "krypton" : "iosevka";
}
