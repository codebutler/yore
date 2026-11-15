import { plainEqual } from "../../../platform/renderer/plain-equal.ts";
import type {
  BorderState,
  EdgeStrokeState,
  Insets,
  PaintState,
} from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { projectTable, tableLayouts, tablePaints } from "./table-values.ts";

const sides = ["top", "right", "bottom", "left"] as const;
type Side = (typeof sides)[number];
const properties = {
  top: "borderTop",
  right: "borderRight",
  bottom: "borderBottom",
  left: "borderLeft",
} as const;
const edge = (paint: Partial<PaintState> | undefined, side: Side) =>
  paint?.[properties[side]] ?? paint?.border;
const strongest = (...edges: (BorderState | undefined)[]) =>
  edges.reduce<BorderState | undefined>(
    (a, b) => (!a || (b && b.width > a.width) ? b : a),
    undefined,
  );

/** Shared seams are resolved once in the composition. Half a seam belongs
 * to each adjacent cell's inset; a single cell paints the whole stroke. */
export function projectTableBorders(table: WidgetNode, rows: readonly WidgetNode[]): void {
  const matrix = rows.map((row) => {
    const cells: WidgetNode[] = [];
    for (const cell of row.childNodes)
      for (let n = 0; n < (widgetKernel(cell).state.layout.columnSpan ?? 1); n++) cells.push(cell);
    return cells;
  });
  const own = (cell: WidgetNode | undefined, row: number, side: Side) => {
    const rowNode = rows[row];
    return cell && rowNode
      ? strongest(edge(tablePaints.get(cell), side), edge(tablePaints.get(rowNode), side))
      : undefined;
  };
  const outer: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const insets = { ...outer };
  rows.forEach((row, r) => {
    const rowCells = matrix[r];
    if (!rowCells) throw new RangeError(`Table row ${r} has no cell matrix`);
    let column = 0;
    const painted: {
      cell: WidgetNode;
      borders: Partial<Record<Side, BorderState | undefined>>;
      strokes: Partial<Record<Side, EdgeStrokeState | undefined>>;
    }[] = [];
    for (const cell of row.childNodes) {
      const span = widgetKernel(cell).state.layout.columnSpan ?? 1;
      const borders: Partial<Record<Side, BorderState | undefined>> = {};
      borders.left = strongest(
        own(cell, r, "left"),
        column ? own(rowCells[column - 1], r, "right") : undefined,
      );
      borders.right = strongest(own(cell, r, "right"), own(rowCells[column + span], r, "left"));
      borders.top = strongest(
        own(cell, r, "top"),
        ...Array.from({ length: span }, (_, n) =>
          r ? own(matrix[r - 1]?.[column + n], r - 1, "bottom") : undefined,
        ),
      );
      borders.bottom = strongest(
        own(cell, r, "bottom"),
        ...Array.from({ length: span }, (_, n) =>
          r + 1 < rows.length ? own(matrix[r + 1]?.[column + n], r + 1, "top") : undefined,
        ),
      );
      const source = tableLayouts.get(cell) ?? {};
      const padding = source.padding ?? outer;
      const strokes = { ...borders };
      // Paint vertical seams from the later cell, above both adjacent backgrounds.
      if (column + span < rowCells.length) strokes.right = undefined;
      if (r) strokes.top = undefined;
      const align = widgetKernel(cell).state.paint.typography?.align;
      painted.push({ cell, borders, strokes });
      projectTable(
        cell,
        {
          mode: "block",
          align: align === "right" ? "end" : align === "center" ? "center" : "start",
          paddingTop: (source.paddingTop ?? padding.top) + (borders.top?.width ?? 0) / 2,
          paddingRight: (source.paddingRight ?? padding.right) + (borders.right?.width ?? 0) / 2,
          paddingBottom:
            (source.paddingBottom ?? padding.bottom) + (borders.bottom?.width ?? 0) / 2,
          paddingLeft: (source.paddingLeft ?? padding.left) + (borders.left?.width ?? 0) / 2,
        },
        {
          edgeStrokes: { ...strokes },
          backgroundInset: {
            top: (borders.top?.width ?? 0) / 2,
            right: 0,
            bottom: (borders.bottom?.width ?? 0) / 2,
            left: 0,
          },
        },
      );
      if (!r) insets.top = Math.max(insets.top, (borders.top?.width ?? 0) / 2);
      if (r === rows.length - 1)
        insets.bottom = Math.max(insets.bottom, (borders.bottom?.width ?? 0) / 2);
      if (!column) insets.left = Math.max(insets.left, (borders.left?.width ?? 0) / 2);
      if (column + span === rowCells.length)
        insets.right = Math.max(insets.right, (borders.right?.width ?? 0) / 2);
      column += span;
    }
    const rowStrokes: Partial<Record<Side, EdgeStrokeState | undefined>> = {};
    for (const side of ["top", "bottom"] as const) {
      const first = painted[0];
      const last = painted.at(-1);
      const stroke = first?.strokes[side];
      if (
        stroke &&
        first &&
        last &&
        painted.every(({ strokes }) => plainEqual(stroke, strokes[side]))
      ) {
        rowStrokes[side] = {
          ...stroke,
          startOutset: (first.borders.left?.width ?? 0) / 2,
          endOutset: (last.borders.right?.width ?? 0) / 2,
        };
        for (const item of painted) item.strokes[side] = undefined;
      }
    }
    for (const side of ["left", "right"] as const) {
      const item = side === "left" ? painted[0] : painted.at(-1);
      if (item) {
        const stroke = item.strokes[side];
        if (stroke)
          rowStrokes[side] = {
            ...stroke,
            startOutset: ((r ? -1 : 1) * (item.borders.top?.width ?? 0)) / 2,
            endOutset: (item.borders.bottom?.width ?? 0) / 2,
          };
        item.strokes[side] = undefined;
      }
    }
    projectTable(
      row,
      { position: "relative" },
      {
        edgeStrokes: rowStrokes,
        backgroundInset: {
          top: Math.max(0, ...painted.map(({ borders }) => (borders.top?.width ?? 0) / 2)),
          bottom: Math.max(0, ...painted.map(({ borders }) => (borders.bottom?.width ?? 0) / 2)),
          left: (painted[0]?.borders.left?.width ?? 0) / 2,
          right: (painted.at(-1)?.borders.right?.width ?? 0) / 2,
        },
      },
    );
    for (const { cell, borders, strokes } of painted) {
      for (const side of sides) {
        const stroke = strokes[side];
        if (!stroke) continue;
        const horizontal = side === "top" || side === "bottom";
        strokes[side] = {
          ...stroke,
          startOutset: horizontal
            ? (borders.left?.width ?? 0) / 2
            : ((r ? -1 : 1) * (borders.top?.width ?? 0)) / 2,
          endOutset: ((horizontal ? borders.right : borders.bottom)?.width ?? 0) / 2,
        };
      }
      projectTable(cell, {}, { edgeStrokes: { ...strokes } });
    }
  });
  const source = tableLayouts.get(table);
  projectTable(table, {
    padding: {
      top: (source?.paddingTop ?? source?.padding?.top ?? 0) + insets.top,
      right: (source?.paddingRight ?? source?.padding?.right ?? 0) + insets.right,
      bottom: (source?.paddingBottom ?? source?.padding?.bottom ?? 0) + insets.bottom,
      left: (source?.paddingLeft ?? source?.padding?.left ?? 0) + insets.left,
    },
    paddingTop: undefined,
    paddingRight: undefined,
    paddingBottom: undefined,
    paddingLeft: undefined,
  });
}
