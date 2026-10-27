// Temporary gaps in the huge-input gate, not permission to swallow errors.
// Exact widget + scenario + budget only; a new designer control inherits none.
// Remove entries as their linked work lands. Past review dates warn; full-file runs reject exemptions that no longer
// reproduce, without breaking unrelated PRs just because a date passed.
export interface HugeInputExemption {
  readonly widget: string;
  readonly cases: readonly string[];
  readonly budget: "shaped" | "nodes" | "native-host";
  readonly issue: number;
  readonly reason: string;
  readonly reviewBy: string;
}
export const HUGE_INPUT_EXEMPTIONS: readonly HugeInputExemption[] = [
  ...["AudioPlayer", "VideoPlayer", "RichTextEditor", "TerminalSurface"].map(
    (widget): HugeInputExemption => ({
      widget,
      cases: ["control", "binary", "line", "text"],
      budget: "native-host",
      issue: 1995,
      reason:
        "Recording mount and real Skia scene layout are covered; native paint needs media, rich-editing or terminal desktop host services.",
      reviewBy: "2026-11-26",
    }),
  ),
];
