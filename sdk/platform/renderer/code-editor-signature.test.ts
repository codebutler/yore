import { expect, test } from "bun:test";
import { signatureText } from "./code-editor-signature.ts";

test("signature help preserves overloads and documentation and marks only the active parameter", () => {
  const view = signatureText({
    line: 1,
    col: 1,
    active: 1,
    activeParameter: 1,
    signatures: [
      { label: "filled(size)", parameters: [{ start: 7, end: 11 }] },
      {
        label: "filled(size, element)",
        parameters: [
          { start: 7, end: 11 },
          { start: 13, end: 20 },
        ],
        documentation: "Creates a list.",
      },
    ],
  });
  expect(view.text).toBe("filled(size)\nfilled(size, element)\n\nCreates a list.");
  expect(view.ranges).toHaveLength(1);
  const parameter = view.ranges[0];
  expect(view.text.slice(parameter.start, parameter.end)).toBe("element");
  expect(parameter.format.weight).toBe("bold");
});
