#!/usr/bin/env bun
/** @import { MigrationClass } from "./migrate-widgets-lib.mjs" */
// Toolkit consolidation, PR 2: the button widgets become one `Button` with a
// look. The engine is migrate-widgets-lib.mjs; this is its spec. Dry run by
// default; `--write` applies.
//
//   bun scripts/migrate-button-widgets.mjs [--write] [paths…]

import { createMigration } from "./migrate-widgets-lib.mjs";

/** @param {string} name @param {string} file @returns {MigrationClass} */
const look = (name, file) => ({
  file,
  rewrite: /** @param {string[]} args */ (args) => ({
    args: args.join(", "),
    chain: `.look("${name}")`,
  }),
});

/** `new X(icon, label)` → `new Button(label).look(…).iconName(icon)`. */
/** @param {string} name @param {string} file @param {string} defaultIcon @returns {MigrationClass} */
const glyphFirst = (name, file, defaultIcon) => ({
  file,
  rewrite: /** @param {[string?, string?, ...string[]]} args */ ([icon, label, ...rest]) => {
    if (rest.length) return null;
    const glyph = icon ?? `"${defaultIcon}"`;
    return { args: label ?? "", chain: `.look("${name}").iconName(${glyph})` };
  },
});

export const LOOK_OF = new Map([
  ["GhostButton", "ghost"],
  ["ToolButton", "tool"],
  ["MenuButton", "tool"],
  ["IconButton", "icon"],
  ["LabeledToolButton", "iconLabel"],
]);

/** @type {ReturnType<typeof createMigration>} */
export const migration = createMigration({
  target: "Button",
  targetFile: "button.ts",
  targetModule: "gui/toolkit",
  classes: new Map([
    ["GhostButton", look("ghost", "ghost-button.ts")],
    ["ToolButton", look("tool", "tool-button.ts")],
    ["MenuButton", look("tool", "menu-button.ts")],
    ["IconButton", glyphFirst("icon", "icon-button.ts", "star")],
    ["LabeledToolButton", glyphFirst("iconLabel", "labeled-tool-button.ts", "star")],
  ]),
  extendsChain: (cls) => {
    const value = LOOK_OF.get(cls);
    if (value === undefined) throw new Error(`Unknown migration class: ${cls}`);
    return `.look("${value}")`;
  },
  wrenchTypes: new Map([...LOOK_OF.keys()].map((n) => [n, "Button"])),
  wrenchStems: new Map([
    ["ghostButton", "button"],
    ["toolButton", "button"],
    ["menuButton", "button"],
    ["iconButton", "button"],
    ["labeledToolButton", "button"],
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

if (import.meta.main) migration.run(process.argv.slice(2), "scripts/migrate-button-widgets.mjs");
