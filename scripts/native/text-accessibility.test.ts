import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { createNativeTextAccessibility } from "./text-accessibility.ts";
import { TextEditingSession } from "../../sdk/gui/internal/text-editing.ts";
import {
  editingAccessibility,
  editingAccessibilityInput,
} from "../../sdk/platform/renderer/editing-accessibility.ts";
import type {
  NativeTextAccessibility,
  NativeSkiaWindow,
} from "../../sdk/platform/native/skia/ffi.ts";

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
  let geometry: Parameters<NativeSkiaWindow["textAccessibilityGeometry"]>[0] = null;
  const bridge = createNativeTextAccessibility(
    {
      editingAccessibility: current,
      editingAccessibilityFrame: () => bounds,
      editingAccessibilityRangeAt: () => null,
      editingAccessibilityAction(expected, action) {
        const input = editingAccessibilityInput(expected, current(), action);
        return input ? session.apply({ input }).handled : false;
      },
    },
    {
      textAccessibilityGeometry: (query) => {
        geometry = query;
      },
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
    const first = required(writes[0], "scripts/native/text-accessibility.test.ts:53");
    const query = required(geometry, "scripts/native/text-accessibility.test.ts:54");
    expect(query(first.token, first.revision, 0, 1)).toBe(bounds);
    const select = new Float64Array([17, first.token, first.revision, 4, 7]);
    expect(bridge.event(select, "")).toBe(true);
    // Even before the next publication, the renderer rejects the stale revision.
    expect(bridge.event(new Float64Array([18, first.token, first.revision]), "stale")).toBe(false);
    bridge.update(true);
    const selected = required(writes.at(-1), "scripts/native/text-accessibility.test.ts:61");
    expect(query(first.token, first.revision, 0, 1)).toBeNull();
    expect(selected.token).toBe(first.token);
    expect(selected.revision).not.toBe(first.revision);
    expect(
      bridge.event(new Float64Array([18, selected.token, selected.revision]), "three\0tail"),
    ).toBe(true);
    expect(session.apply({ input: { type: "read" } }).document).toBe("one three\0tail");
    bridge.update(false);
    expect(query(selected.token, selected.revision, 0, 1)).toBeNull();
    expect(writes.at(-1)).toBeNull();
    bridge.update(true);
    expect(required(writes.at(-1), "scripts/native/text-accessibility.test.ts:73").token).not.toBe(
      first.token,
    );
    expect(bridge.event(select, "")).toBe(false);
    bridge.dispose();
    expect(geometry).toBeNull();
    expect(
      query(
        required(writes[0], "scripts/native/text-accessibility.test.ts:77").token,
        required(writes[0], "scripts/native/text-accessibility.test.ts:77").revision,
        0,
        1,
      ),
    ).toBeNull();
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
