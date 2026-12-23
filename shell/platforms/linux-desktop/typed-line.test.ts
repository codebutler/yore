import { expect, test } from "bun:test";
import { editLine, EMPTY_LINE, selectAll, typeInto, type TypedLine } from "./typed-line.ts";

const KEYS = {
  Backspace: 8,
  Delete: 127,
  Home: 0x4000004a,
  End: 0x4000004d,
  Right: 0x4000004f,
  Left: 0x40000050,
  Down: 0x40000051,
  Up: 0x40000052,
};
const typed = (text: string) => typeInto(EMPTY_LINE, text, 99);
/** The line after `keys` ("Shift+Left"), as "ab[cd|ef": the caret is "|", the
 *  selection's other end "[". */
function after(line: TypedLine, ...keys: string[]): string {
  for (const each of keys) {
    const parts = each.split("+");
    const code = KEYS[parts.at(-1) as keyof typeof KEYS];
    const next = editLine(line, {
      code,
      shift: parts.includes("Shift"),
      ctrl: parts.includes("Ctrl"),
    });
    if (!next) throw new Error(`${each} edits nothing`);
    line = next;
  }
  const { characters, anchor, caret } = line;
  const marks = [...characters.map((each, at) => (at === caret ? `|${each}` : each))];
  if (caret === characters.length) marks.push("|");
  if (anchor !== caret) marks[anchor] = `[${marks[anchor] ?? ""}`;
  return marks.join("");
}

test("the arrows, Home and End move the caret, and stop at the ends", () => {
  const line = typed("abc");
  expect(after(line)).toBe("abc|");
  expect(after(line, "Left")).toBe("ab|c");
  expect(after(line, "Left", "Right", "Right")).toBe("abc|");
  expect(after(line, "Home")).toBe("|abc");
  expect(after(line, "Up", "Left")).toBe("|abc");
  expect(after(line, "Home", "End")).toBe("abc|");
  expect(after(line, "Ctrl+Left")).toBe("|abc");
  expect(after(line, "Home", "Down")).toBe("abc|");
});

test("Shift selects, and an arrow leaves the selection by its own end", () => {
  const line = typed("abcd");
  expect(after(line, "Left", "Shift+Left", "Shift+Left")).toBe("a|bc[d");
  expect(after(line, "Left", "Shift+Left", "Shift+Left", "Left")).toBe("a|bcd");
  expect(after(line, "Left", "Shift+Left", "Shift+Left", "Right")).toBe("abc|d");
  expect(after(line, "Shift+Home")).toBe("|abcd[");
  expect(after(line, "Home", "Shift+End")).toBe("[abcd|");
});

test("Backspace and Delete take what is selected, or one beside the caret", () => {
  const line = typed("abcd");
  expect(after(line, "Backspace")).toBe("abc|");
  expect(after(line, "Delete")).toBe("abcd|");
  expect(after(line, "Home", "Delete")).toBe("|bcd");
  expect(after(line, "Home", "Backspace")).toBe("|abcd");
  expect(after(line, "Left", "Shift+Left", "Delete")).toBe("ab|d");
  expect(after(line, "Left", "Left", "Ctrl+Backspace")).toBe("|cd");
  expect(after(line, "Left", "Left", "Ctrl+Delete")).toBe("ab|");
  expect(after(selectAll(line), "Backspace")).toBe("|");
});

test("typing replaces what is selected, by whole characters and up to the end", () => {
  const line = typed("né🔑d");
  expect(after(line, "Left", "Backspace")).toBe("né|d");
  expect(after(typeInto(selectAll(line), "xy", 99))).toBe("xy|");
  const inside = editLine(line, { code: KEYS.Home, shift: false, ctrl: false }) ?? line;
  expect(after(typeInto(inside, "ab", 99))).toBe("ab|né🔑d");
  expect(after(typeInto(line, "abc", 5))).toBe("né🔑da|");
  expect(after(typeInto(selectAll(line), "abcdef", 5))).toBe("abcde|");
});

test("other keys are not the line's", () => {
  expect(editLine(typed("a"), { code: 97, shift: false, ctrl: true })).toBeNull();
  expect(editLine(typed("a"), { code: 27, shift: false, ctrl: false })).toBeNull();
});
