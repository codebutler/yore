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
  ...["CodeEditor", "Input", "SearchField", "TextArea"].map(
    (widget): HugeInputExemption => ({
      widget,
      cases: ["line"],
      budget: "shaped",
      issue: 1997,
      reason:
        "Editor caret preparation still shapes the entire 100K-character line synchronously through editingLayout; ordinary text paint is bounded.",
      reviewBy: "2026-11-26",
    }),
  ),
  ...[
    "DataTable",
    "Table",
    "Tree",
    "ColumnBrowser",
    "IconGrid",
    "Repeater",
    "DockLayout",
    "Segmented",
    "Sidebar",
    "TabbedPane",
    "DocumentTabs",
    "PropertyGrid",
    "ToolPalette",
  ].map(
    (widget): HugeInputExemption => ({
      widget,
      cases: ["rows"],
      budget: "nodes",
      issue: 1994,
      reason:
        "Eager collection realization crosses the 256-node budget (384 for DockLayout) before mounting; the watchdog stops construction before 100K rows exhaust CI.",
      reviewBy: "2026-11-26",
    }),
  ),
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
