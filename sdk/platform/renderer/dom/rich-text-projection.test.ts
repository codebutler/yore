import { expect, test } from "bun:test";
import type { RichTextTreeNode } from "../rich-text-contract.ts";
import {
  buildRichTextProjection,
  DOM_RICH_UNBROKEN_CAPACITY,
  measureRichUnbrokenRun,
  normalizeRootBlockHit,
  readSelectionEndpoints,
} from "./rich-text-projection.ts";

const measure = (text: string, initialRun = 0) =>
  measureRichUnbrokenRun(text, initialRun, async () => {});

test("CJK and Thai paragraphs without spaces have line-break opportunities", async () => {
  for (const text of [
    "漢字".repeat(2_500),
    "日本語の文章です".repeat(625),
    "ภาษาไทยไม่มีช่องว่าง".repeat(300),
  ]) {
    expect(text.length).toBeGreaterThan(DOM_RICH_UNBROKEN_CAPACITY);
    expect((await measure(text)).longRun).toBe(false);
  }
});

test("a genuinely unbroken run reaches the limit across inline nodes", async () => {
  const before = await measure("x".repeat(3_000));
  expect(before).toEqual({ run: 3_000, longRun: false });
  expect(await measure("x".repeat(1_095), before.run)).toEqual({
    run: DOM_RICH_UNBROKEN_CAPACITY - 1,
    longRun: false,
  });
  expect(await measure("x".repeat(1_096), before.run)).toEqual({
    run: DOM_RICH_UNBROKEN_CAPACITY,
    longRun: true,
  });
});

test("readSelectionEndpoints falls back to getComposedRanges for shadow-retargeted selections", () => {
  const inside = {} as Node;
  const outside = {} as Node;
  const shadowRoot = {} as ShadowRoot;
  const host = { contains: (node: Node | null) => node === inside } as unknown as Node;

  // Direct selection inside host (light DOM or Chromium ShadowRoot.getSelection).
  const direct = {
    anchorNode: inside,
    anchorOffset: 2,
    focusNode: inside,
    focusOffset: 5,
  } as unknown as Selection;
  expect(readSelectionEndpoints(direct, host, [shadowRoot])).toEqual({
    anchorNode: inside,
    anchorOffset: 2,
    focusNode: inside,
    focusOffset: 5,
  });

  // Safari/WebKit retargets anchorNode/focusNode to an ancestor outside the shadow root.
  let seenRoots: ShadowRoot[] | undefined;
  const backward = {
    anchorNode: outside,
    anchorOffset: 0,
    focusNode: outside,
    focusOffset: 0,
    direction: "backward" as const,
    getComposedRanges(options: { shadowRoots: ShadowRoot[] }) {
      seenRoots = options.shadowRoots;
      return [{ startContainer: inside, startOffset: 6, endContainer: inside, endOffset: 11 }];
    },
  } as unknown as Selection;
  expect(readSelectionEndpoints(backward, host, [shadowRoot])).toEqual({
    anchorNode: inside,
    anchorOffset: 11,
    focusNode: inside,
    focusOffset: 6,
  });
  expect(seenRoots).toEqual([shadowRoot]);

  const forward = {
    anchorNode: outside,
    anchorOffset: 0,
    focusNode: outside,
    focusOffset: 0,
    direction: "forward" as const,
    getComposedRanges: () => [
      { startContainer: inside, startOffset: 1, endContainer: inside, endOffset: 4 },
    ],
  } as unknown as Selection;
  expect(readSelectionEndpoints(forward, host, [shadowRoot])).toEqual({
    anchorNode: inside,
    anchorOffset: 1,
    focusNode: inside,
    focusOffset: 4,
  });

  const outsideComposed = {
    anchorNode: outside,
    anchorOffset: 0,
    focusNode: outside,
    focusOffset: 0,
    direction: "none" as const,
    getComposedRanges: () => [
      { startContainer: outside, startOffset: 0, endContainer: outside, endOffset: 0 },
    ],
  } as unknown as Selection;
  expect(readSelectionEndpoints(outsideComposed, host, [shadowRoot])).toBeNull();
  expect(readSelectionEndpoints(forward, host, [])).toBeNull();
});

test("normalizeRootBlockHit descends root-level hits into child blocks", () => {
  const text = (data: string) => ({ nodeType: 3, length: data.length, data }) as unknown as Text;
  const el = (tagName: string, childNodes: Node[], bottom = 40) =>
    ({
      nodeType: 1,
      tagName,
      childNodes,
      getBoundingClientRect: () => ({ bottom }),
    }) as unknown as Element;

  // Empty <p><br></p>: (editor, 0) descends into (<p>, 0).
  const br = el("BR", []);
  const emptyP = el("P", [br], 30);
  const emptyEditor = el("DIV", [emptyP]);
  expect(normalizeRootBlockHit(emptyEditor, emptyEditor, 0, 200)).toEqual({
    node: emptyP,
    offset: 0,
  });

  // Two paragraphs: clicking below the last paragraph (clientY > bottom) lands at end of last text.
  const t1 = text("First");
  const t2 = text("Second");
  const p1 = el("P", [t1], 20);
  const p2 = el("P", [t2], 40);
  const editor = el("DIV", [p1, p2]);
  expect(normalizeRootBlockHit(editor, editor, 0, 200)).toEqual({ node: t2, offset: 6 });
  // Keyboard collapse to (editor, 0) with no clientY descends to start of first paragraph.
  expect(normalizeRootBlockHit(editor, editor, 0)).toEqual({ node: t1, offset: 0 });
  // Keyboard collapse to (editor, 2) descends to end of last paragraph.
  expect(normalizeRootBlockHit(editor, editor, 2)).toEqual({ node: t2, offset: 6 });
  // Hits already inside a child node pass through unchanged.
  expect(normalizeRootBlockHit(editor, t1, 3, 200)).toEqual({ node: t1, offset: 3 });

  // Inline-only editor (no block children) passes through unchanged.
  const inlineOnly = el("DIV", [t1]);
  expect(normalizeRootBlockHit(inlineOnly, inlineOnly, 0, 200)).toEqual({
    node: inlineOnly,
    offset: 0,
  });
});

/** As much of a document as a projection makes its nodes with. */
function pageDocument() {
  interface Made {
    nodeType: number;
    name: string;
    attributes: Map<string, string>;
    childNodes: Made[];
    parent: Made | null;
  }
  const make = (nodeType: number, name: string) => {
    const attributes = new Map<string, string>();
    const childNodes: Made[] = [];
    const insert = (child: Made, at: number) => {
      if (child.parent) child.parent.childNodes.splice(child.parent.childNodes.indexOf(child), 1);
      childNodes.splice(at, 0, child);
      child.parent = made;
    };
    // The page refuses a name with a space in it, and a prefix of its own.
    const set = (key: string, value: string) => {
      if (/\s/u.test(key)) throw new DOMException("bad name", "InvalidCharacterError");
      attributes.set(key, value);
    };
    const made = {
      nodeType,
      name,
      attributes,
      childNodes,
      parent: null as Made | null,
      get data() {
        return made.name;
      },
      set data(value: string) {
        made.name = value;
      },
      get firstChild() {
        return childNodes[0] ?? null;
      },
      get nextSibling(): Made | null {
        const beside = made.parent?.childNodes;
        return beside?.[beside.indexOf(made) + 1] ?? null;
      },
      removeChild(child: Made) {
        childNodes.splice(childNodes.indexOf(child), 1);
        child.parent = null;
      },
      insertBefore(child: Made, before: Made | null) {
        insert(child, before ? childNodes.indexOf(before) : childNodes.length);
      },
      setAttribute: set,
      setAttributeNS(namespace: string, key: string, value: string) {
        if (key.startsWith("xmlns") !== namespace.endsWith("/xmlns/"))
          throw new DOMException("bad namespace", "NamespaceError");
        set(key, value);
      },
      getAttribute: (key: string) => attributes.get(key) ?? null,
      removeAttribute: (key: string) => attributes.delete(key),
      appendChild: (child: Made) => {
        insert(child, childNodes.length);
      },
      replaceChildren(from: Made) {
        for (const child of childNodes.splice(0)) child.parent = null;
        for (const child of [...from.childNodes]) insert(child, childNodes.length);
      },
    };
    return made;
  };
  const document = {
    createDocumentFragment: () => make(11, "#fragment"),
    createElementNS: (_namespace: string, tag: string) => make(1, tag),
    createTextNode: (data: string) => make(3, data),
    createComment: () => make(8, "#comment"),
  };
  return {
    document: document as unknown as Document,
    host: () => make(1, "div"),
  };
}

type Made = ReturnType<ReturnType<typeof pageDocument>["host"]>["childNodes"][number];
const shape = (made: Made): unknown =>
  made.nodeType === 1
    ? [made.name, Object.fromEntries(made.attributes), made.childNodes.map(shape)]
    : made.name;
const element = (
  tagName: string,
  attributes: Record<string, string> = {},
  childNodes: RichTextTreeNode[] = [],
  more: Partial<RichTextTreeNode> = {},
): RichTextTreeNode => ({
  nodeType: 1,
  tagName,
  namespace: "http://www.w3.org/1999/xhtml",
  attributes,
  childNodes,
  ...more,
});
const text = (data: string): RichTextTreeNode => ({
  nodeType: 3,
  data,
  namespace: null,
  attributes: {},
  childNodes: [],
});
const paragraph = (...inline: (string | RichTextTreeNode)[]) =>
  element(
    "P",
    {},
    inline.map((part) => (typeof part === "string" ? text(part) : part)),
  );
const page = (...childNodes: RichTextTreeNode[]): RichTextTreeNode => ({
  nodeType: 11,
  namespace: null,
  attributes: {},
  childNodes,
});
/** The same tree in objects of its own, as each comes from the worker. */
const sent = (node: RichTextTreeNode): RichTextTreeNode => structuredClone(node);
const at = (made: { childNodes: Made[] }, ...path: number[]): Made => {
  let node = made as Made;
  for (const index of path) {
    const child = node.childNodes[index];
    if (!child) throw new Error(`nothing at ${path.join("/")}`);
    node = child;
  }
  return node;
};

test("a page that is shown keeps none of those before it", async () => {
  const { document, host } = pageDocument();
  const editor = host() as unknown as Element;
  const refs: WeakRef<RichTextTreeNode>[] = [];
  const show = async (shown: Awaited<ReturnType<typeof buildRichTextProjection>> | null) => {
    const root = sent(page(paragraph("one"), paragraph(`two ${String(refs.length)}`)));
    refs.push(new WeakRef(root));
    const next = await buildRichTextProjection(document, root, shown ? { shown } : {});
    next.install(editor);
    return next;
  };
  let shown = await show(null);
  while (refs.length < 100) shown = await show(shown);
  for (let i = 0; i < 5; i++) {
    Bun.gc(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  // The collector may take a few for ones in use; before, all of them were.
  expect(refs.filter((ref) => ref.deref()).length).toBeLessThanOrEqual(10);
  expect(shown.root).toBe(refs.at(-1)?.deref() as RichTextTreeNode);
});

test("a change keeps every element it does not touch", async () => {
  const { document, host } = pageDocument();
  const shown = host();
  const first = await buildRichTextProjection(
    document,
    page(
      paragraph("one"),
      paragraph("two ", element("B", {}, [text("bold")]), " end"),
      element("UL", {}, [element("LI", {}, [text("a")]), element("LI", {}, [text("b")])]),
      paragraph("last"),
    ),
  );
  first.install(shown as unknown as Element);
  const kept = () => [
    ...[0, 2, 3, 4].map((index) => at(shown, index)),
    at(shown, 2, 1, 0),
    at(shown, 3, 0),
    at(shown, 3, 1, 0),
  ];
  const held = [...shown.childNodes, at(shown, 1, 1, 0), at(shown, 2, 0), at(shown, 2, 1, 0)];

  const root = sent(
    page(
      paragraph("one"),
      paragraph("new"),
      paragraph("two ", element("B", {}, [text("bold")]), " end"),
      element("UL", {}, [
        element("LI", {}, [text("a")]),
        element("LI", {}, [text("b2")]),
        element("LI", {}, [text("c")]),
      ]),
      paragraph("last"),
    ),
  );
  // Preparing changes nothing that is shown.
  const before = shown.childNodes.map(shape);
  const next = await buildRichTextProjection(document, root, { shown: first });
  expect(shown.childNodes.map(shape)).toEqual(before);
  next.install(shown as unknown as Element);
  expect(shown.childNodes.map(shape)).toEqual([
    ["p", {}, ["one"]],
    ["p", {}, ["new"]],
    ["p", {}, ["two ", ["b", {}, ["bold"]], " end"]],
    [
      "ul",
      {},
      [
        ["li", {}, ["a"]],
        ["li", {}, ["b2"]],
        ["li", {}, ["c"]],
      ],
    ],
    ["p", {}, ["last"]],
  ]);
  expect(kept().every((node, index) => node === held[index])).toBe(true);

  // Letters in one paragraph: its text is another, in the same place.
  const typed = page(
    ...root.childNodes.map((child, index) =>
      index === 2 ? paragraph("two ", element("B", {}, [text("bolder")]), " end") : sent(child),
    ),
  );
  const last = await buildRichTextProjection(document, typed, { shown: next });
  last.install(shown as unknown as Element);
  expect(at(shown, 2, 1, 0).name).toBe("bolder");
  expect(kept().every((node, index) => node === held[index])).toBe(true);
});

test("whatever comes after whatever, the page holds what a new one would", async () => {
  const long = "x".repeat(DOM_RICH_UNBROKEN_CAPACITY + 1);
  const pages = [
    page(),
    page(paragraph("a"), paragraph("b"), paragraph("c")),
    page(paragraph("c"), paragraph("a")),
    page(text("bare "), element("B", {}, [text("text")]), paragraph("a")),
    page(text("bare "), element("B", {}, [text("text")]), text(long), paragraph("a")),
    page(paragraph(long), paragraph("a")),
    page(paragraph(long), paragraph("a", element("BR")), paragraph("b")),
    page(paragraph("x"), paragraph("a", element("BR")), paragraph("b")),
    page(element("P", { align: "right" }, [text("x")]), element("H1", {}, [text("a")])),
    page(element("IFRAME", {}, [text("no")]), paragraph("a")),
    page(element("IFRAME", {}, [text("not")]), paragraph("a")),
  ];
  const { document, host } = pageDocument();
  for (const from of pages)
    for (const to of pages) {
      const shown = host();
      const first = await buildRichTextProjection(document, sent(from));
      first.install(shown as unknown as Element);
      const next = await buildRichTextProjection(document, sent(to), { shown: first });
      next.install(shown as unknown as Element);
      const fresh = host();
      (await buildRichTextProjection(document, sent(to))).install(fresh as unknown as Element);
      expect(shape(shown)).toEqual(shape(fresh));
    }
});

test("the page makes only a document's elements, and leaves out what it cannot set", async () => {
  const svg = "http://www.w3.org/2000/svg";
  const { document, host } = pageDocument();
  const shown = host();
  // No codec has seen this tree.
  const projection = await buildRichTextProjection(document, {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [
      element("P", { align: "left", onclick: "x", ONFOCUS: "x", "a b": "x" }, [text("a")]),
      element("IFRAME", { src: "x" }, [text("b")]),
      element(
        "svg",
        { class: "fancytext", "x:onload": "x", fill: "red" },
        [
          element("path", { d: "M0 0" }, [], { namespace: svg }),
          element("script", {}, [text("c")], { namespace: svg }),
        ],
        { namespace: svg, attributeNamespaces: { fill: "http://www.w3.org/2000/xmlns/" } },
      ),
      element("math", {}, [], { namespace: "http://www.w3.org/1998/Math/MathML" }),
      element("P", {}, [text("d")]),
    ],
  });
  projection.install(shown as unknown as Element);
  // What is left out keeps its place, so positions stay the tree's.
  expect(shown.childNodes.map(shape)).toEqual([
    ["p", { align: "left" }, ["a"]],
    "#comment",
    ["svg", { class: "fancytext" }, [["path", { d: "M0 0" }, []], "#comment"]],
    "#comment",
    ["p", {}, ["d"]],
  ]);
});
