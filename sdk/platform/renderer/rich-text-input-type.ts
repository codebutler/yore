// The `inputType` a retained rich-text command reports through the editor's
// input event once the shared owner has applied it. Every renderer reports the
// same name, so a toolbar command records the same history step on each host.

import type { RichEditingInput } from "./rich-editing-contract.ts";
import type { RichTextInputSample } from "./rich-text-contract.ts";

/** The input type for a `format` command (`bold` → `formatBold`). */
export function richFormatInputType(command: string): string {
  if (command === "insertText") return "insertText";
  if (command === "undo") return "historyUndo";
  if (command === "redo") return "historyRedo";
  if (
    command === "insertOrderedList" ||
    command === "insertUnorderedList" ||
    command === "formatBlock"
  )
    return command;
  return `format${command.charAt(0).toUpperCase()}${command.slice(1)}`;
}

/** The input type for an undo or redo through the history command. */
export function richHistoryInputType(action: "undo" | "redo"): string {
  return action === "undo" ? "historyUndo" : "historyRedo";
}

/** The input type for a text colour. */
export const RICH_TEXT_COLOR_INPUT_TYPE = "formatFontColor";

/** The input event an accepted keyboard, text or composition command reports,
 * or null for one that is not a persistence event (provisional composition). */
export function richInputSample(command: RichEditingInput): RichTextInputSample | null {
  let inputType: string;
  let data: string | null = null;
  switch (command.type) {
    case "insert-text":
      inputType = "insertText";
      data = command.text;
      break;
    case "commit-composition":
      inputType = "insertFromComposition";
      data = command.text ?? null;
      break;
    case "paste":
      inputType = "insertFromPaste";
      break;
    case "break":
      inputType = command.kind === "paragraph" ? "insertParagraph" : "insertLineBreak";
      break;
    case "delete":
      inputType = command.direction < 0 ? "deleteContentBackward" : "deleteContentForward";
      break;
    case "undo":
    case "redo":
      inputType = richHistoryInputType(command.type);
      break;
    default:
      return null;
  }
  return { inputType, data, composing: false };
}
