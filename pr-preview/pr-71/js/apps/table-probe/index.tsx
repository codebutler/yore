// Table probe (NOT a shipping app) — see scripts/visual/table-e2e.mjs.
// A small dataset rendered through the Table widget: sortable Name/Kind/Size
// columns (Size right-aligned with a custom cell), click-to-sort, row selection
// via [data-selected]. Proves declarative columns/data, the 3-state sort cycle,
// and row-click selection.
import { Window, Box, Table } from "pc-ui";
import { createSignal } from "solid";
import type { TableColumn } from "pc-ui";

interface Row {
  id: number;
  name: string;
  kind: string;
  size: number;
}

const ROWS: Row[] = [
  { id: 1, name: "readme.txt", kind: "Note", size: 1200 },
  { id: 2, name: "Budget", kind: "Sheet", size: 4096 },
  { id: 3, name: "Photos", kind: "Folder", size: 0 },
  { id: 4, name: "app.log", kind: "Note", size: 880 },
  { id: 5, name: "Design", kind: "Folder", size: 0 },
];

function fmt(n: number): string {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

export function App() {
  const [sel, setSel] = createSignal(-1);
  const columns: TableColumn<Row>[] = [
    { id: "name", header: "Name", accessor: (r) => r.name.toLowerCase(), cell: (r) => r.name, width: 200 },
    { id: "kind", header: "Kind", accessor: (r) => r.kind, width: 100 },
    { id: "size", header: "Size", accessor: (r) => r.size, align: "right", width: 90, cell: (r) => fmt(r.size) },
  ];
  return (
    <Window title="Table Probe" width={460} height={320}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Table
          columns={columns}
          data={ROWS}
          onRowClick={(_row: Row, i: number) => setSel(i)}
          isRowSelected={(_row: Row, i: number) => sel() === i}
          style={{ flex: "1 1 auto" }}
        />
      </Box>
    </Window>
  );
}
