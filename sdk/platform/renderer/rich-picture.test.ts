import { expect, test } from "bun:test";
import { richPictureBox, richPictureBytes } from "./rich-embed-art.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { isRichEmbed, richEmbedKind } from "./rich-text-embeds.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";

// A 1×1 PNG.
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function images(source: string): RichTextTreeNode[] {
  const found: RichTextTreeNode[] = [];
  const walk = (node: RichTextTreeNode) => {
    if (node.tagName === "IMG") found.push(node);
    node.childNodes.forEach(walk);
  };
  walk(
    parseRichHtml(
      source,
      wordProcessorPolicy(() => false),
    ).root as RichTextTreeNode,
  );
  return found;
}

test("the import policy keeps a picture only with an inline raster source", () => {
  expect(images(`<p><img class="picture" src="${PNG}" alt="dot.png"></p>`)).toHaveLength(1);
  for (const src of [
    "https://example.com/dot.png",
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    "data:text/html;base64,PGI+",
    "img/clipart/star.svg",
  ]) {
    expect(images(`<p><img class="picture" src="${src}"></p>`)).toHaveLength(0);
  }
  // Clipart keeps its own rule: a raster data URL is not Clipart.
  expect(images(`<p><img class="clipart" src="${PNG}"></p>`)).toHaveLength(0);
});

test("a picture is an embed of its own kind", () => {
  const [picture] = images(`<p><img class="picture" src="${PNG}" alt="dot.png"></p>`);
  expect(isRichEmbed(picture!)).toBe(true);
  expect(richEmbedKind(picture!)).toBe("picture");
  const [clipart] = images('<p><img class="clipart" src="img/clipart/star.svg"></p>');
  expect(richEmbedKind(clipart!)).toBe("clipart");
});

test("a picture keeps its pixel size until the line is narrower", () => {
  const [picture] = images(`<p><img class="picture" src="${PNG}"></p>`);
  expect(richPictureBox(picture!, { width: 200, height: 100 }, 400)).toEqual({
    width: 200,
    height: 100,
  });
  expect(richPictureBox(picture!, { width: 800, height: 400 }, 400)).toEqual({
    width: 400,
    height: 200,
  });
  expect(richPictureBytes(picture!).subarray(0, 4)).toEqual(
    new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  );
});
