import { expect, test } from "bun:test";
import {
  DOM_RICH_UNBROKEN_CAPACITY,
  measureRichUnbrokenRun,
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
