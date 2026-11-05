import type { CodeEditorState } from "../../platform/renderer/code-editor-contract.ts";

export interface EditorLineMarker {
  readonly from: number;
  readonly to: number;
  readonly kind: "breakpoint" | "separator" | "execution" | "action";
}
const fields = {
  breakpoint: "breakpoints",
  separator: "separators",
  execution: "executionLine",
  action: "codeActions",
} as const;

/** Authored line markers become retained offsets, just like diagnostic ranges.
 * A document echo with unchanged arrays must not reset mapped breakpoints. */
export class EditorLineMarkers {
  #source: CodeEditorState | undefined;
  #markers: EditorLineMarker[] = [];
  get markers(): readonly EditorLineMarker[] {
    return this.#markers;
  }
  update(document: string, code: CodeEditorState | undefined): void {
    let lines: string[] | undefined;
    const starts: number[] = [];
    for (const kind of Object.keys(fields) as (keyof typeof fields)[]) {
      const field = fields[kind];
      if (this.#source?.[field] === code?.[field]) continue;
      const value = code?.[field];
      const authored = typeof value === "number" ? [value] : (value ?? []);
      this.#markers = this.#markers.filter((marker) => marker.kind !== kind);
      if (authored.length && !lines) {
        lines = document.split("\n");
        let at = 0;
        for (const line of lines) {
          starts.push(at);
          at += line.length + 1;
        }
      }
      for (const line of new Set(authored)) {
        if (!Number.isFinite(line) || !lines) continue;
        const row = Math.max(0, Math.min(lines.length - 1, Math.floor(line) - 1));
        const start = starts[row];
        const text = lines[row];
        if (start === undefined || text === undefined) continue;
        this.#markers.push({ kind, from: start, to: start + text.length });
      }
    }
    this.#source = code;
  }
  map(map: (offset: number) => number): void {
    this.#markers = this.#markers.flatMap((marker) => {
      const from = map(marker.from),
        to = map(marker.to);
      // A breakpoint whose entire nonempty line was removed disappears.
      if (marker.kind === "breakpoint" && marker.to > marker.from && to <= from) return [];
      return [{ ...marker, from, to }];
    });
  }
  breakpointLines(document: string): readonly number[] {
    return [
      ...new Set(
        this.#markers
          .filter((m) => m.kind === "breakpoint")
          .map((m) => document.slice(0, m.from).split("\n").length),
      ),
    ].sort((a, b) => a - b);
  }
}
