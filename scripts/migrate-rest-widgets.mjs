#!/usr/bin/env bun
/** @import { MigrationClass } from "./migrate-widgets-lib.mjs" */
// Toolkit consolidation, PR 5: the rest of the duplicates. Each merge is a
// spec for the shared engine (migrate-widgets-lib.mjs), run in turn:
//   Dot → Badge `.dot(size)`; Img → Image `.lazy().fill().pixelated()`;
//   Tabs → Segmented `{ variant: "strip" }`; ViewToggle → Segmented
//   `{ variant: "icons" }`; ComboBox → Select `.options([...])`; GroupBox,
//   Fieldset and Panel → Frame (Panel `.look("panel")`); Line → Shape (a line
//   figure). PictureBox has no mechanical target (a drawing becomes a
//   Canvas, a picture an Image, a container a Box), so its few sites were
//   rewritten by hand. Dry run by default; `--write` applies.
//
//   bun scripts/migrate-rest-widgets.mjs [--write] [paths…]

import { createMigration } from "./migrate-widgets-lib.mjs";

const WRENCH_SCOPE = [
  "sdk/wren/runtime/",
  "apps/wrench/",
  "sdk/wren/gen/designer.test.ts",
  "sdk/wren/language/annotations.test.ts",
];

/** @param {string} file @returns {MigrationClass} */
const same = (file) => ({
  file,
  rewrite: /** @param {string[]} args */ (args) => ({ args: args.join(", "), chain: "" }),
});

/** A Line's direction becomes a Shape's line figure. */
export const LINE_FIGURE = new Map([
  ["horizontal", "horizontalLine"],
  ["vertical", "verticalLine"],
  ["down", "diagonalDown"],
  ["up", "diagonalUp"],
]);

/** @param {string} text */
const unquote = (text) => /^["'](.*)["']$/.exec(text.trim())?.[1] ?? null;

/** @type {ReturnType<typeof createMigration>[]} */
export const migrations = [
  createMigration({
    target: "Badge",
    targetFile: "badge.ts",
    targetModule: "gui/status",
    classes: new Map([
      [
        "Dot",
        {
          file: "dot.ts",
          rewrite: /** @param {string[]} args */ (args) =>
            args.length > 1 ? null : { args: "", chain: `.dot(${args[0] ?? ""})` },
        },
      ],
    ]),
    wrenchTypes: new Map([["Dot", "Badge"]]),
    wrenchStems: new Map([["dot", "badge"]]),
    wrenchScope: WRENCH_SCOPE,
  }),
  createMigration({
    target: "Image",
    targetFile: "image.ts",
    targetModule: "gui/pictures",
    classes: new Map([
      [
        "Img",
        {
          file: "img.ts",
          rewrite: /** @param {string[]} args */ (args) =>
            args.length ? null : { args: "", chain: ".lazy().fill().pixelated()" },
        },
      ],
    ]),
    wrenchTypes: new Map([["Img", "Image"]]),
    wrenchStems: new Map([["img", "image"]]),
    wrenchScope: WRENCH_SCOPE,
  }),
  createMigration({
    target: "Segmented",
    targetFile: "segmented.ts",
    targetModule: "gui/bars",
    classes: new Map([
      [
        "Tabs",
        {
          file: "tabs.ts",
          rewrite: /** @param {string[]} args */ (args) => {
            if (args.length === 0) return { args: '[], { variant: "strip" }', chain: "" };
            if (args.length === 1)
              return { args: `${String(args[0])}, { variant: "strip" }`, chain: "" };
            const opts = args[1].replace(/\s+/g, " ").trim();
            if (/^\{ ?variant: "(subtle|strip)" ?\}$/.test(opts))
              return { args: args.join(", "), chain: "" };
            if (/^\{ ?subtle: true ?\}$/.test(opts))
              return { args: `${String(args[0])}, { variant: "subtle" }`, chain: "" };
            return null;
          },
        },
      ],
      [
        "ViewToggle",
        {
          file: "view-toggle.ts",
          rewrite: /** @param {string[]} args */ (args) =>
            args.length > 1
              ? null
              : { args: `${args[0] ?? "undefined"}, { variant: "icons" }`, chain: "" },
        },
      ],
    ]),
    wrenchTypes: new Map([
      ["Tabs", "Segmented"],
      ["ViewToggle", "Segmented"],
    ]),
    wrenchStems: new Map([
      ["tabs", "segmented"],
      ["viewToggle", "segmented"],
    ]),
    wrenchScope: WRENCH_SCOPE,
  }),
  createMigration({
    target: "Select",
    targetFile: "select.ts",
    targetModule: "gui/lists",
    classes: new Map([
      [
        "ComboBox",
        {
          file: "combo-box.ts",
          rewrite: /** @param {string[]} args */ (args) =>
            args.length > 1
              ? null
              : { args: "", chain: args.length ? `.options(${String(args[0])})` : "" },
        },
      ],
    ]),
    renames: new Map([["ComboBoxChangeEvent", "SelectChangeEvent"]]),
    wrenchTypes: new Map([["ComboBox", "Select"]]),
    wrenchStems: new Map([["comboBox", "select"]]),
    wrenchScope: WRENCH_SCOPE,
  }),
  createMigration({
    target: "Frame",
    targetFile: "frame.ts",
    targetModule: "gui/toolkit",
    classes: new Map([
      ["GroupBox", same("group-box.ts")],
      ["Fieldset", same("fieldset.ts")],
      [
        "Panel",
        {
          file: "panel.ts",
          rewrite: /** @param {string[]} args */ (args) =>
            args.length > 1 ? null : { args: args.join(", "), chain: '.look("panel")' },
        },
      ],
    ]),
    wrenchTypes: new Map([
      ["GroupBox", "Frame"],
      ["Fieldset", "Frame"],
      ["Panel", "Frame"],
    ]),
    wrenchStems: new Map([
      ["groupBox", "frame"],
      ["fieldset", "frame"],
      ["panel", "frame"],
    ]),
    wrenchScope: WRENCH_SCOPE,
    wrenchBlock: (type, block) =>
      type === "Panel" ? frameMigration().withProp(block, "look", "panel") : block,
  }),
  createMigration({
    target: "Shape",
    targetFile: "shape.ts",
    targetModule: "gui/pictures",
    classes: new Map([
      [
        "Line",
        {
          file: "line.ts",
          rewrite: /** @param {string[]} args */ (args) => {
            if (args.length === 0) return { args: '"horizontalLine"', chain: "" };
            const dir = args.length === 1 ? unquote(args[0]) : null;
            const figure = dir && LINE_FIGURE.get(dir);
            return figure ? { args: `"${figure}"`, chain: "" } : null;
          },
        },
      ],
    ]),
    wrenchTypes: new Map([["Line", "Shape"]]),
    wrenchStems: new Map([["line", "shape"]]),
    wrenchScope: WRENCH_SCOPE,
    // A Line control's `direction` prop becomes the Shape's `figure`.
    wrenchBlock: (type, block) => {
      if (type !== "Line") return block;
      let direction = "horizontal";
      const kept = block.filter((line) => {
        const m = /^\s*direction: (\w+)\s*$/.exec(line);
        if (m) direction = m[1];
        return !m;
      });
      return shapeMigration().withProp(
        kept,
        "figure",
        LINE_FIGURE.get(direction) ?? "horizontalLine",
      );
    },
  }),
];

const frameMigration = () => migrations[4];
const shapeMigration = () => migrations[5];

/** Runs every merge over one file, in turn. */
/** @param {string} path @param {string} source */
export function migrateFile(path, source) {
  let out = source;
  const notes = [];
  for (const m of migrations) {
    const result = m.migrateFile(path, out);
    out = result.source;
    notes.push(...result.notes);
  }
  return { source: out, notes };
}

if (import.meta.main) {
  // The engine's runner walks the tree once per merge.
  for (const m of migrations) m.run(process.argv.slice(2), "scripts/migrate-rest-widgets.mjs");
}
