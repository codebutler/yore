import { expect, test } from "bun:test";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const owner = (text: string) => {
  const retired: Promise<void>[] = [];
  const session = new TextEditingSession(text, undefined, undefined, (work) => retired.push(work));
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  return {
    session,
    apply,
    async dispose() {
      session.dispose();
      await Promise.all(retired);
    },
  };
};

test("pointer preparation returns complete logical-line runs without changing selection", async () => {
  const host = owner("abc אב\r\nג xyz");
  try {
    const before = host.apply({ type: "read" }).state.selection;
    expect(await host.session.pointerRuns(4)).toEqual([
      { from: 0, to: 4, level: 0 },
      { from: 4, to: 6, level: 1 },
    ]);
    expect(await host.session.pointerRuns(5)).toEqual([
      { from: 0, to: 4, level: 0 },
      { from: 4, to: 6, level: 1 },
    ]);
    expect(await host.session.pointerRuns(8)).toEqual([
      { from: 8, to: 9, level: 1 },
      { from: 9, to: 13, level: 0 },
    ]);
    expect(host.apply({ type: "read" }).state.selection).toEqual(before);
  } finally {
    await host.dispose();
  }
});

test("pointer preparation rejects obsolete document geometry and awaits close", async () => {
  const host = owner("abc אב");
  try {
    const pending = host.session.pointerRuns(4);
    host.apply({ type: "text", text: "!" });
    expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await Promise.resolve();
    const closing = host.session.pointerRuns(4).then(
      () => ({ ok: true }),
      (error: unknown) => ({ ok: false, error }),
    );
    await host.dispose();
    expect(await closing).toMatchObject({ ok: false, error: { name: "AbortError" } });
  } finally {
    await host.dispose();
  }
});

test("shared session admits prepared visual movement before typing and undo", async () => {
  const host = owner("abc אבג xyz");
  try {
    host.apply({ type: "select", anchor: 4, focus: 4 });
    await host.session.prepareNavigation(true, false);
    const moved = host.apply({ type: "key", key: "ArrowRight", modifiers });
    expect(moved.state.selection).toEqual({
      anchor: 6,
      focus: 6,
      bidi: { level: 1, association: 1 },
    });
    expect(moved.selectionChanged).toBe(true);
    expect(moved.changed).toBe(false);
    expect(host.apply({ type: "text", text: "!" }).document).toBe("abc אב!ג xyz");
    expect(host.apply({ type: "command", action: { type: "undo" } }).document).toBe("abc אבג xyz");
  } finally {
    await host.dispose();
  }
});

test("shared preparation keeps multiple caret anchors through CRLF crossing", async () => {
  const host = owner("abc\r\nאבג\r\nx");
  try {
    host.apply({
      type: "select-ranges",
      ranges: [
        { anchor: 1, focus: 3 },
        { anchor: 6, focus: 7 },
      ],
      primary: 1,
    });
    await host.session.prepareNavigation(true, true);
    const moved = host.apply({
      type: "key",
      key: "ArrowRight",
      modifiers: { ...modifiers, shift: true },
    });
    expect(moved.selections).toMatchObject([{ anchor: 1, focus: 8 }]);
    // Overlapping extended ranges merge in the existing selection owner.
    expect(moved.document).toBe("abc\r\nאבג\r\nx");
  } finally {
    await host.dispose();
  }
});

test("selection changes reject a pending navigation snapshot", async () => {
  const host = owner("abc אבג xyz");
  try {
    const pending = host.session.prepareNavigation(true, false);
    host.apply({ type: "select", anchor: 4, focus: 4 });
    expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await Promise.resolve();
    expect(host.apply({ type: "read" }).state.selection).toEqual({ anchor: 4, focus: 4 });
  } finally {
    await host.dispose();
  }
});

test("document edits and close cancel pending preparation without publishing selection", async () => {
  const host = owner("abc אבג xyz");
  try {
    const pending = host.session.prepareNavigation(true, false);
    host.apply({ type: "text", text: "!" });
    expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await Promise.resolve();
    const closing = host.session.prepareNavigation(true, false);
    const closed = closing.then(
      () => ({ ok: true }),
      (error: unknown) => ({ ok: false, error }),
    );
    await host.dispose();
    expect(await closed).toMatchObject({ ok: false, error: { name: "AbortError" } });
  } finally {
    await host.dispose();
  }
});

test("a prepared result cannot overwrite a later selection", async () => {
  const host = owner("abc אבג xyz");
  try {
    host.apply({ type: "select", anchor: 4, focus: 4 });
    await host.session.prepareNavigation(true, false);
    host.apply({ type: "select", anchor: 0, focus: 0 });
    const moved = host.apply({ type: "key", key: "ArrowRight", modifiers });
    expect(moved.state.selection).toEqual({ anchor: 1, focus: 1 });
  } finally {
    await host.dispose();
  }
});

test("preparation preserves selection reads and rejects composition ownership", async () => {
  const host = owner("abc אבג xyz");
  try {
    host.apply({ type: "select", anchor: 4, focus: 4 });
    await host.session.prepareNavigation(true, false);
    expect(host.apply({ type: "read" }).state.selection).toEqual({ anchor: 4, focus: 4 });
    const moved = host.apply({ type: "key", key: "ArrowRight", modifiers });
    expect(moved.state.selection.focus).toBe(6);
    host.apply({ type: "preedit", text: "pending", start: 0, length: 7 });
    expect(host.session.prepareNavigation(true, false)).rejects.toThrow("during composition");
    await Promise.resolve();
  } finally {
    await host.dispose();
  }
});
