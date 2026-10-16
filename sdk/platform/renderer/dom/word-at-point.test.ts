import { expect, test } from "bun:test";
import { wordAtPoint } from "./dom.ts";

test("word lookup reaches nonselectable text inside the event's shadow root", () => {
  const root = {} as ShadowRoot;
  const text = { nodeType: 3, textContent: "alpha beta gamma" } as Node;
  const host = { nodeType: 1, textContent: "alpha beta gamma" } as Node;
  const doc = {
    caretPositionFromPoint: (_x: number, _y: number, options?: { shadowRoots?: ShadowRoot[] }) =>
      ({
        offsetNode: options?.shadowRoots?.includes(root) ? text : host,
        offset: 7,
      }) as CaretPosition,
    caretRangeFromPoint: () => ({ startContainer: host, startOffset: 0 }) as Range,
  } as Pick<Document, "caretPositionFromPoint" | "caretRangeFromPoint">;

  expect(wordAtPoint(120, 150, [], doc)).toBe("");
  expect(wordAtPoint(120, 150, [root], doc)).toBe("beta");
});

test("older browsers retain the document caret-range fallback", () => {
  const text = { nodeType: 3, textContent: "alpha beta gamma" } as Node;
  const doc = {
    caretRangeFromPoint: () => ({ startContainer: text, startOffset: 7 }) as Range,
  } as Pick<Document, "caretPositionFromPoint" | "caretRangeFromPoint">;
  expect(wordAtPoint(120, 150, [], doc)).toBe("beta");
});
