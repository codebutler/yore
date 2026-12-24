import { expect, test } from "bun:test";
import { RichEditingWorker } from "./worker-client.ts";
import { assertRichWorkerSnapshot } from "./worker-snapshot.ts";

const client = new RichEditingWorker(() => false);
const snapshot = await (async () => {
  try {
    return await client.open("<p>x</p>");
  } finally {
    await client.dispose();
  }
})();

test("snapshot admission retains exact original objects and declared optional font/color shapes", () => {
  for (const color of [
    { token: "accent", opacity: 0.5 },
    { token: "window" },
    { rgb: [12, 34, 56], opacity: 1 },
    { mix: [{ token: "window" }, { token: "input" }], ratio: 0.5 },
    { light: { token: "window" }, dark: { token: "input" } },
  ]) {
    const value = { ...snapshot, typingFont: { ...snapshot.typingFont, color } };
    const root = value.presentation.root;
    assertRichWorkerSnapshot(value);
    expect(value.presentation.root).toBe(root);
    expect(value.typingFont.color).toBe(color);
  }
});

test("a snapshot names its tree by number, with a selection that is in it", () => {
  const nowhere = { path: [9], offset: 0 };
  for (const wrong of [
    { at: "1" },
    { at: undefined },
    { currentSelection: undefined },
    { currentSelection: { anchor: nowhere, focus: nowhere } },
  ])
    expect(() => {
      assertRichWorkerSnapshot({ ...snapshot, ...wrong });
    }).toThrow();
});

test("a snapshot has the step of its last edit, or none", () => {
  for (const step of [null, { id: 3, label: "Typing" }])
    assertRichWorkerSnapshot({ ...snapshot, step });
  for (const step of [undefined, 3, { id: "3", label: "Typing" }, { id: 3 }])
    expect(() => {
      assertRichWorkerSnapshot({ ...snapshot, step });
    }).toThrow("history");
});

test("malformed typing state, full history, and document selections cannot pass as snapshots", () => {
  for (const typingFont of [
    null,
    { bold: 1 },
    { family: 42 },
    { size: "4" },
    { color: { mix: [1, 2], ratio: 0.5 } },
  ])
    expect(() => {
      assertRichWorkerSnapshot({ ...snapshot, typingFont });
    }).toThrow("font state");
  for (const history of [
    null,
    { undo: Array.from({ length: 1 }), redo: [] },
    { undo: [{ id: "one", label: "Edit" }], redo: [] },
    { undo: [], redo: [{ id: 1, label: false }] },
  ])
    expect(() => {
      assertRichWorkerSnapshot({ ...snapshot, history });
    }).toThrow("history");
  expect(() => {
    assertRichWorkerSnapshot({ ...snapshot, undo: Array.from({ length: 1 }) });
  }).toThrow("history");
  for (const selection of [
    undefined,
    { anchor: "0", focus: 0 },
    { anchor: 0, focus: 0, bidi: { level: 7, association: 0 } },
  ])
    expect(() => {
      assertRichWorkerSnapshot({ ...snapshot, current: { ...snapshot.current, selection } });
    }).toThrow("document");
});

test("every transported child and template subtree is checked, with cycles rejected", () => {
  const root = snapshot.current.root;
  const badChildren: unknown[] = [
    null,
    { nodeType: 3, namespace: null, data: 42, attributes: {}, childNodes: [] },
    { nodeType: 3, namespace: null, data: "x", attributes: { title: 42 }, childNodes: [] },
    {
      nodeType: 1,
      namespace: "html",
      tagName: "TEMPLATE",
      attributes: {},
      childNodes: [],
      templateContent: { nodeType: 11 },
    },
  ];
  const cycle: {
    nodeType: number;
    namespace: null;
    attributes: Record<string, string>;
    childNodes: unknown[];
  } = { nodeType: 11, namespace: null, attributes: {}, childNodes: [] };
  cycle.childNodes.push(cycle);
  badChildren.push(cycle);
  for (const child of badChildren)
    expect(() => {
      assertRichWorkerSnapshot({
        ...snapshot,
        current: { ...snapshot.current, root: { ...root, childNodes: [child] } },
      });
    }).toThrow("document");
});

test("deep live document trees use iterative admission without imposing file-codec depth limits", () => {
  let root = snapshot.current.root;
  for (let depth = 0; depth < 5000; depth++) root = { ...root, childNodes: [root] };
  const value = { ...snapshot, current: { ...snapshot.current, treeSelection: undefined, root } };
  expect(() => {
    assertRichWorkerSnapshot(value);
  }).not.toThrow();
});
