#!/usr/bin/env bun
/** @import { MigrationClass } from "./migrate-widgets-lib.mjs" */
// Toolkit consolidation, PR 4: the list widgets become one `ListView`. The
// engine is migrate-widgets-lib.mjs; this is its spec. SelectList and ListBox
// are mechanical (`rows`/`bindRows`, `options`… keep their names); a
// VirtualList (the pull-based row protocol) and a standalone ListRow are
// renamed and NOTED for a hand rewrite onto `bindRows(...).row(...)`. Dry
// run by default; `--write` applies.
//
//   bun scripts/migrate-list-widgets.mjs [--write] [paths…]

import { createMigration } from "./migrate-widgets-lib.mjs";

/** @param {string} file @returns {MigrationClass} */
const same = (file) => ({
  file,
  rewrite: /** @param {string[]} args */ (args) => ({ args: args.join(", "), chain: "" }),
});
/** @param {string} file @returns {MigrationClass} */
const byHand = (file) => ({ file, rewrite: () => null });
// `ListBox.new(["a", "b"])` took its options; a ListView takes ListViewItems,
// so the strings move to `.options(...)`.
/** @param {string} file @returns {MigrationClass} */
const listBox = (file) => ({
  file,
  rewrite: /** @param {string[]} args */ (args) =>
    args.length === 0
      ? { args: "", chain: "" }
      : args.length === 1
        ? { args: "", chain: `.options(${String(args[0])})` }
        : null,
});

/** @type {ReturnType<typeof createMigration>} */
export const migration = createMigration({
  target: "ListView",
  targetFile: "list-view.ts",
  targetModule: "gui/lists",
  classes: new Map([
    ["SelectList", same("select-list.ts")],
    ["ListBox", listBox("list-box.ts")],
    ["VirtualList", byHand("virtual-list.ts")],
    ["ListRow", byHand("list-row.ts")],
  ]),
  renames: new Map([
    ["SelectListItem", "ListViewItem"],
    ["VirtualListOptions", "ListVirtualOptions"],
    ["VirtualListRowRequest", "ListVirtualRowRequest"],
    ["ListBoxChangeEvent", "ListViewChangeEvent"],
    ["ListBoxItemDoubleClickEvent", "ListViewItemDoubleClickEvent"],
    ["SelectListChangeEvent", "ListViewChangeEvent"],
    ["SelectListItemDoubleClickEvent", "ListViewItemDoubleClickEvent"],
  ]),
  extendsChain: () => ".row(…)",
  wrenchTypes: new Map([
    ["ListBox", "ListView"],
    ["SelectList", "ListView"],
    ["ListRow", "ListView"],
    ["VirtualList", "ListView"],
  ]),
  wrenchStems: new Map([
    ["listBox", "listView"],
    ["selectList", "listView"],
    ["listRow", "listView"],
    ["virtualList", "listView"],
  ]),
  wrenchScope: [
    "sdk/wren/runtime/",
    "apps/wrench/",
    "sdk/wren/gen/designer.test.ts",
    "sdk/wren/language/annotations.test.ts",
  ],
});

export const { migrateCode, migrateWren, migrateWrench, migrateDocExamples, migrateFile } =
  migration;

if (import.meta.main) migration.run(process.argv.slice(2), "scripts/migrate-list-widgets.mjs");
