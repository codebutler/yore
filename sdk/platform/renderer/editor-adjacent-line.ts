/** Locate an adjacent logical row for add-cursor commands. The host hit-tests
 * at its first (down) or last (up) shaped row, preserving the desired x even
 * when the current logical line wraps. Offsets refer to unchanged document bytes. */
export function editorAdjacentLine(text: string, at: number, down: boolean) {
  const start = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
  let target: number;
  if (down) {
    const newline = text.indexOf("\n", at);
    if (newline < 0) return null;
    target = newline + 1;
  } else {
    if (!start) return null;
    target = start < 2 ? 0 : text.lastIndexOf("\n", start - 2) + 1;
  }
  const newline = text.indexOf("\n", target);
  const end =
    newline < 0
      ? text.length
      : newline > target && text[newline - 1] === "\r"
        ? newline - 1
        : newline;
  return { start: target, end, probe: down ? target : Math.max(target, end - 1) };
}
