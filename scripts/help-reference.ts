// Builds Help's unified API reference catalog (apps/help/reference-catalog.ts)
// from source: every public module of the SDK tree read with the TypeScript 6
// compiler API (`typescript-api`, the same the Wren bindings generator uses),
// each export and member joined with its Wren spelling from
//   - the bindings generator's IR (sdk/wren/gen/program.ts): which TypeScript
//     name each generated Wren class and member comes from, and
//   - the generated descriptors (sdk/wren/generated/, via bindingSignatures):
//     the Wren display and typed signatures docs/wren/SIGNATURES.md lists,
//   - the hand-written Wren library (sdk/std/*.wren, sdk/wren/stdlib/*.wren)
//     with its authored pages under docs/wren/desktop/.
// Nothing is hand-listed that the source already knows, so a member the G1
// work adds to a generated binding appears the next time the catalog is
// built. A member only one language has is kept, marked by the other side
// being null. scripts/build-help-index.mjs writes the result.

import ts from "typescript-api";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { findTaggedModules, readProgram } from "../sdk/wren/gen/program.ts";
import {
  AFTER_RELEASE,
  NOT_GENERATED,
  TS_ONLY,
  type NotGenerated,
} from "../sdk/wren/gen/not-generated.ts";
import { appOfServiceFile, wrenModulePath } from "../sdk/wren/gen/module-path.ts";
import type { ClassIR, ProgramIR } from "../sdk/wren/gen/ir.ts";
import { GENERATED_MODULES } from "../sdk/wren/generated/index.ts";
import { bindingSignatures, type BindingSignature } from "../sdk/wren/bindings/signatures.ts";
import {
  DESKTOP_CLASSES,
  HAND_WRITTEN_TWINS,
  classDocPath,
  parseClassDoc,
  parseWrenClasses,
  type ClassDoc,
  type WrenClass,
  type WrenMember,
} from "../sdk/wren/reference.ts";
import {
  REFERENCE_VERSION,
  type RefArea,
  type NotInWren,
  type RefClass,
  type RefClassKind,
  type RefMember,
  type RefMemberKind,
  type RefModule,
  type ReferenceCatalog,
  withFallbackExamples,
} from "../apps/help/reference-catalog.ts";

/** The areas of the tree, in the order Help shows them. */
export const AREAS: readonly { id: string; label: string; blurb: string }[] = [
  {
    id: "std",
    label: "Standard library",
    blurb: "Pure values and helpers: colours, time, signals, fonts, text search.",
  },
  { id: "gui", label: "Toolkit", blurb: "Widgets, views, menus and styled text." },
  {
    id: "system",
    label: "System services",
    blurb: "One per machine, always on: files, windows, dialogs, the bus, identity, prefs.",
  },
  {
    id: "net",
    label: "Network objects",
    blurb: "Connections a program opens and closes: YoreLink sessions, chat rooms, sockets.",
  },
  {
    id: "lib",
    label: "Libraries",
    blurb: "Other objects a program creates and disposes: history, card decks, engine hosts.",
  },
  {
    id: "wren",
    label: "Wren",
    blurb: "The Wren runtime's own library and the tooling a program may import.",
  },
  {
    // Named for the library it reimplements, so `import "wren-testie/testie"`
    // runs as written in wren-testie's own projects.
    id: "wren-testie",
    label: "Testing",
    blurb: "Test suites and expectations, compatible with wren-testie.",
  },
  {
    // apps/<id>/wren.ts: what an app publishes to programs (`import "atlas"
    // for Atlas`). Listed as `apps/<id>`; imported by the app's id.
    id: "apps",
    label: "App services",
    blurb: "What apps publish to programs, imported by the app's id.",
  },
];

/** The sdk/wren modules a program may import (scripts/check-public-imports.mjs's
 *  PUBLIC_WREN, less Wrench's run-time host, which is app code). */
const WREN_TOOLING = /^sdk\/wren\/(index|outline|diagnostics|language\/[\w-]+)\.ts$/;

const FORMAT =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  ts.TypeFormatFlags.WriteArrayAsGenericType;

/** Every public module file under `root` (repo-relative), sorted. */
export function publicModules(root: string): string[] {
  const out: string[] = [];
  for (const area of ["std", "gui", "system", "net", "lib", "wren"]) {
    for (const full of ts.sys.readDirectory(join(root, "sdk", area), [".ts"])) {
      const rel = full.slice(root.length + 1).replaceAll("\\", "/");
      if (/\.test\.ts$|\.d\.ts$|\.typecheck\.ts$/.test(rel)) continue;
      if (rel.split("/").slice(0, -1).includes("internal")) continue;
      if (/(^|\/)(generated|vendor)\//.test(rel)) continue;
      if (area === "wren" && !WREN_TOOLING.test(rel)) continue;
      out.push(rel);
    }
  }
  return out.sort();
}

// ── Text helpers ────────────────────────────────────────────────────────

/** First sentence, one line. */
export function firstSentence(text: string): string {
  const para = (text.split(/\n\s*\n/)[0] ?? "").replace(/\s+/g, " ").trim();
  if (para.startsWith("```")) return "";
  const m = /^(.+?[.!?])(\s|$)/.exec(para);
  return (m?.at(1) ?? para).trim();
}

/** A type or signature string made readable: no `import("…").` prefixes,
 *  one line, capped. */
function tidy(text: string): string {
  const one = text
    .replace(/import\("[^"]*"\)\./g, "")
    .replace(/\s+/g, " ")
    .trim();
  return one.length > 600 ? `${one.slice(0, 597)}…` : one;
}

function stripCommentMarkers(block: string[]): string {
  return block
    .map((l) =>
      l
        .replace(/^\s*\/\*\*?/, "")
        .replace(/\*\/\s*$/, "")
        .replace(/^\s*\*\s?/, "")
        .replace(/^\s*\/\/\s?/, ""),
    )
    .join("\n")
    .trim();
}

/** The comment block at the very top of a file (`//` lines or one block
 *  comment), markers stripped. */
export function fileHeader(source: string): string {
  const lines = source.split("\n");
  let i = 0;
  while (lines.at(i)?.trim() === "" || lines.at(i)?.startsWith("#!")) i++;
  const block: string[] = [];
  if (lines[i]?.trim().startsWith("//")) {
    for (;;) {
      const line = lines.at(i);
      if (line === undefined || !line.trim().startsWith("//")) break;
      block.push(line);
      i++;
    }
  } else if (lines[i]?.trim().startsWith("/*")) {
    while (i < lines.length) {
      const line = lines.at(i);
      if (line === undefined) break;
      block.push(line);
      if (line.includes("*/")) break;
      i++;
    }
  }
  // An old-style header opens with its file's name: "signal.ts — the …".
  return stripJsDocTags(stripCommentMarkers(block)).replace(/^[\w./-]+\.(js|ts)\s*[—:-]\s*/, "");
}

/** Drop `@wren-*` and other generator tags from comment text; keep the
 *  prose and any `@example` fences. */
function stripJsDocTags(text: string): string {
  return text
    .split("\n")
    .filter((l) => !/^\s*@(wren-[\w-]+|example)\b/.test(l))
    .join("\n")
    .trim();
}

// ── The TypeScript side ─────────────────────────────────────────────────

interface TsMember {
  name: string;
  kind: RefMemberKind;
  isStatic: boolean;
  signatures: string[];
  doc: string;
  deprecated?: string;
}

interface TsClass {
  name: string;
  kind: RefClassKind;
  extends: string | null;
  decl: string;
  doc: string;
  members: TsMember[];
  /** Declared with a private constructor: the system makes them. */
  systemMade: boolean;
}

interface TsModule {
  file: string;
  doc: string;
  functions: TsMember[];
  classes: TsClass[];
}

function readTypeScript(root: string, files: readonly string[]): Map<string, TsModule> {
  const config = ts.readConfigFile(join(root, "tsconfig.json"), (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(
    files.map((f) => join(root, f)),
    { ...parsed.options, noEmit: true },
  );
  const checker = program.getTypeChecker();
  const rel = (sf: ts.SourceFile) => sf.fileName.slice(root.length + 1).replaceAll("\\", "/");
  const isPublicFile = (path: string) =>
    /^sdk\/(std|gui|system|net|lib|wren)\//.test(path) &&
    !path.split("/").slice(0, -1).includes("internal") &&
    files.includes(path);

  /** The JSDoc blocks of the file's first statement that describe the
   *  module, not the statement. */
  const moduleDocs = new Set<ts.Node>();
  function moduleDocOf(sf: ts.SourceFile): string {
    const first = sf.statements.at(0);
    const attached = first
      ? ((first as ts.Node & { readonly jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? [])
      : [];
    const tagged = attached.find((d) => d.tags?.some((t) => t.tagName.text === "wren-service"));
    if (tagged) {
      moduleDocs.add(tagged);
      return jsDocText([tagged]);
    }
    // A leading `//` header, or a block comment that is not the first
    // statement's own JSDoc.
    const header = fileHeader(sf.text);
    if (attached.length && sf.text.trimStart().startsWith("/**")) {
      // The first block IS the first statement's JSDoc unless another
      // follows it.
      if (attached.length > 1) {
        const leading = attached.at(0);
        if (leading) {
          moduleDocs.add(leading);
          return jsDocText([leading]);
        }
      }
      return "";
    }
    return header;
  }

  const text = (c: string | ts.NodeArray<ts.JSDocComment> | undefined) =>
    (ts.getTextOfJSDocComment(c) ?? "").trim();

  /** Prose, then @param/@returns as a list, then @example fences. */
  function jsDocText(docs: readonly ts.JSDoc[]): string {
    const prose = docs
      .map((d) => text(d.comment))
      .filter(Boolean)
      .join("\n\n");
    const tags = docs.flatMap((d) => d.tags ?? []);
    const params = tags.filter(ts.isJSDocParameterTag).flatMap((t) => {
      const desc = text(t.comment).replace(/^-\s*/, "");
      return desc ? [`- \`${t.name.getText()}\` — ${desc}`] : [];
    });
    const returns = tags
      .filter((t) => t.tagName.text === "returns" || t.tagName.text === "return")
      .map((t) => text(t.comment))
      .filter(Boolean);
    const examples = tags.filter((t) => t.tagName.text === "example").map((t) => text(t.comment));
    const parts = [prose];
    if (params.length) parts.push(`**Parameters**\n\n${params.join("\n")}`);
    if (returns.length) parts.push(`**Returns** ${returns.join(" ")}`);
    parts.push(...examples);
    return parts.filter(Boolean).join("\n\n");
  }

  function docsOf(node: ts.Node): ts.JSDoc[] {
    return ts
      .getJSDocCommentsAndTags(node)
      .filter((d): d is ts.JSDoc => ts.isJSDoc(d) && !moduleDocs.has(d));
  }

  /** JSDoc, or failing that the `//` comment lines directly above. */
  function docOf(node: ts.Node): { doc: string; deprecated?: string } {
    const docs = docsOf(node);
    const deprecatedTag = docs
      .flatMap((d) => d.tags ?? [])
      .find((t) => t.tagName.text === "deprecated");
    const deprecated = deprecatedTag ? text(deprecatedTag.comment) || "Deprecated." : undefined;
    let doc = jsDocText(docs);
    if (!doc) {
      const sf = node.getSourceFile();
      const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? [];
      const lines = ranges
        .filter((r) => r.kind === ts.SyntaxKind.SingleLineCommentTrivia)
        .map((r) => sf.text.slice(r.pos, r.end));
      // Only the run that ends right above the declaration.
      doc = stripCommentMarkers(lines);
    }
    return { doc, ...(deprecated ? { deprecated } : {}) };
  }

  const isPrivateish = (node: ts.Node, name: string) => {
    const flags = ts.getCombinedModifierFlags(node as ts.Declaration);
    return (
      (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0 ||
      name.startsWith("#") ||
      name.startsWith("_")
    );
  };

  function callSignatures(name: string, type: ts.Type, node: ts.Node, prefix = ""): string[] {
    return checker
      .getSignaturesOfType(type, ts.SignatureKind.Call)
      .map((s) => tidy(`${prefix}${name}${checker.signatureToString(s, node, FORMAT)}`));
  }

  function memberName(m: ts.ClassElement | ts.TypeElement): string | null {
    if (!m.name) return null;
    if (ts.isIdentifier(m.name) || ts.isPrivateIdentifier(m.name)) return m.name.text;
    if (ts.isStringLiteral(m.name)) return m.name.text;
    return m.name.getText();
  }

  function readMembers(
    decl: ts.ClassDeclaration | ts.InterfaceDeclaration,
    className: string,
  ): { members: TsMember[]; systemMade: boolean } {
    const members = new Map<string, TsMember>();
    let systemMade = false;
    const add = (key: string, m: TsMember) => {
      const had = members.get(key);
      if (had) {
        for (const s of m.signatures) if (!had.signatures.includes(s)) had.signatures.push(s);
        if (!had.doc) had.doc = m.doc;
      } else members.set(key, m);
    };
    for (const m of decl.members) {
      if (ts.isConstructorDeclaration(m)) {
        if (isPrivateish(m, "constructor")) {
          systemMade = true;
          continue;
        }
        const sig = checker.getSignatureFromDeclaration(m);
        if (!sig) continue;
        const params = checker.signatureToString(sig, m, FORMAT).replace(/:\s*[^:]*$/, "");
        add("new", {
          name: "constructor",
          kind: "constructor",
          isStatic: true,
          signatures: [tidy(`new ${className}${params}`)],
          ...docOf(m),
        });
        continue;
      }
      if (ts.isClassStaticBlockDeclaration(m) || ts.isIndexSignatureDeclaration(m)) continue;
      const name = memberName(m);
      if (!name || isPrivateish(m, name)) continue;
      const isStatic =
        (ts.getCombinedModifierFlags(m as ts.Declaration) & ts.ModifierFlags.Static) !== 0;
      const key = `${isStatic ? "static " : ""}${name}`;
      const statik = isStatic ? "static " : "";
      const sym = m.name ? checker.getSymbolAtLocation(m.name) : undefined;
      if (ts.isMethodDeclaration(m) || ts.isMethodSignature(m)) {
        const type = sym ? checker.getTypeOfSymbolAtLocation(sym, m) : checker.getTypeAtLocation(m);
        add(key, {
          name,
          kind: "method",
          isStatic,
          signatures: callSignatures(name, type, m, statik),
          ...docOf(m),
        });
      } else if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        const type = sym ? checker.getTypeOfSymbolAtLocation(sym, m) : checker.getTypeAtLocation(m);
        const setter = sym?.declarations?.some(ts.isSetAccessorDeclaration);
        const readonly = setter ? "" : "readonly ";
        add(key, {
          name,
          kind: "property",
          isStatic,
          signatures: [
            tidy(`${statik}${readonly}${name}: ${checker.typeToString(type, m, FORMAT)}`),
          ],
          ...docOf(m),
        });
      } else if (ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) {
        const type = sym ? checker.getTypeOfSymbolAtLocation(sym, m) : checker.getTypeAtLocation(m);
        const flags = ts.getCombinedModifierFlags(m as ts.Declaration);
        const readonly = flags & ts.ModifierFlags.Readonly ? "readonly " : "";
        const optional = m.questionToken ? "?" : "";
        // A property holding a function reads as one.
        const calls = checker.getSignaturesOfType(type, ts.SignatureKind.Call);
        add(key, {
          name,
          kind: decl.kind === ts.SyntaxKind.InterfaceDeclaration ? "field" : "property",
          isStatic,
          signatures: [
            tidy(
              `${statik}${readonly}${name}${optional}: ${String(
                calls.length && !m.type
                  ? callSignatures("", type, m)[0]
                  : checker.typeToString(type, m, FORMAT),
              )}`,
            ),
          ],
          ...docOf(m),
        });
      }
    }
    return { members: [...members.values()], systemMade };
  }

  /** An object type alias's properties, as fields (`FileEntry`'s name,
   *  path, …); none for a primitive or a function type. */
  function aliasFields(decl: ts.TypeAliasDeclaration): TsMember[] {
    const type = checker.getTypeAtLocation(decl);
    // A union of records (FileEntry, Length) reads as its variants' fields.
    const parts = type.isUnion() ? type.types : [type];
    if (!parts.every((t) => t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return [];
    if (checker.getSignaturesOfType(type, ts.SignatureKind.Call).length) return [];
    // Every variant's fields once each: the shared ones alone would leave
    // `Length`'s calculation fields out.
    const props = new Map<string, ts.Symbol>();
    for (const part of parts)
      for (const p of checker.getPropertiesOfType(part))
        if (!props.has(p.name)) props.set(p.name, p);
    return [...props.values()].flatMap((p) => {
      const d = p.declarations?.[0];
      if (!d || p.name.startsWith("_")) return [];
      const t = checker.getTypeOfSymbolAtLocation(p, d);
      const optional = p.flags & ts.SymbolFlags.Optional ? "?" : "";
      const readonly =
        ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly ? "readonly " : "";
      return [
        {
          name: p.name,
          kind: "field" as const,
          isStatic: false,
          signatures: [
            tidy(`${readonly}${p.name}${optional}: ${checker.typeToString(t, d, FORMAT)}`),
          ],
          ...docOf(d),
        },
      ];
    });
  }

  const out = new Map<string, TsModule>();
  for (const file of files) {
    const sf = program.getSourceFile(join(root, file));
    if (!sf) continue;
    const doc = moduleDocOf(sf);
    const moduleSym = checker.getSymbolAtLocation(sf);
    const functions: TsMember[] = [];
    const classes: TsClass[] = [];
    for (const exp of moduleSym ? checker.getExportsOfModule(moduleSym) : []) {
      const sym = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
      const decl = sym.declarations?.[0];
      if (!decl) continue;
      const home = rel(decl.getSourceFile());
      // Documented where it is declared, unless that is private (internal/,
      // sdk/platform): then this public file owns it.
      if (home !== file && isPublicFile(home)) continue;
      if (home !== file && !home.startsWith("sdk/")) continue; // vendor re-exports
      const name = exp.name;
      if (name.startsWith("_") || name === "default") continue;
      if (ts.isClassDeclaration(decl) || ts.isInterfaceDeclaration(decl)) {
        const heritage = decl.heritageClauses?.find(
          (h) => h.token === ts.SyntaxKind.ExtendsKeyword,
        );
        const ext = heritage?.types.map((t) => t.expression.getText()).join(", ") ?? null;
        const typeParams = decl.typeParameters?.length
          ? `<${decl.typeParameters.map((p) => p.getText()).join(", ")}>`
          : "";
        const kind = ts.isClassDeclaration(decl) ? "class" : "interface";
        const { members, systemMade } = readMembers(decl, name);
        classes.push({
          name,
          kind,
          extends: ext,
          decl: tidy(`${kind} ${name}${typeParams}${ext ? ` extends ${ext}` : ""}`),
          ...docOf(decl),
          members,
          systemMade,
        });
        continue;
      }
      if (ts.isTypeAliasDeclaration(decl)) {
        const typeParams = decl.typeParameters?.length
          ? `<${decl.typeParameters.map((p) => p.getText()).join(", ")}>`
          : "";
        classes.push({
          name,
          kind: "type",
          extends: null,
          decl: tidy(`type ${name}${typeParams} = ${decl.type.getText()}`),
          ...docOf(decl),
          members: aliasFields(decl),
          systemMade: false,
        });
        continue;
      }
      if (ts.isEnumDeclaration(decl)) {
        classes.push({
          name,
          kind: "enum",
          extends: null,
          decl: tidy(`enum ${name} { ${decl.members.map((m) => m.name.getText()).join(", ")} }`),
          ...docOf(decl),
          members: [],
          systemMade: false,
        });
        continue;
      }
      if (ts.isFunctionDeclaration(decl)) {
        const type = checker.getTypeOfSymbol(sym);
        functions.push({
          name,
          kind: "function",
          isStatic: true,
          signatures: callSignatures(name, type, decl),
          ...docOf(decl),
        });
        continue;
      }
      if (ts.isVariableDeclaration(decl)) {
        const type = checker.getTypeOfSymbol(sym);
        const calls = callSignatures(name, type, decl);
        const statement = decl.parent.parent;
        if (calls.length && decl.initializer && !ts.isObjectLiteralExpression(decl.initializer)) {
          functions.push({
            name,
            kind: "function",
            isStatic: true,
            signatures: calls,
            ...docOf(statement),
          });
        } else {
          const literal = type.isLiteral() || type.flags & ts.TypeFlags.BooleanLiteral;
          functions.push({
            name,
            kind: "constant",
            isStatic: true,
            signatures: [
              tidy(
                literal
                  ? `const ${name} = ${checker.typeToString(type, decl, FORMAT)}`
                  : `const ${name}: ${checker.typeToString(type, decl, FORMAT)}`,
              ),
            ],
            ...docOf(statement),
          });
        }
      }
    }
    out.set(file, { file, doc, functions, classes });
  }
  return out;
}

// ── The Wren side ───────────────────────────────────────────────────────

interface WrenSig {
  name: string;
  kind: RefMemberKind;
  isStatic: boolean;
  display: string;
  typed: string;
  doc: string;
}

function wrenKind(s: BindingSignature): RefMemberKind {
  switch (s.kind) {
    case "constructor":
      return "constructor";
    case "getter":
    case "setter":
      return "property";
    case "constant":
      return "constant";
    default:
      return /^on[A-Z]/.test(s.display) ? "event" : "method";
  }
}

const wrenNameOf = (display: string) =>
  /^[A-Za-z_]/.test(display) ? display.replace(/[=([].*$/, "") : display.replace(/\(.*$/, "");

/** Descriptor signatures by Wren class name. */
function descriptorSignatures(): Map<string, WrenSig[]> {
  const out = new Map<string, WrenSig[]>();
  for (const m of GENERATED_MODULES)
    for (const d of m.descriptors) {
      if (d.kind === "topic") continue;
      out.set(
        d.name,
        bindingSignatures(d).map((s) => ({
          name: wrenNameOf(s.display),
          kind: wrenKind(s),
          isStatic: s.isStatic,
          display: s.isStatic ? `${d.name}.${s.display}` : s.display,
          typed: s.isStatic ? `${d.name}.${s.typed}` : s.typed,
          doc: [s.description, s.docs ?? ""].filter(Boolean).join("\n\n"),
        })),
      );
    }
  return out;
}

function descriptorDoc(name: string): { description: string; docs: string } | null {
  for (const m of GENERATED_MODULES)
    for (const d of m.descriptors)
      if (d.kind !== "topic" && d.name === name)
        return { description: d.description, docs: d.docs };
  return null;
}

/** A TS name → the Wren member names it reaches, with which signatures. */
type Claim = { wren: string; isStatic: boolean; only?: "getter" | "setter" };

function claimsOf(cls: ClassIR): Map<string, Claim[]> {
  const claims = new Map<string, Claim[]>();
  const add = (ts: string, c: Claim) => {
    const existing = claims.get(ts);
    if (existing) existing.push(c);
    else claims.set(ts, [c]);
  };
  for (const m of cls.methods) add(m.tsName, { wren: m.name, isStatic: false });
  for (const p of cls.props) {
    if (p.sugar) {
      add(p.sugar.get, { wren: p.name, isStatic: false, only: "getter" });
      if (p.sugar.set) add(p.sugar.set, { wren: p.name, isStatic: false, only: "setter" });
    } else add(p.tsName, { wren: p.name, isStatic: false });
  }
  for (const f of cls.fields) add(f.tsName, { wren: f.name, isStatic: false });
  for (const f of cls.statics) add(f.tsName, { wren: f.name, isStatic: true });
  for (const p of cls.staticProps) add(p.tsName, { wren: p.name, isStatic: true });
  for (const e of cls.events) add(e.tsName, { wren: `on${e.name}`, isStatic: false });
  if (cls.constructor) add("constructor", { wren: "new", isStatic: true });
  return claims;
}

function matches(s: WrenSig, c: Claim): boolean {
  if (s.name !== c.wren || s.isStatic !== c.isStatic) return false;
  if (c.only === "getter") return s.kind === "property" && !s.display.includes("=(");
  if (c.only === "setter") return s.display.includes("=(");
  return true;
}

// ── Joining ─────────────────────────────────────────────────────────────

function wrenSide(sigs: readonly WrenSig[]): RefMember["wren"] {
  const first = sigs.at(0);
  if (!first) throw new Error("Cannot describe an empty Wren signature group");
  return {
    name: first.name,
    kind: first.kind,
    isStatic: first.isStatic,
    signatures: [...new Set(sigs.map((s) => s.display))],
    typed: [...new Set(sigs.map((s) => s.typed))],
  };
}

/** One member row from a TS member and the Wren signatures it claims. */
function joined(t: TsMember | null, w: readonly WrenSig[]): RefMember {
  const doc = t?.doc || w.find((s) => s.doc)?.doc || "";
  // The descriptor's doc carries only Wren examples (the generator drops
  // ```ts ones); where it has none, the TypeScript ones stand in.
  const described = w.find((s) => s.doc)?.doc;
  const wrenDoc = described && t ? withFallbackExamples(described, t.doc) : described;
  return {
    ts: t ? { name: t.name, kind: t.kind, isStatic: t.isStatic, signatures: t.signatures } : null,
    wren: w.length ? wrenSide(w) : null,
    summary: firstSentence(doc),
    doc,
    ...(wrenDoc && wrenDoc !== doc ? { wrenDoc } : {}),
    ...(t?.deprecated ? { deprecated: t.deprecated } : {}),
  };
}

/** Wren signatures left unclaimed, one row per Wren member name. */
function wrenOnly(sigs: readonly WrenSig[], used: Set<WrenSig>): RefMember[] {
  const groups = new Map<string, WrenSig[]>();
  for (const s of sigs) {
    if (used.has(s)) continue;
    const key = `${s.isStatic ? "static " : ""}${s.name}`;
    const existing = groups.get(key);
    if (existing) existing.push(s);
    else groups.set(key, [s]);
  }
  return [...groups.values()].map((g) => joined(null, g));
}

function handWrittenSigs(cls: WrenClass, doc: ClassDoc | null): WrenSig[] {
  const kind = (m: WrenMember): RefMemberKind =>
    m.kind === "constructor"
      ? "constructor"
      : m.kind === "getter" || m.kind === "setter"
        ? "property"
        : "method";
  return cls.members.map((m) => {
    const authored = doc?.members.get(m.signature);
    // The authored heading names the parameters (`Signal.new(initial)`).
    const bare = (authored?.heading ?? m.display)
      .replace(/^static\s+/, "")
      .replace(/^[A-Z]\w*\./, "");
    const display = m.isStatic ? `${cls.name}.${bare}` : bare;
    return {
      name: /^[A-Za-z_]/.test(m.display) ? m.display.replace(/[=([].*$/, "") : m.display,
      kind: kind(m),
      isStatic: m.isStatic,
      display,
      typed: display,
      doc: authored?.body ?? "",
    };
  });
}

/** Why `key` (`Name` or `Class.member`) is not generated, or undefined. */
function notGeneratedMatcher(): (key: string) => NotInWren | undefined {
  const entry = (kind: NotInWren["kind"]) => (x: NotGenerated) => ({
    re: new RegExp(`^${x.entry.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`),
    why: { kind, reason: x.reason },
  });
  const all = [...AFTER_RELEASE.map(entry("after-release")), ...TS_ONLY.map(entry("ts-only"))];
  return (key) => all.find((x) => x.re.test(key))?.why;
}

export interface BuildOptions {
  /** Restrict to these public modules (tests). */
  readonly files?: readonly string[];
  /** The generator's IR, when the caller already has it. */
  readonly ir?: ProgramIR;
}

/** The whole catalog. */
export function buildReferenceCatalog(root: string, options: BuildOptions = {}): ReferenceCatalog {
  const files = options.files ?? publicModules(root);
  const ir =
    options.ir ?? readProgram(root, findTaggedModules(root), { notGenerated: NOT_GENERATED });
  const tsModules = readTypeScript(root, files);
  const notInWren = notGeneratedMatcher();
  const descriptors = descriptorSignatures();
  const read = (path: string) => readFileSync(join(root, path), "utf8");

  // Generated classes, by the file whose module they are in.
  const irByFile = new Map<
    string,
    { service: ProgramIR["modules"][number]["service"]; classes: ClassIR[] }
  >();
  for (const m of ir.modules) irByFile.set(m.file, { service: m.service, classes: [...m.classes] });

  // Hand-written Wren classes (with their authored pages).
  const handWritten = new Map<
    string,
    { cls: WrenClass; doc: ClassDoc | null; module: string | null }
  >();
  for (const d of DESKTOP_CLASSES) {
    if (!d.file) continue;
    const cls = parseWrenClasses(read(d.file)).find((c) => c.name === d.name);
    if (!cls) continue;
    const docPath = classDocPath("desktop", d.name);
    const doc = existsSync(join(root, docPath)) ? parseClassDoc(read(docPath)) : null;
    handWritten.set(d.name, { cls, doc, module: d.module });
  }
  const twinned = new Set<string>();

  const modules: RefModule[] = [];
  for (const [file, tm] of tsModules) {
    const id = wrenModulePath(file);
    const gen = irByFile.get(file);
    irByFile.delete(file);
    const twin = HAND_WRITTEN_TWINS.find((t) => t.file === file);
    const moduleUsed = new Set<WrenSig>();

    // Module functions: a service's statics, or a class's merged module
    // functions (`Color.normalizeHex`), or a hand-written twin's member.
    const serviceName = gen?.service?.name ?? null;
    const serviceSigs = serviceName ? (descriptors.get(serviceName) ?? []) : [];
    const moduleFnSigs = (tsName: string): WrenSig[] => {
      const out: WrenSig[] = [];
      const fn = gen?.service?.functions.find((f) => f.tsName === tsName);
      const constant = gen?.service?.constants.find((c) => c.tsName === tsName);
      const wrenName = fn?.name ?? constant?.name;
      if (wrenName) out.push(...serviceSigs.filter((s) => s.isStatic && s.name === wrenName));
      for (const cls of gen?.classes ?? []) {
        const st = cls.statics.find((f) => f.moduleFunction && f.tsName === tsName);
        if (st)
          out.push(
            ...(descriptors.get(cls.name) ?? []).filter((s) => s.isStatic && s.name === st.name),
          );
      }
      for (const t of twin?.members ?? []) {
        if (t.ts !== tsName) continue;
        const hw = handWritten.get(t.wrenClass);
        const m = hw?.cls.members.find((x) => x.signature === t.signature);
        if (hw && m) out.push(...handWrittenSigs({ ...hw.cls, members: [m] }, hw.doc));
      }
      return out;
    };
    const members: RefMember[] = [];
    for (const f of tm.functions) {
      const w = moduleFnSigs(f.name);
      for (const s of w) moduleUsed.add(s);
      const row = joined(f, w);
      const why = !w.length && gen ? notInWren(f.name) : undefined;
      members.push(why ? { ...row, notInWren: why } : row);
    }
    members.push(...wrenOnly(serviceSigs, moduleUsed));

    // Classes.
    const classes: RefClass[] = [];
    const genClasses = new Map((gen?.classes ?? []).map((c) => [c.tsName, c]));
    for (const tc of tm.classes) {
      const ic = genClasses.get(tc.name);
      if (ic && !ic.synthesized) genClasses.delete(tc.name);
      const hwName = twin?.classes[tc.name];
      const hw = hwName ? handWritten.get(hwName) : undefined;
      let wren: RefClass["wren"] = null;
      let sigs: WrenSig[] = [];
      let claims = new Map<string, Claim[]>();
      let wrenDoc: string | undefined;
      if (ic && !ic.synthesized) {
        wren = { name: ic.name, crossing: ic.kind, extends: ic.extends };
        sigs = (descriptors.get(ic.name) ?? []).filter(
          // Merged module functions are listed with the module's functions.
          (s) => !(s.isStatic && ic.statics.some((f) => f.moduleFunction && f.name === s.name)),
        );
        claims = claimsOf(ic);
      } else if (hw && twin) {
        twinned.add(hw.cls.name);
        wren = { name: hw.cls.name, crossing: "class", extends: hw.cls.superclass };
        // Statics the module's functions already stand for (`signal` is
        // `Signal.new`) are listed with them, not again here.
        const taken = new Set([...moduleUsed].map((x) => x.display));
        sigs = handWrittenSigs(hw.cls, hw.doc).filter((x) => !taken.has(x.display));
        for (const t of twin.members) {
          const [cls, member] = t.ts.split(".") as [string, string?];
          if (cls !== tc.name || !member || t.wrenClass !== hw.cls.name) continue;
          const m = hw.cls.members.find((x) => x.signature === t.signature);
          if (!m) continue;
          const name = m.display.replace(/[=([].*$/, "");
          claims.set(member, [...(claims.get(member) ?? []), { wren: name, isStatic: m.isStatic }]);
          // A member TypeScript inherits (Signal's get, from ReadSignal).
          if (!tc.members.some((x) => x.name === member)) {
            const inherited = tm.classes
              .filter((c) => tc.extends?.split(/[<,\s]/).includes(c.name))
              .flatMap((c) => c.members)
              .find((x) => x.name === member);
            if (inherited) tc.members.push({ ...inherited });
          }
        }
        wrenDoc = hw.doc?.intro || undefined;
      }
      const used = new Set<WrenSig>();
      const rows: RefMember[] = [];
      for (const m of tc.members) {
        const key = m.kind === "constructor" ? "constructor" : m.name;
        const w = (claims.get(key) ?? []).flatMap((c) =>
          sigs.filter((s) => (m.isStatic || c.isStatic ? true : !s.isStatic) && matches(s, c)),
        );
        for (const s of w) used.add(s);
        const row = joined(m, w);
        const why =
          !w.length && wren
            ? notInWren(`${tc.name}.${m.name === "constructor" ? "constructor" : m.name}`)
            : undefined;
        rows.push(why ? { ...row, notInWren: why } : row);
      }
      if (wren) rows.push(...wrenOnly(sigs, used));
      const doc = tc.doc || (ic ? [ic.description, ic.docs].filter(Boolean).join("\n\n") : "");
      classes.push({
        key: tc.name,
        kind: tc.kind,
        ts: { name: tc.name, extends: tc.extends, decl: tc.decl },
        wren,
        summary: firstSentence(doc),
        doc,
        ...(wrenDoc && wrenDoc !== doc ? { wrenDoc } : {}),
        members: rows,
        ...(() => {
          const why = !wren && gen ? notInWren(tc.name) : undefined;
          return why ? { notInWren: why } : {};
        })(),
      });
    }
    // Generated classes with no TypeScript declaration here (an event's
    // sample the generator made, a class reached only through a type).
    for (const ic of genClasses.values()) classes.push(wrenOnlyClass(ic, descriptors));
    // The twin's Wren classes that no TypeScript type stands for (std/json's
    // JSON): their statics the module functions stand for are listed with
    // them; the rest (JSON.tokenize) are Wren-only module rows, and the
    // class is not listed again as a module of its own.
    let twinService: string | null = null;
    for (const name of new Set((twin?.members ?? []).map((t) => t.wrenClass))) {
      if (twinned.has(name)) continue;
      const hw = handWritten.get(name);
      if (!hw) continue;
      twinned.add(name);
      // The module's functions are its statics: it is the module's service.
      twinService ??= name;
      const taken = new Set([...moduleUsed].map((x) => x.display));
      members.push(
        ...wrenOnly(
          handWrittenSigs(hw.cls, hw.doc).filter((x) => !taken.has(x.display)),
          new Set(),
        ),
      );
    }

    const serviceDoc = serviceName ? descriptorDoc(serviceName) : null;
    const moduleDoc =
      tm.doc ||
      (serviceDoc ? [serviceDoc.description, serviceDoc.docs].filter(Boolean).join("\n\n") : "");
    modules.push({
      id,
      title: id.slice(id.lastIndexOf("/") + 1),
      file,
      wrenModule: gen || twin ? (twin?.wrenModule ?? id) : null,
      summary: firstSentence(moduleDoc),
      doc: moduleDoc,
      service: serviceName ?? twinService,
      // A hand-written twin's Wren overview is its authored page's intro.
      ...(twin
        ? twinIntro(
            [...Object.values(twin.classes), ...twin.members.map((t) => t.wrenClass)],
            handWritten,
          )
        : {}),
      members,
      classes: classes.sort((a, b) => a.key.localeCompare(b.key)),
    });
  }

  // Generated modules whose file is not one of ours (restricted builds, or
  // a class homed outside the public tree): Wren-only.
  if (!options.files)
    for (const [file, gen] of irByFile) {
      const wrenModule = wrenModulePath(file);
      // An app's service (apps/<id>/wren.ts) is Wren's only: a TypeScript
      // program reaches another app through loadAppModule, not an import.
      const app = appOfServiceFile(file);
      const id = app ? `apps/${wrenModule}` : wrenModule;
      const doc = app && gen.service ? descriptorDoc(gen.service.name) : null;
      const text = doc ? [doc.description, doc.docs].filter(Boolean).join("\n\n") : "";
      modules.push({
        id,
        title: id.slice(id.lastIndexOf("/") + 1),
        file: null,
        wrenModule,
        summary: firstSentence(text),
        doc: text,
        service: gen.service?.name ?? null,
        members: gen.service ? wrenOnly(descriptors.get(gen.service.name) ?? [], new Set()) : [],
        classes: gen.classes.map((c) => wrenOnlyClass(c, descriptors)),
      });
    }

  // Hand-written Wren classes with no TypeScript twin, by module.
  const wrenModules = new Map<string, RefClass[]>();
  for (const [name, hw] of handWritten) {
    if (twinned.has(name)) continue;
    const module = hw.module ?? "wren/builtin";
    const existing = wrenModules.get(module);
    const next = handWrittenClass(hw.cls, hw.doc);
    if (existing) existing.push(next);
    else wrenModules.set(module, [next]);
  }
  if (!options.files || options.files.length === 0 || wrenModules.size)
    for (const [module, classes] of wrenModules) {
      const builtin = module === "wren/builtin";
      modules.push({
        id: module,
        title: builtin ? "builtin" : module.slice(module.lastIndexOf("/") + 1),
        file: null,
        wrenModule: builtin ? "" : module,
        summary: builtin
          ? "Classes every Wren program has without an import: argument checks, errors and the runtime."
          : (classes[0]?.summary ?? ""),
        doc: builtin
          ? "Classes every Wren program has without an import: `Ensure` checks arguments, `Error` and `ArgumentError` are what a failed check aborts the fiber with, `Runtime` describes the running program, and `Droplet` is what a droplet's `Main` is."
          : classes.map((c) => c.doc).join("\n\n"),
        service: null,
        members: [],
        classes,
      });
    }

  const areas: RefArea[] = AREAS.map((a) => ({
    ...a,
    modules: modules
      .filter((m) => m.id.split("/")[0] === a.id)
      .sort((x, y) => x.id.localeCompare(y.id)),
  })).filter((a) => a.modules.length);
  return { version: REFERENCE_VERSION, areas };
}

function twinIntro(
  classes: readonly string[],
  handWritten: Map<string, { doc: ClassDoc | null }>,
): { wrenDoc?: string } {
  const intro = classes.map((name) => handWritten.get(name)?.doc?.intro).find(Boolean);
  return intro ? { wrenDoc: intro } : {};
}

function wrenOnlyClass(ic: ClassIR, descriptors: Map<string, WrenSig[]>): RefClass {
  const doc = [ic.description, ic.docs].filter(Boolean).join("\n\n");
  return {
    key: ic.name,
    kind: "class",
    ts: null,
    wren: { name: ic.name, crossing: ic.kind, extends: ic.extends },
    summary: firstSentence(doc),
    doc,
    members: wrenOnly(descriptors.get(ic.name) ?? [], new Set()),
  };
}

function handWrittenClass(cls: WrenClass, doc: ClassDoc | null): RefClass {
  const intro = doc?.intro ?? "";
  return {
    key: cls.name,
    kind: "class",
    ts: null,
    wren: { name: cls.name, crossing: "class", extends: cls.superclass },
    summary: firstSentence(intro),
    doc: intro,
    members: wrenOnly(handWrittenSigs(cls, doc), new Set()),
  };
}
