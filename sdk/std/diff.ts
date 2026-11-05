// Line-level LCS diff — pure, dependency-free, bun-testable. Used by the
// Version History dialog to show what changed between a stored version
// and the current record. (The single-splice helper in
// sdk/net/yorelink/internal/text-diff.js serves a different need — minimal edits for a
// Y.Text — and can't express multi-hunk views.)
//
// Returns [{ kind: 'same' | 'del' | 'add', text }] in display order, or
// null when the changed region exceeds `maxLines` (caller falls back to
// a non-diff preview rather than freezing on a quadratic DP).

interface DiffEntry {
  kind: string;
  text?: string;
  count?: number;
}

export function diffLines(prevText: unknown, nextText: unknown, { maxLines = 2000 } = {}) {
  const a = String(prevText).split("\n");
  const b = String(nextText).split("\n");

  // Trim the common prefix/suffix so the quadratic LCS only runs over
  // the changed middle — typical edits touch a few lines of a long doc.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n > maxLines || m > maxLines) return null;

  // LCS lengths, bottom-up. dp[i][j] = LCS of a[start+i..endA) vs
  // b[start+j..endB).
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const row = dp[i];
      const nextRow = dp[i + 1];
      if (!row || !nextRow) throw new Error("LCS table is incomplete");
      const diagonal = nextRow[j + 1];
      const below = nextRow[j];
      const right = row[j + 1];
      if (diagonal === undefined || below === undefined || right === undefined)
        throw new Error("LCS table row is incomplete");
      row[j] = a[start + i] === b[start + j] ? diagonal + 1 : Math.max(below, right);
    }
  }

  const out = [];
  for (let k = 0; k < start; k++) out.push({ kind: "same", text: a[k] });
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      out.push({ kind: "same", text: a[start + i] });
      i++;
      j++;
    } else {
      const row = dp[i];
      const nextRow = dp[i + 1];
      const down = nextRow?.[j];
      const right = row?.[j + 1];
      if (down === undefined || right === undefined)
        throw new Error("LCS traversal left the initialized table");
      if (down >= right) {
        out.push({ kind: "del", text: a[start + i] });
        i++;
      } else {
        out.push({ kind: "add", text: b[start + j] });
        j++;
      }
    }
  }
  while (i < n) out.push({ kind: "del", text: a[start + i++] });
  while (j < m) out.push({ kind: "add", text: b[start + j++] });
  for (let k = endA; k < a.length; k++) out.push({ kind: "same", text: a[k] });
  return out;
}

// Collapse long unchanged runs for display: keep `context` same-lines on
// each side of a change, replace the rest with { kind: 'skip', count }.
export function collapseContext(diff: DiffEntry[] | null, { context = 2 } = {}) {
  if (!diff) return null;
  const keep = new Set();
  for (let i = 0; i < diff.length; i++) {
    const entry = diff[i];
    if (!entry || entry.kind === "same") continue;
    for (let k = Math.max(0, i - context); k <= Math.min(diff.length - 1, i + context); k++) {
      keep.add(k);
    }
  }
  const out = [];
  let skipped = 0;
  for (let i = 0; i < diff.length; i++) {
    if (keep.has(i)) {
      if (skipped > 0) {
        out.push({ kind: "skip", count: skipped });
        skipped = 0;
      }
      out.push(diff[i]);
    } else {
      skipped++;
    }
  }
  if (skipped > 0) out.push({ kind: "skip", count: skipped });
  return out;
}
