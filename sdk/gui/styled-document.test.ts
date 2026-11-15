import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { optionalTestKernel } from "./internal/test-widget-node.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { describe, expect, test } from "bun:test";
import { documentText, documentInlines, markdownDocument, type Block } from "./styled-document.ts";
import { Text } from "./internal/widgets/text.ts";
import { MarkdownView } from "./internal/widgets/markdown-view.ts";
import { Box } from "./internal/widgets/box.ts";
import { run, markdown } from "./styled-text.ts";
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
    const heading = requiredFixtureValue(doc.blocks[0], "heading block");
    const paragraph = requiredFixtureValue(doc.blocks[1], "paragraph block");
    const list = requiredFixtureValue(doc.blocks[2], "list block");
    const code = requiredFixtureValue(doc.blocks[3], "code block");
    const quote = requiredFixtureValue(doc.blocks[4], "quote block");
    const table = requiredFixtureValue(doc.blocks[6], "table block");
    expect(heading.kind === "heading" && heading.level).toBe(1);
    expect(paragraph.kind === "paragraph" && paragraph.text.text).toBe("Some bold text.");
    expect(
      list.kind === "list" && list.items.map((item) => documentText({ blocks: item.blocks })),
    ).toEqual(["one", "two"]);
    expect(code).toEqual({ kind: "code", language: "wren", code: "System.print(1)" });
    expect(quote.kind === "quote" && kinds(quote.blocks)).toEqual(["paragraph"]);
    expect(table.kind === "table" && table.align).toEqual(["left", "right"]);
    expect(table.kind === "table" && table.rows[0].map((cell) => cell.text)).toEqual(["1", "2"]);
  });

  test("ordered lists keep their start; loose lists say so; tasks carry their state", () => {
    const [ordered] = markdownDocument("3. a\n4. b\n").blocks;
    expect(ordered.kind === "list" && [ordered.ordered, ordered.start]).toEqual([true, 3]);
    const [loose] = markdownDocument("- a\n\n- b\n").blocks;
    expect(loose.kind === "list" && loose.loose).toBe(true);
    const tasks = requiredFixtureValue(
      markdownDocument("- [x] done\n- [ ] open\n").blocks[0],
      "task list block",
    );
    expect(tasks.kind === "list" && tasks.items.map((item) => item.checked)).toEqual([true, false]);
    expect(
      tasks.kind === "list" &&
        documentText({ blocks: requiredFixtureValue(tasks.items[0], "first task item").blocks }),
    ).toBe("done");
  });

  test("standalone images stay figures and relative resources use the source URL", () => {
    const doc = markdownDocument(
      "![Diagram](./assets/chart.png)\n\n[Next](../next.md)",
      "https://example.test/blog/post.md",
    );
    expect(doc.blocks[0]).toEqual({
      kind: "image",
      source: "https://example.test/blog/assets/chart.png",
      alt: "Diagram",
    });
    const view = new MarkdownView(doc);
    expect(widgetKernel(view.childNodes[1]).state.content.styledText?.links.at(0)?.href).toBe(
      "https://example.test/next.md",
    );
    view.dispose();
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
    ...(widgetKernel(node).state.content.text !== undefined
      ? [widgetKernel(node).state.content.text]
      : []),
    ...node.childNodes.flatMap(texts),
  ];

  test("renders blocks as widgets, and rebuilds on a new document", () => {
    const view = new MarkdownView(markdownDocument("# Hi\n\nOne *two*.\n\n1. a\n2. b\n"));
    expect(
      view.childNodes.map((child) => [child.kind, widgetKernel(child).state.content.textStyle]),
    ).toEqual([
      ["text", "heading1"],
      ["text", "body"],
      ["box", undefined],
    ]);
    expect(texts(view)).toEqual(["Hi", "One two.", "1.", "a", "2.", "b"]);
    view.document(markdownDocument("Only this."));
    expect(texts(view)).toEqual(["Only this."]);
    view.dispose();
  });

  test("realizes only top-level blocks near a scroll viewport", () => {
    const source = Array.from(
      { length: 1000 },
      (_, index) => `## Section ${String(index)}\n\nBody ${String(index)}.`,
    ).join("\n\n");
    const view = new MarkdownView();
    const scroller = new Box().scrollY();
    view.virtualizeIn(scroller);
    scroller.child(view);
    view.markdown(source);
    const { environment, renderer } = recordingEnvironment();
    environment.mount(scroller);
    expect(texts(view)).toContain("Section 0");
    expect(texts(view)).not.toContain("Section 100");
    expect(view.childNodes.length).toBeLessThan(102);
    renderer.emit({
      type: "scroll",
      id: scroller.id,
      left: 0,
      top: 20_000,
      width: 400,
      // DOM scroll reports content extent here; only resize supplies viewport height.
      height: 1_000_000,
    });
    expect(texts(view)).not.toContain("Section 0");
    expect(texts(view).some((text) => text.startsWith("Section "))).toBe(true);
    expect(view.childNodes.length).toBeLessThan(102);
    const visibleAfterScroll = texts(view);
    const nestedScroller = new Box().scrollX();
    scroller.child(nestedScroller);
    renderer.emit({
      type: "scroll",
      id: nestedScroller.id,
      left: 50,
      top: 0,
      width: 400,
      height: 100,
    });
    expect(texts(view)).toEqual(visibleAfterScroll);
    environment.dispose();
  });

  test("measured blocks keep an overlapping heading at the same document position while scrolling both ways", async () => {
    const source = Array.from(
      { length: 200 },
      (_, i) => `## Section ${String(i)}\n\nBody ${String(i)} ${"word ".repeat((i % 7) * 15)}`,
    ).join("\n\n");
    const view = new MarkdownView();
    const scroller = new Box().scrollY().w(400).h(220);
    view.virtualizeIn(scroller);
    scroller.child(view);
    view.markdown(source);
    const { environment, renderer } = recordingEnvironment();
    environment.mount(scroller);
    renderer.emit({ type: "resize", id: scroller.id, width: 400, height: 220 });
    const extent = (child: WidgetNode) => {
      const label = widgetKernel(child).state.content.text ?? "";
      const match = /^(?:Section|Body) (\d+)/.exec(label);
      const index = Number(match?.[1] ?? 0);
      const height = label.startsWith("Section") ? 30 + (index % 4) * 21 : 24 + (index % 6) * 33;
      const margin = widgetKernel(child).state.layout.margin;
      return { height, total: height + (margin?.top ?? 0) + (margin?.bottom ?? 0) };
    };
    const measure = async () => {
      for (const child of view.childNodes.slice(1, -1)) {
        const { height } = extent(child);
        renderer.emit({ type: "resize", id: child.id, width: 320, height });
      }
      await Promise.resolve();
    };
    const positions = () => {
      const before = widgetKernel(view.childNodes[0]).state.layout.height;
      let y = before?.unit === "px" ? before.value : 0;
      const result = new Map<string, number>();
      for (const child of view.childNodes.slice(1, -1)) {
        const label = widgetKernel(child).state.content.text ?? "";
        result.set(label, y);
        y += extent(child).total;
      }
      return result;
    };
    await measure();
    let previous = positions();
    let shifted = 0;
    let windowMoves = 0;
    for (const top of [100, 200, 300, 400, 500, 600, 700, 800, 700, 600, 500, 400, 300]) {
      renderer.emit({ type: "scroll", id: scroller.id, left: 0, top, width: 400, height: 100_000 });
      await measure();
      const next = positions();
      if (next.keys().next().value !== previous.keys().next().value) windowMoves++;
      const overlap = [...next.keys()].find(
        (label) => label.startsWith("Section") && previous.has(label),
      );
      if (overlap) {
        expect(
          requiredFixtureValue(
            next.get(overlap),
            "measured blocks keep an overlapping heading at the same document position while scrolling both ways requires next.get(overlap)",
          ),
        ).toBeCloseTo(
          requiredFixtureValue(
            previous.get(overlap),
            "measured blocks keep an overlapping heading at the same document position while scrolling both ways requires previous.get(overlap)",
          ),
          0,
        );
        shifted++;
      }
      previous = next;
    }
    expect(shifted).toBeGreaterThan(8);
    expect(windowMoves).toBeGreaterThan(2);
    environment.dispose();
  });

  test("a windowed rule keeps its collapsed gap at a slice edge", () => {
    const view = new MarkdownView();
    const scroller = new Box().scrollY();
    view.virtualizeIn(scroller);
    scroller.child(view);
    view.markdown(Array.from({ length: 120 }, () => "paragraph\n\n---").join("\n\n"));
    const { environment, renderer } = recordingEnvironment();
    environment.mount(scroller);
    let foundEnd = false;
    let foundStart = false;
    for (let top = 0; top < 3000 && (!foundEnd || !foundStart); top += 25) {
      renderer.emit({
        type: "scroll",
        id: scroller.id,
        left: 0,
        top,
        width: 400,
        height: 100_000,
      });
      const blocks = view.childNodes.slice(1, -1);
      const first = blocks[0];
      const last = requiredFixtureValue(
        blocks.at(-1),
        "a windowed rule keeps its collapsed gap at a slice edge requires blocks.at(-1)",
      );
      if (widgetKernel(last).state.content.text === "paragraph") {
        expect(widgetKernel(last).state.layout.margin?.bottom).toBe(20);
        foundEnd = true;
      }
      if (first.kind === "box" && top > 0) {
        expect(widgetKernel(first).state.layout.margin?.top ?? 0).toBe(0);
        foundStart = true;
      }
    }
    expect(foundEnd).toBe(true);
    expect(foundStart).toBe(true);
    environment.dispose();
  });

  test("virtualizeIn requires a vertical scroller and can detach", () => {
    const view = new MarkdownView();
    expect(() => view.virtualizeIn(new Box())).toThrow("scroll vertically");
    const scroller = new Box().scrollY();
    view.virtualizeIn(scroller);
    scroller.child(view);
    view.markdown(Array.from({ length: 90 }, (_, i) => `Paragraph ${String(i)}`).join("\n\n"));
    expect(view.childNodes.length).toBeLessThan(90);
    view.virtualizeIn(null);
    expect(view.childNodes.length).toBe(90);
    scroller.dispose();
  });

  test("a rule's space above collapses with the block before it", () => {
    const view = new MarkdownView(markdownDocument("para\n\n---\n\nnext"));
    const [paragraph, rule] = view.childNodes;
    // One margin per gap: the rule's 20 above raises the paragraph's 14.
    expect(widgetKernel(paragraph).state.layout.margin?.bottom).toBe(20);
    expect(widgetKernel(rule).state.layout.margin?.top ?? 0).toBe(0);
    view.dispose();
  });

  test("floating images float right in a flow box; the text after them wraps", () => {
    const image = (source: string, width: number) =>
      ({ kind: "image", source, alt: source, float: { width } }) as const;
    const paragraph = (text: string) => ({ kind: "paragraph", text: run(text) }) as const;
    const view = new MarkdownView({
      blocks: [
        paragraph("Title"),
        image("flag", 200),
        image("map", 200),
        paragraph("Beside"),
        { kind: "rule" },
        paragraph("Below"),
        image("seal", 120),
        paragraph("Later"),
      ],
    });
    const [title, flow] = view.childNodes;
    expect([title.kind, widgetKernel(title).state.content.textStyle]).toEqual(["text", "body"]);
    expect(widgetKernel(flow).state.layout.mode).toBe("flow");
    const [side, beside, rule, below, later, after] = flow.childNodes;
    // A run of floats is one column, floated right, in the flow's order.
    expect(widgetKernel(side).state.layout.float).toBe("right");
    expect(widgetKernel(side).state.layout.clear).toBeUndefined();
    expect(side.childNodes).toHaveLength(2);
    expect(texts(beside)).toEqual(["Beside"]);
    // The rule is its own column, so it stops short of a float beside it.
    expect(widgetKernel(rule).state.layout.mode).toBe("column");
    expect(texts(below)).toEqual(["Below"]);
    // A later run stacks under the earlier one instead of beside it.
    expect(widgetKernel(later).state.layout.float).toBe("right");
    expect(widgetKernel(later).state.layout.clear).toBe("right");
    expect(texts(after)).toEqual(["Later"]);
    // Spacing skips the floats: the text before a float gap carries it.
    expect(widgetKernel(below).state.layout.margin?.bottom).toBe(14);
    expect(widgetKernel(beside).state.layout.margin?.bottom).toBe(20);
    view.dispose();
  });

  test("a document without floats has no flow box", () => {
    const view = new MarkdownView(markdownDocument("# Hi\n\nOne.\n\n---\n\nTwo."));
    expect(view.childNodes.map((child) => widgetKernel(child).state.layout.mode ?? null)).toEqual([
      null,
      null,
      "column",
      null,
    ]);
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
    view.resources([{ key: "figure:0", state: "loading" }]);
    expect(widgetKernel(image).state.layout.hidden).toBe(true);
    view.resources([{ key: "figure:0", state: "ready", source: "blob:x" }]);
    expect(widgetKernel(image).state.layout.hidden).toBe(false);
    expect(widgetKernel(image).state.content.imageSource).toBe("blob:x");
    view.resources([{ key: "figure:0", state: "missing" }]);
    expect(widgetKernel(missing).state.layout.hidden).toBe(false);
    view.dispose();
  });

  test("embed blocks show the widget given for their key, which the view owns", async () => {
    const { Text } = await import("./internal/widgets/text.ts");
    const view = new MarkdownView({ blocks: [{ kind: "embed", key: "cta" }] });
    expect(texts(view)).toEqual([]);
    // Given after the document: the block fills in.
    const first = new Text("Install");
    view.embed("cta", first);
    expect(texts(view)).toEqual(["Install"]);
    // A new widget for the key replaces (and disposes) the old one.
    view.embed("cta", new Text("Open"));
    expect(texts(view)).toEqual(["Open"]);
    expect(first.lifecycle).toBe("disposed");
    // A rebuild keeps the embed; clearEmbeds empties the block.
    view.document({ blocks: [{ kind: "embed", key: "cta" }] });
    expect(texts(view)).toEqual(["Open"]);
    view.clearEmbeds();
    expect(texts(view)).toEqual([]);
    view.dispose();
  });
});

test("inline images survive prose, nested links, headings, lists and table cells", () => {
  const source =
    "# Heading ![title](title.png)\n\nBefore **bold [![linked](pic.png)](next.md) after** end.\n\n- List ![list](list.png)\n\n| ![header](head.png) | Other |\n|---|---|\n| before ![cell](cell.png) after | [![linked cell](link.png)](next.md) |";
  const doc = markdownDocument(source, "https://example.test/posts/article.md");
  const paragraph = requiredFixtureValue(doc.blocks[1], "inline image paragraph");
  if (paragraph.kind !== "paragraph") throw new Error("expected paragraph");
  expect(documentInlines(paragraph.text).map((part) => part.kind)).toEqual([
    "text",
    "image",
    "text",
  ]);
  expect(documentInlines(paragraph.text)[1]).toEqual({
    kind: "image",
    source: "https://example.test/posts/pic.png",
    alt: "linked",
    href: "https://example.test/posts/next.md",
  });
  expect(documentText(doc)).toContain("Before bold linked after end.");
  const view = new MarkdownView(doc);
  const nodes = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(nodes)];
  const all = nodes(view);
  const images = all.filter((node) => node.kind === "image");
  expect(images.map((node) => widgetKernel(node).state.content.imageSource)).toEqual(
    ["title", "pic", "list", "head", "cell", "link"].map(
      (name) => `https://example.test/posts/${name}.png`,
    ),
  );
  expect(
    all
      .filter((node) => node.kind === "link")
      .map((node) => widgetKernel(node).state.content.linkHref),
  ).toEqual(["https://example.test/posts/next.md", "https://example.test/posts/next.md"]);
  const bold = all.find((node) => widgetKernel(node).state.content.text === "Before bold ");
  expect(
    optionalTestKernel(bold)?.state.content.styledText?.ranges.some(
      (range) => range.format.weight === "bold",
    ),
  ).toBe(true);
  view.resources([
    { key: "https://example.test/posts/cell.png", state: "ready", source: "blob:cell" },
  ]);
  expect(
    widgetKernel(requiredFixtureValue(images[4], "cell image widget")).state.content.imageSource,
  ).toBe("blob:cell");
  view.document(markdownDocument("Replacement"));
  expect(images.every((image) => image.lifecycle === "disposed")).toBe(true);
  view.dispose();
});

test("image links bubble to document handlers and otherwise open through the host", () => {
  const { environment, renderer, links } = recordingEnvironment();
  const view = new MarkdownView(markdownDocument("[![Image](pic.png)](help://text)"));
  environment.mount(view);
  const imageLink = view.childNodes[0].childNodes[0];
  renderer.emit({ type: "link", id: imageLink.id, href: "help://text" });
  expect(links).toEqual(["help://text"]);
  const seen: string[] = [];
  view.onLink((href) => seen.push(href));
  renderer.emit({ type: "link", id: imageLink.id, href: "help://text" });
  expect(seen).toEqual(["help://text"]);
  expect(links).toEqual(["help://text"]);
  environment.dispose();
});

test("document inline formatting keeps the same child precedence as text runs", () => {
  const source = "[**bold** and *italic*](https://example.test)";
  const view = new MarkdownView(markdownDocument(source));
  const text = new Text(markdown(source));
  const actual = requiredFixtureValue(
    widgetKernel(view.childNodes[0]).state.content.styledText,
    "document inline formatting keeps the same child precedence as text runs requires widgetKernel(view.childNodes[0]).state.content.styledText",
  );
  const expected = requiredFixtureValue(
    widgetKernel(text).state.content.styledText,
    "document inline formatting keeps the same child precedence as text runs requires widgetKernel(text).state.content.styledText",
  );
  expect(actual.text).toBe(expected.text);
  expect(
    actual.ranges.map((range) => ({
      ...range,
      link: actual.links[
        requiredFixtureValue(
          range.link,
          "document inline formatting keeps the same child precedence as text runs requires range.link",
        )
      ]?.href,
    })),
  ).toEqual(
    expected.ranges.map((range) => ({
      ...range,
      link: expected.links[
        requiredFixtureValue(
          range.link,
          "document inline formatting keeps the same child precedence as text runs requires range.link",
        )
      ]?.href,
    })),
  );
  view.dispose();
  text.dispose();
});
