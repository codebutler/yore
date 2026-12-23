/** Whether an entry leads to something else: a Yore alias or shortcut, or a
 *  symbolic link, which is listed as what it leads to with where that is. */
export function isAliasEntry(entry: {
  readonly type?: string;
  readonly target?: unknown;
}): boolean {
  return (
    entry.type === "alias" ||
    entry.type === "shortcut" ||
    (typeof entry.target === "string" && entry.target !== "")
  );
}
