import { itemAt } from "../../std/array.ts";
import type { CodeEditorSignatureHelp } from "./code-editor-contract.ts";
import type { TextRangeState } from "./types.ts";

/** Renderer-independent signature text. Parameters and documentation remain
 * presentation; they never enter the document or its clipboard representation. */
export function signatureText(help: CodeEditorSignatureHelp): {
  text: string;
  ranges: readonly TextRangeState[];
} {
  const lines: string[] = [];
  const ranges: TextRangeState[] = [];
  let offset = 0;
  help.signatures.forEach((signature, index) => {
    lines.push(signature.label);
    if (index === help.active) {
      const parameter = itemAt(signature.parameters, help.activeParameter);
      if (parameter) {
        const start = Math.max(0, Math.min(signature.label.length, parameter.start));
        const end = Math.max(start, Math.min(signature.label.length, parameter.end));
        if (end > start)
          ranges.push({
            start: offset + start,
            end: offset + end,
            format: { weight: "bold", foreground: { token: "accent", opacity: 1 } },
          });
      }
    }
    offset += signature.label.length + 1;
  });
  const documentation = help.signatures[help.active]?.documentation;
  if (documentation) lines.push("", documentation);
  return { text: lines.join("\n"), ranges };
}
