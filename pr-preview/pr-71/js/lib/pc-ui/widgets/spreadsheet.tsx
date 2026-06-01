// Spreadsheet widget — the read-only editable-grid look of the v1 Sheet app
// (spec §Widget catalog, group "Data"). v1 source of truth: js/apps/sheet/* grid
// markup, styled like css/cb-table.css — a fixed-layout table of header cells
// (column letters across the top, row numbers down the left, a blank corner) and
// data cells, with a single active-cell accent outline.
//
// Re-created in emotion (NOT by adopting v1 CSS, no .cb-*/px- hooks): a CSS grid
// of Box cells. v1 renders an HTML <table border-collapse:collapse> with a 1px
// border on every cell — collapsed to shared 1px lines. The grid reproduces that
// exactly by putting the top+left border on the container and the right+bottom
// border on each cell, so every gridline is a single 1px rule.
//
// EXACT values matched to the v1 grid (the cellTd in the parity v1 gallery, which
// mirrors js/apps/sheet/style.css `.sheet-grid`):
//   • cell box     — 54px wide, 22px tall, padding 2px 8px, box-sizing border-box
//   • gridlines    — 1px solid rgb(var(--c-accent) / 0.3)
//   • header cells — background rgb(var(--c-accent) / 0.12), centered,
//                    color rgb(var(--c-fg) / 0.7)   (corner + column + row labels)
//   • data cells   — background var(--bg-input), color rgb(var(--c-fg) / 0.9)
//   • active cell  — outline 2px solid rgb(var(--c-accent) / 0.8), offset -2px
//   • font         — VT323 14px (the inherited UI face)
// Token-only colors throughout (flip with light/dark); no per-app palette.
//
// The widget root fills its host and centers the grid (the v1 gallery cell
// centers the widget via its flex .wstage; we own that centering here so the grid
// sits identically in the capture box without the cell wrapper having to center).
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/) — returns an inert
// ElementSpec composed only from the Box primitive (string children render
// directly, the way the v1 td text content does).
//
// Authored in JSX (spec line 187): each `<Box>` tag calls the SAME Box widget a
// direct `Box({...})` call used (capitalized tags route through the component fn),
// so the emitted inert spec is byte-identical to the function-composition form —
// the looped/conditional children array is forwarded to Box's `children` exactly
// as before, and the `data-spreadsheet` hook is still stamped onto the root spec
// AFTER build (Box's builder carries only its own attr allowlist).
import { Box } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// Shared cell box — matches v1's td: 22px tall, 2px 8px padding, single 1px
// right+bottom gridline (the container carries the top+left edges so collapsed
// lines stay 1px). The column width is set on the grid track (min 54px, grows to
// content like v1's auto-layout table), so the cell itself only fixes the height.
// line-height fills the 18px content box so text centers vertically exactly as
// the 22px-tall v1 cell does, and nowrap keeps a value on a single line.
const CELL: StyleObject = {
  height: "22px",
  boxSizing: "border-box",
  padding: "2px 8px",
  lineHeight: "18px",
  borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  whiteSpace: "nowrap",
};

// Header cell (corner / column letters / row numbers): accent-tinted, centered,
// dimmed foreground — v1's `background: rgb(var(--c-accent) / 0.12)` header.
const HEADER: StyleObject = {
  ...CELL,
  background: "rgb(var(--c-accent) / 0.12)",
  textAlign: "center",
  color: "rgb(var(--c-fg) / 0.7)",
};

// Data cell: white input field background, full-strength foreground.
const DATA: StyleObject = {
  ...CELL,
  background: "var(--bg-input)",
  color: "rgb(var(--c-fg) / 0.9)",
};

// Active-cell accent outline drawn inside the cell box (offset -2px keeps the
// outline within the 54×22 footprint, matching v1's `.sheet-cell.active`).
const ACTIVE: StyleObject = {
  outline: "2px solid rgb(var(--c-accent) / 0.8)",
  outlineOffset: "-2px",
  position: "relative",
};

export interface SpreadsheetProps {
  // Column headers (the letter row), e.g. ["A", "B", "C"].
  cols: string[];
  // Number of data rows below the header (row labels are 1..rowCount).
  rowCount: number;
  // Cell values keyed by "<col><row>" (e.g. "A2"); missing keys render blank.
  cells?: Record<string, string>;
  // Highlighted cell key (e.g. "A2"); gets the accent outline.
  activeCell?: string;
  style?: StyleObject;
}

export function Spreadsheet(props: SpreadsheetProps): ElementSpec {
  const { cols, rowCount, cells = {}, activeCell } = props;

  // Cell builders — JSX `<Box>` calls the SAME Box widget a direct
  // `Box({...})` call used, so the emitted spec is identical. String children
  // render directly (the way the v1 td text content does).
  const headerCell = (label: string): WidgetTree => (
    <Box style={HEADER}>{label}</Box>
  );

  const dataCell = (key: string): WidgetTree => {
    const style: StyleObject = key === activeCell ? { ...DATA, ...ACTIVE } : DATA;
    return <Box style={style}>{cells[key] ?? ""}</Box>;
  };

  const children: WidgetTree[] = [];
  // Header row: blank corner + column letters.
  children.push(headerCell(""));
  for (const c of cols) children.push(headerCell(c));
  // Data rows: row number label + a data cell per column.
  for (let r = 1; r <= rowCount; r++) {
    children.push(headerCell(String(r)));
    for (const c of cols) children.push(dataCell(`${c}${r}`));
  }

  // The grid itself — border-collapse look: top+left edge on the container, the
  // right+bottom edge on each cell. Fixed 54px tracks (table-layout: fixed). The
  // prebuilt `children` array is passed straight through as the JSX child — the
  // runtime forwards it to Box's `children`, exactly as `children: children` did.
  const grid = (
    <Box
      style={{
        display: "grid",
        // Auto-layout like v1's table: each track is ≥54px but grows to fit its
        // widest cell (so "Apples" / "Item" widen column A instead of clipping).
        gridTemplateColumns: `repeat(${cols.length + 1}, minmax(54px, max-content))`,
        borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
        borderLeft: "1px solid rgb(var(--c-accent) / 0.3)",
        fontFamily: '"VT323", monospace',
        fontSize: "14px",
        color: "rgb(var(--c-fg) / 0.9)",
      }}
    >
      {children}
    </Box>
  );

  // Root fills the host and centers the grid (mirrors v1's centered gallery cell).
  const spec = (
    <Box
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        boxSizing: "border-box",
        ...(props.style ?? {}),
      }}
    >
      {grid}
    </Box>
  ) as ElementSpec;
  spec.attrs = { ...(spec.attrs ?? {}), "data-spreadsheet": "" };
  return spec;
}
