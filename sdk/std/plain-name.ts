// Names that somebody else chose (a network's, a device's, a program's), as the
// interface shows them.

/** A name somebody else gave a network or a device, as text that stays on its
 *  line and in its order, and is no longer than `most`. */
export function plainName(name: string, most = 64): string {
  const plain = Array.from(
    name
      // What has no look of its own; an emoji is held together by U+200D.
      .replace(/(?!\u200d)[\p{Cf}\u115f\u1160\u3164\uffa0]/gu, "")
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
      .trim(),
  );
  return plain.length > most
    ? `${plain.slice(0, most - 1).join("")}…`
    : plain.join("") || "(no name)";
}
