#!/usr/bin/env bun
/** @import { MigrationClass } from "./migrate-widgets-lib.mjs" */
// Toolkit consolidation, PR 3: Row, Column and Grid become `Box` with a
// flow. The engine is migrate-widgets-lib.mjs; this is its spec. Dry run by
// default; `--write` applies.
//
//   bun scripts/migrate-box-widgets.mjs [--write] [paths…]

import { createMigration } from "./migrate-widgets-lib.mjs";

/** @param {string} flow @param {string} file @returns {MigrationClass} */
const flowed = (flow, file) => ({
  file,
  rewrite: /** @param {string[]} args */ (args) =>
    args.length ? null : { args: "", chain: `.flow("${flow}")` },
});

export const FLOW_OF = new Map([
  ["Row", "row"],
  ["Column", "column"],
  ["Grid", "grid"],
]);

/** @type {ReturnType<typeof createMigration>} */
export const migration = createMigration({
  target: "Box",
  targetFile: "box.ts",
  targetModule: "gui/toolkit",
  classes: new Map([
    ["Row", flowed("row", "row.ts")],
    ["Column", flowed("column", "column.ts")],
    [
      "Grid",
      {
        file: "grid.ts",
        // `new Grid(columns?)`: the count becomes `.gridColumns(n)`.
        rewrite: /** @param {string[]} args */ (args) => {
          if (args.length > 1) return null;
          const columns = args[0] ? `.gridColumns(${args[0]})` : "";
          return { args: "", chain: `.flow("grid")${columns}` };
        },
      },
    ],
  ]),
  extendsChain: (cls) => {
    const value = FLOW_OF.get(cls);
    if (value === undefined) throw new Error(`Unknown migration class: ${cls}`);
    return `.flow("${value}")`;
  },
  wrenchTypes: new Map([...FLOW_OF.keys()].map((n) => [n, "Box"])),
  wrenchStems: new Map([
    ["row", "box"],
    ["column", "box"],
    ["grid", "box"],
  ]),
  wrenchScope: [
    "sdk/wren/runtime/",
    "apps/wrench/",
    "sdk/wren/gen/designer.test.ts",
    "sdk/wren/language/annotations.test.ts",
  ],
  // A Row/Column form control keeps its layout as the Box's flow prop.
  wrenchBlock: (type, block) => {
    const flow = FLOW_OF.get(type);
    if (flow === undefined) throw new Error(`Unknown box type: ${type}`);
    return migration.withProp(block, "flow", flow);
  },
});

export const { migrateCode, migrateWren, migrateWrench, migrateDocExamples, migrateFile } =
  migration;

if (import.meta.main) migration.run(process.argv.slice(2), "scripts/migrate-box-widgets.mjs");
