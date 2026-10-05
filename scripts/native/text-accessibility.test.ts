import { expect, test } from "bun:test";
import { createNativeTextAccessibility } from "./text-accessibility.ts";
import { TextEditingSession } from "../../sdk/gui/internal/text-editing.ts";
import {
  editingAccessibility,
  editingAccessibilityInput,
} from "../../sdk/platform/renderer/editing-accessibility.ts";
import type { NativeTextAccessibility } from "../../sdk/platform/native/skia/ffi.ts";

test("native text publication leases reject stale revisions and focus epochs", () => {
  const session = new TextEditingSession("one two");
  const bounds = { left: 10, top: 20, width: 300, height: 200, right: 310, bottom: 220 };
  const current = () => ({
    ...editingAccessibility(session.apply({ input: { type: "read" } }), {
      label: "Text",
      password: false,
      readOnly: false,
    }),
    multiline: false,
    bounds,
    caret: bounds,
    lines: null,
  });
  const writes: (NativeTextAccessibility | null)[] = [];
  const bridge = createNativeTextAccessibility(
    {
      editingAccessibility: current,
      editingAccessibilityAction(expected, action) {
        const input = editingAccessibilityInput(expected, current(), action);
        return input ? session.apply({ input }).handled : false;
      },
    },
    {
      textAccessibility: (snapshot) => {
        writes.push(snapshot);
      },
    },
  );
  try {
    bridge.update(true);
    expect(writes).toHaveLength(1);
    bridge.update(true);
    expect(writes).toHaveLength(1);
    const first = writes[0]!;
    const select = new Float64Array([17, first.token, first.revision, 4, 7]);
    expect(bridge.event(select, "")).toBe(true);
    // Even before the next publication, the renderer rejects the stale revision.
    expect(bridge.event(new Float64Array([18, first.token, first.revision]), "stale")).toBe(false);
    bridge.update(true);
    const selected = writes.at(-1)!;
    expect(selected.token).toBe(first.token);
    expect(selected.revision).not.toBe(first.revision);
    expect(
      bridge.event(new Float64Array([18, selected.token, selected.revision]), "three\0tail"),
    ).toBe(true);
    expect(session.apply({ input: { type: "read" } }).document).toBe("one three\0tail");
    bridge.update(false);
    expect(writes.at(-1)).toBeNull();
    bridge.update(true);
    expect(writes.at(-1)!.token).not.toBe(first.token);
    expect(bridge.event(select, "")).toBe(false);
    bridge.dispose();
    const count = writes.length;
    bridge.update(true);
    bridge.dispose();
    expect(writes).toHaveLength(count);
    expect(bridge.event(select, "")).toBe(false);
  } finally {
    bridge.dispose();
    session.dispose();
  }
});
