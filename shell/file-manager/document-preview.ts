import { richTextDocumentPreview } from "../../sdk/gui/rich-text-preview.ts";
import { wordProcessorPolicy } from "../../sdk/platform/renderer/rich-text-policy.ts";

/** Quick Look's value-only body reader. Null means a Page record was invalid
 * and must never be shown as its raw serialized envelope. */
export function documentPreview(type: string | undefined, body: string): string | null {
  if (type !== "page") return body;
  try {
    return richTextDocumentPreview(
      body,
      wordProcessorPolicy(() => false),
    );
  } catch {
    return null;
  }
}
