// Re-export surface for js/components/cb-table.js. We render the
// DOM ourselves; @tanstack/table-core only handles sort / filter /
// column-sizing / column-order / row-selection state machines.
// Bundled (with all deps inlined) into vendor/tanstack-table/
// tanstack-table.mjs by vendor/build.sh.

export {
  createTable,
  getCoreRowModel,
  getSortedRowModel,
} from "@tanstack/table-core";
