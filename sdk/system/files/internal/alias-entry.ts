interface Leading {
  readonly type?: string;
  readonly target?: unknown;
  /** Where a symbolic link leads; it is listed as what is there. */
  readonly linkTarget?: unknown;
}

/** Whether an entry leads to something else: a Yore alias or shortcut, or a
 *  symbolic link. */
export function isAliasEntry(entry: Leading): boolean {
  return (
    entry.type === "alias" || entry.type === "shortcut" || typeof entry.linkTarget === "string"
  );
}

/** The path an alias or a link leads to, or null. */
export function aliasTarget(entry: Leading): string | null {
  if (typeof entry.linkTarget === "string") return entry.linkTarget;
  return entry.type === "alias" && typeof entry.target === "string" ? entry.target : null;
}
