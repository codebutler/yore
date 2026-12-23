// A file's name on Linux may have letters a name on Windows cannot. Such a
// letter is told as one of Unicode's private ones, which Windows shows as a
// small box, and macOS and Linux turn back (Services for Macintosh began it).

const LETTERS = new Map([
  ['"', "\uf020"],
  ["*", "\uf021"],
  [":", "\uf022"],
  ["<", "\uf023"],
  [">", "\uf024"],
  ["?", "\uf025"],
  ["\\", "\uf026"],
  ["|", "\uf027"],
]);
const BACK = new Map(Array.from(LETTERS, ([letter, told]) => [told, letter]));
/** At a name's end, where Windows drops them. */
const [SPACE, DOT] = ["\uf028", "\uf029"];

/** A name as others are told it. */
export function toldName(name: string): string {
  let told = "";
  for (const letter of name) {
    const code = letter.charCodeAt(0);
    told += LETTERS.get(letter) ?? (code < 0x20 ? String.fromCharCode(0xf000 + code) : letter);
  }
  const last = told.at(-1);
  if (last === " ") return told.slice(0, -1) + SPACE;
  return last === "." ? told.slice(0, -1) + DOT : told;
}

/** The name on this computer that others say so. */
export function ownName(told: string): string {
  let name = "";
  for (const letter of told) {
    const code = letter.charCodeAt(0);
    if (letter === SPACE) name += " ";
    else if (letter === DOT) name += ".";
    else if (code > 0xf000 && code < 0xf020) name += String.fromCharCode(code - 0xf000);
    else name += BACK.get(letter) ?? letter;
  }
  return name;
}
