import { expect, test } from "bun:test";
import {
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
