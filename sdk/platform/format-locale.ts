// The language that dates, times and numbers are written in, where that is
// not the one the engine takes for the user's (Linux: `LC_TIME`, which may be
// another than the programs' words are in).
let current: string | undefined;

export function useFormatLocale(locale: string | undefined): () => void {
  const before = current;
  current = locale;
  return () => {
    current = before;
  };
}

/** For `Intl` and the `toLocale…` methods: undefined is the engine's own. */
export const formatLocale = (): string | undefined => current;

const SCRIPTS: Readonly<Record<string, string>> = { latin: "Latn", cyrillic: "Cyrl" };

/** A locale of the C library as `Intl` names it: `de_DE.UTF-8` is `de-DE`.
 *  None for `C`, which is no language. */
export function intlLocale(locale: string): string | undefined {
  const found = /^([a-z]{2,3})(?:_([A-Z]{2}))?(?:\.[^@]*)?(?:@(\w+))?$/.exec(locale);
  if (!found?.[1]) return undefined;
  const [, language, country, modifier = ""] = found;
  return [language, SCRIPTS[modifier], country].filter(Boolean).join("-");
}
