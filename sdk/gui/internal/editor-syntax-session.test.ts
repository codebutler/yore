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

const htmlSource = "<script>\r\n" + "const value = 1;\r\n".repeat(1200) + "</script>";
const commentKey: EditingInput = {
  type: "key",
  key: "/",
  platform: "mac",
  modifiers: { meta: true, ctrl: false, alt: false, shift: false },
};

test("pending comment commands wait for current syntax and retain each undo step", async () => {
  const retirement = new AsyncRetirement();
  const deliveries: { changed: boolean; userEdit: boolean }[] = [];
  const constraints = { code: true, language: "html" as const };
  const session = new TextEditingSession(
    htmlSource,
    (input) => {
      const result = session.apply({ input }, false, constraints);
      deliveries.push({ changed: result.changed, userEdit: result.userEdit });
    },
    undefined,
    (work) => {
      retirement.own(work);
    },
  );
  const apply = (input: EditingInput) => session.apply({ input }, false, constraints);
  try {
    apply({ type: "select", anchor: 10, focus: 10 });
    const queued = apply(commentKey);
    expect(queued.syntaxPending).toBe(true);
    expect(queued.handled).toBe(true);
    expect(queued.document).toBe(htmlSource);
    apply(commentKey);
    // Read/hover requests do not discard the user's queued command.
    apply({ type: "hover", offset: 10 });
    apply({ type: "copy" });
    apply({ type: "command", action: { type: "read-document" } });
    apply({ type: "command", action: { type: "read-selection" } });
    apply({ type: "command", action: { type: "can-undo" } });
    await settled(() => !apply({ type: "read" }).syntaxPending);
    expect(apply({ type: "read" }).document).toBe(htmlSource);
    expect(deliveries.filter((delivery) => delivery.changed)).toEqual([
      { changed: true, userEdit: true },
      { changed: true, userEdit: true },
    ]);
    expect(apply({ type: "command", action: { type: "undo" } }).document).toBe(
      "<script>\r\n// " + htmlSource.slice(10),
    );
    expect(apply({ type: "command", action: { type: "undo" } }).document).toBe(htmlSource);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});

test("pending comment intent is canceled by new editing, focus, permission or language state", async () => {
  for (const cancel of [
    "typing",
    "selection",
    "focus",
    "readonly",
    "language",
    "composition",
    "replacement",
    "capability",
    "remote",
  ] as const) {
    const retirement = new AsyncRetirement();
    const session = new TextEditingSession(htmlSource, undefined, undefined, (work) => {
      retirement.own(work);
    });
    const constraints = { code: true, language: "html" as "html" | "markdown" };
    const apply = (input: EditingInput, readOnly = false) =>
      session.apply({ input }, readOnly, constraints);
    try {
      apply({ type: "select", anchor: 10, focus: 10 });
      expect(apply(commentKey).syntaxPending).toBe(true);
      if (cancel === "typing") apply({ type: "text", text: "X" });
      if (cancel === "selection") apply({ type: "select", anchor: 12, focus: 12 });
      if (cancel === "focus") apply({ type: "focus", focused: false });
      if (cancel === "readonly") apply({ type: "read" }, true);
      if (cancel === "language") {
        constraints.language = "markdown";
        apply({ type: "read" });
      }
      if (cancel === "composition") {
        apply({ type: "preedit", text: "仮", start: 1, length: 0 });
        apply({ type: "cancel-composition" });
      }
      if (cancel === "replacement") session.synchronize(htmlSource + "\r\n");
      if (cancel === "capability") {
        constraints.code = false;
        apply({ type: "read" });
      }
      if (cancel === "remote") apply({ type: "remote", edits: [{ from: 10, to: 10, text: "X" }] });
      const expected = apply({ type: "read" }).document;
      await settled(() => !apply({ type: "read" }).syntaxPending);
      expect(apply({ type: "read" }).document).toBe(expected);
      expect(expected.includes("// ")).toBe(false);
    } finally {
      session.dispose();
      await retirement.settled();
    }
  }
});

test("disposing a session retires a queued comment without publishing an edit", async () => {
  const retirement = new AsyncRetirement();
  const received: EditingInput[] = [];
  const session = new TextEditingSession(
    htmlSource,
    (input) => received.push(input),
    undefined,
    (work) => {
      retirement.own(work);
    },
  );
  session.apply({ input: commentKey }, false, { code: true, language: "html" });
  session.dispose();
  await retirement.settled();
  expect(received).toEqual([]);
});

test("rapid Wren typing pairs delimiters from current bounded lexical evidence while parsing", async () => {
  for (const [prefix, ending] of [
    ["call", "()"],
    ["// comment ", "("],
    ['"unterminated', "("],
  ] as const) {
    const retirement = new AsyncRetirement();
    const session = new TextEditingSession("\n" + source, undefined, undefined, (work) => {
      retirement.own(work);
    });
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
  const session = new TextEditingSession(source, undefined, undefined, (work) => {
    retirement.own(work);
  });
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
  const session = new TextEditingSession(source, undefined, undefined, (work) => {
    retirement.own(work);
  });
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
    retire: (work) => {
      retirement.own(work);
    },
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
    retire: (work) => {
      retirement.own(work);
    },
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
    retire: (work) => {
      retirement.own(work);
    },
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
      // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    },
    retire: (work) => {
      retirement.own(work);
    },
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
    (work) => {
      retirement.own(work);
    },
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

test("accepted worker syntax expands structural selections without reparsing on the host", async () => {
  const retirement = new AsyncRetirement();
  const syntax = new EditorSyntaxSession({
    changed() {},
    retire: (work) => {
      retirement.own(work);
    },
  });
  const document = "[" + Array(5000).fill('{"a":1}').join(",") + "]";
  try {
    expect(syntax.parentSelection(document, "json", 6, 6)).toBeNull();
    expect(syntax.pending).toBe(true);
    await settled(() => !syntax.pending);
    expect(syntax.parentSelection(document, "json", 6, 6)).toEqual({ anchor: 7, focus: 6 });
    expect(syntax.parentSelection(document, "json", 7, 6)).toEqual({ anchor: 7, focus: 2 });
  } finally {
    syntax.dispose();
    await retirement.settled();
  }
});

test("pending structural commands retain order and execute read-only after syntax readiness", async () => {
  const document = "[" + Array(5000).fill('{"a":1}').join(",") + "]";
  for (const command of ["parent", "bracket"] as const) {
    const retirement = new AsyncRetirement();
    const constraints = { code: true, language: "json" as const };
    const session = new TextEditingSession(
      document,
      (input) => {
        session.apply({ input }, true, constraints);
      },
      undefined,
      (work) => {
        retirement.own(work);
      },
    );
    const apply = (input: EditingInput) => session.apply({ input }, true, constraints);
    const key: EditingInput = {
      type: "key",
      key: command === "parent" ? "i" : "\\",
      platform: "mac",
      modifiers: { meta: true, ctrl: false, alt: false, shift: command === "bracket" },
    };
    try {
      const offset = command === "parent" ? 6 : 1;
      apply({ type: "select", anchor: offset, focus: offset });
      expect(apply(key).syntaxPending).toBe(true);
      if (command === "parent") apply(key);
      expect(apply({ type: "read" }).selections).toEqual([{ anchor: offset, focus: offset }]);
      await settled(() => !apply({ type: "read" }).syntaxPending);
      expect(apply({ type: "read" }).selections).toEqual(
        command === "parent" ? [{ anchor: 7, focus: 2 }] : [{ anchor: 8, focus: 8 }],
      );
      expect(apply({ type: "read" }).document).toBe(document);
      expect(apply({ type: "read" }).revealRevision).toBeGreaterThan(0);
      expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
        type: "boolean",
        value: false,
      });
    } finally {
      session.dispose();
      await retirement.settled();
    }
  }
});

test("new selection, typing and focus cancel pending structural navigation", async () => {
  const document = "[" + Array(5000).fill('{"a":1}').join(",") + "]";
  for (const input of [
    { type: "select", anchor: 9, focus: 9 },
    { type: "text", text: "3" },
    { type: "focus", focused: false },
  ] satisfies EditingInput[]) {
    const retirement = new AsyncRetirement();
    const constraints = { code: true, language: "json" as const };
    const session = new TextEditingSession(
      document,
      (ready) => {
        session.apply({ input: ready }, false, constraints);
      },
      undefined,
      (work) => {
        retirement.own(work);
      },
    );
    const apply = (value: EditingInput) => session.apply({ input: value }, false, constraints);
    try {
      apply({ type: "select", anchor: 6, focus: 6 });
      expect(
        apply({
          type: "key",
          key: "i",
          platform: "mac",
          modifiers: { meta: true, ctrl: false, alt: false, shift: false },
        }).syntaxPending,
      ).toBe(true);
      const expected = apply(input);
      await settled(() => !apply({ type: "read" }).syntaxPending);
      const result = apply({ type: "read" });
      expect(result.selections).toEqual(expected.selections);
      expect(result.document).toBe(expected.document);
    } finally {
      session.dispose();
      await retirement.settled();
    }
  }
});

test("syntax arrows queued during parsing preserve direction and selection extension", async () => {
  const document = "[" + Array(5000).fill('{"a":1}').join(",") + "]";
  const retirement = new AsyncRetirement();
  const session = new TextEditingSession(
    document,
    (input) => {
      apply(input);
    },
    undefined,
    (work) => {
      retirement.own(work);
    },
  );
  const apply = (input: EditingInput) =>
    session.apply({ input }, true, { code: true, language: "json" });
  try {
    apply({ type: "select", anchor: 2, focus: 2 });
    apply({
      type: "key",
      key: "ArrowRight",
      platform: "mac",
      modifiers: { meta: false, ctrl: true, alt: false, shift: false },
    });
    const pending = apply({
      type: "key",
      key: "ArrowLeft",
      platform: "mac",
      modifiers: { meta: false, ctrl: true, alt: false, shift: true },
    });
    expect(pending.syntaxPending).toBe(true);
    await settled(() => !apply({ type: "read" }).syntaxPending);
    expect(apply({ type: "read" }).state.selection).toEqual({ anchor: 5, focus: 2 });
    expect(apply({ type: "read" }).document).toBe(document);
  } finally {
    session.dispose();
    await retirement.settled();
  }
});
