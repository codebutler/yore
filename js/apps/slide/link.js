// Execute a button link. Task 4 wires card/rel; Task 8 adds url/file.

export async function executeLink(win, link) {
  if (!link) return;
  const { stack } = win._instance;
  if (link.kind === 'card') {
    win._instance.goto(link.index);
    return;
  }
  if (link.kind === 'rel') {
    const i = stack.current;
    const target =
      link.dir === 'next'  ? Math.min(i + 1, stack.cards.length - 1) :
      link.dir === 'prev'  ? Math.max(i - 1, 0) :
      link.dir === 'first' ? 0 :
      link.dir === 'last'  ? stack.cards.length - 1 : i;
    win._instance.goto(target);
  }
}
