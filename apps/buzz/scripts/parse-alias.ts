// Leaf helper: parses "/foo a b c" into { name: "foo", args: ["a","b","c"] }.
// Lives in its own module (no DOM / VFS / identity imports) so the bun-test
// suite can import it headless. Whitespace split for v1; quoted-string
// preservation can layer on later if scripts need it.

export function parseAlias(text: string | number) {
  if (typeof text !== "string") return null;
  if (!text.startsWith("/")) return null;
  const trimmed = text.slice(1).trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  return { name: parts[0], args: parts.slice(1) };
}
