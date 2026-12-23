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
  }
  const make = (nodeType: number, name: string) => {
    const attributes = new Map<string, string>();
    const childNodes: Made[] = [];
    // The page refuses a name with a space in it, and a prefix of its own.
    const set = (key: string, value: string) => {
      if (/\s/u.test(key)) throw new DOMException("bad name", "InvalidCharacterError");
      attributes.set(key, value);
    };
    return {
      nodeType,
      name,
      attributes,
      childNodes,
      setAttribute: set,
      setAttributeNS(namespace: string, key: string, value: string) {
        if (key.startsWith("xmlns") !== namespace.endsWith("/xmlns/"))
          throw new DOMException("bad namespace", "NamespaceError");
        set(key, value);
      },
      getAttribute: (key: string) => attributes.get(key) ?? null,
      removeAttribute: (key: string) => attributes.delete(key),
      appendChild: (child: Made) => childNodes.push(child),
      replaceChildren(from: Made) {
        childNodes.splice(0, childNodes.length, ...from.childNodes);
      },
    };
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

test("the page makes only a document's elements, and leaves out what it cannot set", async () => {
  const html = "http://www.w3.org/1999/xhtml";
  const svg = "http://www.w3.org/2000/svg";
  const element = (
    tagName: string,
    attributes: Record<string, string> = {},
    childNodes: RichTextTreeNode[] = [],
    more: Partial<RichTextTreeNode> = {},
  ): RichTextTreeNode => ({
    nodeType: 1,
    tagName,
    namespace: html,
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
  const { document, host } = pageDocument();
  const page = host();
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
  projection.install(page as unknown as Element);
  const shape = (made: ReturnType<typeof host>["childNodes"][number]): unknown =>
    made.nodeType === 1
      ? [made.name, Object.fromEntries(made.attributes), made.childNodes.map(shape)]
      : made.name;
  // What is left out keeps its place, so positions stay the tree's.
  expect(page.childNodes.map(shape)).toEqual([
    ["p", { align: "left" }, ["a"]],
    "#comment",
    ["svg", { class: "fancytext" }, [["path", { d: "M0 0" }, []], "#comment"]],
    "#comment",
    ["p", {}, ["d"]],
  ]);
});
