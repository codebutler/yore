/** Rank identifier matches without changing the application-provided vocabulary.
 * Prefixes win; otherwise prefer contiguous runs and word/camel-case boundaries. */
export function completionMatch(name: string, query: string): number | null {
  if (!query) return 0;
  const lower = name.toLowerCase(),
    needle = query.toLowerCase();
  if (lower.startsWith(needle)) return 10000 + (name.startsWith(query) ? 100 : 0) - name.length;
  let best: number | null = null;
  const firstNeedle = needle.charAt(0);
  for (
    let first = lower.indexOf(firstNeedle);
    first >= 0;
    first = lower.indexOf(firstNeedle, first + 1)
  ) {
    let at = first,
      score = -first;
    for (let i = 0; i < needle.length; i++) {
      const next = i ? lower.indexOf(needle.charAt(i), at + 1) : first;
      if (next < 0) {
        score = -Infinity;
        break;
      }
      const boundary =
        next === 0 ||
        /[_\d]/.test(name.charAt(next - 1)) ||
        (/[a-z]/.test(name.charAt(next - 1)) && /[A-Z]/.test(name.charAt(next)));
      score +=
        (boundary ? 20 : 0) +
        (i && next === at + 1 ? 12 : 0) +
        (name.charAt(next) === query.charAt(i) ? 2 : 0) -
        (i ? next - at - 1 : 0);
      at = next;
    }
    if (score !== -Infinity && (best === null || score > best)) best = score;
  }
  return best;
}
