import type { ThemeColor } from "../../../platform/renderer/types.ts";
import {
  initialRichTextColor,
  resolveRichTextColor,
  richTextColorAttributes,
  richTextColorMatches,
} from "../../../platform/renderer/rich-text-color.ts";
import { formatRichTextRuns } from "./style-runs.ts";
import type { RichDocumentState, RichDocumentOptions } from "./document.ts";

export function formatRichTextColor(
  state: RichDocumentState,
  color: ThemeColor,
  options: RichDocumentOptions,
): RichDocumentState {
  return formatRichTextRuns(state, options, {
    attributes: richTextColorAttributes(color),
    label: "Text color",
    initial: initialRichTextColor,
    resolve: resolveRichTextColor,
    matches: (context) => richTextColorMatches(context, color),
  });
}
