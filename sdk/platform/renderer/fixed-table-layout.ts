import type { RetainedScene } from "./retained-scene.ts";
import type { LayoutState, Length, WidgetId } from "./types.ts";

/** Realize the toolkit's fixed-layout table contract using shared column tracks.
 * Row groups/rows remain real boxes for painting, input, selection and scrolling;
 * nested subgrids share columns without flattening away their identities. */
export function fixedTableLayouts(scene: RetainedScene): ReadonlyMap<WidgetId, LayoutState> {
  const result = new Map<WidgetId, LayoutState>();
  scene.walk((table) => {
    if (table.kind !== "data-table" || table.state.layout.tableLayout !== "fixed") return;
    const rows: WidgetId[] = [];
    const groups: WidgetId[] = [];
    for (const childId of table.children) {
      const child = scene.get(childId);
      if (child.kind === "table-row") rows.push(childId);
      else if (child.kind === "table-head" || child.kind === "table-body") {
        groups.push(childId);
        rows.push(...child.children.filter((id) => scene.get(id).kind === "table-row"));
      }
    }
    const span = (id: WidgetId) => scene.get(id).state.layout.tableColumnSpan ?? 1;
    const visibleRows = rows.filter((id) => {
      const row = scene.get(id);
      return !row.state.layout.hidden && !scene.get(row.parent!).state.layout.hidden;
    });
    const count = Math.max(
      0,
      ...visibleRows.map((id) => scene.get(id).children.reduce((n, cell) => n + span(cell), 0)),
    );
    if (!count) return;
    const widths: (Length | undefined)[] = Array.from({ length: count });
    let column = 0;
    for (const id of visibleRows.length ? scene.get(visibleRows[0]).children : []) {
      const width = scene.get(id).state.layout.width;
      const columns = span(id);
      if (width && (width.unit === "px" || width.unit === "percent"))
        for (let offset = 0; offset < columns; offset++)
          widths[column + offset] = { ...width, value: width.value / columns };
      column += columns;
    }
    // CSS fixed tables with all pixel columns distribute surplus width in
    // proportion to those columns; authored widths also form the table minimum.
    const allPixels = widths.every((width) => width?.unit === "px");
    const minimum = widths.reduce(
      (sum, width) => sum + (width?.unit === "px" ? width.value : 0),
      0,
    );
    const tracks: Length[] = widths.map((width) =>
      allPixels && width?.unit === "px"
        ? { unit: "fraction", value: width.value }
        : (width ?? { unit: "fraction", value: 1 }),
    );
    result.set(table.id, {
      mode: "grid",
      columnTracks: tracks,
      minWidth:
        table.state.layout.minWidth?.unit === "px"
          ? { unit: "px", value: Math.max(minimum, table.state.layout.minWidth.value) }
          : (table.state.layout.minWidth ?? { unit: "px", value: minimum }),
      shrink: 0,
    });
    for (const id of [...groups, ...rows])
      result.set(id, { mode: "grid", columnSubgrid: true, columnSpan: count, shrink: 0 });
    for (const id of rows) {
      for (const cell of scene.get(id).children)
        result.set(cell, {
          mode: "row",
          align: "center",
          columnSpan: span(cell),
          width: { unit: "auto" },
          minWidth: { unit: "px", value: 0 },
          shrink: 0,
        });
    }
  });
  return result;
}
