// The words of a Page document, for its small picture. One pass over the
// characters that knows no nesting: a document made to be deep, unclosed or
// cut off in the middle costs no more than its length, so the start of one
// will do. It is no reader of documents (sdk/gui/rich-text-codec.ts is): it
// tells words from markup and where lines end, and nothing else.

/** What a document in the tree form begins with. JSON follows it. */
export const RICH_TEXT_TREE_HEADER = "YORE-RICH-TEXT\n";

/** Elements a line ends at. */
const BLOCKS = new Set(
  "ADDRESS ARTICLE ASIDE BLOCKQUOTE BR DD DIV DL DT FIGURE FOOTER H1 H2 H3 H4 H5 H6 HEADER HR LI OL P PRE SECTION TABLE TR UL".split(
    " ",
  ),
);
/** Elements whose content is not words. */
const SILENT = new Set(["SCRIPT", "STYLE", "TEMPLATE", "TITLE"]);

/** More than any small picture has room for. */
const MOST_CHARACTERS = 4096;

/** Puts words into lines, white space as one space. */
class Lines {
  readonly #lines: string[] = [];
  readonly #most: number;
  #line: string[] = [];
  #spaced = true;
  #room = MOST_CHARACTERS;

  constructor(most: number) {
    this.#most = most;
  }

  get full(): boolean {
    return this.#lines.length >= this.#most || this.#room <= 0;
  }

  words(text: string): void {
    const plain = text.slice(0, MOST_CHARACTERS).replace(/\s+/g, " ");
    const words = this.#spaced && plain.startsWith(" ") ? plain.slice(1) : plain;
    if (!words) return;
    this.#line.push(words);
    this.#room -= words.length;
    this.#spaced = words.endsWith(" ");
  }

  end(): void {
    const line = this.#line.join("").trimEnd();
    if (line) this.#lines.push(line);
    this.#line = [];
    this.#spaced = true;
  }

  all(): string[] {
    this.end();
    return this.#lines.slice(0, this.#most);
  }
}

/** The first `most` lines of words in `source`, the start of a Page
 *  document in either of its forms. */
export function pageLines(source: string, most: number): string[] {
  const lines = new Lines(most);
  if (source.startsWith(RICH_TEXT_TREE_HEADER)) treeWords(source, lines);
  else markupWords(source, lines);
  return lines.all();
}

function markupWords(source: string, lines: Lines): void {
  let at = 0;
  while (at < source.length && !lines.full) {
    const open = source.indexOf("<", at);
    const text = source.slice(at, open < 0 ? undefined : open);
    // What a character is does not show in a picture this small.
    if (text) lines.words(text.replace(/&nbsp;/g, " ").replace(/&#?\w{1,8};/g, "x"));
    if (open < 0) return;
    if (source.startsWith("<!--", open)) {
      const close = source.indexOf("-->", open);
      if (close < 0) return;
      at = close + 3;
      continue;
    }
    const name = /^\/?([a-z][a-z0-9]{0,9})/i.exec(source.slice(open + 1, open + 12));
    const tag = name?.[1]?.toUpperCase() ?? "";
    if (!name && !"/!?".includes(source[open + 1] ?? " ")) {
      lines.words("<"); // as in "a < b"
      at = open + 1;
      continue;
    }
    // To the end of the tag, past what is in quotes.
    let quote = "";
    for (at = open + 1; at < source.length; at++) {
      const char = source[at] ?? "";
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === ">") break;
      else if (char === '"' || char === "'") quote = char;
    }
    at++;
    if (BLOCKS.has(tag)) lines.end();
    if (SILENT.has(tag) && !name?.[0].startsWith("/")) {
      const close = source.indexOf("</", at);
      if (close < 0) return;
      at = close;
    }
  }
}

/** Where the JSON string that opens at `open` closes, or the end. */
function closing(source: string, open: number): number {
  let at = open + 1;
  while (at < source.length && source[at] !== '"') at += source[at] === "\\" ? 2 : 1;
  return Math.min(at, source.length);
}

function treeWords(source: string, lines: Lines): void {
  // Every string of the JSON: one before a colon is a key, and the next is
  // that key's value.
  let key = "";
  let at = RICH_TEXT_TREE_HEADER.length;
  while (!lines.full) {
    const open = source.indexOf('"', at);
    if (open < 0) return;
    const close = closing(source, open);
    at = close + 1;
    if (source[at] === ":") key = source.slice(open + 1, Math.min(close, open + 20));
    else {
      if (key === "data")
        lines.words(
          source
            .slice(open + 1, Math.min(close, open + 1 + MOST_CHARACTERS))
            .replace(/\\(?:u[0-9a-f]{4}|.)/gi, " "),
        );
      else if (key === "tagName" && BLOCKS.has(source.slice(open + 1, Math.min(close, open + 20))))
        lines.end();
      key = "";
    }
  }
}
