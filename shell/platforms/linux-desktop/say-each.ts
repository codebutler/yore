const MOST_LINES = 8;
const LONGEST_LINE = 100;
/** What turns the text around it the other way (Unicode's Bidi_Control). */
const TURNS_TEXT = /\p{Bidi_Control}/gu;

/** What programs say of themselves, each on a line of its own that is not too
 *  long, and not too many: none can push the buttons off the screen. */
export function sayEach(lines: readonly string[]): string {
  const each = lines.map((line) => {
    const flat = Array.from(line.replace(TURNS_TEXT, "").replace(/\s+/g, " ").trim());
    return flat.length > LONGEST_LINE ? `${flat.slice(0, LONGEST_LINE).join("")}…` : flat.join("");
  });
  const more = each.length - MOST_LINES;
  return more > 0
    ? [...each.slice(0, MOST_LINES), `and ${String(more)} more`].join("\n")
    : each.join("\n");
}
