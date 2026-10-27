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
  {
    widget: "RichTextEditor",
    cases: ["line", "text"],
    budget: "shaped",
    issue: 2001,
    reason:
      "Native rich paragraph preparation shapes the entire 100K-character line or 10 MB document before paint.",
    reviewBy: "2026-11-26",
  },
  {
    widget: "VideoPlayer",
    cases: ["control", "binary", "line", "text"],
    budget: "native-host",
    issue: 2002,
    reason:
      "Skia capability admission rejects VideoPlayer until the desktop host supplies a media-player surface; recording layout remains covered.",
    reviewBy: "2026-11-26",
  },
];
