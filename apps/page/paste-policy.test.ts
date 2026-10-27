import { expect, test } from "bun:test";
import { plainPasteVerdict } from "./paste-policy.ts";

// The real converter needs the app registry (it only unwraps links to schemes
// an app claims); the policy takes it as a parameter.
const LINK = "https://yore.computer/#link=mail%3Acompose";
const unwrap = (text: string) => (text === LINK ? "mail:compose" : null);

const sample = (over: Partial<Parameters<typeof plainPasteVerdict>[0]> = {}) => ({
  text: "",
  html: "",
  shift: false,
  ...over,
});

test("a pasted web link to an internal URL comes back as the internal URL", () => {
  const notes: string[] = [];
  const external = LINK;
  expect(
    plainPasteVerdict(sample({ text: ` ${external}\n` }), (m) => notes.push(m), unwrap),
  ).toEqual({
    insertText: "mail:compose",
  });
  // The same for the Paste command.
  expect(plainPasteVerdict(sample({ text: external, command: true }), () => {}, unwrap)).toEqual({
    insertText: "mail:compose",
  });
  expect(notes).toEqual([]);
});

test("other text, markup and shift-paste keep the default", () => {
  const external = LINK;
  expect(plainPasteVerdict(sample({ text: "hello" }), () => {})).toBeNull();
  expect(
    plainPasteVerdict(sample({ text: external, html: "<a>x</a>" }), () => {}, unwrap),
  ).toBeNull();
  expect(plainPasteVerdict(sample({ text: external, shift: true }), () => {}, unwrap)).toBeNull();
  // The paste key with nothing readable is not the command's notice.
  expect(plainPasteVerdict(sample({ text: "" }), () => {})).toBeNull();
});

test("Paste as a command with nothing to read says so and pastes nothing", () => {
  const notes: string[] = [];
  expect(plainPasteVerdict(sample({ command: true }), (m) => notes.push(m), unwrap)).toBe("cancel");
  expect(notes).toEqual(["Nothing to paste, or the clipboard is not available to Page."]);
});
