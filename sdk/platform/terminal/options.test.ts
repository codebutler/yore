import { expect, test } from "bun:test";
import { isInteractiveTerminal } from "./options.ts";

test("partial Wren console options do not opt into interactive behavior", () => {
  const console = { cursorBlink: false, scrollback: 500 };
  expect(isInteractiveTerminal(console)).toBe(false);
  // The generated Wren host can materialize an omitted discriminator with
  // an undefined value; property presence alone must not select a backend.
  expect(isInteractiveTerminal({ ...console, mode: undefined })).toBe(false);
  expect(isInteractiveTerminal({})).toBe(false);
  expect(isInteractiveTerminal({ mode: "interactive" })).toBe(true);
});
