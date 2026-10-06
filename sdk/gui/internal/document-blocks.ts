// StyledDocument ⇄ the rich-text editor's closed blocks (RichTextBlock):
// runs lower to StyledTextState on the way in and rise back on the way out.
// What rich text cannot hold — images, embeds, callouts, spacing, a code
// block's language — is dropped on export and never comes back.

import type { RichTextBlock } from "../../platform/renderer/rich-text-contract.ts";
import type { StyledTextState } from "../../platform/renderer/types.ts";
import type { Block, StyledDocument } from "../styled-document.ts";
import type { Run } from "../styled-text.ts";
import { lowerStyledText, raiseStyledText } from "./styled-text-state.ts";

const lower = (text: Run): StyledTextState => {
  const { text: plain, styled } = lowerStyledText(text);
  return styled ?? { text: plain, ranges: [], links: [] };
};

export function toRichTextBlocks(blocks: readonly Block[]): RichTextBlock[] {
  const out: RichTextBlock[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case "paragraph":
        out.push({ kind: "paragraph", text: lower(block.text) });
        break;
      case "heading":
        out.push({ kind: "heading", level: block.level, text: lower(block.text) });
        break;
      case "list":
        out.push({
          kind: "list",
          ordered: block.ordered,
          items: block.items.map((item) => toRichTextBlocks(item.blocks)),
        });
        break;
      case "quote":
        out.push({ kind: "quote", blocks: toRichTextBlocks(block.blocks) });
        break;
      case "code":
        out.push({ kind: "code", text: block.code });
        break;
      case "rule":
        out.push({ kind: "rule" });
        break;
      case "table":
        out.push({
          kind: "table",
          header: block.header.map(lower),
          rows: block.rows.map((row) => row.map(lower)),
        });
        break;
      case "image":
        if (block.caption) out.push({ kind: "paragraph", text: lower(block.caption) });
        break;
      case "embed":
        break;
    }
  }
  return out;
}

export function fromRichTextBlocks(blocks: readonly RichTextBlock[]): StyledDocument {
  const convert = (list: readonly RichTextBlock[]): Block[] =>
    list.map((block): Block => {
      switch (block.kind) {
        case "paragraph":
          return { kind: "paragraph", text: raiseStyledText(block.text) };
        case "heading":
          return { kind: "heading", level: block.level, text: raiseStyledText(block.text) };
        case "list":
          return {
            kind: "list",
            ordered: block.ordered,
            items: block.items.map((item) => ({ blocks: convert(item) })),
          };
        case "quote":
          return { kind: "quote", blocks: convert(block.blocks) };
        case "code":
          return { kind: "code", language: "", code: block.text };
        case "rule":
          return { kind: "rule" };
        case "table":
          return {
            kind: "table",
            align: block.header.map(() => null),
            header: block.header.map(raiseStyledText),
            rows: block.rows.map((row) => row.map(raiseStyledText)),
          };
      }
    });
  return { blocks: convert(blocks) };
}
