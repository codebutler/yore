/** A text with every half of a character, which is none, as the sign for that.
 *  As long as it was. What reads text as UTF-8 refuses the halves. */
export const wholeText = (text: string): string => text.replace(/\p{Cs}/gu, "\ufffd");
