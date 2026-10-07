#!/usr/bin/env bun
// Toolkit consolidation, PR 1: the text widgets become one `Text` with a
// style. This codemod rewrites every consumer — TypeScript/JavaScript by AST
// (typescript-api locates the tokens; text edits keep everything else as it
// was), and the Wren/Wrench/Markdown surfaces by pattern — and REPORTS what it
// could not rewrite (a file where `Text` already means something else, a
// Heading whose level is not a literal, a subclass of a replaced widget) for a
// hand fix. Dry run by default; `--write` applies.
//
//   bun scripts/migrate-text-widgets.mjs [--write] [paths…]

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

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

/** The old widget files, by the class they exported. */
const OLD_FILES = new Map([
  ["Label", "label.ts"],
  ["Paragraph", "paragraph.ts"],
  ["Span", "span.ts"],
  ["Bold", "bold.ts"],
  ["InlineCode", "inline-code.ts"],
  ["CodeBlock", "code-block.ts"],
  ["FieldLabel", "field-label.ts"],
  ["Legend", "legend.ts"],
  ["SectionHeader", "section-header.ts"],
  ["Heading", "heading.ts"],
  ["InlineText", "inline-text.ts"],
]);
const OLD_FILE_RE = new RegExp(
  `(^|/)(${[...OLD_FILES.values()].map((f) => f.replace(".", "\\.")).join("|")})$`,
);

const SKIP_DIRS = new Set(["node_modules", "vendor", ".git", "generated", "dist"]);
const CODE_EXT = /\.(ts|tsx|js|mjs)$/;
const TEXT_EXT = /\.(wren|wrench|md)$/;

export function listFiles(roots) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const path = join(dir, name);
      const st = statSync(path);
      if (st.isDirectory()) walk(path);
      else if (CODE_EXT.test(name) || TEXT_EXT.test(name)) out.push(path);
    }
  };
  for (const root of roots) {
    const st = statSync(root);
    if (st.isDirectory()) walk(root);
    else out.push(root);
  }
  return out;
}

/** Whether an import specifier is the toolkit barrel or an old widget file. */
function importKind(specifier) {
  if (/(^|\/)toolkit\.ts$/.test(specifier)) return "toolkit";
  const m = OLD_FILE_RE.exec(specifier);
  return m ? "widget" : null;
}

/**
 * Migrates one TypeScript/JavaScript source. Returns { source, notes } —
 * `source` is the rewritten text (unchanged when nothing applied), `notes`
 * what needs a hand (each a short sentence).
 */
export function migrateCode(path, source) {
  const notes = [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  // local name → replaced class
  const locals = new Map();
  const imports = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings) continue;
    const specifier = statement.moduleSpecifier.text;
    const kind = importKind(specifier);
    if (!kind) continue;
    const bindings = statement.importClause.namedBindings;
    if (!ts.isNamedImports(bindings)) continue;
    const found = [];
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (STYLE_OF.has(imported) || imported === "InlineText") {
        locals.set(element.name.text, imported);
        found.push(element);
      }
    }
    if (found.length) imports.push({ statement, bindings, found, kind, specifier });
  }
  if (!locals.size) return { source, notes };

  // `Text` must be free, or already the toolkit's.
  let textFromToolkit = false;
  let textTaken = false;
  const visitAll = (node, fn) => {
    fn(node);
    ts.forEachChild(node, (child) => visitAll(child, fn));
  };
  for (const { statement, bindings } of imports)
    for (const element of bindings.elements)
      if (
        element.name.text === "Text" &&
        (element.propertyName ?? element.name).text === "Text" &&
        importKind(statement.moduleSpecifier.text)
      )
        textFromToolkit = true;
  visitAll(file, (node) => {
    if (!ts.isIdentifier(node) || node.text !== "Text") return;
    if (ts.isImportSpecifier(node.parent) && textFromToolkit) return;
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return;
    if (
      (ts.isPropertyAssignment(node.parent) || ts.isPropertySignature(node.parent)) &&
      node.parent.name === node
    )
      return;
    if (ts.isQualifiedName(node.parent) && node.parent.right === node) return;
    textTaken = true;
  });
  if (textTaken && !textFromToolkit) {
    notes.push(`${path}: \`Text\` already means something else here; migrate by hand.`);
    return { source, notes };
  }

  const edits = []; // { start, end, text }
  const edit = (start, end, text) => edits.push({ start, end, text });

  // References.
  visitAll(file, (node) => {
    if (!ts.isIdentifier(node)) return;
    const cls = locals.get(node.text);
    if (!cls) return;
    const parent = node.parent;
    if (ts.isImportSpecifier(parent)) return;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
    if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node)
      return;
    if (ts.isQualifiedName(parent) && parent.right === node) return;
    if (ts.isNewExpression(parent) && parent.expression === node) {
      const style = STYLE_OF.get(cls);
      const args = parent.arguments ?? [];
      if (cls === "Heading") {
        const level = args[0];
        if (level && ts.isNumericLiteral(level) && /^[1-6]$/.test(level.text)) {
          const rest = args.slice(1);
          const argText = rest.map((a) => source.slice(a.getStart(), a.end)).join(", ");
          edit(parent.getStart(), parent.end, `new Text(${argText}).style("heading${level.text}")`);
        } else if (!level) {
          edit(parent.getStart(), parent.end, `new Text().style("heading2")`);
        } else {
          edit(node.getStart(), node.end, "Text");
          notes.push(
            `${path}:${line(file, node)}: Heading level is not a literal; set .style("heading<n>") by hand.`,
          );
        }
        return;
      }
      edit(node.getStart(), node.end, "Text");
      if (style) edit(parent.end, parent.end, `${parent.arguments ? "" : "()"}.style("${style}")`);
      else if (!parent.arguments) edit(parent.end, parent.end, "()");
      return;
    }
    edit(node.getStart(), node.end, "Text");
    if (ts.isExpressionWithTypeArguments(parent) && cls !== "Label" && cls !== "Paragraph")
      notes.push(
        `${path}:${line(file, node)}: extends ${cls}; give the subclass .style("${STYLE_OF.get(cls)}") in its constructor.`,
      );
  });

  // Imports: drop the old names, add `Text` once (to the first toolkit import,
  // else by pointing the first old-widget import at text.ts).
  let added = textFromToolkit;
  for (const { statement, bindings, found, kind, specifier } of imports) {
    const keep = bindings.elements.filter((e) => !found.includes(e));
    const names = keep.map((e) => source.slice(e.getStart(), e.end));
    const typeOnly = statement.importClause.isTypeOnly ? "type " : "";
    let moduleSpecifier = specifier;
    if (!added) {
      // A type-only old import stays type-only: `import type { Label }`.
      names.push("Text");
      added = true;
      if (kind === "widget") moduleSpecifier = specifier.replace(OLD_FILE_RE, "$1text.ts");
    } else if (kind === "widget" && !names.length) {
      edit(statement.getFullStart(), statement.end, "");
      continue;
    } else if (kind === "widget") {
      moduleSpecifier = specifier.replace(OLD_FILE_RE, "$1text.ts");
    }
    const unique = [...new Set(names)];
    const multiline = source.slice(statement.getStart(), statement.end).includes("\n");
    const list = multiline ? `{\n  ${unique.join(",\n  ")},\n}` : `{ ${unique.join(", ")} }`;
    const defaultImport = statement.importClause.name
      ? `${statement.importClause.name.text}, `
      : "";
    const quote = source[statement.moduleSpecifier.getStart()];
    edit(
      statement.getStart(),
      statement.end,
      `import ${typeOnly}${defaultImport}${list} from ${quote}${moduleSpecifier}${quote};`,
    );
  }
  return { source: apply(source, edits), notes };
}

function line(file, node) {
  return file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}

function apply(source, edits) {
  // Insertions at the same position apply in the order they were added;
  // a replacement that spans a position wins over insertions inside it.
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = source;
  let lastStart = Infinity;
  for (const e of edits) {
    if (e.end > lastStart) continue; // inside an already replaced span
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    lastStart = e.start;
  }
  return out;
}

/** A Wren `X.new(args)` becomes `Text.new(args).style("…")`. */
export function migrateWren(source) {
  let out = source;
  for (const [cls, style] of STYLE_OF) {
    // A literal `\n` in a TypeScript string is a line break in the Wren.
    const re = new RegExp(`(?:(?<![A-Za-z0-9_$.])|(?<=\\\\n))${cls}\\.new\\(`, "g");
    let m;
    while ((m = re.exec(out))) {
      const open = m.index + m[0].length - 1;
      const close = matchParen(out, open);
      if (close < 0) break;
      let args = out.slice(open + 1, close);
      let replacement;
      if (cls === "Heading") {
        const lm = /^\s*([1-6])\s*(?:,\s*)?/.exec(args);
        const level = lm ? lm[1] : "2";
        if (lm) args = args.slice(lm[0].length);
        replacement = `Text.new(${args}).style("heading${level}")`;
      } else replacement = `Text.new(${args})${style ? `.style("${style}")` : ""}`;
      out = out.slice(0, m.index) + replacement + out.slice(close + 1);
      re.lastIndex = m.index + replacement.length;
    }
  }
  // `import "gui/toolkit" for A, Label, B` → names replaced by Text, once.
  out = out.replace(/(import "gui\/toolkit" for )([A-Za-z_][A-Za-z_0-9, ]*)/g, (_, head, list) => {
    const names = list.split(",").map((n) => n.trim());
    const next = [];
    for (const n of names) {
      const name = STYLE_OF.has(n) ? "Text" : n;
      if (!next.includes(name)) next.push(name);
    }
    return head + next.join(", ");
  });
  // Type annotations and `is` checks on a replaced class.
  const classes = [...STYLE_OF.keys()].join("|");
  // `e as Label`, `x is Label`, `Button or Label`, `List(of Label)` — but not
  // a TypeScript import alias (`SkiaParagraph as Paragraph`), whose left side
  // is a PascalCase name.
  out = out
    .replace(new RegExp(`(?<![A-Z][A-Za-z0-9_]* )\\bas (${classes})\\b`, "g"), "as Text")
    .replace(new RegExp(`\\b(is|or|of) (${classes})\\b`, "g"), "$1 Text");
  return out;
}

function matchParen(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

/** A `.wrench` form: `type: Label` rows become `type: Text`; Wren code inside
 *  it migrates like any Wren. */
export function migrateWrench(source) {
  return migrateWren(
    source.replace(
      /^(\s+type: )(Label|Paragraph|Span|Bold|InlineCode|CodeBlock|FieldLabel|Legend|SectionHeader|Heading)$/gm,
      "$1Text",
    ),
  );
}

/** Where Wrench names control TYPES as strings: `addControl(doc, "Label")`,
 *  `type: "Label"`, and the name stems they make (`label1`). */
const WRENCH_TYPE_STRINGS = [
  "sdk/wren/runtime/",
  "apps/wrench/",
  "sdk/wren/gen/designer.test.ts",
  "sdk/wren/language/annotations.test.ts",
];

/** TypeScript examples inside JSDoc (```ts fences): comments the AST pass
 *  never sees. Lines of a doc comment only. */
export function migrateDocExamples(source) {
  return source
    .split("\n")
    .map((line) => {
      if (!/^\s*\*/.test(line)) return line;
      let out = line.replace(/import \{([^}]*)\} from ("[^"]*toolkit\.ts")/g, (_, list, from) => {
        const names = list
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean);
        const next = [];
        for (const n of names) {
          const name = STYLE_OF.has(n) ? "Text" : n;
          if (!next.includes(name)) next.push(name);
        }
        return `import { ${next.join(", ")} } from ${from}`;
      });
      for (const [cls, style] of STYLE_OF) {
        const re = new RegExp(`\\bnew ${cls}\\(`, "g");
        let m;
        while ((m = re.exec(out))) {
          const open = m.index + m[0].length - 1;
          const close = matchParen(out, open);
          if (close < 0) break;
          let args = out.slice(open + 1, close);
          let replacement;
          if (cls === "Heading") {
            const lm = /^\s*([1-6])\s*(?:,\s*)?/.exec(args);
            const level = lm ? lm[1] : "2";
            if (lm) args = args.slice(lm[0].length);
            replacement = `new Text(${args}).style("heading${level}")`;
          } else replacement = `new Text(${args})${style ? `.style("${style}")` : ""}`;
          out = out.slice(0, m.index) + replacement + out.slice(close + 1);
          re.lastIndex = m.index + replacement.length;
        }
      }
      return out;
    })
    .join("\n");
}

export function migrateFile(path, source) {
  if (CODE_EXT.test(path)) {
    const result = migrateCode(path, migrateDocExamples(source));
    // Wren embedded in strings (tests, docs, the new-project template).
    let out = migrateWren(result.source);
    if (WRENCH_TYPE_STRINGS.some((scope) => path.startsWith(scope)))
      out = out.replace(/"Label"/g, '"Text"').replace(/\blabel(\d+)(?![a-z\d])/g, "text$1");
    return { source: out, notes: result.notes };
  }
  if (path.endsWith(".wrench")) return { source: migrateWrench(source), notes: [] };
  return { source: migrateWren(source), notes: [] };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const roots = args.filter((a) => a !== "--write");
  const root = resolve(import.meta.dirname, "..");
  const paths = listFiles(
    (roots.length ? roots : ["apps", "shell", "sdk", "scripts", "docs"]).map((r) =>
      resolve(root, r),
    ),
  ).filter((p) => !p.endsWith("scripts/migrate-text-widgets.mjs"));
  let changed = 0;
  const notes = [];
  for (const path of paths) {
    const source = readFileSync(path, "utf8");
    const rel = relative(root, path);
    const result = migrateFile(rel, source);
    notes.push(...result.notes);
    if (result.source !== source) {
      changed++;
      if (write) writeFileSync(path, result.source);
      else console.log(`would change ${rel}`);
    }
  }
  for (const note of notes) console.log(`NOTE ${note}`);
  console.log(`${write ? "changed" : "would change"} ${changed} files; ${notes.length} notes`);
}
