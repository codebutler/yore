import { expect, test } from "bun:test";
import { encodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { parseRichHtml } from "../../sdk/platform/renderer/rich-text-html.ts";
import { admittedPagePeerTree, pageReceipt } from "./peer-snapshot.ts";

const policy = richTextDocumentPolicy(() => true);
const admitted = parseRichHtml("<p>Shared <strong>tree</strong></p>", policy);
const treeBody = encodeRichTextDocument(admitted.root, policy);

test("admit a peer tree only when it projects to canonical HTML", () => {
  expect(admittedPagePeerTree({ html: admitted.html, treeBody }, admitted.html, policy)).toEqual(
    admitted.root,
  );
  expect(
    admittedPagePeerTree({ html: "<p>Older</p>", treeBody }, admitted.html, policy),
  ).toBeNull();
  expect(
    admittedPagePeerTree({ html: "<p>Forged</p>", treeBody }, "<p>Forged</p>", policy),
  ).toBeNull();
});

test("malformed, unsupported, and legacy peer bodies leave HTML as the fallback", () => {
  for (const body of ["broken", "YORE-RICH-TEXT\n{}", "YORE-RICH-TEXT\n{bad json"]) {
    expect(
      admittedPagePeerTree({ html: admitted.html, treeBody: body }, admitted.html, policy),
    ).toBeNull();
  }
});

test("the editor is given the tree where it says what the HTML says, else the HTML", () => {
  const { html } = admitted;
  expect(pageReceipt({ html, treeBody }, policy)).toEqual({
    tree: admitted.root,
    adoptEquivalentStructure: true,
  });
  expect(pageReceipt({ html, treeBody: "YORE-RICH-TEXT\n{bad json" }, policy)).toEqual({ html });
  expect(pageReceipt({ html: "<p>Newer</p>", treeBody }, policy)).toEqual({
    html: "<p>Newer</p>",
  });
  expect(pageReceipt({ html }, policy)).toEqual({ html });
});
