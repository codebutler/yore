import { isUnknownArray } from "../std/array.ts";
import { expect, test } from "bun:test";
import { parseRichHtml } from "../platform/renderer/rich-text-html.ts";
import type {
  RichTextHtmlPolicy,
  RichTextTreeNode,
} from "../platform/renderer/rich-text-contract.ts";
import { wordProcessorPolicy } from "../platform/renderer/rich-text-policy.ts";
import { decodeRichTextDocument, encodeRichTextDocument } from "./rich-text-codec.ts";

function objectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const policy: RichTextHtmlPolicy = {
  dropTags: ["script", "iframe"],
  dropAttrPrefixes: ["on"],
  urlAttrs: ["href", "src"],
  allowUrl: (_name, value) => value.startsWith("https://") || value.startsWith("#"),
};

test("a versioned document preserves an admitted tree, including SVG and text nodes", () => {
  const admitted = parseRichHtml(
    '<p class="intro">One <strong>bold &amp; bright</strong></p><svg viewBox="0 0 2 2"><title>Mark</title><circle cx="1" cy="1" r="1"></circle><use xlink:href="#mark"></use></svg><template><p>Hidden</p></template>',
    policy,
  );
  const stored = encodeRichTextDocument(admitted.root, policy);
  expect(stored.startsWith("YORE-RICH-TEXT\n")).toBe(true);
  const decoded = decodeRichTextDocument(stored, policy);
  expect(decoded.source).toBe("tree-v1");
  expect(decoded.root).toEqual(admitted.root);
  expect(decoded.html).toBe(admitted.html);
  expect(Object.isFrozen(decoded.root)).toBe(true);
  expect(encodeRichTextDocument(decoded.root, policy)).toBe(stored);
});

test("historical HTML remains an admitted import without changing its stored bytes", () => {
  const legacy =
    '<p onclick="bad()">Hello <a href="javascript:bad()">friend</a></p><script>bad()</script>';
  const decoded = decodeRichTextDocument(legacy, policy);
  expect(decoded.source).toBe("legacy-html");
  expect(decoded.html).toBe("<p>Hello <a>friend</a></p>");
  expect(decoded.root).toEqual(parseRichHtml(legacy, policy).root);
  expect(legacy.startsWith("YORE-RICH-TEXT\n")).toBe(false);
});

test("an existing Page body with blocks, links and artwork imports into the versioned tree", () => {
  const pagePolicy = wordProcessorPolicy(() => true);
  const legacy =
    '<h1>Trip notes</h1><ul><li><strong>Pack</strong> maps</li></ul><p><a href="file:///Home/Documents/Map">Map</a> <img src="img/clipart/map.svg" alt="map"></p>';
  const imported = decodeRichTextDocument(legacy, pagePolicy);
  expect(imported.source).toBe("legacy-html");
  const converted = decodeRichTextDocument(
    encodeRichTextDocument(imported.root, pagePolicy),
    pagePolicy,
  );
  expect(converted.source).toBe("tree-v1");
  expect(converted.root).toEqual(imported.root);
  expect(converted.html).toBe(imported.html);
});

test("tree records reject unknown versions and malformed nodes before admission", () => {
  const stored = encodeRichTextDocument(parseRichHtml("<p>Good</p>", policy).root, policy);
  const header = "YORE-RICH-TEXT\n";
  const record: unknown = JSON.parse(stored.slice(header.length));
  if (
    !objectRecord(record) ||
    !objectRecord(record.root) ||
    !isUnknownArray(record.root.childNodes)
  )
    throw new Error("Encoded rich-text fixture has no document root");
  const node = record.root.childNodes[0];
  if (!objectRecord(node) || !objectRecord(node.attributes))
    throw new Error("Encoded rich-text fixture has no element attributes");
  expect(() =>
    decodeRichTextDocument(header + JSON.stringify({ ...record, version: 2 }), policy),
  ).toThrow("Unsupported rich-text document version: 2");
  node.attributes.class = 42;
  expect(() => decodeRichTextDocument(header + JSON.stringify(record), policy)).toThrow(
    "Invalid rich-text attributes: class",
  );
  node.attributes.class = "okay";
  node.rendererNode = "<p>unsafe</p>";
  expect(() => decodeRichTextDocument(header + JSON.stringify(record), policy)).toThrow(
    "Unexpected rich-text node field: rendererNode",
  );
  delete node.rendererNode;
  node.namespace = null;
  expect(() => decodeRichTextDocument(header + JSON.stringify(record), policy)).toThrow(
    "Invalid rich-text element namespace",
  );
  node.namespace = "http://www.w3.org/1999/xhtml";
  node.attributeNamespaces = { class: "" };
  expect(() => decodeRichTextDocument(header + JSON.stringify(record), policy)).toThrow(
    "Invalid rich-text attribute namespace: class",
  );
});

test("tree admission reapplies the consumer's policy", () => {
  const permissive = { ...policy, dropTags: [], dropAttrPrefixes: [] };
  const stored = encodeRichTextDocument(
    parseRichHtml('<p onclick="bad()">Okay</p><script>bad()</script>', permissive).root,
    permissive,
  );
  expect(decodeRichTextDocument(stored, policy).html).toBe("<p>Okay</p>");
});

test("a cyclic programmatic tree cannot be persisted", () => {
  const root: {
    nodeType: number;
    namespace: null;
    attributes: Record<string, string>;
    childNodes: RichTextTreeNode[];
  } = { nodeType: 11, namespace: null, attributes: {}, childNodes: [] };
  root.childNodes.push(root as RichTextTreeNode);
  expect(() => encodeRichTextDocument(root as RichTextTreeNode, policy)).toThrow(
    "Rich-text tree contains a cycle",
  );
});
