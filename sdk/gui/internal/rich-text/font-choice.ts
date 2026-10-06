import {
  initialRichFontChoice,
  resolveRichFontChoice,
  richFontChoiceMatches,
} from "../../../platform/renderer/rich-text-font-choice.ts";
import {
  richFontChoiceAttributes,
  type RichFontChoice,
} from "../../../platform/renderer/rich-text-style.ts";
import type { RichDocumentState, RichDocumentOptions } from "./document.ts";
import { formatRichTextRuns } from "./style-runs.ts";

export function formatRichFontChoice(
  state: RichDocumentState,
  choice: RichFontChoice,
  options: RichDocumentOptions,
): RichDocumentState {
  return formatRichTextRuns(state, options, {
    attributes: richFontChoiceAttributes(choice),
    label: "family" in choice ? "Font family" : "Font size",
    initial: initialRichFontChoice,
    resolve: resolveRichFontChoice,
    matches: (context) => richFontChoiceMatches(context, choice),
  });
}
