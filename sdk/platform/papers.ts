// Papers, by their names in the printing standard (PWG 5101.1), which say
// their size: `iso_a4_210x297mm`.

/** A paper to choose. */
export interface Paper {
  readonly id: string;
  readonly label: string;
}

const LETTER = "na_letter_8.5x11in";
const A4 = "iso_a4_210x297mm";
/** Those sold everywhere, for a file that no printer limits. */
export const COMMON_PAPERS: readonly string[] = [
  A4,
  LETTER,
  "na_legal_8.5x14in",
  "iso_a3_297x420mm",
  "iso_a5_148x210mm",
];

const NAMES: Readonly<Record<string, string>> = {
  na_letter: "US Letter",
  na_legal: "US Legal",
  na_ledger: "US Tabloid",
  na_executive: "US Executive",
  na_invoice: "US Half Letter",
  "na_number-10": "Envelope No. 10",
  na_monarch: "Envelope Monarch",
  iso_dl: "Envelope DL",
  iso_c5: "Envelope C5",
  iso_c6: "Envelope C6",
  jpn_hagaki: "Postcard",
};

/** How wide and high it is upright, in millimetres; null where its name does
 *  not say. */
export function paperSize(id: string): { readonly width: number; readonly height: number } | null {
  const [, width, height, unit] = /_([\d.]+)x([\d.]+)(mm|in)$/.exec(id) ?? [];
  if (!unit) return null;
  const by = unit === "in" ? 25.4 : 1;
  return { width: Number(width) * by, height: Number(height) * by };
}

/** What people call it. */
export function paperLabel(id: string): string {
  const [, family = "", name = "", size = ""] = /^([^_]+)_([^_]+)_(.+)$/.exec(id) ?? [];
  const known = NAMES[`${family}_${name}`];
  if (known) return known;
  if (/^[ab]\d+$/.test(name) && (family === "iso" || family === "jis"))
    return `${family === "jis" ? "JIS " : ""}${name.toUpperCase()}`;
  const [, width, height, unit] = /^([\d.]+)x([\d.]+)(mm|in)$/.exec(size) ?? [];
  return unit ? `${width ?? ""} × ${height ?? ""} ${unit}` : id;
}

export const papersOf = (ids: readonly string[]): readonly Paper[] =>
  [...new Set(ids)]
    .filter((id) => paperSize(id) !== null && !id.startsWith("custom_"))
    .map((id) => ({ id, label: paperLabel(id) }));

/** The paper of the country a locale is of (`en_US.UTF-8`). */
export const regionPaper = (locale: string): string =>
  /^[a-z]+[-_](US|CA)\b/i.test(locale) ? LETTER : A4;
