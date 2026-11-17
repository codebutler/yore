import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { encodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { parseRichHtml } from "../../sdk/platform/renderer/rich-text-html.ts";
import { admittedPagePeerTree, receivePagePeerSnapshot } from "./peer-snapshot.ts";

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

test("peer reception dispatches admitted trees and falls back to HTML", async () => {
  const calls: string[] = [];
  const surface = {
    receiveHtml: (html: string) => {
      return fixturePromise(() => {
        calls.push(`html:${html}`);
        return html;
      });
    },
    receiveTree: () => {
      return fixturePromise(() => {
        calls.push("tree");
        return admitted.html;
      });
    },
  };
  await receivePagePeerSnapshot({ html: admitted.html, treeBody }, policy, surface);
  await receivePagePeerSnapshot(
    { html: admitted.html, treeBody: "YORE-RICH-TEXT\n{bad json" },
    policy,
    surface,
  );
  expect(calls).toEqual(["tree", `html:${admitted.html}`]);
});
