import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { TextEditingSession } from "../../gui/internal/text-editing.ts";
import { editingAccessibility, editingAccessibilityInput } from "./editing-accessibility.ts";

const options = { label: "Document", password: false, readOnly: false };

test("text-service snapshots preserve UTF-16 selections and redact protected content", () => {
  const session = new TextEditingSession("a😀 secret");
  try {
    const view = session.apply({ input: { type: "select", anchor: 10, focus: 4 } });
    const snapshot = editingAccessibility(view, options);
    expect(snapshot.text).toBe("a😀 secret");
    expect(snapshot.selectedText).toBe("secret");
    expect(snapshot.selection).toEqual({ anchor: 10, focus: 4 });
    expect(snapshot.session).toBe(view.session);
    expect(snapshot.revision).toBe(view.state.revision);
    const protectedText = editingAccessibility(view, { ...options, password: true });
    expect(protectedText.text).toBe("•".repeat(10));
    expect(protectedText.selectedText).toBe("•".repeat(6));
    expect(protectedText.protected).toBe(true);
    expect(Object.isFrozen(protectedText.selection)).toBe(true);
  } finally {
    session.dispose();
  }
});

test("navigation chrome never substitutes a field for the document accessibility owner", () => {
  const session = new TextEditingSession("private document");
  try {
    const view = session.apply({ input: { type: "go-to-line", action: "open" } }, true, {
      code: true,
    });
    const snapshot = editingAccessibility(view, { ...options, password: true, readOnly: true });
    expect(snapshot.field).toBe("document");
    expect(snapshot.session).toBe(view.session);
    expect(snapshot.text).toBe("•".repeat(16));
    expect(snapshot.label).toBe("Document");
    expect(snapshot.protected).toBe(true);
    expect(snapshot.readOnly).toBe(true);
  } finally {
    session.dispose();
  }
});

test("queued text service actions reject changed owners, revisions and composition", () => {
  const session = new TextEditingSession("one two");
  const other = new TextEditingSession("one two");
  const snapshot = () => editingAccessibility(session.apply({ input: { type: "read" } }), options);
  try {
    const before = snapshot();
    const select = { type: "select", anchor: 4, focus: 7 } as const;
    expect(editingAccessibilityInput(before, before, select)).toEqual(select);
    session.apply({ input: select });
    const selected = snapshot();
    expect(editingAccessibilityInput(before, selected, select)).toBeNull();
    expect(
      editingAccessibilityInput(
        selected,
        editingAccessibility(other.apply({ input: { type: "read" } }), options),
        select,
      ),
    ).toBeNull();
    const replace = { type: "replace-selected-text", text: "three" } as const;
    expect(
      editingAccessibilityInput(selected, { ...selected, readOnly: true }, replace),
    ).toBeNull();
    expect(
      editingAccessibilityInput(selected, { ...selected, composing: true }, replace),
    ).toBeNull();
    expect(editingAccessibilityInput(selected, selected, { ...select, focus: 99 })).toBeNull();
    expect(editingAccessibilityInput(selected, selected, { ...select, focus: 1.5 })).toBeNull();
    const accepted = requireFixture(
      editingAccessibilityInput(selected, selected, replace),
      "editing-accessibility.test.ts:72: expected editingAccessibilityInput(selected, selected, replace)",
    );
    expect(session.apply({ input: accepted }).document).toBe("one three");
    const undone = session.apply({ input: { type: "command", action: { type: "undo" } } });
    expect(undone.document).toBe("one two");
    expect(undone.state.selection).toEqual({ anchor: 4, focus: 7 });
    expect(editingAccessibilityInput(selected, snapshot(), replace)).toBeNull();
  } finally {
    other.dispose();
    session.dispose();
  }
});

test("accessibility selection sets retain primary identity and share multicursor undo", () => {
  const session = new TextEditingSession("one two three");
  const snapshot = () => editingAccessibility(session.apply({ input: { type: "read" } }), options);
  try {
    const before = snapshot();
    const ranges = [
      { anchor: 0, focus: 3 },
      { anchor: 8, focus: 13 },
    ];
    const input = requireFixture(
      editingAccessibilityInput(before, before, {
        type: "select-ranges",
        ranges,
        primary: 1,
      }),
      'editing-accessibility.test.ts:93: expected editingAccessibilityInput(before, before, { type: "select-ranges", ranges, primary: 1, })',
    );
    session.apply({ input });
    const selected = snapshot();
    expect(selected.primarySelection).toBe(1);
    expect(selected.selections).toEqual(ranges);
    expect(selected.selectedText).toBe("three");
    expect(
      editingAccessibilityInput(selected, selected, {
        type: "select-ranges",
        ranges: [],
        primary: 0,
      }),
    ).toBeNull();
    expect(
      editingAccessibilityInput(selected, selected, { type: "select-ranges", ranges, primary: 2 }),
    ).toBeNull();
    expect(
      editingAccessibilityInput(selected, selected, {
        type: "select-ranges",
        ranges: [{ anchor: 0, focus: 99 }],
        primary: 0,
      }),
    ).toBeNull();
    session.apply({
      input: requireFixture(
        editingAccessibilityInput(selected, selected, {
          type: "replace-selected-text",
          text: "X",
        }),
        'editing-accessibility.test.ts:121: expected editingAccessibilityInput(selected, selected, { type: "replace-selected-text", text: "X", })',
      ),
    });
    expect(snapshot().text).toBe("X two X");
    session.apply({ input: { type: "command", action: { type: "undo" } } });
    expect(snapshot().text).toBe("one two three");
    expect(snapshot().selections).toEqual(ranges);
    expect(snapshot().primarySelection).toBe(1);
  } finally {
    session.dispose();
  }
});
