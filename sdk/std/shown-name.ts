// A name from outside, as a question or a notice says it. People and programs
// choose their own names, so one can hold a line break and further sentences, or
// marks that turn round what stands beside it.
//
// ```ts
// confirmDialog(`Warn ${shownName(user.screenName) || "this user"}?`);
// ```

/** Characters that are not seen but may change what is read. */
export const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

/** `name` in one line of at most `longest` characters, without what is not seen.
 *  "" when nothing is left. */
export function shownName(name: string | null | undefined, longest = 64): string {
  const line = Array.from(
    (name ?? "")
      .slice(0, 8 * longest)
      .replace(/\s+/g, " ")
      .replace(UNSEEN, "")
      .replace(/ +/g, " ")
      .trim(),
  );
  return line.length > longest ? `${line.slice(0, longest).join("").trimEnd()}…` : line.join("");
}

/** `shownName` in quotation marks, which the name cannot end. "" when nothing is
 *  left of it. */
export function quotedName(name: string | null | undefined, longest?: number): string {
  const shown = shownName(name?.replace(/["“”„‟«»〝〞〟＂]/g, ""), longest);
  return shown && `“${shown}”`;
}
