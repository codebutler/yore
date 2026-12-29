// Locales as the Language panel names them.
import { intlLocale } from "../../../../sdk/platform/format-locale.ts";

const named = (tag: string, language: string) => {
  try {
    return new Intl.DisplayNames([language], {
      type: "language",
      languageDisplay: "standard",
      fallback: "none",
    }).of(tag);
  } catch {
    return undefined;
  }
};

/** `German (Germany)`, and `Deutsch`, its own word for itself. */
export function localeName(locale: string): { readonly label: string; readonly own: string } {
  const tag = intlLocale(locale);
  if (!tag) return { label: "None", own: "" };
  const [language = ""] = tag.split("-");
  const label = named(tag, "en") ?? locale.replace(".UTF-8", "");
  // Two of one place (Catalan's Valencian) are told apart.
  const [, modifier] = locale.split("@");
  const more = modifier && !/^(?:latin|cyrillic|euro)$/.test(modifier) ? `, ${modifier}` : "";
  const own = named(language, language) ?? "";
  return { label: label + more, own: label.startsWith(own) ? "" : own };
}

/** A date, a time and an amount as `locale` writes them. */
export function formatsSample(locale: string, at: Date): string {
  const tag = intlLocale(locale) ?? "en-US-POSIX";
  return [
    new Intl.DateTimeFormat(tag, { dateStyle: "full" }).format(at),
    new Intl.DateTimeFormat(tag, { timeStyle: "short" }).format(at),
    new Intl.NumberFormat(tag, { minimumFractionDigits: 2 }).format(1234567.8),
  ]
    .join("\n")
    .replace(/[\u00a0\u202f]/g, " ");
}
