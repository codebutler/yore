import { expect, test } from "bun:test";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import {
  createRichDocument,
  replaceRichDocument,
  markRichDocument,
  transactRichDocument,
  selectRichDocument,
  undoRichDocument,
  redoRichDocument,
  type RichDocumentOptions,
} from "./document.ts";
import { parseRichHtml } from "../../../platform/renderer/rich-text-html.ts";

const options: RichDocumentOptions = {
  policy: {
    dropTags: ["script", "template"],
    dropAttrPrefixes: ["on"],
    urlAttrs: ["href"],
    allowUrl: (_name, value) => value.startsWith("https://"),
  },
};

test("selection and semantic no-ops preserve source while rendering only admitted markup", () => {
  const source = "<P title='original'>A &amp; B<script>unsafe()</script></P>";
  const initial = createRichDocument(source, options);
  const selected = selectRichDocument(initial, 0, { anchor: 4, focus: 1 }, options);
  const unchanged = transactRichDocument(
    selected,
    {
      baseRevision: 1,
      label: "No change",
      edits: [{ type: "text", path: [0, 0], from: 0, to: 1, text: "A" }],
      selection: selected.current.selection,
    },
    options,
  );
  expect(unchanged.current.source).toBe(source);
  expect(unchanged.current.html).toBe('<p title="original">A &amp; B</p>');
  expect(unchanged.current.selection).toEqual({ anchor: 4, focus: 1 });
  expect(unchanged.undo).toHaveLength(0);
  expect(initial.revision).toBe(0);
});

test("one structural transaction changes text and marks; undo restores source and directional selection", () => {
  const initial = selectRichDocument(
    createRichDocument("<P><b>Hi 👩🏽‍💻</b></P>", options),
    0,
    { anchor: 3, focus: 0 },
    options,
  );
  const next = transactRichDocument(
    initial,
    {
      baseRevision: 1,
      label: "Type and link",
      edits: [
        { type: "text", path: [0, 0, 0], from: 0, to: 2, text: "Hello" },
        { type: "attributes", path: [0, 0], attributes: { title: "greeting", onclick: "bad()" } },
      ],
      selection: { anchor: 5, focus: 5 },
    },
    options,
  );
  expect(next.current.html).toBe('<p><b title="greeting">Hello 👩🏽‍💻</b></p>');
  expect(next.undo.map((entry) => entry.label)).toEqual(["Type and link"]);
  const undone = undoRichDocument(next, next.revision);
  expect(undone.current).toBe(initial.current);
  const moved = selectRichDocument(undone, undone.revision, { anchor: 0, focus: 0 }, options);
  const redone = redoRichDocument(moved, moved.revision);
  expect(redone.current).toBe(next.current);
  expect(redone.revision).toBeGreaterThan(next.revision);
  expect(next.current.root.childNodes[0].childNodes[0].attributes).toEqual({ title: "greeting" });
});

test("child edits address preceding steps and admitted tree determines selection space", () => {
  const initial = createRichDocument("<p>a</p>", options);
  const added = parseRichHtml("<ul><li>two</li><li>three</li></ul>", options.policy).root
    .childNodes;
  const next = transactRichDocument(
    initial,
    {
      baseRevision: 0,
      label: "Insert list",
      edits: [
        { type: "children", path: [], from: 1, to: 1, children: added },
        { type: "text", path: [1, 0, 0], from: 0, to: 3, text: "TWO" },
      ],
      selection: { anchor: 6, focus: 2 },
    },
    options,
  );
  expect(buildOffsetMap(next.current.root).text).toBe("a\nTWO\nthree\n");
  expect(next.current.html).toBe("<p>a</p><ul><li>TWO</li><li>three</li></ul>");
  expect(initial.current.html).toBe("<p>a</p>");
  expect(Object.isFrozen(next.current.root.childNodes[1].childNodes)).toBe(true);
});

test("atomic embeds contribute one selection offset, not their payload text", () => {
  const embedded: RichDocumentOptions = {
    ...options,
    offsets: { isEmbed: (node) => node.tagName === "svg" },
  };
  const initial = createRichDocument("<p>A<svg><text>large payload</text></svg>B</p>", embedded);
  expect(buildOffsetMap(initial.current.root, embedded.offsets).text).toBe("A\ufffcB\n");
  expect(
    selectRichDocument(initial, 0, { anchor: 1, focus: 2 }, embedded).current.selection,
  ).toEqual({ anchor: 1, focus: 2 });
  expect(() => selectRichDocument(initial, 0, { anchor: 10, focus: 10 }, embedded)).toThrow(
    "outside document offsets",
  );
});

test("invalid later steps, stale requests and policy failures leave original history intact", () => {
  const initial = createRichDocument("<p>abc</p>", options);
  const transaction = {
    baseRevision: 0,
    label: "Type",
    edits: [
      { type: "text" as const, path: [0, 0], from: 0, to: 1, text: "X" },
      { type: "text" as const, path: [9], from: 0, to: 1, text: "X" },
    ],
    selection: { anchor: 1, focus: 1 },
  };
  expect(() => transactRichDocument(initial, transaction, options)).toThrow("path is invalid");
  expect(() => transactRichDocument(initial, { ...transaction, baseRevision: 1 }, options)).toThrow(
    "stale base revision",
  );
  expect(() =>
    transactRichDocument(
      initial,
      { ...transaction, edits: transaction.edits.slice(0, 1), selection: { anchor: 99, focus: 0 } },
      options,
    ),
  ).toThrow("outside document offsets");
  const failure = new Error("policy failure");
  expect(() =>
    transactRichDocument(
      initial,
      {
        ...transaction,
        edits: [{ type: "attributes", path: [0], attributes: { href: "https://example.test/" } }],
      },
      {
        policy: {
          ...options.policy,
          allowUrl: () => {
            throw failure;
          },
        },
      },
    ),
  ).toThrow(failure);
  expect(initial.current.source).toBe("<p>abc</p>");
  expect(initial.undo).toEqual([]);
});

test("editing after undo discards redo and old revisions stay stale across undo", () => {
  const initial = createRichDocument("abc", options);
  const edit = (state: typeof initial, text: string) =>
    transactRichDocument(
      state,
      {
        baseRevision: state.revision,
        label: "Typing",
        edits: [{ type: "text", path: [0], from: 0, to: 1, text }],
        selection: { anchor: 1, focus: 1 },
      },
      options,
    );
  const changed = edit(initial, "X");
  const undone = undoRichDocument(changed, changed.revision);
  expect(() => undoRichDocument(undone, changed.revision)).toThrow("stale base revision");
  const branched = edit(undone, "Y");
  expect(branched.current.source).toBe("Ybc");
  expect(branched.redo).toHaveLength(0);
  expect(redoRichDocument(branched, branched.revision)).toBe(branched);
});

test("history retains the most recent 100 document transactions", () => {
  let state = createRichDocument("0", options);
  for (let i = 1; i <= 105; i++)
    state = transactRichDocument(
      state,
      {
        baseRevision: state.revision,
        label: `Edit ${String(i)}`,
        edits: [
          { type: "text", path: [0], from: 0, to: state.current.source.length, text: String(i) },
        ],
        selection: { anchor: 0, focus: 0 },
      },
      options,
    );
  expect(state.undo).toHaveLength(100);
  for (let i = 0; i < 100; i++) state = undoRichDocument(state, state.revision);
  expect(state.current.source).toBe("5");
  expect(undoRichDocument(state, state.revision)).toBe(state);
  for (let i = 0; i < 100; i++) state = redoRichDocument(state, state.revision);
  expect(state.current.source).toBe("105");
});

test("range command retains live table structure and caret rather than reparsing after editing", () => {
  const source = "<TABLE><tr><td>A</td><td>B</td></tr></TABLE>";
  const initial = createRichDocument(source, options);
  const next = replaceRichDocument(
    initial,
    {
      baseRevision: 0,
      label: "Replace",
      range: { from: 4, to: 4 },
      content: { type: "text", text: "X" },
    },
    options,
  );
  expect(next.current.html).toBe("<table><tbody><tr><td>A</td><td>B</td>X</tr></tbody></table>");
  expect(buildOffsetMap(next.current.root).text).toBe("A\nB\nX\n");
  expect(next.current.selection).toEqual({ anchor: 6, focus: 6 });
  expect(next.undo.map((entry) => entry.label)).toEqual(["Replace"]);
  expect(undoRichDocument(next, next.revision).current.source).toBe(source);
  expect(redoRichDocument(undoRichDocument(next, next.revision), 2).current).toBe(next.current);
});

test("replacement command admits HTML before caret calculation and keeps paste line endings", () => {
  const initial = createRichDocument("<p>ab</p>", options);
  const next = replaceRichDocument(
    initial,
    {
      baseRevision: 0,
      label: "Paste",
      range: { from: 1, to: 1 },
      content: { type: "html", html: '<b onclick="bad()">X</b><script>discard me</script>' },
    },
    options,
  );
  expect(next.current.html).toBe("<p>a<b>X</b>b</p>");
  expect(next.current.selection).toEqual({ anchor: 2, focus: 2 });
  const pasted = replaceRichDocument(
    next,
    {
      baseRevision: 1,
      label: "Paste text",
      range: { from: 2, to: 2 },
      content: { type: "paste-text", text: "א\r\n👩🏽‍💻" },
    },
    options,
  );
  expect(pasted.current.html).toBe("<p>a<b>Xא<br>👩🏽‍💻</b>b</p>");
  expect(pasted.current.selection).toEqual({ anchor: 11, focus: 11 });
  expect(() =>
    replaceRichDocument(
      pasted,
      {
        baseRevision: 0,
        label: "Stale",
        range: { from: 0, to: 0 },
        content: { type: "text", text: "bad" },
      },
      options,
    ),
  ).toThrow("stale base revision");
  expect(initial.current.html).toBe("<p>ab</p>");
});

test("semantic formatting shares named history and preserves directional selection", () => {
  const initial = selectRichDocument(
    createRichDocument("<P>abcd</P>", options),
    0,
    { anchor: 3, focus: 1 },
    options,
  );
  const marked = markRichDocument(
    initial,
    { baseRevision: 1, label: "Bold", range: { from: 3, to: 1 }, mark: "bold", enabled: true },
    options,
  );
  expect(marked.current.html).toBe("<p>a<b>bc</b>d</p>");
  expect(marked.current.selection).toEqual(initial.current.selection);
  expect(marked.undo.map((entry) => entry.label)).toEqual(["Bold"]);
  const unchanged = markRichDocument(
    marked,
    { baseRevision: 2, label: "Bold", range: { from: 1, to: 3 }, mark: "bold", enabled: true },
    options,
  );
  expect(unchanged.undo).toHaveLength(1);
  expect(undoRichDocument(unchanged, 3).current.source).toBe("<P>abcd</P>");
});
