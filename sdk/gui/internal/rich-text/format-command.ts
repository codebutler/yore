import type { RichTextFormatCommand } from "../../../platform/renderer/rich-text-contract.ts";
import type { RichEditingInput } from "../../../platform/renderer/rich-editing-contract.ts";
import type { RichParagraphTag } from "../../../platform/renderer/rich-editing-contract.ts";

const isRichParagraphTag = (value: string): value is RichParagraphTag =>
  value === "P" ||
  value === "DIV" ||
  value === "PRE" ||
  value === "BLOCKQUOTE" ||
  /^H[1-6]$/.test(value);

/** Translate the existing retained toolbar vocabulary once in the shared owner.
 * Clipboard and color have dedicated typed operations with host/lifetime rules. */
export function richFormatInput(command: RichTextFormatCommand, value?: string): RichEditingInput {
  switch (command) {
    case "bold":
    case "italic":
      return { type: "format-font", mark: command };
    case "underline":
    case "strikeThrough":
      return { type: "format-decoration", mark: command };
    case "subscript":
    case "superscript":
      return { type: "format-script", mark: command };
    case "justifyLeft":
      return { type: "align-block", alignment: "left" };
    case "justifyCenter":
      return { type: "align-block", alignment: "center" };
    case "justifyRight":
      return { type: "align-block", alignment: "right" };
    case "insertUnorderedList":
      return { type: "toggle-list", kind: "UL" };
    case "insertOrderedList":
      return { type: "toggle-list", kind: "OL" };
    case "indent":
      return { type: "indent-list" };
    case "outdent":
      return { type: "outdent-list" };
    case "undo":
    case "redo":
      return { type: command };
    case "formatBlock": {
      const match = /^(?:<(P|DIV|PRE|BLOCKQUOTE|H[1-6])>|(P|DIV|PRE|BLOCKQUOTE|H[1-6]))$/i.exec(
        value?.trim() ?? "",
      );
      const tag = match?.[1] ?? match?.[2];
      const normalizedTag = tag?.toUpperCase();
      if (!normalizedTag || !isRichParagraphTag(normalizedTag))
        throw new Error("Invalid rich paragraph format");
      return {
        type: "format-block",
        tag: normalizedTag,
      };
    }
    case "fontName": {
      const choice = { family: value ?? "" };
      return { type: "font-choice", choice };
    }
    case "fontSize": {
      if (!/^[1-7]$/.test(value ?? "")) throw new Error("Invalid rich font size");
      return { type: "font-choice", choice: { size: Number(value) } };
    }
    case "foreColor":
      throw new Error("Rich text color requires a semantic ThemeColor operation");
    case "copy":
    case "cut":
      throw new Error("Rich clipboard commands require an awaited host transfer");
    default:
      throw new Error("Unsupported rich formatting command");
  }
}
