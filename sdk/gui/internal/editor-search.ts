/** Shared search policy. Hosts provide fields and buttons; matching and
 * replacement edits use the committed document and UTF-16 transaction offsets. */
export interface EditorSearchQuery {
  readonly text: string;
  readonly replacement: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regexp: boolean;
}
export interface EditorSearchMatch {
  readonly from: number;
  readonly to: number;
  readonly replacement: string;
}
export interface EditorSearchState {
  readonly open: boolean;
  readonly query: EditorSearchQuery;
  readonly matches: readonly EditorSearchMatch[];
  readonly error: string | null;
}
export type EditorSearchInput =
  | { readonly action: "update"; readonly query: Partial<EditorSearchQuery> }
  | { readonly action: "next" | "previous" | "replace" | "replace-all" | "close" };

const identifier = /[\p{L}\p{N}_]/u;
function previousCodePoint(text: string, at: number): string {
  if (!at) return "";
  const last = text.charCodeAt(at - 1);
  return text.slice(last >= 0xdc00 && last <= 0xdfff ? Math.max(0, at - 2) : at - 1, at);
}

function substitution(template: string, match: RegExpExecArray, document: string): string {
  return template.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/g, (literal, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return match[0];
    if (key === "`") return document.slice(0, match.index);
    if (key === "'") return document.slice(match.index + match[0].length);
    if (key.startsWith("<")) return match.groups ? (match.groups[key.slice(1, -1)] ?? "") : literal;
    const index = Number(key);
    if (index > 0 && index < match.length) return match[index] ?? "";
    const first = Number(key[0]);
    if (key.length === 2 && first > 0 && first < match.length) return (match[first] ?? "") + key[1];
    return literal;
  });
}

export class EditorSearch {
  open = false;
  #query: EditorSearchQuery = {
    text: "",
    replacement: "",
    caseSensitive: false,
    wholeWord: false,
    regexp: false,
  };
  #document: string | null = null;
  #matches: readonly EditorSearchMatch[] = [];
  #error: string | null = null;
  update(query: Partial<EditorSearchQuery>): void {
    this.#query = { ...this.#query, ...query };
    this.#document = null;
  }
  state(document: string): EditorSearchState {
    if (this.#document !== document) {
      this.#document = document;
      this.#matches = [];
      this.#error = null;
      if (this.#query.text) {
        try {
          const pattern = this.#query.regexp
            ? this.#query.text
            : this.#query.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const expression = new RegExp(pattern, this.#query.caseSensitive ? "gmu" : "gimu");
          const matches: EditorSearchMatch[] = [];
          for (const match of document.matchAll(expression)) {
            const from = match.index,
              to = from + match[0].length;
            if (
              this.#query.wholeWord &&
              (identifier.test(previousCodePoint(document, from)) ||
                identifier.test(String.fromCodePoint(document.codePointAt(to) ?? 0)))
            )
              continue;
            matches.push({
              from,
              to,
              replacement: this.#query.regexp
                ? substitution(this.#query.replacement, match, document)
                : this.#query.replacement,
            });
          }
          this.#matches = matches;
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          this.#error = error.message;
        }
      }
    }
    return { open: this.open, query: this.#query, matches: this.#matches, error: this.#error };
  }
  find(
    document: string,
    selection: { anchor: number; focus: number },
    forward: boolean,
  ): EditorSearchMatch | null {
    const matches = this.state(document).matches;
    const start = Math.min(selection.anchor, selection.focus),
      end = Math.max(selection.anchor, selection.focus);
    const current = matches.findIndex((match) => match.from === start && match.to === end);
    if (current >= 0)
      return matches[(current + (forward ? 1 : matches.length - 1)) % matches.length];
    return forward
      ? (matches.find((match) => match.from >= end) ?? matches[0] ?? null)
      : ([...matches].reverse().find((match) => match.to <= start) ?? matches.at(-1) ?? null);
  }
}
