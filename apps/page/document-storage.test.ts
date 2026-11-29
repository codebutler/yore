import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { decodeRichTextDocument, encodeRichTextDocument } from "../../sdk/gui/rich-text-codec.ts";
import { parseRichHtml } from "../../sdk/platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../sdk/platform/renderer/rich-text-policy.ts";
import type { RichTextTreeNode } from "../../sdk/platform/renderer/rich-text-contract.ts";
import { createPagePersistence } from "./persistence.ts";
import { checkpointPageDocument, loadPageDocument } from "./document-storage.ts";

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
  const owner = createPagePersistence((body) => {
    return fixturePromise(() => {
      writes.push(body);
    });
  });
  owner.loaded(await loadPageDocument(source, surface, policy));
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
  const owner = createPagePersistence((body) => {
    return fixturePromise(() => {
      writes.push(body);
    });
  });
  owner.loaded(await loadPageDocument(source, surface, policy));
  expect(surface.loads).toEqual(["tree"]);
  await owner.save(checkpointPageDocument(surface, policy));
  expect(writes).toEqual([]);
});

test("reverting from an edited tree to historical HTML resets the save baseline", async () => {
  const surface = editor();
  const writes: string[] = [];
  const owner = createPagePersistence((body) => {
    return fixturePromise(() => {
      writes.push(body);
    });
  });
  owner.loaded(await loadPageDocument("<p>Original</p>", surface, policy));
  surface.edit("<p>Edited</p>");
  await owner.save(checkpointPageDocument(surface, policy));
  owner.loaded(await loadPageDocument("<p>Original</p>", surface, policy));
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
