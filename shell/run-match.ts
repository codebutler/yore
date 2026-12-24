// Which programs what is typed in Run stands for.

/** What a program is found by. */
export type FoundProgram = Readonly<{ id: string; label: string; keywords?: readonly string[] }>;

/** The programs `typed` stands for, the likeliest first: the one of that
 *  name, those whose name starts with it, those whose name has it, then those
 *  that say it of themselves (Wi-Fi, of the one that joins networks). */
export function matchPrograms<T extends FoundProgram>(typed: string, programs: readonly T[]): T[] {
  const needle = typed.trim().toLowerCase();
  if (!needle) return [];
  const ranked: T[][] = [[], [], [], []];
  for (const program of programs) {
    const names = [program.id.toLowerCase(), program.label.toLowerCase()];
    const rank = names.includes(needle)
      ? 0
      : names.some((name) => name.startsWith(needle))
        ? 1
        : names.some((name) => name.includes(needle))
          ? 2
          : program.keywords?.some((word) => word.toLowerCase().startsWith(needle))
            ? 3
            : null;
    if (rank !== null) ranked[rank]?.push(program);
  }
  return ranked.flatMap((each) => each.sort((a, b) => a.label.localeCompare(b.label)));
}

/** The folder `typed` names, unless a program has that name. Settings is one,
 *  and each of its panels says that word of itself. */
export function folderNamed<T extends { readonly type?: string; readonly name?: string }>(
  typed: string,
  entries: readonly T[],
  programs: readonly FoundProgram[],
): T | null {
  const needle = typed.trim().toLowerCase();
  if (programs.some(({ id, label }) => [id.toLowerCase(), label.toLowerCase()].includes(needle)))
    return null;
  return (
    entries.find((each) => each.type === "folder" && each.name?.toLowerCase() === needle) ?? null
  );
}
