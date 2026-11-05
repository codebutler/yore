import type { CodeEditorState } from "../../platform/renderer/code-editor-contract.ts";
import type { TextRangeState, TextRangeFormat } from "../../platform/renderer/types.ts";

export interface EditorInlineHint {
  readonly offset: number;
  readonly label: string;
  readonly insert?: string;
  readonly kind: "parameter" | "type";
}

/** Language-service results are presentation data. Neither inlay labels nor
 * diagnostic messages become document characters or clipboard content. */
export function editorDecorations(
  text: string,
  syntax: readonly TextRangeState[],
  code?: CodeEditorState,
) {
  if (!code) return { ranges: syntax, hints: [] as readonly EditorInlineHint[] };
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  const offset = (line: number, col: number) => {
    const row = Math.max(0, Math.min(starts.length - 1, line - 1));
    const start = starts[row];
    if (start === undefined) throw new Error("Editor decoration line start is missing");
    return Math.min((starts[row + 1] ?? text.length + 1) - 1, start + Math.max(0, col - 1));
  };
  const overlays: TextRangeState[] = [...syntax];
  for (const token of code.semanticTokens) {
    const foreground = ["class", "module", "object", "type"].includes(token.type)
      ? "accent"
      : "foreground";
    overlays.push({
      start: offset(token.line, token.col),
      end: offset(token.line, token.endCol),
      format: {
        foreground: { token: foreground, opacity: 1 },
        italic: token.type === "type",
        strike: token.modifiers.includes("deprecated"),
        ...(token.modifiers.includes("declaration") ? { weight: "bold" } : {}),
      },
    });
  }
  for (const h of code.highlights)
    overlays.push({
      start: offset(h.line, h.col),
      end: offset(h.line, h.endCol),
      format: { background: { token: "accent", opacity: h.kind === "write" ? 0.25 : 0.12 } },
    });
  for (const d of code.diagnostics)
    overlays.push({
      start: offset(d.line, d.col ?? 1),
      end: offset(d.line, d.endCol ?? Number.MAX_SAFE_INTEGER),
      format: {
        underline: true,
        underlineStyle: "dotted",
        foreground: {
          token:
            d.severity === "error" ? "danger" : d.severity === "warning" ? "warning" : "accent",
          opacity: 1,
        },
      },
    });
  return {
    ranges: mergeEditorRanges(overlays),
    hints: code.inlayHints.map((h) => ({
      offset: offset(h.line, h.col),
      label: h.label,
      kind: h.kind,
      ...(h.insert !== undefined ? { insert: h.insert } : {}),
    })),
  };
}

export function mergeEditorRanges(overlays: readonly TextRangeState[]): readonly TextRangeState[] {
  const events = new Map<number, { add: number[]; remove: number[] }>();
  const at = (n: number) => {
    let event = events.get(n);
    if (!event) {
      event = { add: [], remove: [] };
      events.set(n, event);
    }
    return event;
  };
  overlays.forEach((r, i) => {
    if (r.end > r.start) {
      at(r.start).add.push(i);
      at(r.end).remove.push(i);
    }
  });
  const active = new Set<number>();
  const ranges: TextRangeState[] = [];
  let previous = 0;
  for (const [position, event] of [...events].sort(([a], [b]) => a - b)) {
    if (position > previous && active.size) {
      const format: TextRangeFormat = Object.assign(
        {},
        ...[...active]
          .sort((a, b) => a - b)
          .flatMap((i) => {
            const overlay = overlays[i];
            return overlay ? [overlay.format] : [];
          }),
      );
      ranges.push({ start: previous, end: position, format });
    }
    for (const i of event.remove) active.delete(i);
    for (const i of event.add) active.add(i);
    previous = position;
  }
  return ranges;
}
