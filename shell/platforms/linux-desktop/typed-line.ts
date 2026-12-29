// One line that is typed on the lock screen: its characters, where the caret
// is and what is selected. The lock hears its keys itself (lock.ts), so no
// field of the toolkit's can edit it.

export interface TypedLine {
  readonly characters: readonly string[];
  /** Where the selection began; the caret is its other end. */
  readonly anchor: number;
  readonly caret: number;
}

export const EMPTY_LINE: TypedLine = { characters: [], anchor: 0, caret: 0 };

/** SDL's codes of the keys that edit a line. */
const BACKSPACE = 8;
const DELETE = 127;
const HOME = 0x4000004a;
const END = 0x4000004d;
const RIGHT = 0x4000004f;
const LEFT = 0x40000050;
const DOWN = 0x40000051;
const UP = 0x40000052;

/** What is selected; both ends are the caret where nothing is. */
export const selected = ({ anchor, caret }: TypedLine): readonly [number, number] => [
  Math.min(anchor, caret),
  Math.max(anchor, caret),
];

const replaced = (
  { characters }: TypedLine,
  from: number,
  to: number,
  by: readonly string[],
): TypedLine => ({
  characters: [...characters.slice(0, from), ...by, ...characters.slice(to)],
  anchor: from + by.length,
  caret: from + by.length,
});

/** Types over what is selected, as far as there is room. */
export function typeInto(line: TypedLine, text: string, longest: number): TypedLine {
  const [from, to] = selected(line);
  const room = longest - line.characters.length + (to - from);
  return replaced(line, from, to, Array.from(text).slice(0, Math.max(0, room)));
}

/** What a key makes of the line; null for a key that does not edit it. With
 *  Ctrl it goes as far as it can: where a password's words end is not shown. */
export function editLine(
  line: TypedLine,
  key: { readonly code: number; readonly shift: boolean; readonly ctrl: boolean },
): TypedLine | null {
  const { caret } = line;
  const end = line.characters.length;
  const [from, to] = selected(line);
  const go = (place: number): TypedLine => {
    const at = Math.min(end, Math.max(0, place));
    return { ...line, anchor: key.shift ? line.anchor : at, caret: at };
  };
  const step = (by: 1 | -1): TypedLine => {
    if (key.ctrl) return go(by < 0 ? 0 : end);
    // Without Shift an arrow leaves the selection by the end it points to.
    if (from !== to && !key.shift) return go(by < 0 ? from : to);
    return go(caret + by);
  };
  const erase = (by: 1 | -1): TypedLine => {
    if (from !== to) return replaced(line, from, to, []);
    const other = key.ctrl ? (by < 0 ? 0 : end) : Math.min(end, Math.max(0, caret + by));
    return replaced(line, Math.min(caret, other), Math.max(caret, other), []);
  };
  switch (key.code) {
    case BACKSPACE:
      return erase(-1);
    case DELETE:
      return erase(1);
    case LEFT:
      return step(-1);
    case RIGHT:
      return step(1);
    case HOME:
    case UP:
      return go(0);
    case END:
    case DOWN:
      return go(end);
    default:
      return null;
  }
}

export const selectAll = (line: TypedLine): TypedLine => ({
  ...line,
  anchor: 0,
  caret: line.characters.length,
});
