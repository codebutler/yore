// The toolkit-consolidation codemod engine: several widgets become one with
// a setting. A spec names the target class and, for each replaced class, how
// its constructor arguments become the target's plus a fluent chain
// (`.style("inline")`, `.look("tool").iconName(…)`). The engine rewrites
// TypeScript/JavaScript by AST (typescript-api locates the tokens; text edits
// keep everything else as it was), Wren/.wrench/Markdown and Wren embedded in
// TypeScript strings by pattern, JSDoc ```ts examples line by line, and the
// Wrench scope where a control TYPE is a string — and REPORTS what it could
// not rewrite (a file where the target name already means something else, a
// subclass of a replaced widget, a constructor it cannot read) for a hand fix.
//
// A spec:
//   target: "Text"                     the class every replaced one becomes
//   targetFile: "text.ts"              its widget file (sibling imports)
//   targetModule: "gui/toolkit"        its Wren module
//   classes: Map<name, { file?, rewrite(args, ctx) → { args, chain } | null }>
//     `args` are the constructor's argument texts; `ctx.literal(i)` says
//     whether argument i is a numeric literal (AST path only; null elsewhere).
//     A null result keeps the arguments and adds a note.
//   extendsChain?(name) → string | null  what a subclass must add by hand
//   wrenchTypes?: Map<oldType, newType>  Wrench control-type strings
//   wrenchStems?: Map<oldStem, newStem>  their default name stems (label1)
//   wrenchScope?: string[]               path prefixes where those apply
//   renames?: Map<old, new>              whole-word identifier renames (type aliases)

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * @typedef {{ literal(index: number): boolean | null }} RewriteContext
 * @typedef {{ args: string, chain?: string }} RewriteResult
 * @typedef {{ file?: string, rewrite(args: string[], context: RewriteContext): RewriteResult | null }} MigrationClass
 * @typedef {{ target: string, targetFile: string, targetModule?: string,
 * classes: Map<string, MigrationClass>, extendsChain?(name: string): string | null,
 * wrenchTypes?: Map<string, string>, wrenchStems?: Map<string, string>,
 * wrenchScope?: string[], renames?: Map<string, string>,
 * wrenchBlock?(type: string, lines: string[]): string[] }} MigrationSpec
 * @typedef {{ start: number, end: number, text: string }} TextEdit
 */

const SKIP_DIRS = new Set(["node_modules", "vendor", ".git", "generated", "dist"]);
export const CODE_EXT = /\.(ts|tsx|js|mjs)$/;
const TEXT_EXT = /\.(wren|wrench|md)$/;

/** @param {string[]} roots */
export function listFiles(roots) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} dir */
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

/** Splits an argument list at its top-level commas. */
/** @param {string} text */
export function splitArgs(text) {
  /** @type {string[]} */
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = text.slice(start).trim();
  if (last || out.length) out.push(last);
  return out.filter((a, i, all) => a !== "" || i < all.length - 1);
}

/** @param {string} text @param {number} open */
export function matchParen(text, open) {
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

/** @param {ts.SourceFile} file @param {ts.Node} node */
function line(file, node) {
  return file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}

/** @param {string} source @param {TextEdit[]} edits */
function apply(source, edits) {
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

/** Marks an import line the rewrite removed, line break included. */
const GONE = "\u0000";

/** @param {MigrationSpec} spec */
export function createMigration(spec) {
  const { target, targetFile, targetModule = "gui/toolkit", classes } = spec;
  const oldFiles = new Map(
    [...classes].flatMap(([name, entry]) => (entry.file ? [[name, entry.file]] : [])),
  );
  const OLD_FILE_RE = oldFiles.size
    ? new RegExp(
        `(^|/)(${[...oldFiles.values()].map(/** @param {string} f */ (f) => f.replace(".", "\\.")).join("|")})$`,
      )
    : null;
  const names = [...classes.keys()];
  const classAlt = names.join("|");

  /** @param {string} specifier */
  function importKind(specifier) {
    if (/(^|\/)toolkit\.ts$/.test(specifier)) return "toolkit";
    // The target's own widget file: `import { Button } from "./button.ts"`.
    if (specifier.endsWith(`/${targetFile}`)) return "toolkit";
    return OLD_FILE_RE?.test(specifier) ? "widget" : null;
  }

  /** `new Old(args)` → the target's constructor plus its chain. */
  /** @param {string} cls @param {string[]} argTexts @param {RewriteContext} ctx */
  function constructorText(cls, argTexts, ctx = { literal: () => null }) {
    const entry = classes.get(cls);
    if (!entry) throw new Error(`Unknown migration class: ${cls}`);
    const result = entry.rewrite(argTexts, ctx);
    if (!result) return null;
    return { args: result.args, chain: result.chain ?? "" };
  }

  /** @param {string} path @param {string} original */
  function migrateCode(path, original) {
    /** @type {string[]} */
    const notes = [];
    const source = renameWords(original);
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    /** @type {Map<string, string>} */
    const locals = new Map();
    /** @type {{ statement: ts.ImportDeclaration, bindings: ts.NamedImports, found: ts.ImportSpecifier[], kind: string, specifier: string }[]} */
    const imports = [];
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings) continue;
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const specifier = statement.moduleSpecifier.text;
      const kind = importKind(specifier);
      if (!kind) continue;
      const bindings = statement.importClause.namedBindings;
      if (!ts.isNamedImports(bindings)) continue;
      const found = [];
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (classes.has(imported)) {
          locals.set(element.name.text, imported);
          found.push(element);
        }
      }
      if (found.length) imports.push({ statement, bindings, found, kind, specifier });
    }
    if (!locals.size) return { source, notes };

    let targetFromToolkit = false;
    const usage = { targetTaken: false };
    /** @param {ts.Node} node @param {(node: ts.Node) => void} fn @returns {void} */
    const visitAll = (node, fn) => {
      fn(node);
      ts.forEachChild(node, (child) => {
        visitAll(child, fn);
      });
    };
    for (const { statement, bindings } of imports)
      for (const element of bindings.elements)
        if (
          element.name.text === target &&
          (element.propertyName ?? element.name).text === target &&
          ts.isStringLiteral(statement.moduleSpecifier) &&
          importKind(statement.moduleSpecifier.text)
        )
          targetFromToolkit = true;
    // The target may already be imported from the toolkit by another statement.
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings) continue;
      const bindings = statement.importClause.namedBindings;
      if (
        !ts.isNamedImports(bindings) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !importKind(statement.moduleSpecifier.text)
      )
        continue;
      for (const element of bindings.elements)
        if (element.name.text === target && (element.propertyName ?? element.name).text === target)
          targetFromToolkit = true;
    }
    visitAll(file, (node) => {
      if (!ts.isIdentifier(node) || node.text !== target) return;
      if (ts.isImportSpecifier(node.parent) && targetFromToolkit) return;
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return;
      if (
        (ts.isPropertyAssignment(node.parent) || ts.isPropertySignature(node.parent)) &&
        node.parent.name === node
      )
        return;
      if (ts.isQualifiedName(node.parent) && node.parent.right === node) return;
      usage.targetTaken = true;
    });
    if (usage.targetTaken && !targetFromToolkit) {
      notes.push(`${path}: \`${target}\` already means something else here; migrate by hand.`);
      return { source, notes };
    }

    /** @type {TextEdit[]} */
    const edits = [];
    /** @param {number} start @param {number} end @param {string} text */
    const edit = (start, end, text) => {
      edits.push({ start, end, text });
    };

    visitAll(file, (node) => {
      if (!ts.isIdentifier(node)) return;
      const cls = locals.get(node.text);
      if (!cls) return;
      const parent = node.parent;
      if (ts.isImportSpecifier(parent)) return;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
      if (
        (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) &&
        parent.name === node
      )
        return;
      if (ts.isQualifiedName(parent) && parent.right === node) return;
      if (ts.isNewExpression(parent) && parent.expression === node) {
        const args = parent.arguments ?? [];
        const texts = args.map((a) => source.slice(a.getStart(), a.end));
        const made = constructorText(cls, texts, {
          literal: (i) => (args[i] ? ts.isNumericLiteral(args[i]) : null),
        });
        if (!made) {
          edit(node.getStart(), node.end, target);
          notes.push(
            `${path}:${String(line(file, node))}: new ${cls}(…) could not be rewritten; finish it by hand.`,
          );
          return;
        }
        const typeArgs = parent.typeArguments
          ? source.slice(parent.typeArguments.pos - 1, parent.typeArguments.end + 1)
          : "";
        edit(parent.getStart(), parent.end, `new ${target}${typeArgs}(${made.args})${made.chain}`);
        return;
      }
      edit(node.getStart(), node.end, target);
      if (ts.isExpressionWithTypeArguments(parent)) {
        const chain = spec.extendsChain?.(cls) ?? null;
        if (chain)
          notes.push(
            `${path}:${String(line(file, node))}: extends ${cls}; give the subclass ${chain} in its constructor.`,
          );
      }
    });

    let added = targetFromToolkit;
    for (const { statement, bindings, found, kind, specifier } of imports) {
      const keep = bindings.elements.filter((e) => !found.includes(e));
      const kept = keep.map((e) => source.slice(e.getStart(), e.end));
      const typeOnly =
        statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ? "type " : "";
      let moduleSpecifier = specifier;
      if (!added) {
        kept.push(target);
        added = true;
        if (kind === "widget" && OLD_FILE_RE)
          moduleSpecifier = specifier.replace(OLD_FILE_RE, `$1${targetFile}`);
      } else if (kind === "widget" && !kept.length) {
        edit(statement.getFullStart(), statement.end, "");
        continue;
      } else if (kind === "widget" && OLD_FILE_RE) {
        moduleSpecifier = specifier.replace(OLD_FILE_RE, `$1${targetFile}`);
      }
      const unique = [...new Set(kept)];
      const multiline = source.slice(statement.getStart(), statement.end).includes("\n");
      const list = multiline ? `{\n  ${unique.join(",\n  ")},\n}` : `{ ${unique.join(", ")} }`;
      const defaultImport = statement.importClause?.name
        ? `${statement.importClause.name.text}, `
        : "";
      const quote = source[statement.moduleSpecifier.getStart()];
      edit(
        statement.getStart(),
        statement.end,
        `import ${typeOnly}${defaultImport}${list} from ${String(quote)}${moduleSpecifier}${String(quote)};`,
      );
    }
    return { source: apply(source, edits), notes };
  }

  /** `Old.new(args)` in Wren (also inside TypeScript strings). */
  /** @param {string} source */
  function rewriteWrenNews(source) {
    let out = source;
    for (const cls of names) {
      // A literal `\n` in a TypeScript string is a line break in the Wren.
      const re = new RegExp(`(?:(?<![A-Za-z0-9_$.])|(?<=\\\\n))${cls}\\.new\\(`, "g");
      let m;
      while ((m = re.exec(out))) {
        const open = m.index + m[0].length - 1;
        const close = matchParen(out, open);
        if (close < 0) break;
        const made = constructorText(cls, splitArgs(out.slice(open + 1, close)));
        // A constructor the spec cannot read (a heading's level in a
        // variable) keeps its old name, so the Wren compiler reports it
        // instead of a silently wrong rewrite.
        if (!made) {
          re.lastIndex = close + 1;
          continue;
        }
        const replacement = `${target}.new(${made.args})${made.chain}`;
        out = out.slice(0, m.index) + replacement + out.slice(close + 1);
        re.lastIndex = m.index + replacement.length;
      }
    }
    return out;
  }

  /** `import "gui/x" for A, Old, B`: the old names leave; the target joins
   *  its own module's import (added after this one when there is none). A
   *  line may be a JSDoc line (` * import …`) or Wren inside a string
   *  (`'import … for A, B\\n'`): the newline before it is reused as written. */
  /** @param {string} source */
  function rewriteWrenImports(source) {
    const IMPORT =
      /(^|\n|\\n|["'`])([ \t]*(?:\* )?)import "([a-z/-]+)" for ([A-Za-z_][A-Za-z_0-9, ]*?)(?=\n|\\n|$|["'`])/g;
    const targetRe = new RegExp(`import "${targetModule}" for `);
    const hasTargetImport = targetRe.test(source);
    const importsNeeded = { target: false };
    let out = source.replace(
      IMPORT,
      /** @param {string} all @param {string} nl @param {string} indent @param {string} module @param {string} list */ (
        all,
        nl,
        indent,
        module,
        list,
      ) => {
        const items = list.split(",").map(/** @param {string} n */ (n) => n.trim());
        /** @type {string[]} */
        const next = [];
        let removed = false;
        for (const n of items) {
          if (classes.has(n)) {
            removed = true;
            if (module === targetModule && !next.includes(target)) next.push(target);
            continue;
          }
          if (!next.includes(n)) next.push(n);
        }
        if (!removed) return all;
        if (next.length) {
          if (module !== targetModule) importsNeeded.target = true;
          return `${nl}${indent}import "${module}" for ${next.join(", ")}`;
        }
        // Nothing left: the target's import takes this line, unless the
        // program already imports from the target's module.
        if (hasTargetImport) {
          importsNeeded.target = true;
          return `${nl}${GONE}`;
        }
        return `${nl}${indent}import "${targetModule}" for ${target}`;
      },
    );
    if (importsNeeded.target) {
      const existing = new RegExp(
        `((^|\\n|\\\\n|["'\`])[ \\t]*(?:\\* )?import "${targetModule}" for )([A-Za-z_][A-Za-z_0-9, ]*?)(?=\\n|\\\\n|$|["'\`])`,
      );
      if (existing.test(out)) {
        out = out.replace(
          existing,
          /** @param {string} all @param {string} head @param {string} _nl @param {string} list */ (
            all,
            head,
            _nl,
            list,
          ) => {
            const items = list.split(",").map(/** @param {string} n */ (n) => n.trim());
            if (!items.includes(target)) items.push(target);
            return `${head}${items.join(", ")}`;
          },
        );
      } else {
        // After the last import, with the newline that import was written with.
        const imports = [
          ...out.matchAll(
            /(^|\n|\\n|["'`])([ \t]*(?:\* )?)import "[a-z/-]+" for [A-Za-z_][A-Za-z_0-9, ]*?(?=\n|\\n|$|["'`])/g,
          ),
        ];
        const last = imports.at(-1);
        if (last) {
          const at = last.index + last[0].length;
          const nl = last[1] === "\n" || last[1] === "" ? "\n" : "\\n";
          out = `${out.slice(0, at)}${nl}${String(last[2])}import "${targetModule}" for ${target}${out.slice(at)}`;
        }
      }
    }
    // An import that vanished takes its line break with it.
    return out
      .split(GONE + "\\n")
      .join("")
      .split(GONE + "\n")
      .join("")
      .split(GONE)
      .join("");
  }

  /** @param {string} source */
  function migrateWren(source) {
    let out = rewriteWrenNews(source);
    out = rewriteWrenImports(out);
    // `e as Old`, `x is Old`, `Button or Old`, `List(of Old)` — but not a
    // TypeScript import alias (`SkiaParagraph as Paragraph`), whose left
    // side is a PascalCase name.
    out = out
      .replace(new RegExp(`(?<![A-Z][A-Za-z0-9_]* )\\bas (${classAlt})\\b`, "g"), `as ${target}`)
      .replace(new RegExp(`\\b(is|or|of) (${classAlt})\\b`, "g"), `$1 ${target}`);
    return out;
  }

  /** A `.wrench` form's control blocks (`- id:` … up to the next sibling
   *  key): the type line is renamed, and `spec.wrenchBlock(type, lines)` may
   *  rewrite the block (add a `props:` value for a merged setting). */
  /** @param {string} source */
  function migrateWrench(source) {
    const types = spec.wrenchTypes ?? new Map(names.map((n) => [n, target]));
    /** @param {string} text */
    const renameType = (text) =>
      text.replace(
        /^(\s+type: )([A-Za-z]+)$/,
        /** @param {string} all @param {string} head @param {string} type */ (all, head, type) => {
          const replacement = types.get(type);
          return replacement === undefined ? all : `${head}${replacement}`;
        },
      );
    // Blocks nest (a form's `- id:` holds its controls' `- id:`s): the body
    // of each block is processed first, then the block's own type line —
    // the first `type:` at the block's key indent.
    /** @param {string[]} lines @param {number} depth @returns {string[]} */
    const process = (lines, depth = 0) => {
      /** @type {string[]} */
      const out = [];
      let i = 0;
      while (i < lines.length) {
        const start = /^(\s*)- id: /.exec(lines[i]);
        if (!start) {
          // A block's own type line is the block's; a stray one (a fragment
          // outside any block) is renamed here.
          out.push(depth === 0 ? renameType(lines[i]) : lines[i]);
          i++;
          continue;
        }
        const indent = start[1].length;
        let end = i + 1;
        while (end < lines.length && (lines[end].trim() === "" || lineIndent(lines[end]) > indent))
          end++;
        let block = [lines[i], ...process(lines.slice(i + 1, end), depth + 1)];
        const keyIndent = indent + 2;
        const typeAt = block.findIndex(
          (l) => lineIndent(l) === keyIndent && /^\s*type: [A-Za-z]+$/.test(l),
        );
        const type = typeAt >= 0 ? /type: ([A-Za-z]+)$/.exec(block[typeAt])?.[1] : null;
        const replacement = type ? types.get(type) : undefined;
        if (type && replacement !== undefined) {
          block[typeAt] = block[typeAt].replace(/type: [A-Za-z]+$/, `type: ${replacement}`);
          if (spec.wrenchBlock) block = spec.wrenchBlock(type, block);
        }
        out.push(...block);
        i = end;
      }
      return out;
    };
    return migrateWren(process(source.split("\n")).join("\n"));
  }

  /** @param {string} text */
  function lineIndent(text) {
    return /^(\s*)/.exec(text)?.[1].length ?? 0;
  }

  /** Adds `key: value` under a control block's `props:` (made when absent). */
  /** @param {string[]} block @param {string} key @param {string} value */
  function withProp(block, key, value) {
    const keyIndent = lineIndent(block[0]) + 2;
    const propsAt = block.findIndex((l) => lineIndent(l) === keyIndent && /^\s*props:\s*$/.test(l));
    const line = `${" ".repeat(keyIndent + 2)}${key}: ${value}`;
    if (propsAt >= 0) return [...block.slice(0, propsAt + 1), line, ...block.slice(propsAt + 1)];
    // After the last plain key of the block (before any nested list).
    // After the block's own keys (before any nested list, which is deeper).
    let at = 1;
    while (at < block.length && lineIndent(block[at]) === keyIndent && !/^\s*- /.test(block[at]))
      at++;
    return [...block.slice(0, at), `${" ".repeat(keyIndent)}props:`, line, ...block.slice(at)];
  }
  withProp.lineIndent = lineIndent;

  /** TypeScript examples inside JSDoc (```ts fences): lines of a doc comment. */
  /** @param {string} source */
  function migrateDocExamples(source) {
    return source
      .split("\n")
      .map(
        /** @param {string} text */ (text) => {
          if (!/^\s*\*/.test(text)) return text;
          let out = text.replace(
            /import \{([^}]*)\} from ("[^"]*toolkit\.ts")/g,
            /** @param {string} _ @param {string} list @param {string} from */ (_, list, from) => {
              const items = list
                .split(",")
                .map(/** @param {string} n */ (n) => n.trim())
                .filter(Boolean);
              /** @type {string[]} */
              const next = [];
              for (const n of items) {
                const name = classes.has(n) ? target : n;
                if (!next.includes(name)) next.push(name);
              }
              return `import { ${next.join(", ")} } from ${from}`;
            },
          );
          for (const cls of names) {
            const re = new RegExp(`\\bnew ${cls}\\(`, "g");
            let m;
            while ((m = re.exec(out))) {
              const open = m.index + m[0].length - 1;
              const close = matchParen(out, open);
              if (close < 0) break;
              const made = constructorText(cls, splitArgs(out.slice(open + 1, close)));
              if (!made) {
                re.lastIndex = close + 1;
                continue;
              }
              const replacement = `new ${target}(${made.args})${made.chain}`;
              out = out.slice(0, m.index) + replacement + out.slice(close + 1);
              re.lastIndex = m.index + replacement.length;
            }
          }
          return out;
        },
      )
      .join("\n");
  }

  /** Plain identifier renames (a type alias that followed its widget):
   *  whole words, everywhere in a code file. */
  /** @param {string} source */
  function renameWords(source) {
    let out = source;
    for (const [from, to] of spec.renames ?? [])
      out = out.replace(new RegExp(`\\b${from}\\b`, "g"), to);
    return out;
  }

  /** @param {string} path @param {string} source */
  function migrateFile(path, source) {
    if (CODE_EXT.test(path)) {
      const result = migrateCode(path, migrateDocExamples(source));
      let out = migrateWren(result.source);
      if ((spec.wrenchScope ?? []).some((scope) => path.startsWith(scope))) {
        const types = spec.wrenchTypes ?? new Map(names.map((n) => [n, target]));
        for (const [from, to] of types) out = out.replaceAll(`"${from}"`, `"${to}"`);
        for (const [from, to] of spec.wrenchStems ?? [])
          out = out.replace(new RegExp(`\\b${from}(\\d+)(?![a-z\\d])`, "g"), `${to}$1`);
      }
      return { source: out, notes: result.notes };
    }
    if (path.endsWith(".wrench")) return { source: migrateWrench(renameWords(source)), notes: [] };
    return { source: migrateWren(renameWords(source)), notes: [] };
  }

  /** @param {string[]} argv @param {string} scriptName */
  function run(argv, scriptName) {
    const write = argv.includes("--write");
    const roots = argv.filter((a) => a !== "--write");
    const root = resolve(import.meta.dirname, "..");
    const paths = listFiles(
      (roots.length ? roots : ["apps", "shell", "sdk", "scripts", "docs"]).map((r) =>
        resolve(root, r),
      ),
    ).filter(
      /** @param {string} p */ (p) =>
        !p.endsWith(scriptName) &&
        !p.endsWith("scripts/migrate-widgets-lib.mjs") &&
        // A spec's own test holds pre-migration inputs on purpose.
        !/scripts\/migrate-[a-z]+-widgets\.test\.js$/.test(p),
    );
    let changed = 0;
    /** @type {string[]} */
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
    console.log(
      `${write ? "changed" : "would change"} ${String(changed)} files; ${String(notes.length)} notes`,
    );
  }

  return {
    migrateCode,
    migrateWren,
    migrateWrench,
    migrateDocExamples,
    migrateFile,
    run,
    withProp,
  };
}
