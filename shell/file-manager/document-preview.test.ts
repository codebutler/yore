import { expect, test } from "bun:test";
import { decodeRichTextDocument, encodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";
import { wordProcessorPolicy } from "../../sdk/platform/renderer/rich-text-policy.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { richTextDocumentExcerpt } from "../../sdk/gui/rich-text-preview.ts";
import {
  decodeTextPreview,
  documentPreview,
  documentVersionPair,
  normalizeLineEndings,
  openingFromElsewhere,
} from "./document-preview.ts";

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

test("Quick Look normalizes classic Mac CR and Windows CRLF line endings", () => {
  expect(normalizeLineEndings("Line 1\rLine 2\r\rLine 3")).toBe("Line 1\nLine 2\n\nLine 3");
  expect(normalizeLineEndings("Win\r\nMac\rUnix\nEnd")).toBe("Win\nMac\nUnix\nEnd");
});

test("Quick Look decodes classic Mac MacRoman text and CR newlines", () => {
  // "• System 7.5 — Read Me\r• Tip\r" in MacRoman (0xA5 bullet, 0xD1 em-dash, 0x0D CR)
  const macRoman = new Uint8Array([
    0xa5, 0x20, 0x53, 0x79, 0x73, 0x74, 0x65, 0x6d, 0x20, 0x37, 0x2e, 0x35, 0x20, 0xd1, 0x20, 0x52,
    0x65, 0x61, 0x64, 0x20, 0x4d, 0x65, 0x0d, 0xa5, 0x20, 0x54, 0x69, 0x70, 0x0d,
  ]);
  expect(decodeTextPreview(macRoman, { classicMac: true })).toBe("• System 7.5 — Read Me\n• Tip\n");
});

test("Quick Look preserves valid UTF-8 on classic Mac files, even when truncated mid-character", () => {
  const utf8 = new TextEncoder().encode("Café\r• item");
  expect(decodeTextPreview(utf8, { classicMac: true })).toBe("Café\n• item");
  // Slice right after the lead byte of '•' (E2 80 A2) so the trailing bytes are incomplete UTF-8.
  const truncated = utf8.subarray(0, utf8.length - " item".length - 1);
  expect(decodeTextPreview(truncated, { classicMac: true, truncated: true })).toBe("Café\n");
});

test("Quick Look normalizes CR newlines on non-classic-Mac UTF-8 files", () => {
  const bytes = new TextEncoder().encode("First\rSecond\r\nThird");
  expect(decodeTextPreview(bytes)).toBe("First\nSecond\nThird");
});

test("a note or page elsewhere shows how it begins, and only that is asked for", async () => {
  const asked: [string, number][] = [];
  const files: Record<string, Uint8Array> = {
    "/note": new TextEncoder().encode("Milk\r\n" + "é".repeat(9000)),
    "/page": new TextEncoder().encode("<h1>Trip</h1><p>Pack <b>maps</b></p><script>no()</script>"),
    "/other": new Uint8Array([0, 1, 2]),
  };
  const release = bindFileSystem({
    readHead: (path: string, count: number) => {
      asked.push([path, count]);
      return Promise.resolve(files[path]?.slice(0, count));
    },
  } as unknown as Parameters<typeof bindFileSystem>[0]);
  try {
    // The last letter is cut in two there.
    expect(await openingFromElsewhere({ path: "/note", type: "note" })).toMatch(/^Milk\né+$/);
    expect(await openingFromElsewhere({ path: "/page", type: "page" })).toBe("Trip\nPack maps");
    expect(await openingFromElsewhere({ path: "/other", type: "note" })).toBeNull();
    expect(await openingFromElsewhere({ path: "/here", type: "note" })).toBeNull();
    expect(asked.every(([, count]) => count === 8192)).toBe(true);
    asked.length = 0;
    expect(await openingFromElsewhere({ path: "/note", type: "image" })).toBeNull();
    expect(asked).toEqual([]);
  } finally {
    release();
  }
});
