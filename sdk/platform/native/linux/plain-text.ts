/** Another program's text for a dialog of the desktop's: one line of at most
 *  `most` characters, without what moves or hides the text around it (control
 *  and bidirectional characters, invisible ones). */
export function plainText(value: string, most: number): string {
  const all = Array.from(
    value
      // Enough to be cut below, however much was sent.
      .slice(0, most * 8)
      // Half a character, which the cut may have left.
      .replace(/\p{Cs}/gu, "")
      // The joiners are letters' own in some scripts.
      .replace(/(?![\u200c\u200d])\p{Cf}/gu, "")
      .replace(/[\p{Cc}\s\u2800]+/gu, " ")
      .trim(),
  );
  return all.length > most ? `${all.slice(0, most).join("").trimEnd()}…` : all.join("");
}
