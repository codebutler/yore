// In a SW-controlled desktop opened with ?user=RichCapacity&saver=0&welcome=0:
//   await (await import('/docs/repros/dom-rich-capacity-check.mjs')).run()
// Browser regression assertions for the mounted projection and OS clipboard path.

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

export async function run() {
  const { parseRichHtml } = await import("/sdk/platform/renderer/rich-text-html.ts");
  const { buildRichTextProjection, DOM_RICH_PARAGRAPH_CAPACITY, DOM_RICH_UNBROKEN_CAPACITY } =
    await import("/sdk/platform/renderer/dom/rich-text-projection.ts");
  const { writeRichClipboard } = await import("/sdk/platform/renderer/dom/rich-text-clipboard.ts");
  const policy = { dropTags: [], dropAttrPrefixes: [], urlAttrs: [], allowUrl: () => true };
  // The 256th code unit would be the first half of this emoji. The paragraph
  // spans two inline runs and includes an authored capacity-shaped attribute.
  const first = "a".repeat(255);
  const second = `😀${"b".repeat(DOM_RICH_PARAGRAPH_CAPACITY - first.length - 1)}`;
  const source = `<p data-yore-rich-capacity="authored"><span>${first}</span><em>${second}</em></p><p>tail</p>`;
  const root = parseRichHtml(source, policy).root;
  const projection = await buildRichTextProjection(document, root, { yieldTask: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  try {
    projection.install(host);
    const paragraphs = host.querySelectorAll("p");
    assert(paragraphs.length === 2, "both paragraphs project");
    assert(
      paragraphs[0].textContent === first,
      "paragraph caps across inline runs without a broken surrogate",
    );
    assert(
      paragraphs[0].getAttribute("data-yore-rich-capacity")?.includes("excerpt"),
      "notice is shown",
    );
    assert(paragraphs[1].textContent === "tail", "following paragraph stays editable");
    assert(paragraphs[1].hasAttribute("data-yore-rich-capacity") === false, "notice stays local");
    const omitted = { path: [0, 1, 0], offset: second.length };
    const caret = projection.caret(omitted);
    assert(caret.startOffset === 0, "caret clamps to visible excerpt");
    const selection = document.getSelection();
    projection.select(selection, { anchor: omitted, focus: omitted });
    assert(selection.anchorOffset === 0, "selection clamps to visible excerpt");
    const selectedNode = paragraphs[0].querySelector("em").firstChild;
    assert(
      projection.point(selectedNode, 0).path.join() === "0,1,0",
      "displayed text keeps owner path",
    );
  } finally {
    host.remove();
  }
  projection.expandDetachedSource();
  assert(
    host.querySelector("p").textContent === first + second,
    "detached export restores full text",
  );
  assert(
    host.querySelector("p").getAttribute("data-yore-rich-capacity") === "authored",
    "authored attribute round-trips",
  );

  for (const length of [DOM_RICH_PARAGRAPH_CAPACITY - 1, DOM_RICH_PARAGRAPH_CAPACITY]) {
    const words = "x ".repeat(Math.ceil(length / 2)).slice(0, length);
    const boundary = parseRichHtml(`<p>${words}</p>`, policy).root;
    const projected = await buildRichTextProjection(document, boundary, {
      yieldTask: async () => {},
    });
    const element = document.createElement("div");
    projected.install(element);
    assert(
      element.querySelector("p").textContent.length ===
        (length < DOM_RICH_PARAGRAPH_CAPACITY ? length : 256),
      "cap threshold is exact",
    );
  }
  for (const length of [DOM_RICH_UNBROKEN_CAPACITY - 1, DOM_RICH_UNBROKEN_CAPACITY]) {
    const boundary = parseRichHtml(`<p>${"x".repeat(length)}</p>`, policy).root;
    const projected = await buildRichTextProjection(document, boundary, {
      yieldTask: async () => {},
    });
    const element = document.createElement("div");
    projected.install(element);
    assert(
      element.querySelector("p").textContent.length ===
        (length < DOM_RICH_UNBROKEN_CAPACITY ? length : 256),
      "unbroken-run cap is exact",
    );
  }
  for (const words of [
    "漢字".repeat(2_500),
    "日本語の文章です".repeat(625),
    "ภาษาไทยไม่มีช่องว่าง".repeat(300),
  ]) {
    const boundary = parseRichHtml(`<p>${words}</p>`, policy).root;
    const projected = await buildRichTextProjection(document, boundary, {
      yieldTask: async () => {},
    });
    const element = document.createElement("div");
    projected.install(element);
    assert(element.querySelector("p").textContent === words, "space-free script stays visible");
    assert(
      element.querySelector("p").hasAttribute("data-yore-rich-capacity") === false,
      "space-free script has no capacity notice",
    );
  }
  const splitRun = parseRichHtml(
    `<p><span>${"x".repeat(3_000)}</span><em>${"x".repeat(1_096)}</em></p>`,
    policy,
  ).root;
  const splitProjection = await buildRichTextProjection(document, splitRun);
  const splitHost = document.createElement("div");
  splitProjection.install(splitHost);
  assert(splitHost.querySelector("p").textContent.length === 256, "run limit crosses inline nodes");
  const broken = parseRichHtml(`<p>${"x".repeat(3_000)}<br>${"x".repeat(3_000)}</p>`, policy).root;
  const brokenProjection = await buildRichTextProjection(document, broken);
  const brokenHost = document.createElement("div");
  brokenProjection.install(brokenHost);
  assert(brokenHost.querySelector("p").textContent.length === 6_000, "hard break resets run limit");

  let deep = { nodeType: 3, namespace: null, attributes: {}, childNodes: [], data: "x" };
  for (let i = 0; i < 12_000; i++)
    deep = {
      nodeType: 1,
      namespace: "http://www.w3.org/1999/xhtml",
      tagName: "SPAN",
      attributes: {},
      childNodes: [deep],
    };
  const controller = new AbortController();
  let yields = 0;
  try {
    await buildRichTextProjection(
      document,
      { nodeType: 11, namespace: null, attributes: {}, childNodes: [deep] },
      {
        signal: controller.signal,
        yieldTask: async () => {
          yields++;
          controller.abort("cancelled");
        },
      },
    );
    throw new Error("deep traversal ignored cancellation");
  } catch (error) {
    assert(
      error === "cancelled" && yields === 1,
      "deep measurement yields and preserves cancellation",
    );
  }

  const editor = document.createElement("div");
  const wrapper = document.createElement("div");
  wrapper.append(editor);
  document.body.append(wrapper);
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const written = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async ([item]) => {
        const text = await (await item.getType("text/plain")).text();
        const html = await (await item.getType("text/html")).text();
        written.push({ text, html });
      },
    },
  });
  let cutDeleted = false;
  const fragment = { root, offsetText: "", revision: 1 };
  const owner = {
    copyInput: async (write) => write(fragment, new AbortController().signal),
    cutInput: async (write) => {
      await write(fragment, new AbortController().signal);
      cutDeleted = true;
    },
  };
  try {
    await writeRichClipboard(owner, editor, false);
    await writeRichClipboard(owner, editor, true);
    assert(written.length === 2 && cutDeleted, "copy and cut publish before deletion");
    for (const payload of written) {
      assert(payload.text.includes(first + second), "plain clipboard includes all source text");
      assert(
        payload.html.includes(first) && payload.html.includes(second.slice(0, 100)),
        "HTML clipboard includes uncapped text",
      );
      assert(payload.html.includes(second.slice(-100)), "HTML clipboard includes source end");
      assert(
        payload.html.includes('data-yore-rich-capacity="authored"'),
        "clipboard preserves authored attribute",
      );
      assert(!payload.html.includes("Showing an excerpt"), "clipboard omits presentation notice");
    }
    let failedCutDeleted = false;
    const large = "x".repeat(2_000_000);
    const largeRoot = {
      nodeType: 11,
      namespace: null,
      attributes: {},
      childNodes: [
        {
          nodeType: 1,
          tagName: "P",
          namespace: "http://www.w3.org/1999/xhtml",
          attributes: {},
          childNodes: [
            { nodeType: 3, namespace: null, attributes: {}, childNodes: [], data: large },
          ],
        },
      ],
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write: () => Promise.reject(new Error("clipboard refused")) },
    });
    try {
      await writeRichClipboard(
        {
          cutInput: async (write) => {
            await write(
              { root: largeRoot, offsetText: large, revision: 1 },
              new AbortController().signal,
            );
            failedCutDeleted = true;
          },
        },
        editor,
        true,
      );
      throw new Error("refused cut incorrectly succeeded");
    } catch (error) {
      assert(String(error).includes("clipboard refused"), "clipboard refusal reaches cut owner");
    }
    assert(!failedCutDeleted, "failed asynchronous clipboard write must not delete selection");
  } finally {
    wrapper.remove();
    if (oldClipboard) Object.defineProperty(navigator, "clipboard", oldClipboard);
    else delete navigator.clipboard;
  }
  return {
    capacity: DOM_RICH_PARAGRAPH_CAPACITY,
    unbrokenCapacity: DOM_RICH_UNBROKEN_CAPACITY,
    excerpt: first.length,
    sourceLength: source.length,
    copiedTextLengths: written.map((value) => value.text.length),
    copiedHtmlLengths: written.map((value) => value.html.length),
  };
}
