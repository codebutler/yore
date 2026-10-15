import { expect, test } from "bun:test";
import { decodeRichTextDocument, encodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";
import { wordProcessorPolicy } from "../../sdk/platform/renderer/rich-text-policy.ts";
import { richTextDocumentExcerpt } from "../../sdk/gui/rich-text-preview.ts";
import { documentPreview, documentVersionPair } from "./document-preview.ts";

const policy = wordProcessorPolicy(() => false);

test("Quick Look reads historical Page HTML as rendered text", () => {
  const body =
    '<h1>Trip notes</h1><p>Hello <strong>world</strong></p><script>secret()</script><p><a href="javascript:bad()">Map</a></p>';
  const preview = documentPreview("page", body);
  expect(preview).toBe("Trip notes\n\nHello world\n\nMap");
  expect(preview).not.toContain("secret");
  expect(preview).not.toContain("<p>");
});

test("Quick Look gives a versioned Page tree the same preview as legacy HTML", () => {
  const body = "<p>Pack <b>maps</b></p><ul><li>Paper</li><li>Pen</li></ul>";
  const tree = encodeRichTextDocument(decodeRichTextDocument(body, policy).root, policy);
  expect(documentPreview("page", tree)).toBe(documentPreview("page", body));
  expect(documentPreview("page", tree)).toContain("Paper");
});

test("Quick Look refuses malformed Page records without showing the envelope", () => {
  expect(
    documentPreview("page", 'YORE-RICH-TEXT\n{"format":"yore.rich-text-tree","version":2}'),
  ).toBeNull();
  expect(documentPreview("page", "YORE-RICH-TEXT\n{invalid")).toBeNull();
});

test("Notes keep their literal plain-text preview", () => {
  const body = "<p>literal notes</p>\nSecond line";
  expect(documentPreview("note", body)).toBe(body);
  expect(documentPreview(undefined, body)).toBe(body);
});

test("Filer sidebar excerpt reads versioned Page content and hides malformed records", () => {
  const body = encodeRichTextDocument(
    decodeRichTextDocument("<p>Visible note</p>", policy).root,
    policy,
  );
  expect(richTextDocumentExcerpt(body, policy)).toBe("Visible note");
  expect(richTextDocumentExcerpt("YORE-RICH-TEXT\n{broken", policy)).toBe("Preview unavailable");
  expect(richTextDocumentExcerpt(body, policy, 7)).toBe("Visible");
});

test("Version History compares admitted markup across legacy and versioned Page bodies", () => {
  const older = "<p>Before</p>";
  const newer = encodeRichTextDocument(decodeRichTextDocument("<p>After</p>", policy).root, policy);
  expect(documentVersionPair("page", older, newer)).toEqual(["<p>Before</p>", "<p>After</p>"]);
  const bold = encodeRichTextDocument(
    decodeRichTextDocument("<p><strong>Before</strong></p>", policy).root,
    policy,
  );
  expect(documentVersionPair("page", older, bold)).toEqual([
    "<p>Before</p>",
    "<p><strong>Before</strong></p>",
  ]);
  expect(documentVersionPair("page", older, "YORE-RICH-TEXT\n{broken")).toBeNull();
  expect(documentVersionPair("note", "raw <p>one</p>", "raw <p>two</p>")).toEqual([
    "raw <p>one</p>",
    "raw <p>two</p>",
  ]);
});
