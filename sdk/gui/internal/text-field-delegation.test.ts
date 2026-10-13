import { expect, test } from "bun:test";
import { TextEditingSession } from "./text-editing.ts";
import { TEXT_FIELD_DELEGATION, stepModifiers } from "./text-field-delegation.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";
import type { EditorKeyboardPlatform } from "../../platform/renderer/editor-key.ts";

// The shared session as a single-line text field executes it
// (`editingExecutor: "shared"`), the same constraints the kernel passes.
function run(
  start: string,
  platform: EditorKeyboardPlatform,
  steps: (typeof TEXT_FIELD_DELEGATION)[number]["steps"],
) {
  const session = new TextEditingSession(start);
  const apply = (input: EditingInput) => session.apply({ input }, false, { singleLine: true });
  apply({ type: "select", anchor: start.length, focus: start.length });
  for (const step of steps) {
    if (step.type === "type") apply({ type: "text", text: step.text });
    else if (step.type === "paste")
      // As a browser host reports it: the platform's paste, no label.
      apply({ type: "text", text: step.text, source: "paste" });
    else if (step.type === "compose") {
      for (const text of step.preedit)
        apply({ type: "preedit", text, start: text.length, length: 0 });
      apply({ type: "text", text: step.commit });
    } else
      apply({ type: "key", key: step.key, modifiers: stepModifiers(step, platform), platform });
  }
  const view = apply({ type: "read" });
  session.dispose();
  return { value: view.document, selection: view.state.selection };
}

for (const platform of ["mac", "other"] as const)
  for (const testCase of TEXT_FIELD_DELEGATION)
    test(`${platform}: ${testCase.name}`, () => {
      const { value, selection } = run(testCase.start, platform, testCase.steps);
      expect({ value, selection }).toEqual({
        value: testCase.expect.value,
        selection: { anchor: testCase.expect.caret, focus: testCase.expect.caret },
      });
    });

test("clipboard chords are recognized by the session, not the renderer", () => {
  const session = new TextEditingSession("hello world");
  const key = (key: string, readOnly = false) =>
    session.apply(
      {
        input: {
          type: "key",
          key,
          platform: "other",
          modifiers: { shift: false, alt: false, ctrl: true, meta: false },
        },
      },
      readOnly,
      { singleLine: true },
    );
  session.apply({ input: { type: "select", anchor: 6, focus: 11 } }, false, { singleLine: true });
  expect(key("c").clipboard).toEqual({ action: "copy", text: "world" });
  expect(key("x").clipboard).toEqual({ action: "cut", text: "world" });
  // The session asks; the projection's host does the I/O and the cut.
  expect(key("x").document).toBe("hello world");
  expect(key("v").clipboard).toEqual({ action: "paste" });
  // Read-only fields copy, never cut or paste — and still own the chord.
  expect(key("c", true).clipboard).toEqual({ action: "copy", text: "world" });
  expect(key("x", true)).toMatchObject({ clipboard: null, handled: true });
  expect(key("v", true)).toMatchObject({ clipboard: null, handled: true });
  // Nothing selected: nothing to copy.
  session.apply({ input: { type: "select", anchor: 3, focus: 3 } }, false, { singleLine: true });
  expect(key("c").clipboard).toBeNull();
  session.dispose();
});
