import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { hasModuleWorkerFactory } from "../../make-worker.ts";
import { buildRichClipboardPayload } from "../rich-clipboard-serialize.ts";
import { mapRichClipboardTree, prepareRichClipboardPayload } from "../rich-clipboard-payload.ts";
import type { RichTextTreeNode } from "../rich-text-contract.ts";

const htmlNamespace = "http://www.w3.org/1999/xhtml";

test("copy and cut payloads retain the full ten-megabyte source", async () => {
  expect(hasModuleWorkerFactory()).toBe(false);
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

  for (const mode of ["dom", "skia"] as const) {
    const payload = await prepareRichClipboardPayload(root, mode);
    expect(payload.text).toBe(source);
    expect(typeof payload.html).toBe("string");
    expect(typeof payload.html === "string" ? payload.html : await payload.html.text()).toBe(
      `<p>${source}</p>`,
    );
    expect(payload.text).toBe(buildRichClipboardPayload(root, mode).text);
  }
  const plain = await prepareRichClipboardPayload(root, "text");
  expect(plain.text).toBe(source);
  expect(plain.html).toBe("");
});

test("clipboard tree maps resolved attributes without touching full text", async () => {
  const source = "x".repeat(1_000_000);
  const root: RichTextTreeNode = {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [
      {
        nodeType: 1,
        tagName: "P",
        namespace: htmlNamespace,
        attributes: {},
        childNodes: [
          {
            nodeType: 3,
            namespace: null,
            attributes: {},
            childNodes: [],
            data: source,
          },
        ],
      },
    ],
  };
  const mapped = await mapRichClipboardTree(root, (node) => ({
    ...node.attributes,
    style: "color: rgb(1, 2, 3);",
  }));
  expect(mapped.childNodes[0].attributes.style).toBe("color: rgb(1, 2, 3);");
  expect(mapped.childNodes[0].childNodes[0].data).toBe(source);
  expect(buildRichClipboardPayload(mapped, "dom").html).toBe(
    `<p style="color: rgb(1, 2, 3);">${source}</p>`,
  );
});

test("fallback renders text when it differs from resident source", async () => {
  const root: RichTextTreeNode = {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [
      {
        nodeType: 1,
        tagName: "P",
        namespace: htmlNamespace,
        attributes: {},
        childNodes: [
          {
            nodeType: 3,
            namespace: null,
            attributes: {},
            childNodes: [],
            data: "a  b & c",
          },
        ],
      },
    ],
  };
  const payload = await prepareRichClipboardPayload(root, "dom");
  expect(payload.text).toBe("a b & c");
  expect(payload.html).toBe("<p>a  b &amp; c</p>");
  const plain = await prepareRichClipboardPayload(root, "text");
  expect(plain.text).toBe("a b & c");
  expect(plain.html).toBe("");
});

test("clipboard tree traversal yields and preserves cancellation on deep trees", async () => {
  let child: RichTextTreeNode = {
    nodeType: 3,
    namespace: null,
    attributes: {},
    childNodes: [],
    data: "x",
  };
  for (let index = 0; index < 12_000; index++)
    child = {
      nodeType: 1,
      tagName: "SPAN",
      namespace: htmlNamespace,
      attributes: {},
      childNodes: [child],
    };
  const root: RichTextTreeNode = {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [child],
  };
  const controller = new AbortController();
  {
    expect(
      mapRichClipboardTree(
        root,
        (node) => node.attributes,
        controller.signal,
        () => {
          return fixturePromise(() => {
            controller.abort("cancelled");
          });
        },
      ),
    ).rejects.toBe("cancelled");
    await Promise.resolve();
  }
});
