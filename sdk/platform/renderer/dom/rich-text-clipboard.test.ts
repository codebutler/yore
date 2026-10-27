import { expect, test } from "bun:test";
import { buildRichClipboardPayload } from "./rich-text-clipboard.ts";
import type { RichTextTreeNode } from "../rich-text-contract.ts";

const htmlNamespace = "http://www.w3.org/1999/xhtml";

test("copy and cut payloads expand the full ten-megabyte source before reading HTML", () => {
  const source = `${"x".repeat(10 * 1024 * 1024)}END`;
  const text: RichTextTreeNode = {
    nodeType: 3,
    namespace: null,
    attributes: {},
    childNodes: [],
    data: source,
  };
  const paragraph: RichTextTreeNode = {
    nodeType: 1,
    tagName: "P",
    namespace: htmlNamespace,
    attributes: {},
    childNodes: [text],
  };
  const root: RichTextTreeNode = {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [paragraph],
  };

  for (const operation of ["copy", "cut"]) {
    let html = '<p data-yore-rich-capacity="Showing an excerpt">excerpt</p>';
    let expanded = 0;
    const clone = {
      get innerHTML() {
        return html;
      },
    };
    const projection = {
      expandDetachedSource() {
        expanded++;
        html = `<p>${source}</p>`;
      },
    };
    const payload = buildRichClipboardPayload(root, projection, clone);
    expect(expanded, `${operation} must expand the detached clone`).toBe(1);
    expect(payload.text.length).toBe(source.length);
    expect(payload.text.endsWith("END")).toBe(true);
    expect(payload.html.length).toBe(source.length + 7);
    expect(payload.html.endsWith("END</p>")).toBe(true);
    expect(payload.html.includes("Showing an excerpt")).toBe(false);
  }
});
