import { expect, test } from "bun:test";
import { TextEditingSession } from "./text-editing.ts";
import { AsyncRetirement } from "../../platform/async-retirement.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const source = '{\r\n"nested": {\r\n"value": 1\r\n}\r\n}';
const indentKey: EditingInput = {
  type: "key",
  key: "\\",
  platform: "mac",
  modifiers: { meta: true, ctrl: false, alt: true, shift: false },
};

test("indentation survives read commands and commits one undoable byte-preserving edit", async () => {
  const retirement = new AsyncRetirement();
  const constraints = { code: true, language: "json" as const };
  const session = new TextEditingSession(source, undefined, undefined, (work) => {
    retirement.own(work);
  });
  const apply = (input: EditingInput) => session.apply({ input }, false, constraints);
  try {
    apply({ type: "select", anchor: 0, focus: source.length });
    expect(apply(indentKey).handled).toBe(true);
    for (const type of ["read-document", "read-selection", "can-undo"] as const)
      apply({ type: "command", action: { type } });
    await retirement.settled();
    expect(apply({ type: "read" }).document).toBe(
      '{\r\n  "nested": {\r\n    "value": 1\r\n  }\r\n}',
    );
    expect(apply({ type: "command", action: { type: "undo" } }).document).toBe(source);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});

test("pending indentation is rejected after selection, content, language or permission changes", async () => {
  for (const cancel of ["selection", "typing", "language", "readonly", "dispose"] as const) {
    const retirement = new AsyncRetirement();
    const constraints = { code: true, language: "json" as "json" | "markdown" };
    const session = new TextEditingSession(source, undefined, undefined, (work) => {
      retirement.own(work);
    });
    const apply = (input: EditingInput, readOnly = false) =>
      session.apply({ input }, readOnly, constraints);
    try {
      apply({ type: "select", anchor: 0, focus: source.length });
      apply(indentKey);
      if (cancel === "selection") apply({ type: "select", anchor: 0, focus: 0 });
      if (cancel === "typing") apply({ type: "text", text: "changed" });
      if (cancel === "language") {
        constraints.language = "markdown";
        apply({ type: "read" });
      }
      if (cancel === "readonly") apply({ type: "read" }, true);
      if (cancel === "dispose") session.dispose();
      await retirement.settled();
      if (cancel !== "dispose")
        expect(apply({ type: "read" }).document).toBe(cancel === "typing" ? "changed" : source);
    } finally {
      session.dispose();
      await retirement.settled();
    }
  }
});
