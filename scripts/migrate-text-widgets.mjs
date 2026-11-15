#!/usr/bin/env bun
/** @import { MigrationClass, RewriteContext } from "./migrate-widgets-lib.mjs" */
// Toolkit consolidation, PR 1: the text widgets become one `Text` with a
// style. The engine is migrate-widgets-lib.mjs; this is its spec. Dry run by
// default; `--write` applies.
//
//   bun scripts/migrate-text-widgets.mjs [--write] [paths…]

import { createMigration } from "./migrate-widgets-lib.mjs";

/** @param {string | null} style @param {string} [file] @returns {MigrationClass} */
const styled = (style, file) => ({
  file,
  rewrite: /** @param {string[]} args */ (args) => ({
    args: args.join(", "),
    chain: style ? `.style("${style}")` : "",
  }),
});

/** Replaced class → the style `Text` takes for it (null: the default body). */
export const STYLE_OF = new Map([
  ["Label", null],
  ["Para", null],
  ["Paragraph", null],
  ["Span", "inline"],
  ["Bold", "bold"],
  ["InlineCode", "code"],
  ["CodeBlock", "codeBlock"],
  ["FieldLabel", "caption"],
  ["Legend", "legend"],
  ["SectionHeader", "section"],
  ["Heading", "heading"],
]);

/** @type {ReturnType<typeof createMigration>} */
export const migration = createMigration({
  target: "Text",
  targetFile: "text.ts",
  targetModule: "gui/toolkit",
  classes: new Map([
    ["Label", styled(null, "label.ts")],
    ["Para", styled(null)],
    ["Paragraph", styled(null, "paragraph.ts")],
    ["Span", styled("inline", "span.ts")],
    ["Bold", styled("bold", "bold.ts")],
    ["InlineCode", styled("code", "inline-code.ts")],
    ["CodeBlock", styled("codeBlock", "code-block.ts")],
    ["FieldLabel", styled("caption", "field-label.ts")],
    ["Legend", styled("legend", "legend.ts")],
    ["SectionHeader", styled("section", "section-header.ts")],
    ["InlineText", styled(null, "inline-text.ts")],
    [
      "Heading",
      {
        file: "heading.ts",
        // `new Heading(level, text?)`: a literal level becomes the style.
        rewrite:
          /** @param {string[]} args @param {RewriteContext} ctx */ (args, ctx) => {
            if (!args.length) return { args: "", chain: `.style("heading2")` };
            const literal = ctx.literal(0) ?? /^[1-6]$/.test(args[0]);
            if (!literal || !/^[1-6]$/.test(args[0])) return null;
            return { args: args.slice(1).join(", "), chain: `.style("heading${String(args[0])}")` };
          },
      },
    ],
  ]),
  extendsChain: (cls) => {
    const style = STYLE_OF.get(cls);
    return style && style !== "heading" ? `.style("${style}")` : null;
  },
  wrenchTypes: new Map([...STYLE_OF.keys()].map((n) => [n, "Text"])),
  wrenchStems: new Map([["label", "text"]]),
  wrenchScope: [
    "sdk/wren/runtime/",
    "apps/wrench/",
    "sdk/wren/gen/designer.test.ts",
    "sdk/wren/language/annotations.test.ts",
  ],
});

export const { migrateCode, migrateWren, migrateWrench, migrateDocExamples, migrateFile } =
  migration;

if (import.meta.main) migration.run(process.argv.slice(2), "scripts/migrate-text-widgets.mjs");
