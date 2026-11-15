// The value a PropertyGrid `font` row reads and writes. A font is five facts
// (family, size, bold, italic, underline), but a grid value is a scalar, so a
// font row carries them as ONE string — the JSON of `PropertyFont` — and an
// edit changes all five in a single `{ key, value, phase }` report (one undo
// step, however many of the facts moved). Pure, bun-tested.

export interface PropertyFont {
  /** An option value from the row's `families`. */
  readonly family: string;
  /** Pixels. */
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

export const DEFAULT_PROPERTY_FONT: PropertyFont = {
  family: "",
  size: 14,
  bold: false,
  italic: false,
  underline: false,
};

/** The row value for a font. Key order is fixed so equal fonts compare equal
 *  as strings. */
export function formatPropertyFont(font: PropertyFont): string {
  return JSON.stringify({
    family: font.family,
    size: font.size,
    bold: font.bold,
    italic: font.italic,
    underline: font.underline,
  });
}

/** Reads a row value back; anything missing or malformed takes the default,
 *  so a blank (MIXED) row still opens a usable editor. */
export function parsePropertyFont(value: unknown): PropertyFont {
  let raw: unknown = null;
  if (typeof value === "string" && value.trim()) {
    try {
      raw = JSON.parse(value);
    } catch {
      raw = null;
    }
  }
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const size = Number(record.size);
  return {
    family: typeof record.family === "string" ? record.family : DEFAULT_PROPERTY_FONT.family,
    size: Number.isFinite(size) && size > 0 ? size : DEFAULT_PROPERTY_FONT.size,
    bold: record.bold === true,
    italic: record.italic === true,
    underline: record.underline === true,
  };
}

/** The row's one-line summary: `System monospace, 14px, Bold Italic`. */
export function describePropertyFont(
  font: PropertyFont,
  families: readonly { readonly value: string; readonly label: string }[],
): string {
  const family = families.find((f) => f.value === font.family)?.label ?? (font.family || "Default");
  const style = [font.bold && "Bold", font.italic && "Italic", font.underline && "Underline"]
    .filter(Boolean)
    .join(" ");
  return [family, `${String(font.size)}px`, style].filter(Boolean).join(", ");
}

/** A `list` row's value is its items one per line; the summary counts them. */
export function describePropertyList(value: string): string {
  const count = value === "" ? 0 : value.split("\n").length;
  return count === 1 ? "(1 item)" : `(${String(count)} items)`;
}
