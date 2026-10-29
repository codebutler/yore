export interface Version<T> {
  path: string;
  event: T & { createdAt?: number; updatedAt?: number };
}

export function collapseById<T extends Version<{ createdAt?: number; updatedAt?: number }>>(
  slots: T[],
): {
  shown: T | null;
  conflict: { versions: T[] } | null;
} {
  const versions = [...slots].sort(
    (a, b) =>
      (b.event.updatedAt ?? b.event.createdAt ?? 0) -
        (a.event.updatedAt ?? a.event.createdAt ?? 0) || a.path.localeCompare(b.path),
  );
  return { shown: versions[0] ?? null, conflict: versions.length > 1 ? { versions } : null };
}

export function parseConflictName(
  basename: string,
): { base: string; host: string; date: string } | null {
  const match = /^(.*?) \(conflicted copy from (.+) (\d{4}-\d{2}-\d{2})\)(\.[^.]+)?$/.exec(
    basename,
  );
  return match ? { base: match[1] + (match[4] || ""), host: match[2], date: match[3] } : null;
}
