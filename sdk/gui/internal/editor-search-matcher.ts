import type { EditorSearchMatch, EditorSearchQuery } from "./editor-search.ts";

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
    if (key.length === 2 && first > 0 && first < match.length)
      return (match[first] ?? "") + key.charAt(1);
    return literal;
  });
}

/** Worker-owned matching; UTF-16 offsets refer to the exact supplied document. */
export function matchEditorSearch(
  document: string,
  query: EditorSearchQuery,
): readonly EditorSearchMatch[] {
  if (!query.text) return [];
  const pattern = query.regexp ? query.text : query.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(pattern, query.caseSensitive ? "gmu" : "gimu");
  const matches: EditorSearchMatch[] = [];
  for (const match of document.matchAll(expression)) {
    const from = match.index,
      to = from + match[0].length;
    if (
      query.wholeWord &&
      (identifier.test(previousCodePoint(document, from)) ||
        identifier.test(String.fromCodePoint(document.codePointAt(to) ?? 0)))
    )
      continue;
    matches.push({
      from,
      to,
      replacement: query.regexp
        ? substitution(query.replacement, match, document)
        : query.replacement,
    });
  }
  return matches;
}
