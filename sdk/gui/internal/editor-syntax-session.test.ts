import { expect, test } from "bun:test";
import { EditorSyntaxSession } from "./editor-syntax-session.ts";
import { EditorSyntax } from "./editor-syntax.ts";
import { TextEditingSession } from "./text-editing.ts";
import { AsyncRetirement } from "../../platform/async-retirement.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const source = 'var value = "hi" // comment\r\n'.repeat(1000);
const settled = async (ready: () => boolean) => {
  const deadline = performance.now() + 3000;
  while (!ready()) {
    if (performance.now() > deadline) throw new Error("Syntax worker did not settle");
    await Bun.sleep(5);
  }
};

test("rapid Wren typing pairs delimiters from current bounded lexical evidence while parsing", async () => {
  for (const [prefix, ending] of [
    ["call", "()"],
    ["// comment ", "("],
    ['"unterminated', "("],
  ] as const) {
    const retirement = new AsyncRetirement();
    const session = new TextEditingSession("\n" + source, undefined, undefined, (work) =>
      retirement.own(work),
    );
    const apply = (input: EditingInput) =>
      session.apply({ input }, false, { code: true, language: "wren" });
    try {
      await settled(() => !apply({ type: "read" }).syntaxPending);
      expect(apply({ type: "text", text: prefix }).syntaxPending).toBe(true);
      expect(apply({ type: "text", text: "(" }).document).toBe(prefix + ending + "\n" + source);
      expect(apply({ type: "command", action: { type: "undo" } }).document).toBe(
        prefix + "\n" + source,
      );
    } finally {
      session.dispose();
      await retirement.settled();
    }
  }
});

test("pending syntax retains mapped colors through insertion and undo but not whole-document replacement", async () => {
  const retirement = new AsyncRetirement();
  const session = new TextEditingSession(source, undefined, undefined, (work) =>
    retirement.own(work),
  );
  const apply = (input: EditingInput) =>
    session.apply({ input }, false, { code: true, language: "wren" });
  try {
    await settled(() => !apply({ type: "read" }).syntaxPending);
    const original = apply({ type: "read" }).syntax;
    const prefix = "// prefix\r\n";
    const typed = apply({ type: "text", text: prefix });
    expect(typed.syntaxPending).toBe(true);
    expect(typed.syntax).toEqual(
      original.map((range) => ({
        ...range,
        start: range.start + prefix.length,
        end: range.end + prefix.length,
      })),
    );
    expect(typed.brackets).toEqual([]);
    const undo = apply({ type: "command", action: { type: "undo" } });
    expect(undo.syntaxPending).toBe(true);
    expect(undo.syntax).toEqual(original);
    expect(undo.document).toBe(source);
    session.synchronize("plain ".repeat(4000));
    const replacement = apply({ type: "read" });
    expect(replacement.syntaxPending).toBe(true);
    expect(replacement.syntax).toEqual([]);
    await settled(() => !apply({ type: "read" }).syntaxPending);
    expect(apply({ type: "read" }).syntax).toEqual([]);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});

test("a parsed preedit snapshot is never mapped as though it addressed committed text", async () => {
  const retirement = new AsyncRetirement();
  const session = new TextEditingSession(source, undefined, undefined, (work) =>
    retirement.own(work),
  );
  const apply = (input: EditingInput) =>
    session.apply({ input }, false, { code: true, language: "wren" });
  try {
    await settled(() => !apply({ type: "read" }).syntaxPending);
    apply({ type: "preedit", text: "// provisional\r\n", start: 0, length: 0 });
    await settled(() => !apply({ type: "read" }).syntaxPending);
    expect(apply({ type: "read" }).document).toBe(source);
    apply({ type: "cancel-composition" });
    const typed = apply({ type: "text", text: "next " });
    expect(typed.syntaxPending).toBe(true);
    expect(typed.syntax).toEqual([]);
    await settled(() => !apply({ type: "read" }).syntaxPending);
    expect(apply({ type: "read" }).document).toBe("next " + source);
    expect(apply({ type: "read" }).syntax[0].start).toBe(5);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});

test("large syntax is asynchronous, current-source only, and supplies lexical knowledge when ready", async () => {
  const retirement = new AsyncRetirement();
  let changes = 0;
  const syntax = new EditorSyntaxSession({
    changed: () => changes++,
    retire: (work) => retirement.own(work),
  });
  try {
    expect(syntax.ranges(source, "wren")).toEqual([]);
    expect(syntax.pending).toBe(true);
    expect(syntax.literalAt(source, "wren", 1)).toBe(true);
    const changed = "// prefix\r\n" + source;
    syntax.ranges(changed, "wren");
    await settled(() => !syntax.pending);
    expect(changes).toBe(1);
    expect(syntax.ranges(changed, "wren")[0]).toMatchObject({ start: 0, end: 9 });
    expect(syntax.literalAt(changed, "wren", 12)).toBe(false);
    expect(syntax.literalAt(changed, "wren", 3)).toBe(true);
  } finally {
    syntax.dispose();
    await retirement.settled();
  }
});

test("switching to a small document invalidates an outstanding parse", async () => {
  const retirement = new AsyncRetirement();
  let changes = 0;
  const syntax = new EditorSyntaxSession({
    changed: () => changes++,
    retire: (work) => retirement.own(work),
  });
  syntax.ranges(source, "wren");
  expect(syntax.ranges("plain", null)).toEqual([]);
  expect(syntax.pending).toBe(false);
  syntax.dispose();
  await retirement.settled();
  expect(changes).toBe(0);
});

test("a language change on the same large source cannot accept the previous language result", async () => {
  const retirement = new AsyncRetirement();
  let changes = 0;
  const syntax = new EditorSyntaxSession({
    changed: () => changes++,
    retire: (work) => retirement.own(work),
  });
  try {
    syntax.ranges(source, "wren");
    syntax.ranges(source, "json");
    await settled(() => !syntax.pending);
    expect(changes).toBe(1);
    expect(syntax.ranges(source, "json")).toEqual(new EditorSyntax().ranges(source, "json"));
  } finally {
    syntax.dispose();
    await retirement.settled();
  }
});

test("a readiness callback failure is retained by the awaited owner with its identity intact", async () => {
  const retirement = new AsyncRetirement();
  const failure = { callbackFailed: true };
  let called = false;
  const syntax = new EditorSyntaxSession({
    changed: () => {
      called = true;
      throw failure;
    },
    retire: (work) => retirement.own(work),
  });
  syntax.ranges(source, "wren");
  await settled(() => called);
  syntax.dispose();
  expect(await retirement.settled().catch((error: unknown) => error)).toBe(failure);
});

test("mounted syntax readiness changes presentation without editing bytes, selection or undo", async () => {
  const retirement = new AsyncRetirement();
  let notifications = 0;
  const session = new TextEditingSession(
    source,
    undefined,
    () => notifications++,
    (work) => retirement.own(work),
  );
  const read = () =>
    session.apply({ input: { type: "read" } }, false, { code: true, language: "wren" });
  try {
    expect(read().syntaxPending).toBe(true);
    session.apply({ input: { type: "select", anchor: 4, focus: 9 } }, false, {
      code: true,
      language: "wren",
    });
    await settled(() => notifications > 0);
    const ready = read();
    expect(ready.syntaxPending).toBe(false);
    expect(ready.syntax.length).toBeGreaterThan(1000);
    expect(ready.document).toBe(source);
    expect(ready.state.selection).toEqual({ anchor: 4, focus: 9 });
    expect(ready.changed).toBe(false);
    const undo = session.apply({ input: { type: "command", action: { type: "undo" } } }, false, {
      code: true,
      language: "wren",
    });
    expect(undo.document).toBe(source);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});
