import { expect, test } from "bun:test";
import { editorActsOn, type EditorKeyboardPlatform } from "../../platform/renderer/editor-key.ts";
import { TextEditingSession } from "./text-editing.ts";

const characters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 /\\|[]{}();,.=-";
const named = ["Enter", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown"];
const arrows = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "F1", "F3", "F8"];

for (const platform of ["mac", "other"] satisfies EditorKeyboardPlatform[])
  test(`every chord a code editor's session acts on is known before it is pressed (${platform})`, () => {
    const missed: string[] = [];
    const known: string[] = [];
    for (const key of [...characters.split(""), ...named, ...arrows])
      for (let bits = 1; bits < 16; bits++) {
        const modifiers = {
          shift: !!(bits & 1),
          ctrl: !!(bits & 2),
          alt: !!(bits & 4),
          meta: !!(bits & 8),
        };
        let handled = false;
        // Some keys act only somewhere: in a word, on a selection, mid-line.
        for (const [anchor, focus] of [
          [6, 6],
          [5, 8],
          [14, 14],
        ]) {
          const session = new TextEditingSession("foo (a)\nfoo b\nfoo c\n");
          session.apply({ input: { type: "select", anchor, focus } }, false, { code: true });
          const input = { type: "key", key, modifiers, platform } as const;
          handled ||= session.apply({ input }, false, { code: true, language: "wren" }).handled;
          session.dispose();
        }
        const label = JSON.stringify({ key, ...modifiers });
        if (handled && !editorActsOn(key, modifiers, platform)) missed.push(label);
        if (!handled && editorActsOn(key, modifiers, platform)) known.push(label);
      }
    expect(missed).toEqual([]);
    // The other way round a key would reach the browser unheld: Save, Print.
    expect(known).toEqual([]);
  });

test("a character typed after a handler has seen it is the user's edit", () => {
  const session = new TextEditingSession("ab");
  session.apply({ input: { type: "select", anchor: 1, focus: 1 } }, false, { code: true });
  const input = { type: "command", action: { type: "type-text", text: "å" } } as const;
  expect(session.apply({ input }, false, { code: true })).toMatchObject({
    document: "aåb",
    userEdit: true,
  });
  expect(session.apply({ input }, true, { code: true })).toMatchObject({
    document: "aåb",
    userEdit: false,
  });
  session.dispose();
});
