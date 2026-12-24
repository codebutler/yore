import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { decodeRichTextDocument, encodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";
import { parseRichHtml } from "../../sdk/platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../sdk/platform/renderer/rich-text-policy.ts";
import type { RichTextTreeNode } from "../../sdk/platform/renderer/rich-text-contract.ts";
import { saveQueue } from "../../sdk/system/documents/saves.ts";
import {
  checkpointPageDocument,
  checkpointPagePeerSnapshot,
  importedBody,
  loadPageDocument,
} from "./document-storage.ts";
import { admittedPagePeerTree } from "./peer-snapshot.ts";

const policy = wordProcessorPolicy(() => false);

function editor() {
  let root = parseRichHtml("", policy).root;
  const loads: string[] = [];
  return {
    loads,
    loadHtml(html: string) {
      return fixturePromise(() => {
        loads.push("html");
        root = parseRichHtml(html, policy).root;
        return html;
      });
    },
    loadTree(tree: RichTextTreeNode) {
      return fixturePromise(() => {
        loads.push("tree");
        root = tree;
        return "";
      });
    },
    checkpointTree() {
      return fixturePromise(() => {
        return root;
      });
    },
    edit(html: string) {
      root = parseRichHtml(html, policy).root;
    },
  };
}

test("historical HTML stays byte-for-byte unchanged on no-op close, then writes a tree", async () => {
  const source = "<p>Legacy <b>note</b></p>";
  const surface = editor();
  const writes: string[] = [];
  const owner = saveQueue((body) => {
    return fixturePromise(() => {
      writes.push(body);
    });
  });
  owner.loaded(null, await loadPageDocument(source, surface, policy));
  expect(surface.loads).toEqual(["html"]);
  await owner.save(checkpointPageDocument(surface, policy));
  expect(writes).toEqual([]);
  surface.edit("<p>Changed</p>");
  await owner.save(checkpointPageDocument(surface, policy));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toStartWith("YORE-RICH-TEXT\n");
  expect(decodeRichTextDocument(writes[0], policy).html).toBe("<p>Changed</p>");
});

test("versioned Page load uses the tree action and does not rewrite an unchanged file", async () => {
  const source = encodeRichTextDocument(parseRichHtml("<h1>Saved</h1>", policy).root, policy);
  const surface = editor();
  const writes: string[] = [];
  const owner = saveQueue((body) => {
    return fixturePromise(() => {
      writes.push(body);
    });
  });
  owner.loaded(null, await loadPageDocument(source, surface, policy));
  expect(surface.loads).toEqual(["tree"]);
  await owner.save(checkpointPageDocument(surface, policy));
  expect(writes).toEqual([]);
});

test("reverting from an edited tree to historical HTML resets the save baseline", async () => {
  const surface = editor();
  const writes: string[] = [];
  const owner = saveQueue((body) => {
    return fixturePromise(() => {
      writes.push(body);
    });
  });
  owner.loaded(null, await loadPageDocument("<p>Original</p>", surface, policy));
  surface.edit("<p>Edited</p>");
  await owner.save(checkpointPageDocument(surface, policy));
  owner.loaded(null, await loadPageDocument("<p>Original</p>", surface, policy));
  await owner.save(checkpointPageDocument(surface, policy));
  expect(writes).toHaveLength(1);
  expect(decodeRichTextDocument(writes[0], policy).html).toBe("<p>Edited</p>");
});

test("unsupported Page versions fail before they reach the editor or a save", async () => {
  const surface = editor();
  expect(
    loadPageDocument(
      'YORE-RICH-TEXT\n{"format":"yore.rich-text-tree","version":999}',
      surface,
      policy,
    ),
  ).rejects.toThrow("Unsupported rich-text document version");
  await Promise.resolve();
  expect(surface.loads).toEqual([]);
});

test("typed text is written as whole text, however many letters it has", async () => {
  const surface = editor();
  const letters = "Dear Ada, ".repeat(6_000);
  const { root } = parseRichHtml("<p>x<b>bold</b>x</p>", policy);
  const paragraph = root.childNodes[0];
  const [text, bold] = paragraph?.childNodes ?? [];
  if (!paragraph || !text || !bold) throw new Error("The paragraph has no text");
  // As the editor holds it: each letter, and an empty text after it.
  const typed = Array.from(letters).flatMap((data) => [
    { ...text, data },
    { ...text, data: "" },
  ]);
  await surface.loadTree({
    ...root,
    childNodes: [{ ...paragraph, childNodes: [...typed, bold, { ...text, data: "" }] }],
  });
  const saved = decodeRichTextDocument(await checkpointPageDocument(surface, policy), policy);
  expect(saved.html).toBe(`<p>${letters}<b>bold</b></p>`);
  expect(saved.root.childNodes[0]?.childNodes).toHaveLength(2);
});

test("another program's file becomes a document of Page's own, a Page document stays in place", () => {
  const html = (record: Parameters<typeof importedBody>[0]) => {
    const body = importedBody(record, policy);
    if (body === null) return null;
    expect(decodeRichTextDocument(body, policy).source).toBe("tree-v1");
    return decodeRichTextDocument(body, policy).html;
  };
  const txt = { type: "file", mime: "text/plain" };
  expect(html({ ...txt, body: "one <b>\r\n\r\ntwo" })).toBe(
    "<p>one &lt;b&gt;</p><p><br></p><p>two</p>",
  );
  expect(html({ ...txt, body: "<p>source</p>" })).toBe("<p>&lt;p&gt;source&lt;/p&gt;</p>");
  expect(html({ type: "txt", body: "a note" })).toBe("<p>a note</p>");
  expect(html({ type: "file", mime: "text/html", body: "<h1>Hi</h1>" })).toBe("<h1>Hi</h1>");
  // A real disk knows a name with no extension only as bytes.
  const plain = { type: "file", mime: "application/octet-stream" };
  expect(html({ ...plain, body: "read me" })).toBe("<p>read me</p>");
  expect(html({ ...plain, body: '<?xml version="1.0"?>' })).not.toBeNull();

  const tree = importedBody({ ...plain, body: "saved" }, policy) ?? "";
  expect(html({ ...txt, body: tree })).toBeNull();
  expect(html({ ...plain, body: "<p></p>" })).toBeNull();
  expect(html({ ...plain, body: "" })).toBeNull();
  expect(html({ type: "page", body: "words" })).toBeNull();
});

/** Text with each letter in a span inside the one before, as an earlier editor
 * typed it in bold. */
function nested(letters: number, style: (at: number) => string): string {
  let html = "";
  for (let at = letters - 1; at >= 0; at--) html = `<span style="${style(at)}">x${html}</span>`;
  return `<p>${html}</p>`;
}

test("a web page with a span inside each span opens as a document of its own", () => {
  const body = nested(400, () => "font-weight: bold");
  const document = importedBody({ type: "file", mime: "text/html", body }, policy) ?? "";
  expect(decodeRichTextDocument(document, policy).html).toBe(
    `<p><span style="font-weight:bold">${"x".repeat(400)}</span></p>`,
  );
});

test("text typed in bold, however long, is written and sent as one bold text", async () => {
  const { html, root } = parseRichHtml(
    nested(400, () => "font-weight:bold"),
    policy,
  );
  const surface = editor();
  await surface.loadTree(root);
  const flat = `<p><span style="font-weight:bold">${"x".repeat(400)}</span></p>`;
  const body = await checkpointPageDocument(surface, policy);
  expect(decodeRichTextDocument(body, policy).html).toBe(flat);
  // Opened and closed again, it is the same file.
  expect(await loadPageDocument(body, surface, policy)).toBe(body);

  const sent = await checkpointPagePeerSnapshot(
    { checkpointDocument: () => fixturePromise(() => ({ html, tree: root })) },
    policy,
  );
  expect(sent.html).toBe(flat);
  expect(sent.source).toBe(html);
  if (sent.treeBody === undefined) throw new Error("The tree was not sent");
  expect(admittedPagePeerTree({ ...sent, treeBody: sent.treeBody }, flat, policy)).not.toBeNull();
});

test("spans in spans that fit are sent as they are, so that nothing the others type is replaced", async () => {
  const { html, root } = parseRichHtml(
    nested(100, () => "font-weight:bold"),
    policy,
  );
  const sent = await checkpointPagePeerSnapshot(
    { checkpointDocument: () => fixturePromise(() => ({ html, tree: root })) },
    policy,
  );
  expect(sent.html).toBe(html);
  if (sent.treeBody === undefined) throw new Error("The tree was not sent");
  expect(admittedPagePeerTree({ ...sent, treeBody: sent.treeBody }, html, policy)).not.toBeNull();
});

test("a document that is still too deep fails to be written, and is sent as HTML alone", async () => {
  const { html, root } = parseRichHtml(
    nested(400, (at) => `font-size:${String(10 + (at % 2))}px`),
    policy,
  );
  const surface = editor();
  await surface.loadTree(root);
  const told: unknown[] = [];
  const owner = saveQueue(() => Promise.reject(new Error("nothing is written")), {
    saved: () => {},
    failed: (error) => told.push(error),
  });
  const refusal: unknown = await owner.save(checkpointPageDocument(surface, policy)).then(
    () => null,
    (error: unknown) => error,
  );
  expect(refusal).toMatchObject({ code: "EFBIG" });
  expect(told).toEqual([refusal]);
  expect(
    await checkpointPagePeerSnapshot(
      { checkpointDocument: () => fixturePromise(() => ({ html, tree: root })) },
      policy,
    ),
  ).toEqual({ source: html, html });
});
