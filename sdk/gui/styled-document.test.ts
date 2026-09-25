import { describe, expect, test } from "bun:test";
import { documentText, markdownDocument, type Block } from "./styled-document.ts";
import { MarkdownView } from "./internal/widgets/markdown-view.ts";
import { recordingEnvironment } from "./test-environment.ts";
import type { WidgetNode } from "./widget-kernel.ts";

const kinds = (blocks: readonly Block[]) => blocks.map((block) => block.kind);

describe("markdownDocument", () => {
  test("blocks in reading order", () => {
    const doc = markdownDocument(
      "# Title\n\nSome **bold** text.\n\n- one\n- two\n\n```wren\nSystem.print(1)\n```\n\n> quoted\n\n---\n\n| a | b |\n|:-|-:|\n| 1 | 2 |\n",
    );
    expect(kinds(doc.blocks)).toEqual([
      "heading",
      "paragraph",
      "list",
      "code",
      "quote",
      "rule",
      "table",
    ]);
    const [heading, paragraph, list, code, quote, , table] = doc.blocks;
    expect(heading.kind === "heading" && heading.level).toBe(1);
    expect(paragraph.kind === "paragraph" && paragraph.text.text).toBe("Some bold text.");
    expect(
      list.kind === "list" && list.items.map((item) => documentText({ blocks: item.blocks })),
    ).toEqual(["one", "two"]);
    expect(code).toEqual({ kind: "code", language: "wren", text: "System.print(1)" });
    expect(quote.kind === "quote" && kinds(quote.blocks)).toEqual(["paragraph"]);
    expect(table.kind === "table" && table.align).toEqual(["left", "right"]);
    expect(table.kind === "table" && table.rows[0].map((cell) => cell.text)).toEqual(["1", "2"]);
  });

  test("ordered lists keep their start; loose lists say so; tasks carry their state", () => {
    const [ordered] = markdownDocument("3. a\n4. b\n").blocks;
    expect(ordered.kind === "list" && [ordered.ordered, ordered.start]).toEqual([true, 3]);
    const [loose] = markdownDocument("- a\n\n- b\n").blocks;
    expect(loose.kind === "list" && loose.loose).toBe(true);
    const [tasks] = markdownDocument("- [x] done\n- [ ] open\n").blocks;
    expect(tasks.kind === "list" && tasks.items.map((item) => item.checked)).toEqual([true, false]);
    expect(tasks.kind === "list" && documentText({ blocks: tasks.items[0].blocks })).toBe("done");
  });

  test("reference definitions vanish; raw HTML is its text, comments dropped", () => {
    const doc = markdownDocument(
      "See [it][x].\n\n[x]: https://example.com\n\n<div>hi <b>there</b></div>\n\n<!-- note -->\n",
    );
    expect(documentText(doc)).toBe("See it.\nhi there");
  });
});

describe("MarkdownView", () => {
  const texts = (node: WidgetNode): string[] => [
    ...(node.state.content.text !== undefined ? [node.state.content.text] : []),
    ...node.childNodes.flatMap(texts),
  ];

  test("renders blocks as widgets, and rebuilds on a new document", () => {
    const view = new MarkdownView(markdownDocument("# Hi\n\nOne *two*.\n\n1. a\n2. b\n"));
    expect(view.childNodes.map((child) => child.kind)).toEqual(["heading", "paragraph", "box"]);
    expect(texts(view)).toEqual(["Hi", "One two.", "1.", "a", "2.", "b"]);
    view.document(markdownDocument("Only this."));
    expect(texts(view)).toEqual(["Only this."]);
    view.dispose();
  });

  test("a rule's space above collapses with the block before it", () => {
    const view = new MarkdownView(markdownDocument("para\n\n---\n\nnext"));
    const [paragraph, rule] = view.childNodes;
    expect(paragraph.state.layout.margin?.bottom).toBe(14);
    expect(rule.state.layout.margin?.top).toBe(6);
    view.dispose();
  });

  test("links inside bubble to the view's onLink", () => {
    const { environment, renderer, links } = recordingEnvironment();
    const seen: string[] = [];
    const view = new MarkdownView(markdownDocument("Go [there](help://x).")).onLink((href) =>
      seen.push(href),
    );
    environment.mount(view);
    const paragraph = view.childNodes[0];
    renderer.emit({ type: "link", id: paragraph.id, href: "help://x" });
    expect(seen).toEqual(["help://x"]);
    expect(links).toEqual([]);
    environment.dispose();
  });

  test("resource images show when ready and say so when missing", () => {
    const view = new MarkdownView({
      blocks: [{ kind: "image", source: "figure:0", alt: "A", caption: undefined }],
    });
    const frame = view.childNodes[0];
    const image = frame.childNodes[0];
    const missing = frame.childNodes[1];
    view.resources(new Map([["figure:0", { state: "loading" }]]));
    expect(image.state.layout.hidden).toBe(true);
    view.resources(new Map([["figure:0", { state: "ready", source: "blob:x" }]]));
    expect(image.state.layout.hidden).toBe(false);
    expect(image.state.content.imageSource).toBe("blob:x");
    view.resources(new Map([["figure:0", { state: "missing" }]]));
    expect(missing.state.layout.hidden).toBe(false);
    view.dispose();
  });

  test("embed blocks are the host's widgets", async () => {
    const { Label } = await import("./internal/widgets/label.ts");
    const view = new MarkdownView({ blocks: [{ kind: "embed", key: "cta" }] }).embed((key) =>
      key === "cta" ? new Label("Install") : null,
    );
    expect(texts(view)).toEqual(["Install"]);
    view.dispose();
  });
});
