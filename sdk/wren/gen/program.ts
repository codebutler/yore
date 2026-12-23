import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// TypeScript → the generator's IR (ir.ts), with the TypeScript 6 compiler
// API (`typescript-api`; TypeScript 7 has no programmatic API). Reads every
// module whose file-level JSDoc says `@wren-service`, classifies its exports,
// maps their types (§ 5.3 of the bindings plan) and reads the `@wren-*` tags
// that settle the rest (tags.ts). Anything it cannot place is a generation
// error naming the declaration — never a guess.
//
// Rules, in the order they apply to an export of a tagged module:
//   - a private/protected member (a private constructor included), a
//     leading `_`, or — an approved exception only — `@wren-hidden`: not
//     generated. TypeScript's own visibility is the rule: a TypeScript app
//     and a Wren script see the same public API;
//   - a re-export of another PUBLIC module (`export { x } from "./y.ts"`):
//     not a member of this module. A service is its own file's declarations,
//     so nothing is generated twice;
//   - a re-export from a file under an `internal/` directory: a member of
//     THIS module, exactly as if declared here (plan 2026-09-24-ts-tree-reorg
//     § 0: "a class assembled from several files is one public file that
//     re-exports its internals"). A re-exported class's Wren module is the
//     re-exporting file's; a class under internal/ that a member reaches
//     without any public file re-exporting it is an error;
//   - a file under an `internal/` directory: never read as a module;
//   - a function (declaration, or a const bound to one): a static member of
//     the module's service class (`@wren-service <Name>`);
//   - a const of a string/number/boolean literal type: a static constant;
//   - a class: a generated class (value or handle, below);
//   - an interface or type alias: generated only where a member's type
//     reaches it;
//   - anything else (an object, an enum, a namespace): an error.
// Classes: a TypeScript class is a VALUE (crosses as its fields; immutable)
// when it declares only public readonly data, `@wren-value` says so, or it
// is an interface a member RETURNS; otherwise a HANDLE (crosses as an id; its
// accessors and methods run on the host object). An interface a member
// TAKES is a record (a Map literal in Wren). A class's Wren module is its
// own file's (module-path.ts), whether or not that file is tagged.
//
// Subscripts: `@wren-operator []` on a handle class's public instance method
// of one required index makes it Wren's `object[index]` (MethodIR name `[]`,
// tsName the method). Anywhere else the tag is an error.
//
// Caller context: a parameter, or a field of an options parameter, typed
// `Window` (the semantic sdk/gui window; a `DialogParent` union counts),
// `AbortSignal`, `Program` (sdk/system/program) or `UiEnvironment` never
// crosses the wire. The binding context supplies it: the calling program's
// window, its lifetime, the program itself and the desktop a floating surface
// opens on (bindings/define.ts Caller).

import ts from "typescript-api";
import type {
  ClassIR,
  ConstantIR,
  ContextIR,
  DocIR,
  EventIR,
  FieldIR,
  FunctionIR,
  LeftOutIR,
  MethodIR,
  ParamIR,
  ProgramIR,
  ServiceIR,
  ServicePropIR,
  TypeIR,
} from "./ir.ts";
import { appOfServiceFile, wrenModulePath, wrenServiceName } from "./module-path.ts";
import { RESERVED_TYPE_NAMES, type Type } from "../typing/model.ts";
import { parseType } from "../typing/parse.ts";
import { readTags, type RawTag, type TagSite, type Tags } from "./tags.ts";

export class GenerationError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Wren binding generation failed:\n  ${problems.join("\n  ")}`);
  }
}

/** Where tagged modules are looked for. */
const ROOTS = ["js", "sdk"];
/** A JSDoc line carrying the tag (` * @wren-service Name`). */
const TAG_LINE = /^\s*\*\s*@wren-service\b/m;
const SKIP_DIR = /(^|\/)(node_modules|vendor|generated|internal|fixtures)(\/|$)/;
/** Module names an app's service may not take: the "apps" verb classes,
 *  "main", and the VM's own optional modules. */
const RESERVED_MODULES = new Set(["apps", "main", "meta", "random"]);

/** Wren's Object getters, which a generated property must not shadow. */
const OBJECT_MEMBERS = new Set(["type", "toString", "hashCode"]);

const join = (...parts: string[]) => parts.join("/").replace(/\/+/g, "/");
const relative = (root: string, file: string) =>
  file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;

/** Repo-relative paths of every module whose source says `@wren-service`. */
/** `px-${string}`'s "px-": a template literal of one fixed head and one
 *  `${string}` hole. Anything richer is a plain string. */
function templatePrefix(type: ts.Type): string | undefined {
  if (!(type.flags & ts.TypeFlags.TemplateLiteral)) return undefined;
  const t = type as ts.TemplateLiteralType;
  if (t.texts.length !== 2 || t.texts[1] !== "" || !t.texts[0]) return undefined;
  return checkedInvariant(t.types[0], "required t.types[0]").flags & ts.TypeFlags.String
    ? t.texts[0]
    : undefined;
}

export function findTaggedModules(root: string): string[] {
  const out: string[] = [];
  for (const r of ROOTS) {
    for (const full of ts.sys.readDirectory(join(root, r), [".ts", ".tsx"])) {
      const rel = relative(root, full);
      if (SKIP_DIR.test(rel) || /\.test\.tsx?$/.test(rel) || rel.endsWith(".d.ts")) continue;
      if (TAG_LINE.test(ts.sys.readFile(full) ?? "")) out.push(rel);
    }
  }
  // An app's own service: apps/<id>/wren.ts (module-path.ts), nothing else
  // under apps/.
  for (const id of ts.sys.getDirectories(join(root, "apps"))) {
    const rel = `apps/${id}/wren.ts`;
    if (TAG_LINE.test(ts.sys.readFile(join(root, rel)) ?? "")) out.push(rel);
  }
  return out.sort();
}

type Position = "param" | "return" | "field";

/** Every record that crosses to Wren is named (design § 3.5, T9): Wren's
 *  notation writes a record by its name, and the declaration files declare
 *  it once. */
/** The project type a declaration names (`sample: ResizeSample`, `opts?:
 *  Options | null`): what a record whose type lost its alias is called. A
 *  library type (`Extract<…>`) names nothing. */
function writtenTypeName(node: ts.Node | undefined): string | undefined {
  const type = node && (node as { type?: ts.TypeNode }).type;
  if (!type) return undefined;
  const refs: readonly ts.TypeNode[] = ts.isUnionTypeNode(type) ? type.types : [type];
  const names: string[] = [];
  for (const t of refs)
    if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName)) names.push(t.typeName.text);
  const name = names.length === 1 ? checkedInvariant(names[0], "required names[0]") : "";
  return !name ||
    /^(Extract|Exclude|Omit|Pick|Partial|Required|Readonly|Record|NonNullable)$/.test(name)
    ? undefined
    : name;
}

/** A declaration of TypeScript's own library (`Omit`, `Partial`): its name
 *  is not the record's. */
function isLibDecl(decl: ts.Node): boolean {
  return /(^|\/)lib\.[^/]*\.d\.ts$/.test(decl.getSourceFile().fileName);
}

const ANONYMOUS_RECORD =
  "an anonymous object type crosses to Wren; name it (an exported interface or type alias), so a program can write it as a record.";

/** A ClassIR while it is being read: its lists grow. */
type ClassBuilder = {
  -readonly [K in keyof ClassIR]: ClassIR[K] extends readonly (infer E)[] ? E[] : ClassIR[K];
};

/** The class-level designer facts a subclass inherits (designer.ts reads
 *  them up the lineage), so a private ancestor's fold into its subclass:
 *  `@wren-exclusive-group`, `@wren-placed`, `@wren-design-outline`,
 *  `@wren-paint-surface`. Own-only facts (`@wren-role`, `@wren-control
 *  order=`) are not here. */
const FOLDED_CLASS_FACTS = ["exclusiveGroup", "placed", "designOutline", "paintSurface"] as const;

interface Ctx {
  readonly where: string;
  /** The name the declaration wrote for the type (`sample: ResizeSample`),
   *  for a record whose type lost its alias. */
  readonly recordName?: string;
  readonly position: Position;
  readonly int?: boolean;
  readonly text?: boolean;
  readonly typeExpr?: string;
}

/** Read `files` (repo-relative) into the IR. Throws GenerationError. */
export function readProgram(root: string, files: readonly string[]): ProgramIR {
  const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile.bind(ts.sys));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  // An app's service is checked against what its create() publishes
  // (wrenService), so the app's entry module is read too.
  const appEntries = files.flatMap((f) => {
    const id = appOfServiceFile(f);
    return id && ts.sys.fileExists(join(root, `apps/${id}/index.ts`))
      ? [`apps/${id}/index.ts`]
      : [];
  });
  const program = ts.createProgram(
    [...files, ...appEntries].map((f) => join(root, f)),
    { ...parsed.options, noEmit: true },
  );
  const checker = program.getTypeChecker();
  const problems: string[] = [];
  // TypeScript interns string-literal types, so a union's members come in
  // type-creation order: whichever file first made "overlay" puts it first,
  // and a branch that adds a file reorders an enum it never touched. So an
  // enum's options follow the source instead: the first union of exactly
  // those literals written anywhere (files by path, then position).
  let literalOrders: Map<string, string[]> | null = null;
  const literalKey = (values: readonly string[]) => [...values].sort().join("\u0000");
  function writtenOrder(values: readonly string[]): string[] {
    if (!literalOrders) {
      literalOrders = new Map();
      const orders = literalOrders;
      const files = program
        .getSourceFiles()
        .filter((f) => !f.isDeclarationFile && !f.fileName.includes("/node_modules/"))
        // An app's files come after the SDK's: reading an app service
        // must not reorder an SDK module's enum.
        .map((f) => ({
          f,
          key: `${relative(root, f.fileName).startsWith("apps/") ? "1" : "0"}${f.fileName}`,
        }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(({ f }) => f);
      const visit = (node: ts.Node): void => {
        if (ts.isUnionTypeNode(node)) {
          const written: string[] = [];
          for (const member of node.types) {
            if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal))
              written.push(member.literal.text);
            else if (
              member.kind !== ts.SyntaxKind.UndefinedKeyword &&
              !(ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword)
            )
              return ts.forEachChild(node, visit);
          }
          const key = literalKey(written);
          if (written.length >= 2 && !orders.has(key)) orders.set(key, written);
        }
        ts.forEachChild(node, visit);
      };
      for (const f of files) visit(f);
    }
    return literalOrders.get(literalKey(values)) ?? [...values];
  }
  /** Declarations `@wren-ts-only` / `@wren-after-release` leave out, by
   *  key (a member a private ancestor folds into several classes is one). */
  const leftOut = new Map<string, LeftOutIR>();
  /** Does `tags` leave the declaration out of Wren? Records it under `key`. */
  function isLeftOut(tags: Tags | undefined, key: string, node: ts.Node): boolean {
    if (!tags?.notInWren) return false;
    if (!leftOut.has(key))
      leftOut.set(key, { key, ...tags.notInWren, file: rel(node.getSourceFile()) });
    return true;
  }
  /** Classes a tagged module exports (declared there, or re-exported). */
  const exportedClasses = new Set<ts.ClassDeclaration>();
  const wrenParams = (params: readonly ParamIR[]) => params.filter((p) => !p.context && !p.hidden);
  /** A class's `extends` target, when it is a class. */
  function baseClassOf(c: ts.ClassDeclaration): ts.ClassDeclaration | null {
    const clause = c.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
    const expr = clause?.types[0]?.expression;
    if (!expr) return null;
    let sym = checker.getSymbolAtLocation(expr);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    return sym?.declarations?.find(ts.isClassDeclaration) ?? null;
  }
  const rel = (sf: ts.SourceFile) => relative(root, sf.fileName).replaceAll("\\", "/");
  /** A declaration in a file under an `internal/` directory. */
  // Private: under an `internal/` directory, or anywhere in sdk/platform/
  // (the browser realization no program imports). A public module that
  // re-exports a private declaration owns it (`gui/toolkit`'s Length).
  const isInternal = (decl: ts.Declaration) => {
    const path = rel(decl.getSourceFile());
    return path.startsWith("sdk/platform/") || path.split("/").slice(0, -1).includes("internal");
  };
  /** A class re-exported from internal/ → the public file that re-exports it. */
  const homes = new Map<ts.Declaration, string>();
  /** A class → the file whose Wren module it is in. */
  const classHome = new Map<ClassBuilder, string>();

  // ── JSDoc ──────────────────────────────────────────────────────────────

  /** The module's own JSDoc: the block that carries `@wren-service`. */
  const moduleDocs = new Set<ts.Node>();
  function moduleDoc(sf: ts.SourceFile): ts.JSDoc | null {
    const first = itemAt(sf.statements, 0);
    if (!first) return null;
    // Every JSDoc block attached to the first statement (the public
    // getJSDocCommentsAndTags returns only the last, which is the
    // statement's own when it has one).
    const attached = (first as ts.Node & { readonly jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? [];
    for (const doc of attached) {
      if (doc.tags?.some((t) => t.tagName.text === "wren-service")) {
        moduleDocs.add(doc);
        return doc;
      }
    }
    return null;
  }

  function jsDocs(node: ts.Node): ts.JSDoc[] {
    return ts
      .getJSDocCommentsAndTags(node)
      .filter((d): d is ts.JSDoc => ts.isJSDoc(d) && !moduleDocs.has(d));
  }

  function commentText(comment: string | ts.NodeArray<ts.JSDocComment> | undefined): string {
    return (ts.getTextOfJSDocComment(comment) ?? "").trim();
  }

  function rawTags(docs: readonly ts.JSDoc[]): RawTag[] {
    return docs.flatMap((d) =>
      (d.tags ?? []).map((t) => ({ name: t.tagName.text, text: commentText(t.comment) })),
    );
  }

  function tagsOf(node: ts.Node, site: TagSite, where: string): Tags {
    const { tags, errors } = readTags(rawTags(jsDocs(node)), site, where);
    problems.push(...errors);
    return tags;
  }

  /** A private (folded) ancestor's class tags, read once per declaration
   *  however many subclasses fold it, so its errors are reported once. */
  const foldedTags = new Map<ts.ClassDeclaration, Tags>();
  function foldedClassTags(base: ts.ClassDeclaration): Tags {
    let tags = foldedTags.get(base);
    if (!tags) {
      tags = tagsOf(base, "class", `${rel(base.getSourceFile())}: ${String(base.name?.getText())}`);
      foldedTags.set(base, tags);
    }
    return tags;
  }

  /** `@wren-operator` on a declaration that cannot be a subscript (a
   *  field, an accessor, a constructor, an interface's member, a module
   *  function, a static): an error naming `what` it is, so nothing is
   *  silently generated under its TypeScript name. Reads the raw tags, so
   *  it holds wherever the declaration's tags are read (or not). */
  function refuseOperator(node: ts.Node, where: string, what: string): boolean {
    if (!rawTags(jsDocs(node)).some((t) => t.name === "wren-operator")) return false;
    problems.push(
      `${where}: @wren-operator [] is for a public instance method of a handle class, not ${what}.`,
    );
    return true;
  }

  /** Description (first paragraph, one line) and the rest (prose, then
   *  `@example` blocks) of a JSDoc. */
  function docOf(docs: readonly ts.JSDoc[]): DocIR {
    const text = docs
      .map((d) => commentText(d.comment))
      .filter(Boolean)
      .join("\n\n");
    const paragraphs = text.split(/\n\s*\n/);
    const description = (paragraphs[0] ?? "").replace(/\s+/g, " ").trim();
    const rest = paragraphs.slice(1).join("\n\n").trim();
    // A ```ts example is for TypeScript readers (Help's API Reference shows
    // it; apps/help/ts-examples.test.ts compiles it): the Wren docs keep
    // only the Wren ones.
    const examples = docs
      .flatMap((d) => d.tags ?? [])
      .filter((t) => t.tagName.text === "example")
      .map((t) => commentText(t.comment))
      .filter((text) => !/^```(ts|typescript)\b/.test(text.trimStart()));
    return { description, docs: [rest, ...examples].filter(Boolean).join("\n\n") };
  }

  function documented(doc: DocIR, where: string): DocIR {
    if (!doc.description)
      problems.push(`${where}: needs a JSDoc description (it is exposed to Wren).`);
    return doc;
  }

  // ── Types ──────────────────────────────────────────────────────────────

  const classes = new Map<ts.Declaration, ClassBuilder>();
  const classNames = new Map<string, string>();
  const pendingClasses: (() => void)[] = [];

  const isNullish = (t: ts.Type) =>
    (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;

  /** The named records being mapped, outermost first (a self reference). */
  const recordStack: ts.Declaration[] = [];
  /** Unions being mapped as records, and those found to contain themselves. */
  const unionStack: ts.TypeAliasDeclaration[] = [];
  const recursiveUnions = new Set<ts.TypeAliasDeclaration>();

  function declFile(sym: ts.Symbol | undefined): string | null {
    const d = sym?.declarations?.[0];
    return d ? rel(d.getSourceFile()) : null;
  }

  const BYTE_TYPES = new Set([
    "Uint8Array",
    "ArrayBuffer",
    "Blob",
    "ArrayBufferView",
    "BufferSource",
    "DataView",
    "SharedArrayBuffer",
  ]);
  function isBytes(type: ts.Type): boolean {
    const name = type.aliasSymbol?.name ?? type.getSymbol()?.name ?? "";
    return BYTE_TYPES.has(name);
  }

  /** The value type of a bus property (sdk/system/bus.ts's `BusProperty<T>`), or null. */
  function busPropertyValue(type: ts.Type): ts.Type | null {
    const sym = type.aliasSymbol ?? type.getSymbol();
    if (sym?.name !== "BusProperty" || declFile(sym) !== "sdk/system/bus.ts") return null;
    const args = type.aliasTypeArguments ?? checker.getTypeArguments(type as ts.TypeReference);
    return args[0] ?? null;
  }

  /** An object type that is only a string index signature (`Record<string, T>`). */
  function isStringMap(type: ts.Type): boolean {
    const index = checker.getIndexInfosOfType(type);
    return (
      index.length === 1 &&
      !!(checkedInvariant(index[0], "required index[0]").keyType.flags & ts.TypeFlags.String) &&
      checker.getPropertiesOfType(type).length === 0
    );
  }

  /** sdk/std/json-value.ts's JsonValue, when the program includes it. */
  let jsonType: ts.Type | null | undefined;
  function jsonValueType(): ts.Type | null {
    if (jsonType !== undefined) return jsonType;
    const sf = program.getSourceFile(join(root, "sdk", "std", "json-value.ts"));
    const sym = sf && checker.getSymbolAtLocation(sf);
    const alias = sym && checker.getExportsOfModule(sym).find((e) => e.name === "JsonValue");
    jsonType = alias ? checker.getDeclaredTypeOfSymbol(alias) : null;
    return jsonType;
  }

  /** The renderer's WidgetEventResponse (a handler's generic answer). */
  let responseType: ts.Type | null | undefined;
  function widgetEventResponseType(): ts.Type | null {
    if (responseType !== undefined) return responseType;
    const sf = program.getSourceFile(join(root, "sdk", "platform", "renderer", "types.ts"));
    const sym = sf && checker.getSymbolAtLocation(sf);
    const alias =
      sym && checker.getExportsOfModule(sym).find((e) => e.name === "WidgetEventResponse");
    responseType = alias ? checker.getDeclaredTypeOfSymbol(alias) : null;
    return responseType;
  }

  function contextOf(type: ts.Type): ContextIR | null {
    const parts = type.isUnion() ? type.types : [type];
    for (const p of parts) {
      const sym = p.getSymbol();
      const file = declFile(sym);
      if (sym?.name === "Window" && file?.startsWith("sdk/gui/")) return "window";
      if (sym?.name === "AbortSignal" && file && /typescript|lib\./.test(file)) return "signal";
      if (sym?.name === "AbortSignal" && file?.includes("node_modules")) return "signal";
      if (sym?.name === "Program" && file === "sdk/system/program/internal/program.ts")
        return "program";
      if (sym?.name === "ProgramContext" && file === "sdk/std/program-context.ts") return "app";
      if (sym?.name === "UiEnvironment" && file === "sdk/platform/ui-environment.ts")
        return "environment";
      if (sym?.name === "DrawingThread" && file === "sdk/platform/drawing/thread.ts")
        return "drawing";
    }
    return null;
  }

  /** `@wren-type`'s expression, in the annotation notation (T7:
   *  `Printable`, `List(of Num)`, `Button or Null`, `"left" or "right"`,
   *  `Fn(Item)`) — the one way types are written, in Wren and in tags. */
  function parseTypeExpr(expr: string, where: string): TypeIR | null {
    const fail = (why: string): null => {
      problems.push(`${where}: @wren-type "${expr}" ${why}`);
      return null;
    };
    const type = parseType(expr.trim());
    if (!type)
      return fail(
        "is not a type in the annotation notation (`List(of Num)`, `Printable or Null`).",
      );
    const ir = (t: Type): TypeIR | null => {
      switch (t.kind) {
        case "any":
          return { k: "any" };
        case "class": {
          if (t.static) return fail("names a class object; a type is its instances.");
          const of = (i: number) => (t.args?.[i] ? ir(t.args[i]) : { k: "any" as const });
          switch (t.name) {
            case "String":
              return { k: "string" };
            case "Num":
              return { k: "num" };
            case "Bool":
              return { k: "bool" };
            case "Int":
              return { k: "int" };
            case "FilePath":
              return { k: "path" };
            case "Printable":
              return { k: "text" };
            case "Bytes":
              return { k: "bytes", native: "Uint8Array" };
            case "List": {
              const item = of(0);
              return item && { k: "list", of: item };
            }
            case "Map": {
              const key = t.args?.[0];
              if (key && !(key.kind === "class" && key.name === "String"))
                return fail("has a Map whose keys are not Strings; the wire carries String keys.");
              const value = of(1);
              return value && { k: "map", of: value };
            }
          }
          // (Read directly: `classByName` is declared further down this body.)
          const cls = [...classes.values()].find((c) => c.name === t.name);
          if (!cls)
            return fail(`names ${t.name}, which is no generated class (or one not read yet).`);
          return { k: cls.kind === "value" ? "value" : "handle", cls: t.name, byName: true };
        }
        case "union": {
          const rest = t.of.filter((x) => !(x.kind === "class" && x.name === "Null"));
          if (rest.length < t.of.length) {
            const inner = ir(
              rest.length === 1
                ? checkedInvariant(rest[0], "required rest[0]")
                : { kind: "union", of: rest },
            );
            return inner && { ...inner, optional: true };
          }
          if (rest.every((x) => x.kind === "literal" && typeof x.value === "string"))
            return { k: "enum", options: rest.map((x) => (x as { value: string }).value) };
          const parts = rest.map(ir);
          return parts.every(Boolean) ? { k: "oneOf", of: parts as TypeIR[] } : null;
        }
        case "fn": {
          if (t.returns) return fail("gives its block a result; a block cannot answer the host.");
          const params = t.params.map((p, i) => ({
            name: `arg${String(i + 1)}`,
            tsName: `arg${String(i + 1)}`,
            type: ir(p),
          }));
          if (params.some((p) => !p.type)) return null;
          return { k: "fn", params: params as ParamIR[] };
        }
        default:
          return fail(`has no wire type (${t.kind}); write a class, a union or a List.`);
      }
    };
    return ir(type);
  }

  function mapType(type: ts.Type, ctx: Ctx, depth = 0): TypeIR | null {
    const fail = (why: string): null => {
      problems.push(`${ctx.where}: ${why}`);
      return null;
    };
    if (ctx.typeExpr) return parseTypeExpr(ctx.typeExpr, ctx.where);
    if (depth > 10)
      return fail("the type is too deep to map; name it (an interface) or use @wren-type.");
    // NoInfer<T> only steers TypeScript's inference: it crosses as T.
    if (type.flags & ts.TypeFlags.Substitution)
      return mapType((type as ts.SubstitutionType).baseType, ctx, depth + 1);
    // A type parameter crosses as its constraint (generics erase).
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = checker.getBaseConstraintOfType(type);
      if (!constraint || constraint === type || constraint.flags & ts.TypeFlags.Unknown)
        return fail(
          `the type parameter ${checker.typeToString(type)} has no constraint to cross as.`,
        );
      return mapType(constraint, ctx, depth + 1);
    }
    // sdk/std/json-value.ts's JsonValue: any value a script has (Wren's JSON).
    if (
      (type.aliasSymbol?.name === "JsonValue" || type.aliasSymbol?.name === "CanonicalValue") &&
      declFile(type.aliasSymbol) === "sdk/std/json-value.ts"
    )
      return { k: "any" };
    const flags = type.flags;
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      return fail(
        `type ${checker.typeToString(type)} is not a wire type: tighten the TypeScript signature (last resort: @wren-type).`,
      );
    if (type.isStringLiteral() && ctx.position !== "return")
      return { k: "string", literals: [type.value] };
    const prefix = templatePrefix(type);
    if (prefix && ctx.position !== "return") return { k: "string", prefix };
    if (flags & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral | ts.TypeFlags.TemplateLiteral))
      return { k: ctx.text ? "text" : "string" };
    if (type.isNumberLiteral() && ctx.position !== "return")
      return { k: Number.isInteger(type.value) ? "int" : "num", literals: [type.value] };
    if (flags & (ts.TypeFlags.Number | ts.TypeFlags.NumberLiteral))
      return { k: ctx.int ? "int" : "num" };
    if (flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)) return { k: "bool" };
    if (flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Null)) {
      if (ctx.position === "return") return { k: "void" };
      return fail("a parameter or field cannot be only null/undefined.");
    }
    if (type.isUnion()) {
      const rest = type.types.filter((t) => !isNullish(t));
      // `JsonValue | undefined` (an optional JsonValue) flattens and loses
      // its alias: recognise it by assignability both ways.
      const json = jsonValueType();
      if (json && type.types.some((t) => t.flags & ts.TypeFlags.Undefined)) {
        const defined = type.types.filter((t) => !(t.flags & ts.TypeFlags.Undefined));
        const within = defined.every((t) => checker.isTypeAssignableTo(t, json));
        const covers = (json.isUnion() ? json.types : [json]).every((j) =>
          defined.some((t) => checker.isTypeAssignableTo(j, t)),
        );
        if (within && covers) return { k: "any", optional: true };
      }
      // Every member a byte container (BufferSource | Blob): raw bytes.
      if (rest.length > 1 && rest.every(isBytes)) {
        const bytes: TypeIR = { k: "bytes", native: "Uint8Array" };
        return rest.length === type.types.length ? bytes : { ...bytes, optional: true };
      }
      const nullish = rest.length !== type.types.length;
      const inner = mapUnion(type, rest, ctx, depth);
      if (!inner) return null;
      if (!nullish) return inner;
      if (inner.k === "void") return inner;
      const nullOnly =
        type.types.some((t) => t.flags & ts.TypeFlags.Null) &&
        !type.types.some((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
      return { ...inner, optional: true, ...(nullOnly ? { nullable: true } : {}) };
    }
    // A branded primitive (`number & { __widgetId: … }`) crosses as the
    // primitive it is.
    if (type.isIntersection()) {
      const primitive = type.types.find(
        (t) => t.flags & (ts.TypeFlags.Number | ts.TypeFlags.String | ts.TypeFlags.Boolean),
      );
      if (primitive) return mapType(primitive, ctx, depth + 1);
    }
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      const args = checker.getTypeArguments(type as ts.TypeReference);
      if (checker.isTupleType(type) && new Set(args.map((a) => checker.typeToString(a))).size > 1)
        return fail(`the tuple ${checker.typeToString(type)} mixes types: use an interface.`);
      const elem = itemAt(args, 0);
      if (!elem) return fail("an untyped array.");
      const of = mapType(
        elem,
        { ...ctx, position: ctx.position === "return" ? "return" : "field" },
        depth + 1,
      );
      return of ? { k: "list", of } : null;
    }
    const sym = type.getSymbol() ?? type.aliasSymbol;
    const name = sym?.name ?? "";
    if (name === "Promise") {
      if (ctx.position !== "return") return fail("a Promise is only a return type.");
      const arg = itemAt(checker.getTypeArguments(type as ts.TypeReference), 0);
      return arg ? mapType(arg, ctx, depth + 1) : { k: "void" };
    }
    if (name === "Uint8Array" || name === "ArrayBuffer" || name === "Blob")
      return { k: "bytes", native: name };
    if (isBytes(type)) return { k: "bytes", native: "Uint8Array" };
    if (contextOf(type))
      return fail(
        "a Window, AbortSignal, Program or UiEnvironment is supplied by the caller: it can only be a parameter or an options field.",
      );
    const calls = type.getCallSignatures();
    if (calls.length) {
      if (ctx.position !== "param")
        return fail("a function is only a parameter type (a block the script passes).");
      return mapFn(checkedInvariant(calls[0], "required calls[0]"), ctx);
    }
    // A String-keyed Map of scalars (`Record<string, string>`, request
    // headers; a property grid's `string | number | boolean` values): no
    // named properties, one string index signature. Scalars cross the wire
    // as themselves, so a union of them needs no per-value conversion.
    if (isStringMap(type)) {
      const value = checkedInvariant(
        checker.getIndexInfosOfType(type)[0],
        "required checker.getIndexInfosOfType(type)[0]",
      ).type;
      const of = mapType(
        value,
        { ...ctx, position: ctx.position === "return" ? "return" : "field" },
        depth + 1,
      );
      if (!of) return null;
      const scalar = (t: TypeIR) => ["string", "int", "num", "bool"].includes(t.k) && !t.optional;
      // Plain data: a value or a record (converted entry by entry), never
      // an object the host keeps (a handle) or a block.
      const data = (t: TypeIR): boolean =>
        !t.optional &&
        (t.k === "value" || t.k === "record" || (t.k === "list" && (scalar(t.of) || data(t.of))));
      if (!(of.k === "oneOf" ? of.of.every(scalar) : scalar(of) || data(of)))
        return fail(
          `a Map's values must be scalars (String, Num or Bool) or plain values (or lists of them), not ${checker.typeToString(value)}.`,
        );
      return { k: "map", of };
    }
    const file = declFile(sym);
    if (
      !file ||
      file.includes("node_modules") ||
      /(^|\/)lib\.[^/]*\.d\.ts$/.test(file) ||
      file.includes("typescript")
    )
      return fail(`${checker.typeToString(type)} is a native type: it cannot cross to Wren.`);
    if (!(flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)))
      return fail(`unmapped type ${checker.typeToString(type)}.`);
    // A named type alias names the class, even when its target is an
    // anonymous object literal (whose own symbol is `__type`).
    const aliasDecl = type.aliasSymbol?.declarations?.[0];
    const decl =
      aliasDecl && ts.isTypeAliasDeclaration(aliasDecl) ? aliasDecl : sym?.declarations?.[0];
    if (decl && ts.isClassDeclaration(decl)) {
      const cls = classFor(decl);
      return cls ? { k: cls.kind, cls: cls.name } : null;
    }
    // An interface is a value when a member returns it, and everywhere when
    // it says so (@wren-value): then what one member returns, another takes
    // (StyledDocument.markdown's document, MarkdownView's).
    if (
      decl &&
      (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) &&
      (ctx.position === "return" || tagsOf(decl, "class", ctx.where).value)
    ) {
      const cls = classFor(decl);
      return cls ? { k: cls.kind, cls: cls.name } : null;
    }
    // A record that contains itself (a tree's nodes) is named, not inlined.
    const named = decl && (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl));
    if (named && recordStack.includes(decl)) {
      if (ctx.position === "return")
        return fail("a record that contains itself cannot be returned; make it a value class.");
      return { k: "self", ts: decl.name.text, file: rel(decl.getSourceFile()) };
    }
    if (named) recordStack.push(decl);
    const rec = mapRecord(type, ctx, depth);
    if (named) recordStack.pop();
    if (!rec) return null;
    // The adapter revives a self-containing record by dropping nulls only,
    // so every field must be plain data.
    const plain = (t: TypeIR): boolean =>
      t.k === "list"
        ? plain(t.of)
        : t.k === "record"
          ? t.fields.every((f) => plain(f.type))
          : ["string", "int", "num", "bool", "text", "path", "enum", "self"].includes(t.k) &&
            !("literals" in t && t.literals) &&
            !("prefix" in t && t.prefix);
    const selfRef = (t: TypeIR): boolean =>
      t.k === "self" ||
      (t.k === "list" && selfRef(t.of)) ||
      (t.k === "record" && t.fields.some((f) => selfRef(f.type)));
    if (rec.fields.some((f) => selfRef(f.type)) && !rec.fields.every((f) => plain(f.type)))
      return fail(
        "a record that contains itself must be plain data (strings, numbers, booleans, lists, records).",
      );
    if (rec.context.length)
      return fail(
        "caller-supplied fields (Window, AbortSignal, Program, UiEnvironment) belong in a top-level options parameter.",
      );
    // Every record that crosses is named: its TypeScript name, or the name
    // the declaration wrote (a `sample: ResizeSample` whose `Extract<…>`
    // lost its alias).
    const recordName =
      named && !isLibDecl(decl)
        ? (tagsOf(decl, "class", ctx.where).name ?? decl.name.text)
        : ctx.recordName;
    if (!recordName && rec.fields.length) return fail(ANONYMOUS_RECORD);
    return { k: "record", fields: rec.fields, ...(recordName ? { name: recordName } : {}) };
  }

  /** The named type alias whose union covers every one of `objects`: the
   *  alias a flattened union's object members came from (`number | Length`
   *  flattens to `number | {unit:"px",…} | …`; they are Length's). */
  function owningAlias(
    whole: ts.Type,
    objects: readonly ts.Type[],
  ): ts.TypeAliasDeclaration | null {
    const candidates: ts.TypeAliasDeclaration[] = [];
    const add = (d: ts.Declaration | undefined) => {
      if (d && ts.isTypeAliasDeclaration(d) && !candidates.includes(d)) candidates.push(d);
    };
    add(whole.aliasSymbol?.declarations?.[0]);
    for (const o of objects) {
      add(o.aliasSymbol?.declarations?.[0]);
      // An intersection variant (`{ mode: "hug" } & AxisBounds`) is found
      // through its first part's declaration.
      const part = o.isIntersection() ? itemAt(o.types, 0) : o;
      let n: ts.Node | undefined = (part?.getSymbol()?.declarations?.[0] as ts.Node | undefined)
        ?.parent;
      while (
        n &&
        (ts.isUnionTypeNode(n) || ts.isParenthesizedTypeNode(n) || ts.isIntersectionTypeNode(n))
      )
        n = n.parent;
      if (n && ts.isTypeAliasDeclaration(n)) add(n);
    }
    for (const alias of candidates) {
      const symbol = checker.getSymbolAtLocation(alias.name);
      if (!symbol) throw new Error(`Missing type alias symbol: ${alias.name.text}`);
      const declared = checker.getDeclaredTypeOfSymbol(symbol);
      const members = declared.isUnion() ? declared.types : [declared];
      if (objects.every((o) => members.includes(o))) {
        // The alias itself may mix in scalars (LengthValue = number | Length):
        // then the class is the object part's own alias, found above.
        if (members.every((m) => m.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)))
          return alias;
      }
    }
    return null;
  }

  /** A union's non-null members as one wire type: literals of one kind an
   *  enum/num/bool, a named union of object types its value class, and
   *  scalars mixed with those a `oneOf` (Wren tells them apart by class). */
  function mapUnion(
    whole: ts.Type,
    rest: readonly ts.Type[],
    ctx: Ctx,
    depth: number,
  ): TypeIR | null {
    const fail = (why: string): null => {
      problems.push(`${ctx.where}: ${why}`);
      return null;
    };
    if (rest.length === 1)
      return mapType(checkedInvariant(rest[0], "required rest[0]"), ctx, depth + 1);
    const strings = rest.filter(
      (t) => t.flags & (ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral),
    );
    const literals = rest.filter((t) => t.isStringLiteral());
    const numbers = rest.filter(
      (t) => t.flags & (ts.TypeFlags.Number | ts.TypeFlags.NumberLiteral),
    );
    const bools = rest.filter(
      (t) => t.flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral),
    );
    const objects = rest.filter(
      (t) =>
        !strings.includes(t) &&
        !literals.includes(t as ts.StringLiteralType) &&
        !numbers.includes(t) &&
        !bools.includes(t),
    );
    const parts: TypeIR[] = [];
    const prefix =
      strings.length === 1
        ? templatePrefix(checkedInvariant(strings[0], "required strings[0]"))
        : undefined;
    if (prefix && !literals.length && ctx.position !== "return")
      parts.push({ k: "string", prefix });
    else if (strings.length) parts.push({ k: ctx.text ? "text" : "string" });
    else if (literals.length)
      parts.push(
        literals.length >= 2
          ? { k: "enum", options: writtenOrder(literals.map((l) => l.value)) }
          : {
              k: "string",
              ...(ctx.position !== "return"
                ? { literals: [checkedInvariant(literals[0], "required literals[0]").value] }
                : {}),
            },
      );
    if (numbers.length) {
      const allLiteral = numbers.every((n) => n.isNumberLiteral());
      // Ascending: TypeScript keeps a union's numbers in the order it met them.
      const values = allLiteral ? numbers.map((n) => n.value).sort((a, b) => a - b) : [];
      const ints = !!ctx.int || (allLiteral && values.every(Number.isInteger));
      parts.push({
        k: ints ? "int" : "num",
        ...(allLiteral && ctx.position !== "return" ? { literals: values } : {}),
      });
    }
    if (bools.length) parts.push({ k: "bool" });
    // Arrays and classes are alternatives of their own (`string | Run |
    // (string | Run)[]`); a class left out of Wren (`@wren-ts-only`,
    // `@wren-after-release`) drops out, so the union widens when its class
    // lands.
    const classDeclOf = (t: ts.Type) =>
      (t.getSymbol()?.declarations ?? []).find((d) => ts.isClassDeclaration(d));
    for (const t of objects.filter((o) => checker.isArrayType(o) || classDeclOf(o))) {
      const cls = classDeclOf(t);
      if (
        cls &&
        isLeftOut(
          foldedClassTags(cls),
          checkedInvariant(t.getSymbol(), "required t.getSymbol()").name,
          cls,
        )
      )
        continue;
      const one = mapType(t, ctx, depth + 1);
      if (!one) return null;
      parts.push(one);
    }
    const shaped = objects.filter((o) => !checker.isArrayType(o) && !classDeclOf(o));
    if (shaped.length === 1) {
      const one = mapType(checkedInvariant(shaped[0], "required shaped[0]"), ctx, depth + 1);
      if (!one) return null;
      parts.push(one);
    } else if (shaped.length > 1) {
      if (shaped.every(isBytes)) parts.push({ k: "bytes", native: "Uint8Array" });
      else {
        const alias = owningAlias(whole, shaped);
        if (!alias)
          return fail(
            `the union ${checker.typeToString(whole)} mixes object types that no one type alias names: name the union.`,
          );
        // What a member takes is a record, as for an interface: a script
        // writes a Map literal with the variant's fields (PropertyGrid's
        // specs). What one returns, or a @wren-value union, is a value.
        // A union that contains itself (a document's blocks) stays a value.
        const record =
          ctx.position !== "return" && !tagsOf(alias, "class", ctx.where).value
            ? unionRecord(alias, shaped, ctx)
            : undefined;
        if (record === null) return null;
        if (record) parts.push(record);
        else {
          const cls = classFor(alias);
          if (!cls) return null;
          parts.push({ k: "value", cls: cls.name });
        }
      }
    }
    if (parts.length === 1) return checkedInvariant(parts[0], "required parts[0]");
    // Two values (or handles) of different classes are told apart by class
    // (`fill is Gradient`), so a class is its own alternative.
    const kinds = parts.map((p) =>
      p.k === "enum" || p.k === "text"
        ? "string"
        : p.k === "int"
          ? "num"
          : p.k === "value" || p.k === "handle"
            ? `${p.k}:${p.cls}`
            : p.k,
    );
    if (new Set(kinds).size !== kinds.length)
      return fail(
        `the union ${checker.typeToString(whole)} has two alternatives of one Wren class.`,
      );
    // A value crosses back as bare fields: Wren could not tell which
    // alternative came back.
    if (ctx.position !== "param" && parts.some((p) => p.k === "value" || p.k === "record"))
      return fail(
        `the union ${checker.typeToString(whole)} mixes a value with scalars: only a parameter may.`,
      );
    return { k: "oneOf", of: parts };
  }

  /** The record a union of object types is where a member takes it, or
   *  undefined when the union contains itself (it is a value then). */
  function unionRecord(
    alias: ts.TypeAliasDeclaration,
    variants: readonly ts.Type[],
    ctx: Ctx,
  ): TypeIR | null | undefined {
    if (recursiveUnions.has(alias)) return undefined;
    if (unionStack.includes(alias)) {
      recursiveUnions.add(alias);
      return undefined;
    }
    const before = problems.length;
    unionStack.push(alias);
    const fields = mergedFields(variants, { ...ctx, position: "field" }, ctx.where);
    unionStack.pop();
    if (recursiveUnions.has(alias)) {
      problems.length = before;
      return undefined;
    }
    return fields
      ? {
          k: "record",
          fields,
          name: tagsOf(alias, "class", ctx.where).name ?? alias.name.text,
          union: { ts: alias.name.text, file: rel(alias.getSourceFile()) },
        }
      : null;
  }

  /** A union of object types as one field list: every variant's fields,
   *  each optional unless every variant has it. */
  function mergedFields(variants: readonly ts.Type[], ctx: Ctx, where: string): FieldIR[] | null {
    const byName = new Map<string, { field: FieldIR; count: number }>();
    for (const v of variants) {
      const rec = mapRecord(v, ctx, 0);
      if (!rec) return null;
      // A caller-supplied field or a @wren-local flag has no place in a
      // merged union: say so rather than drop it.
      if (rec.context.length || rec.flags.length) {
        problems.push(
          `${where}: a union's variants cannot carry caller-supplied fields or @wren-local methods.`,
        );
        return null;
      }
      for (const f of rec.fields) {
        const had = byName.get(f.name);
        if (!had) byName.set(f.name, { field: f, count: 1 });
        else {
          const merged = mergeTypes(had.field.type, f.type);
          if (!merged) {
            problems.push(`${where}: field ${f.name} has unrelated types across the union.`);
            return null;
          }
          had.field = {
            ...had.field,
            type: merged,
            description: had.field.description || f.description,
          };
          had.count++;
        }
      }
    }
    return [...byName.values()].map(({ field, count }) =>
      count === variants.length ? field : { ...field, type: { ...field.type, optional: true } },
    );
  }

  /** One wire type for a field two union variants both declare. */
  function mergeTypes(a: TypeIR, b: TypeIR): TypeIR | null {
    const optional = !!(a.optional || b.optional);
    const opt = (t: TypeIR): TypeIR => (optional ? { ...t, optional: true } : t);
    const base = (t: TypeIR) => JSON.stringify({ ...t, optional: false, nullable: false });
    if (base(a) === base(b)) return opt(a);
    const lit = (t: TypeIR) =>
      t.k === "enum" ? t.options : t.k === "string" ? (t.literals?.map(String) ?? null) : undefined;
    const la = lit(a);
    const lb = lit(b);
    if (la !== undefined && lb !== undefined) {
      if (la === null || lb === null) return opt({ k: "string" });
      return opt({ k: "enum", options: [...new Set([...la, ...lb])] });
    }
    if ((a.k === "int" || a.k === "num") && (b.k === "int" || b.k === "num"))
      return opt({ k: a.k === "int" && b.k === "int" ? "int" : "num" });
    return null;
  }

  /** The named type that declares a property: its interface or class, or
   *  the type alias a literal sits in (`type PressSample = ClickInfo & { … }`). */
  function holderOf(decl: ts.Declaration): string | undefined {
    const holder = decl.parent;
    if (ts.isInterfaceDeclaration(holder) || ts.isClassDeclaration(holder))
      return holder.name?.getText();
    if (!ts.isTypeLiteralNode(holder)) return undefined;
    let up: ts.Node = holder.parent;
    while (
      ts.isIntersectionTypeNode(up) ||
      ts.isUnionTypeNode(up) ||
      ts.isParenthesizedTypeNode(up)
    )
      up = up.parent;
    return ts.isTypeAliasDeclaration(up) ? up.name.getText() : undefined;
  }

  /** An interface or alias that says it is a value (@wren-value) in every
   *  position: a parameter of it takes the value, not an options record. */
  function forcedValue(type: ts.Type, where: string): boolean {
    const decl = type.aliasSymbol?.declarations?.[0] ?? type.getSymbol()?.declarations?.[0];
    return (
      !!decl &&
      (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) &&
      tagsOf(decl, "class", where).value
    );
  }

  function mapRecord(
    type: ts.Type,
    ctx: Ctx,
    depth: number,
  ): {
    fields: FieldIR[];
    context: { tsName: string; context: ContextIR }[];
    flags: { name: string; description: string }[];
  } | null {
    const fields: FieldIR[] = [];
    const context: { tsName: string; context: ContextIR }[] = [];
    const flags: { name: string; description: string }[] = [];
    let ok = true;
    for (const prop of checker.getPropertiesOfType(type)) {
      const decl = prop.valueDeclaration ?? prop.declarations?.[0];
      const where = `${ctx.where} field ${prop.name}`;
      const tags = decl ? tagsOf(decl, "field", where) : undefined;
      if (tags?.hidden || prop.name.startsWith("_")) continue;
      const holderName = decl ? holderOf(decl) : undefined;
      if (decl && isLeftOut(tags, holderName ? `${holderName}.${prop.name}` : prop.name, decl))
        continue;
      const pt = checker.getTypeOfSymbol(prop);
      // A `@wren-local` no-argument method (an event's preventDefault()):
      // recorded in the VM, read by the embedder after the handler.
      if (tags?.local) {
        const sigs = pt.getCallSignatures();
        if (
          sigs.length !== 1 ||
          checkedInvariant(sigs[0], "required sigs[0]").parameters.length !== 0
        ) {
          problems.push(`${where}: @wren-local is for a method with no parameters.`);
          ok = false;
          continue;
        }
        const description = decl ? docOf(jsDocs(decl)).description : "";
        if (!description) {
          problems.push(`${where}: needs a JSDoc description (it is exposed to Wren).`);
          ok = false;
          continue;
        }
        flags.push({
          name: tags.name ?? prop.name,
          description,
          ...(tags.localThen ? { alsoCalls: tags.localThen } : {}),
        });
        continue;
      }
      const cx = contextOf(pt);
      if (cx) {
        context.push({ tsName: prop.name, context: cx });
        continue;
      }
      const recordName = writtenTypeName(decl);
      const mapped = mapType(
        pt,
        {
          where,
          position: ctx.position === "return" ? "return" : "field",
          ...(recordName ? { recordName } : {}),
          ...(tags?.int ? { int: true } : {}),
          ...(tags?.text ? { text: true } : {}),
          ...(tags?.type ? { typeExpr: tags.type } : {}),
        },
        depth + 1,
      );
      if (!mapped) {
        ok = false;
        continue;
      }
      const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
      if (tags?.formula && mapped.k !== "string") {
        problems.push(`${where}: @wren-formula is for a String field (the formula's text).`);
        ok = false;
        continue;
      }
      if (tags?.cellTemplate && mapped.k !== "bool") {
        problems.push(
          `${where}: @wren-cell-template is for a boolean field (the column has a template).`,
        );
        ok = false;
        continue;
      }
      fields.push({
        name: tags?.name ?? prop.name,
        tsName: prop.name,
        type: optional && !mapped.optional ? { ...mapped, optional: true } : mapped,
        description: decl ? docOf(jsDocs(decl)).description : "",
        ...(tags?.formula ? { formula: tags.formula } : {}),
        ...(tags?.rowsFrom ? { rowsFrom: tags.rowsFrom } : {}),
        ...(tags?.cellTemplate ? { cellTemplate: true as const } : {}),
      });
    }
    return ok ? { fields, context, flags } : null;
  }

  function mapFn(sig: ts.Signature, ctx: Ctx): TypeIR | null {
    const ret = checker.getReturnTypeOfSignature(sig);
    const retOk =
      ret.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Unknown) ||
      (ret.getSymbol()?.name === "Promise" &&
        (checker.getTypeArguments(ret as ts.TypeReference)[0]?.flags ?? 0) &
          (ts.TypeFlags.Void | ts.TypeFlags.Undefined));
    if (!retOk) {
      problems.push(
        `${ctx.where}: a callback that returns a value cannot be answered by a worker VM: change the TypeScript API to a value shape (bindings plan § 9 #1).`,
      );
      return null;
    }
    const params: ParamIR[] = [];
    for (const p of sig.parameters) {
      const pt = checker.getTypeOfSymbol(p);
      const recordName = writtenTypeName(p.valueDeclaration);
      const mapped = mapType(pt, {
        where: `${ctx.where} (${p.name})`,
        position: "return",
        ...(recordName ? { recordName } : {}),
      });
      if (!mapped) return null;
      params.push({ name: p.name, tsName: p.name, type: mapped });
    }
    return { k: "fn", params };
  }

  // ── Classes ────────────────────────────────────────────────────────────

  /** Claim a generated class's bare name. The binding runtime registers
   *  every generated class by that name (`Refs_.registerClass`,
   *  `ClassModules_`), so a second module's class of the same name would
   *  silently replace the first: refuse it. */
  function claimName(name: string, where: string) {
    const prior = classNames.get(name);
    if (prior && prior !== where)
      problems.push(
        `${where}: the class ${name} is already generated from ${prior} — generated class names are global (the binding runtime registers classes by name); rename one with @wren-name.`,
      );
    classNames.set(name, where);
  }

  function isPublic(
    member: ts.ClassElement | ts.TypeElement,
  ): member is (ts.ClassElement | ts.TypeElement) & { name: ts.PropertyName } {
    const flags = ts.getCombinedModifierFlags(member as ts.Declaration);
    if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return false;
    const name = member.name;
    if (!name || ts.isPrivateIdentifier(name) || ts.isComputedPropertyName(name)) return false;
    return !name.getText().startsWith("_");
  }

  function classFor(decl: ts.Declaration): ClassBuilder | null {
    const have = classes.get(decl);
    if (have) return have;
    const file = rel(decl.getSourceFile());
    const tsName = (decl as ts.NamedDeclaration).name?.getText() ?? "";
    const where = `${file}: ${tsName}`;
    const home = homes.get(decl) ?? file;
    if (home.startsWith("apps/") && (ts.isClassDeclaration(decl) || !appOfServiceFile(home))) {
      problems.push(
        `${where}: an app's Wren service crosses data only; declare it as an interface or type alias in apps/<id>/wren.ts (a class needs the app's module, which the generated bindings never import).`,
      );
      return null;
    }
    if (isInternal(decl) && !homes.has(decl)) {
      problems.push(
        `${where}: a member's type reaches this class under internal/, and no public module re-exports it; export it from the area's public file.`,
      );
      return null;
    }
    const tags = tagsOf(decl, "class", where);
    if (tags.hidden) {
      problems.push(
        `${where}: a member's type reaches this @wren-hidden class; hide the member too.`,
      );
      return null;
    }
    if (tags.notInWren) {
      problems.push(
        `${where}: a member's type reaches this @wren-${tags.notInWren.kind} class; leave the member out too (@wren-ts-only or @wren-after-release, with why).`,
      );
      return null;
    }
    const isClass = ts.isClassDeclaration(decl);
    const members = isClass ? decl.members : ts.isInterfaceDeclaration(decl) ? decl.members : [];
    const dataOnly = isClass
      ? decl.members.every(
          (m) =>
            !isPublic(m) ||
            ts.isConstructorDeclaration(m) ||
            (ts.isPropertyDeclaration(m) &&
              (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Readonly) !== 0 &&
              !(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static)) ||
            ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static,
        )
      : // A `@wren-local` method (an event's preventDefault()) is answered in
        // the VM, so it leaves an interface a value.
        members.every(
          (m) =>
            !ts.isMethodSignature(m) || tagsOf(m, "member", `${where}.${m.name.getText()}`).local,
        );
    // A class that extends another is a handle (a widget with only a
    // constructor is still a widget).
    const derived = isClass && !!baseClassOf(decl);
    const kind: "value" | "handle" = tags.value
      ? "value"
      : tags.handle
        ? "handle"
        : dataOnly && !derived
          ? "value"
          : "handle";
    // Every placeable widget is a control (G1.5), tagged or not: its
    // category and container stand on their own.
    // `@wren-container` (placed), `@wren-container flow row|column` (a Row
    // or Box: its properties lay the children out), `… own` (the widget
    // lays them out itself: a Toolbar).
    // `… flow=<row> [columns=<row>] [rowSizes=<row>]` (a Box): placed until
    // its own `flow` row says row, column or grid.
    const containerWords = (tags.container ?? "").trim().split(/\s+/).filter(Boolean);
    const flowSpec: NonNullable<NonNullable<ClassBuilder["control"]>["flow"]> | undefined =
      containerWords[0] === "flow" &&
      (containerWords[1] === "row" || containerWords[1] === "column") &&
      (containerWords.length === 2 || (containerWords.length === 3 && containerWords[2] === "own"))
        ? { direction: containerWords[1], own: containerWords[2] === "own" }
        : undefined;
    const byPairs = containerWords.map((w) => /^(flow|columns|rowSizes)=([A-Za-z_]\w*)$/.exec(w));
    const by = Object.fromEntries(byPairs.flatMap((m) => (m ? [[m[1], m[2]]] : []))) as {
      flow?: string;
      columns?: string;
      rowSizes?: string;
    };
    const flowBy =
      !flowSpec &&
      containerWords.length &&
      byPairs.every(Boolean) &&
      Object.keys(by).length === containerWords.length &&
      by.flow !== undefined
        ? {
            direction: by.flow,
            ...(by.columns !== undefined ? { columns: by.columns } : {}),
            ...(by.rowSizes !== undefined ? { rowSizes: by.rowSizes } : {}),
          }
        : undefined;
    if (tags.container !== undefined && containerWords.length && !flowSpec && !flowBy)
      problems.push(
        `${where}: @wren-container takes nothing, "flow row|column [own]", or "flow=<row> [columns=<row>] [rowSizes=<row>]".`,
      );
    const control =
      tags.control !== undefined || tags.category !== undefined || tags.container !== undefined
        ? {
            spec: (tags.control ?? "").trim(),
            category: (tags.category ?? "").trim() || "General",
            ...(tags.container !== undefined
              ? {
                  container: flowSpec ? ("flow" as const) : ("place" as const),
                  ...(flowSpec ? { flow: flowSpec } : {}),
                  ...(flowBy ? { flowBy } : {}),
                }
              : {}),
          }
        : undefined;
    const ir: ClassBuilder = {
      ...(control ? { control } : {}),
      ...(tags.tray !== undefined ? { tray: { spec: tags.tray.trim() } } : {}),
      ...(tags.exclusiveGroup !== undefined ? { exclusiveGroup: tags.exclusiveGroup } : {}),
      ...(tags.placed !== undefined ? { placed: tags.placed } : {}),
      ...(tags.designOutline !== undefined ? { designOutline: tags.designOutline } : {}),
      ...(tags.role !== undefined ? { role: tags.role } : {}),
      ...(tags.paintSurface !== undefined ? { paintSurface: tags.paintSurface } : {}),
      ...(tags.trayDispose !== undefined ? { trayDispose: tags.trayDispose } : {}),
      name: tags.name ?? tsName,
      tsName,
      kind,
      declaration: isClass ? "class" : "interface",
      file,
      module: wrenModulePath(home),
      ...documented(docOf(jsDocs(decl)), where),
      fields: [],
      props: [],
      methods: [],
      statics: [],
      staticProps: [],
      constructor: null,
      extends: null,
      events: [],
    };
    claimName(ir.name, file);
    classes.set(decl, ir);
    classHome.set(ir, home);
    // Members are read after every class is registered (types may refer
    // back to this one).
    pendingClasses.push(() => {
      fillClass(ir, decl, members);
    });
    return ir;
  }

  function fillClass(
    ir: ClassBuilder,
    decl: ts.Declaration,
    members: ts.NodeArray<ts.ClassElement | ts.TypeElement> | readonly never[],
  ) {
    const owner = ir.name;
    const type = checker.getTypeAtLocation(decl);
    if (!ts.isClassDeclaration(decl)) {
      if (ir.kind === "value") {
        const where = `${ir.file}: ${ir.tsName}`;
        for (const m of members)
          refuseOperator(m, `${where}.${m.name?.getText() ?? ""}`, "a value's field");
        // A union of object types (`Length`, `ThemeColor`): one value whose
        // fields are every variant's, each optional unless all have it.
        if (type.isUnion()) {
          const variants = type.types.filter((t) => !isNullish(t));
          const fields = mergedFields(variants, { where, position: "return" }, where);
          if (!fields) return;
          ir.union = true;
          ir.fields = fields;
          return;
        }
        // An interface or type alias: its properties are the value's fields.
        const rec = mapRecord(type, { where, position: "return" }, 0);
        if (rec) {
          ir.fields = rec.fields;
          if (rec.flags.length) ir.flags = rec.flags;
        }
        return;
      }
      // An interface with methods: a handle over the object that
      // implements it; its properties read (and, unless readonly, write)
      // that object's.
      for (const m of members as ts.NodeArray<ts.TypeElement>) {
        if (!isPublic(m)) continue;
        const tsName = m.name.getText();
        const where = `${ir.file}: ${owner}.${tsName}`;
        if (refuseOperator(m, where, "an interface's member")) continue;
        const tags = tagsOf(m, "member", where);
        if (tags.hidden) continue;
        if (ts.isMethodSignature(m)) {
          const fn = readFunction(m, tags.name ?? tsName, where, tags);
          if (fn) ir.methods.push(fn);
          continue;
        }
        if (ts.isPropertySignature(m)) {
          const mapped = mapType(checker.getTypeAtLocation(m), {
            where,
            position: "return",
            ...(tags.int ? { int: true } : {}),
            ...(tags.type ? { typeExpr: tags.type } : {}),
          });
          if (!mapped) continue;
          const readOnly = (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Readonly) !== 0;
          ir.props.push({
            name: tags.name ?? tsName,
            tsName,
            type: mapped,
            readOnly,
            ...documented(docOf(jsDocs(m)), where),
          });
          continue;
        }
        problems.push(`${where}: this kind of interface member cannot be generated; hide it.`);
      }
      return;
    }
    const accessors = new Map<
      string,
      { get?: ts.GetAccessorDeclaration; set?: ts.SetAccessorDeclaration; isStatic?: boolean }
    >();
    // The class's own members, then each ungenerated ancestor's (folded in:
    // Wren sees them on this class); the nearest generated ancestor is the
    // Wren superclass and declares its own. A name the class already has
    // hides an ancestor's (an override).
    const sources: { owner: string; file: string; member: ts.ClassElement }[] = [];
    const seen = new Set<string>();
    const nameOf = (m: ts.ClassElement) =>
      ts.isConstructorDeclaration(m) ? "constructor" : (m.name?.getText() ?? "");
    const take = (c: ts.ClassDeclaration, own: boolean) => {
      const owner = c.name?.getText() ?? "";
      const file = rel(c.getSourceFile());
      const names = new Set<string>();
      for (const m of c.members) {
        const n = nameOf(m);
        // Only the class's own constructor is a script's.
        if (!own && n === "constructor") continue;
        if (seen.has(n)) continue;
        // Overloads: the implementation (the declaration with a body) is
        // the one generated; its optional parameters are the arities.
        const hasBody = (x: ts.ClassElement) =>
          (ts.isMethodDeclaration(x) || ts.isConstructorDeclaration(x)) && !!x.body;
        const prior = sources.findIndex(
          (e) => e.owner === owner && nameOf(e.member) === n && !ts.isAccessor(e.member),
        );
        if (prior >= 0) {
          if (
            hasBody(m) &&
            !hasBody(checkedInvariant(sources[prior], "required sources[prior]").member)
          )
            sources[prior] = { owner, file, member: m };
          continue;
        }
        names.add(n);
        sources.push({ owner, file, member: m });
      }
      for (const n of names) seen.add(n);
    };
    const classDecl = decl;
    take(classDecl, true);
    for (let base = baseClassOf(classDecl); base; base = baseClassOf(base)) {
      // Generated: exported by a tagged module, or declared in a public
      // file (the kernel's WidgetNode); a private one (internal/, platform)
      // folds into its subclass.
      const basePublic = !isInternal(base);
      if ((exportedClasses.has(base) || basePublic) && !foldedClassTags(base).notInWren) {
        const parent = classFor(base);
        if (parent) ir.extends = parent.name;
        // Members an ancestor declares are the superclass's to generate.
        const inherited = new Set<string>();
        for (let b: ts.ClassDeclaration | null = base; b; b = baseClassOf(b))
          for (const m of b.members) inherited.add(nameOf(m));
        for (let i = sources.length - 1; i >= 0; i--) {
          const m = checkedInvariant(sources[i], "required sources[i]").member;
          const n = nameOf(m);
          if (
            n !== "constructor" &&
            inherited.has(n) &&
            ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Override
          ) {
            // Its design tags still refine the row on this class.
            const t = tagsOf(
              m,
              "member",
              `${checkedInvariant(sources[i], "required sources[i]").file}: ${ir.name}.${n}`,
            );
            // So does `@wren-template` (a subclass's own default row, on
            // the hook it overrides).
            if (t.template) {
              if (ir.template)
                problems.push(
                  `${checkedInvariant(sources[i], "required sources[i]").file}: @wren-template is given twice in ${ir.name}.`,
                );
              else ir.template = t.template;
            }
            if (t.design !== undefined || t.default !== undefined) {
              const overrides = new Map(ir.designOverrides ?? []);
              overrides.set(n, {
                description: docOf(jsDocs(m)).description,
                tag: (t.design ?? "").trim(),
                ...(t.default !== undefined ? { default: t.default.trim() } : {}),
              });
              ir.designOverrides = overrides;
            }
            sources.splice(i, 1);
          }
        }
        break;
      }
      // A private ancestor folds into its subclass, its class-level
      // designer facts included: each inherited one (FOLDED_CLASS_FACTS)
      // the class does not declare itself is the nearest folded ancestor's
      // (a Shape paints itself through Drawn). Own-only facts (`role`,
      // `@wren-control order=`) never fold.
      const folded = foldedClassTags(base);
      for (const key of FOLDED_CLASS_FACTS)
        if (ir[key] === undefined && folded[key] !== undefined)
          (ir as Record<typeof key, unknown>)[key] = folded[key];
      take(base, false);
    }
    /** One-parameter fluent methods and zero-parameter readers, by name:
     *  paired into properties once every member is read. */
    const fluentOne = new Map<
      string,
      { fn: MethodIR; type: TypeIR; design?: { row: boolean; tag: string; default?: string } }
    >();
    const readers = new Map<string, MethodIR>();
    // `this`, or `Promise<this>` (an async fluent method: Form.show waits for
    // the desktop, then the chain goes on with the receiver).
    const isThisReturn = (m: ts.MethodDeclaration) =>
      m.type?.kind === ts.SyntaxKind.ThisType ||
      (!!m.type &&
        ts.isTypeReferenceNode(m.type) &&
        m.type.typeName.getText() === "Promise" &&
        m.type.typeArguments?.length === 1 &&
        checkedInvariant(m.type.typeArguments[0], "required m.type.typeArguments[0]").kind ===
          ts.SyntaxKind.ThisType);
    /** A member's `@wren-slot`s: a constructor's Widget parameters, or a
     *  fluent setter's one Widget parameter (`setter` its name). */
    const addSlots = (
      m: ts.ConstructorDeclaration | ts.MethodDeclaration,
      tags: Tags,
      where: string,
      setter: string | null,
    ) => {
      if (!tags.slots.length) return;
      if (!ir.control) {
        problems.push(`${where}: @wren-slot is for a control's members (a placeable widget).`);
        return;
      }
      const slots = [...(ir.control.slots ?? [])];
      for (const slot of tags.slots) {
        const index = m.parameters.findIndex((p) => p.name.getText() === slot.param);
        const type =
          index < 0
            ? null
            : checker.getTypeAtLocation(
                checkedInvariant(m.parameters[index], "required m.parameters[index]"),
              );
        const widget =
          type && /^Widget\b/.test(checker.typeToString(checker.getNonNullableType(type)));
        if (index < 0 || !widget) {
          problems.push(`${where}: @wren-slot ${slot.param} — not a Widget parameter.`);
          continue;
        }
        const keyed = slot.keyed;
        if (keyed) {
          const keyIndex = m.parameters.findIndex((p) => p.name.getText() === keyed.param);
          if (setter === null || keyIndex < 0 || m.parameters.length !== 2) {
            problems.push(
              `${where}: a keyed @wren-slot needs a method of the key and the widget (pane(value, widget)).`,
            );
            continue;
          }
          if (slots.some((s) => s.via.kind === "keyed")) {
            problems.push(`${where}: a control has one keyed @wren-slot at most.`);
            continue;
          }
          slots.push({
            name: "",
            label: slot.label,
            via: {
              kind: "keyed",
              member: setter,
              keyIndex,
              widgetIndex: index,
              list: slot.keyed.list,
            },
          });
          continue;
        }
        if (
          setter !== null &&
          (m.parameters.length !== 1 || !isThisReturn(m as ts.MethodDeclaration))
        ) {
          problems.push(`${where}: @wren-slot on a method needs a fluent setter of one Widget.`);
          continue;
        }
        if (slots.some((s) => s.name === slot.name)) {
          problems.push(`${where}: the slot "${slot.name}" is declared twice.`);
          continue;
        }
        slots.push({
          name: slot.name,
          label: slot.label,
          via:
            setter === null
              ? { kind: "constructor", index, param: slot.param }
              : { kind: "setter", member: setter },
        });
      }
      ir.control = { ...ir.control, slots };
    };
    /** The method `@wren-operator []` names, once one is read. */
    let subscript: string | null = null;
    for (const { owner: declOwner, file: declFile, member: m } of sources) {
      const isStatic = (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) !== 0;
      if (ts.isConstructorDeclaration(m)) {
        const flags = ts.getCombinedModifierFlags(m);
        if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
        if (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Abstract) continue;
        const where = `${ir.file}: ${owner} constructor`;
        if (refuseOperator(m, where, "a constructor")) continue;
        const tags = tagsOf(m, "member", where);
        if (tags.hidden || isLeftOut(tags, `${declOwner}.constructor`, m)) continue;
        const fn = readFunction(m, "new", where, tags);
        if (fn) ir.constructor = fn;
        addSlots(m, tags, where, null);
        continue;
      }
      if (!isPublic(m)) continue;
      const tsName = m.name.getText();
      const where = `${declFile}: ${declOwner}.${tsName}`;
      if (isLeftOut(tagsOf(m, "member", where), `${declOwner}.${tsName}`, m)) continue;
      if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        // Accessors are read after the methods; refuse a subscript on
        // either half here, where each half is seen.
        if (refuseOperator(m, where, "an accessor")) continue;
        const a = accessors.get(`${isStatic ? "static " : ""}${tsName}`) ?? { isStatic };
        if (ts.isGetAccessorDeclaration(m)) a.get = m;
        else a.set = m;
        accessors.set(`${isStatic ? "static " : ""}${tsName}`, a);
        continue;
      }
      const tags = tagsOf(m, "member", where);
      if (tags.hidden) continue;
      if (tags.coalesceParam && !ts.isMethodDeclaration(m)) {
        problems.push(
          `${where}: @wren-coalesce ${tags.coalesceParam} is for a block parameter of a method.`,
        );
        continue;
      }
      if (ts.isMethodDeclaration(m)) addSlots(m, tags, where, tsName);
      // `@wren-template` declares that a designer's row template fills the
      // class's rows; whether the class has the rows API is checked once
      // every member is read.
      if (tags.template) {
        if (ir.template) problems.push(`${where}: @wren-template is given twice in ${owner}.`);
        else ir.template = tags.template;
      }
      // `@wren-spec`/`@wren-editor` and `@wren-rows` declare designer
      // capabilities of a member; their shapes are checked once every
      // member is read.
      if (tags.spec) {
        const specs = ir.specs ?? [];
        if (specs.some((s) => s.key === tags.spec))
          problems.push(`${where}: @wren-spec ${tags.spec} is given twice in ${owner}.`);
        else
          ir.specs = [
            ...specs,
            {
              key: tags.spec,
              member: tags.name ?? tsName,
              ...(tags.editor ? { editor: tags.editor } : {}),
              ...(tags.default !== undefined ? { default: tags.default.trim() } : {}),
            },
          ];
      } else if (tags.editor)
        problems.push(`${where}: @wren-editor names the editor of a @wren-spec.`);
      if (tags.rows) {
        if (ir.rowsSetter) problems.push(`${where}: @wren-rows is given twice in ${owner}.`);
        else {
          ir.rowsSetter = tags.name ?? tsName;
          if (tags.rows.dim !== undefined) ir.rowsDim = tags.rows.dim;
        }
      }
      const hook =
        ts.isMethodDeclaration(m) && !isStatic && ir.kind === "handle" && /^on[A-Z]/.test(tsName);
      if (tags.borrowed && !hook) {
        problems.push(`${where}: @wren-borrowed is for an on<Stem>(handler) event hook.`);
        continue;
      }
      if (tags.coalesce && !hook && !tags.coalesceParam) {
        problems.push(`${where}: @wren-coalesce is for an on<Stem>(handler) event hook.`);
        continue;
      }
      if (tags.hold && !hook) {
        problems.push(`${where}: @wren-hold is for an on<Stem>(handler) event hook.`);
        continue;
      }
      if (tags.cells) {
        if (!hook || tsName !== "onCellNeeded")
          problems.push(
            `${where}: @wren-cells is for the onCellNeeded(handler) hook (beside onCellReleased).`,
          );
        else ir.cells = true;
      }
      if (ts.isPropertyDeclaration(m)) {
        if (refuseOperator(m, where, "a field")) continue;
        if (isStatic) {
          problems.push(
            `${where}: a static field cannot be generated; hide it or make it a function.`,
          );
          continue;
        }
        const readOnly = (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Readonly) !== 0;
        const pt = checker.getTypeAtLocation(m);
        const mapped = mapType(pt, {
          where,
          position: "return",
          ...(tags.int ? { int: true } : {}),
          ...(tags.text ? { text: true } : {}),
          ...(tags.type ? { typeExpr: tags.type } : {}),
        });
        if (!mapped) continue;
        const doc = documented(docOf(jsDocs(m)), where);
        if (ir.kind === "value")
          ir.fields.push({
            name: tags.name ?? tsName,
            tsName,
            type: mapped,
            description: doc.description,
          });
        else ir.props.push({ name: tags.name ?? tsName, tsName, type: mapped, readOnly, ...doc });
        continue;
      }
      if (ts.isMethodDeclaration(m)) {
        // A subscript first: an ordinary instance method spelled `[]`,
        // never a bind, an event, toString or a fluent property.
        if (tags.operator) {
          if (isStatic) refuseOperator(m, where, "a static method");
          else if (ir.kind !== "handle")
            refuseOperator(m, where, "a value class's method (a value crosses as its fields)");
          else if (subscript)
            problems.push(
              `${where}: @wren-operator [] is already ${subscript}'s; a class has one subscript.`,
            );
          else {
            const op = readSubscript(m, where, tags);
            if (op) {
              ir.methods.push(op);
              subscript = `${declOwner}.${tsName}`;
            }
          }
          continue;
        }
        if (!isStatic && ir.kind === "handle" && /^bind[A-Z]/.test(tsName)) {
          const bound = readBind(m, tsName, where, tags);
          if (bound !== undefined) {
            if (bound) ir.methods.push(bound);
            continue;
          }
        }
        if (hook) {
          if (tags.coalesceParam) {
            problems.push(
              `${where}: @wren-coalesce ${tags.coalesceParam} is for a block parameter, not an event hook.`,
            );
            continue;
          }
          const ev = readEvent(ir, m, tsName, where, tags);
          if (ev !== undefined) {
            if (ev) ir.events.push(ev);
            continue;
          }
        }
        if (tags.coalesce && !tags.coalesceParam) {
          problems.push(`${where}: @wren-coalesce is for an on<Stem>(handler) event hook.`);
          continue;
        }
        const fluent = !isStatic && ir.kind === "handle" && isThisReturn(m);
        const fn = readFunction(m, tags.name ?? tsName, where, tags, fluent);
        if (!fn) continue;
        if (isStatic) ir.statics.push(fn);
        else if (tsName === "toString" && fn.params.length === 0)
          ir.props.push({
            name: "toString",
            tsName,
            type: fn.returns,
            readOnly: true,
            viaMethod: true,
            description: fn.description,
            docs: fn.docs,
          });
        else {
          // A fluent method answers nothing (Wren returns its receiver), so
          // it is a one-way post like a property setter: the page is told
          // and the fiber goes on. A failure is the run's error at the
          // caller's line, not something Fiber.try can catch.
          const method: MethodIR = {
            ...fn,
            ...(fluent ? { fluent: true } : {}),
            ...(tags.nowait || (fluent && !fn.async) ? { nowait: true } : {}),
          };
          ir.methods.push(method);
          const crossing = wrenParams(fn.params);
          // The property is optional only when null is a value the setter
          // takes (`background(value: Color | null)`), not when the
          // parameter merely has a default (`enabled(value = true)`).
          if (fluent && crossing.length === 1 && fn.params.length === 1) {
            const type = checkedInvariant(crossing[0], "required crossing[0]").type;
            const design =
              tags.design !== undefined || tags.default !== undefined
                ? {
                    row: tags.design !== undefined,
                    tag: (tags.design ?? "").trim(),
                    ...(tags.default !== undefined ? { default: tags.default.trim() } : {}),
                  }
                : undefined;
            fluentOne.set(fn.name, {
              fn: method,
              type: { ...type, optional: type.nullable === true },
              ...(design ? { design } : {}),
            });
          }
          if (!fluent && crossing.length === 0 && fn.returns.k !== "void" && !fn.async)
            readers.set(fn.name, method);
        }
        continue;
      }
      problems.push(`${where}: this kind of class member cannot be generated; hide it.`);
    }
    // A container (a fluent `children(list)`) follows a list with
    // `each(signal) {|item| … }`, one child per item.
    if (ir.kind === "handle" && ir.methods.some((m) => m.name === "children" && m.fluent))
      ir.methods.push({
        name: "each",
        tsName: "each",
        // Generic in its item (`each(of T)`): the block gets what the list
        // holds, found from what `items` is at the call.
        params: [
          {
            name: "items",
            tsName: "items",
            type: { k: "any", follows: { k: "list", of: { k: "any", param: "T" } } },
          },
          {
            name: "render",
            tsName: "render",
            type: {
              k: "fn",
              params: [{ name: "item", tsName: "item", type: { k: "any", param: "T" } }],
            },
          },
        ],
        returns: { k: "void" },
        async: false,
        fluent: true,
        vm: { kind: "each" },
        typeParams: [{ name: "T" }],
        description:
          "Keeps one child per item of a Signal (or a Fn) holding a List: render makes an item's widget, and an item kept by identity keeps it.",
        docs: '```wren\nimport "gui/toolkit" for Box, Text\nimport "std/signal" for Signal\nvar names = Signal.new(["Ada", "Grace"])\nvar list = Box.new().flow("column").each(names) {|n| Text.new(n) }\nnames.value = names.value + ["Hedy"]\n```',
      });
    // A list with the on-request rows API (fluent `rowKeys(list)`,
    // `spliceRowKeys(at, removed, list, expected)` and `selectedKey(key)`, and the RowNeeded, RowReleased and SelectionChange
    // events) follows a list with `items(source) {|item, index| … }`, one
    // row per item kept by identity, and picks by item with `selectedItem`.
    // By the API's shape, never by a class name: a subclass inherits both.
    const rowsApi =
      ir.kind === "handle" &&
      ["rowKeys", "spliceRowKeys", "selectedKey"].every((n) =>
        ir.methods.some((m) => m.name === n && m.fluent),
      ) &&
      ["RowNeeded", "RowReleased", "SelectionChange"].every((n) =>
        ir.events.some((e) => e.name === n),
      );
    if (rowsApi) pushRowsMembers(ir);
    // `@wren-rows`: a setter that takes the rows whole, and the keyed pick.
    if (ir.rowsSetter && rowValuesShape(ir, problems)) pushRowsMembers(ir, ir.rowsSetter);
    // `@wren-cells`: the cells it asks for are built per item of its rows.
    if (ir.cells && cellsShape(ir, problems)) pushCellsMember(ir);
    // A one-parameter fluent method with a reader (`text()`, `isText()`,
    // `getText()`) is also a property: `w.text = "OK"` and `w.text` are
    // sugar over the two methods, so Wrench's assignments and a chain are
    // the same member.
    for (const [name, { fn, type, design }] of fluentOne) {
      // A property named like an Object member would shadow it: a Button's
      // `type` getter hid Object.type, which the bindings read to find a
      // value's class. The setter and reader stay plain methods.
      if (OBJECT_MEMBERS.has(name)) continue;
      const cap = checkedInvariant(name[0], "required name[0]").toUpperCase() + name.slice(1);
      const reader = [name, `is${cap}`, `get${cap}`].map((n) => readers.get(n)).find(Boolean);
      if (!reader) continue;
      // A computed that reads the property follows it when an event of the
      // class reports the value (`Slider.onInput(value)`, `onChange(checked)`).
      const live = ir.events.find((e) =>
        e.spread
          ? e.params.some((p) => p.name === name)
          : (synthetic.find((c) => c.name === e.sample) ?? classByName(e.sample))?.fields.some(
              (f) => f.name === name,
            ),
      );
      // The property's `bind<Stem>` (a TypeScript bind method whose setter
      // is this one): a reactive value assigned to the property binds it.
      const bind = ir.methods.find((m) => m.vm?.kind === "bind" && m.vm.setter === fn.name);
      ir.props.push({
        name,
        tsName: name,
        // What the setter takes (a Label's text: a String or a List of
        // strings, later runs), which may be wider than what reads back.
        type,
        // What the reader gives back, when it differs: a read is typed by it.
        ...(JSON.stringify(reader.returns) !== JSON.stringify(type)
          ? { reads: reader.returns }
          : {}),
        readOnly: false,
        sugar: {
          get: reader.name,
          set: fn.name,
          ...(live ? { live: live.name } : {}),
          ...(bind ? { bind: bind.name } : {}),
        },
        ...(design ? { design } : {}),
        description: fn.description,
        docs: fn.docs,
      });
      // A live property with a bind links both ways: `linkChecked(cell)`.
      if (live && bind)
        ir.methods.push({
          name: `link${cap}`,
          tsName: `link${cap}`,
          params: [
            {
              name: "cell",
              tsName: "cell",
              type: { k: "any", cell: { ...type, optional: false } },
            },
          ],
          returns: { k: "void" },
          async: false,
          fluent: true,
          vm: { kind: "link", setter: fn.name, getter: reader.name, live: live.name },
          description: `Links ${name} both ways to a cell (a Signal): the cell drives it, and its ${live.name} writes the cell.`,
          docs: "",
        });
    }
    for (const [key, { get, set, isStatic }] of accessors) {
      const tsName = key.replace(/^static /, "");
      const where = `${ir.file}: ${owner}.${tsName}`;
      const node = get ?? set;
      if (!node) throw new Error(`Accessor without a declaration: ${where}`);
      const tags = tagsOf(node, "member", where);
      if (tags.hidden) continue;
      if (!get) {
        problems.push(`${where}: a setter without a getter cannot be generated.`);
        continue;
      }
      const mapped = mapType(checker.getTypeAtLocation(get), {
        where,
        position: "return",
        ...(tags.int ? { int: true } : {}),
        ...(tags.text ? { text: true } : {}),
        ...(tags.type ? { typeExpr: tags.type } : {}),
      });
      if (!mapped) continue;
      const doc = documented(docOf(jsDocs(get)), where);
      if (isStatic) {
        if (ir.kind !== "value" || set) {
          problems.push(
            `${where}: only a value class's read-only static getter can be generated (a well-known value such as Color.accent).`,
          );
          continue;
        }
        ir.staticProps.push({
          name: tags.name ?? tsName,
          tsName,
          type: mapped,
          readOnly: true,
          ...doc,
        });
        continue;
      }
      if (ir.kind === "value") {
        problems.push(
          `${where}: a value crosses as its fields; an accessor cannot be read. Make it a readonly field or a method.`,
        );
        continue;
      }
      ir.props.push({
        name: tags.name ?? tsName,
        tsName,
        type: mapped,
        readOnly: !set,
        // `@wren-design` / `@wren-default` on an accessor (a tray kind's
        // rows, F16 § 4): the same design facts a fluent setter's tags give.
        ...(tags.design !== undefined || tags.default !== undefined
          ? {
              design: {
                row: tags.design !== undefined,
                tag: (tags.design ?? "").trim(),
                ...(tags.default !== undefined ? { default: tags.default.trim() } : {}),
              },
            }
          : {}),
        ...doc,
      });
    }
  }

  // ── Functions ──────────────────────────────────────────────────────────

  function paramName(p: ts.ParameterDeclaration): string {
    return ts.isIdentifier(p.name) ? p.name.text : "options";
  }

  function readFunction(
    decl: ts.SignatureDeclaration,
    name: string,
    where: string,
    tags: Tags,
    fluent = false,
  ): FunctionIR | null {
    const sig = checker.getSignatureFromDeclaration(decl);
    if (!sig) {
      problems.push(`${where}: no signature.`);
      return null;
    }
    const doc = documented(docOf(jsDocs(decl)), where);
    const params: ParamIR[] = [];
    let ok = true;
    let optionalSeen = false;
    for (const p of decl.parameters) {
      const tsName = paramName(p);
      const pWhere = `${where}(${tsName})`;
      if (p.dotDotDotToken) {
        // `...parts: T[]`: Wren has no rest parameters, so it takes one T or
        // a List of them (`Text.new("hi")`, `Text.new(["Saved ", r])`).
        const restType = checker.getTypeAtLocation(p);
        const elem = checker.isArrayType(restType)
          ? checker.getTypeArguments(restType as ts.TypeReference)[0]
          : undefined;
        const one = elem && mapType(elem, { where: pWhere, position: "param" });
        if (!one) {
          if (!elem) problems.push(`${pWhere}: a rest parameter must be an array.`);
          ok = false;
          continue;
        }
        const alternatives = one.k === "oneOf" ? one.of : [one];
        params.push({
          name: tags.paramNames.get(tsName) ?? tsName,
          tsName,
          type: { k: "oneOf", of: [...alternatives, { k: "list", of: one }], optional: true },
          rest: true,
        });
        continue;
      }
      const optional = !!p.questionToken || !!p.initializer;
      const pt = checker.getTypeAtLocation(p);
      const cx = contextOf(pt);
      if (cx) {
        params.push({ name: tsName, tsName, type: { k: "any" }, context: cx });
        continue;
      }
      if (tags.hiddenParams.has(tsName)) {
        if (!optional) {
          problems.push(`${pWhere}: only an optional parameter can be @wren-hidden.`);
          ok = false;
        }
        params.push({ name: tsName, tsName, type: { k: "any" }, hidden: true });
        continue;
      }
      const written = writtenTypeName(p);
      const typeExpr = tags.paramTypes.get(tsName);
      const ctx: Ctx = {
        where: pWhere,
        position: "param",
        ...(written ? { recordName: written } : {}),
        ...(tags.intParams.has(tsName) ? { int: true } : {}),
        ...(tags.textParams.has(tsName) ? { text: true } : {}),
        ...(typeExpr !== undefined ? { typeExpr } : {}),
      };
      // An options object: its caller-supplied fields drop out.
      const erased =
        pt.flags & ts.TypeFlags.TypeParameter ? (checker.getBaseConstraintOfType(pt) ?? pt) : pt;
      const nonNull = erased.isUnion() ? erased.types.filter((t) => !isNullish(t)) : [erased];
      let mapped: TypeIR | null;
      let contextFields: { tsName: string; context: ContextIR }[] = [];
      const firstDeclaration = nonNull[0]?.getSymbol()?.declarations?.[0];
      const objectLike =
        nonNull.length === 1 &&
        checkedInvariant(nonNull[0], "required nonNull[0]").flags & ts.TypeFlags.Object &&
        !checkedInvariant(nonNull[0], "required nonNull[0]").getCallSignatures().length &&
        !checker.isArrayType(checkedInvariant(nonNull[0], "required nonNull[0]")) &&
        !checker.isTupleType(checkedInvariant(nonNull[0], "required nonNull[0]")) &&
        !isStringMap(checkedInvariant(nonNull[0], "required nonNull[0]")) &&
        !(firstDeclaration && ts.isClassDeclaration(firstDeclaration)) &&
        !forcedValue(checkedInvariant(nonNull[0], "required nonNull[0]"), pWhere) &&
        !ctx.typeExpr;
      if (
        objectLike &&
        !["Uint8Array", "ArrayBuffer", "Blob"].includes(
          checkedInvariant(nonNull[0], "required nonNull[0]").getSymbol()?.name ?? "",
        )
      ) {
        const rec = mapRecord(checkedInvariant(nonNull[0], "required nonNull[0]"), ctx, 0);
        const recordDecl =
          checkedInvariant(nonNull[0], "required nonNull[0]").aliasSymbol?.declarations?.[0] ??
          checkedInvariant(nonNull[0], "required nonNull[0]").getSymbol()?.declarations?.[0];
        const recordName =
          recordDecl &&
          (ts.isInterfaceDeclaration(recordDecl) || ts.isTypeAliasDeclaration(recordDecl)) &&
          !isLibDecl(recordDecl)
            ? (tagsOf(recordDecl, "class", pWhere).name ?? recordDecl.name.text)
            : ctx.recordName;
        if (rec && !recordName && rec.fields.length)
          problems.push(`${pWhere}: ${ANONYMOUS_RECORD}`);
        mapped =
          rec && (recordName || !rec.fields.length)
            ? { k: "record", fields: rec.fields, ...(recordName ? { name: recordName } : {}) }
            : null;
        contextFields = rec?.context ?? [];
        if (mapped && optional) mapped = { ...mapped, optional: true };
      } else {
        mapped = mapType(pt, ctx);
        if (mapped && optional && !mapped.optional) mapped = { ...mapped, optional: true };
      }
      if (!mapped) {
        ok = false;
        continue;
      }
      if (optional && mapped.nullable) mapped = { ...mapped, absentOk: true };
      if (mapped.optional) optionalSeen = true;
      else if (optionalSeen) {
        problems.push(`${pWhere}: a required parameter after an optional one.`);
        ok = false;
      }
      if (mapped.k === "record" && mapped.fields.length === 0 && contextFields.length) {
        // Only caller-supplied fields: nothing crosses.
        params.push({
          name: tsName,
          tsName,
          type: { k: "any" },
          context: checkedInvariant(contextFields[0], "required contextFields[0]").context,
          contextFields,
        });
        continue;
      }
      const lifetime = tags.callbacks.get(tsName);
      if (lifetime && mapped.k !== "fn")
        problems.push(`${pWhere}: @wren-callback is for a block parameter.`);
      if (tags.coalesceParam === tsName) {
        if (mapped.k !== "fn")
          problems.push(`${where}: @wren-coalesce ${tsName} is for a block parameter.`);
        else mapped = { ...mapped, coalesce: tags.coalesce ?? {} };
      }
      params.push({
        name: tags.paramNames.get(tsName) ?? tsName,
        tsName,
        type: mapped,
        ...(contextFields.length ? { contextFields } : {}),
        ...(lifetime ? { lifetime } : {}),
      });
    }
    for (const p of [
      ...tags.hiddenParams,
      ...tags.paramNames.keys(),
      ...tags.intParams,
      ...tags.textParams,
      ...(tags.coalesceParam ? [tags.coalesceParam] : []),
    ])
      if (!decl.parameters.some((d) => paramName(d) === p))
        problems.push(`${where}: a tag names a parameter "${p}" it does not have.`);
    const rt = checker.getReturnTypeOfSignature(sig);
    const isAsync = rt.getSymbol()?.name === "Promise";
    let returns: TypeIR | null = { k: "void" };
    if (!ts.isConstructorDeclaration(decl)) {
      // A fluent method's `this` does not cross: Wren returns its receiver.
      if (tags.nowait || fluent) returns = { k: "void" };
      else
        returns = mapType(rt, {
          where: `${where} returns`,
          position: "return",
          ...(tags.int ? { int: true } : {}),
          ...(tags.text ? { text: true } : {}),
          ...(tags.type ? { typeExpr: tags.type } : {}),
        });
    }
    if (!returns || !ok) return null;
    return {
      name,
      tsName: decl.name?.getText() ?? name,
      params,
      returns,
      async: isAsync && !tags.nowait,
      ...doc,
    };
  }

  /** `@wren-operator []`: an instance method Wren calls as `object[index]`.
   *  Its one parameter is a required index the script passes, and it
   *  answers a value. The Wren name is `[]`; `tsName` stays the host's
   *  call target (`"[]": (a) => o.lookup(a.name)`). */
  function readSubscript(m: ts.MethodDeclaration, where: string, tags: Tags): MethodIR | null {
    const fail = (why: string) => {
      problems.push(`${where}: @wren-operator [] ${why}`);
      return null;
    };
    if (m.type?.kind === ts.SyntaxKind.ThisType)
      return fail("needs a result; a fluent method (one returning this) cannot be a subscript.");
    if (m.parameters.length !== 1)
      return fail(`takes exactly one index parameter, not ${String(m.parameters.length)}.`);
    const fn = readFunction(m, "[]", where, tags);
    if (!fn) return null;
    const p = checkedInvariant(fn.params[0], "required fn.params[0]");
    if (p.rest) return fail(`takes one required index; the rest parameter ${p.tsName} is not one.`);
    if (p.context)
      return fail(
        `takes an index the script passes; ${p.tsName} is supplied by the caller's context.`,
      );
    if (p.hidden) return fail(`takes an index the script passes; ${p.tsName} is @wren-hidden.`);
    if (p.type.optional)
      return fail(`takes one required index; ${p.tsName} is optional (or has a default).`);
    if (fn.returns.k === "void") return fail("needs a result: a subscript answers a value.");
    return fn;
  }

  const classByName = (name: string) => [...classes.values()].find((c) => c.name === name);

  /** `bind<Stem>(value: ReadSignal<T>)`: the fluent method its body calls
   *  with `value.get()` is what the Wren binding calls on every change.
   *  undefined when the first parameter is not a signal (an ordinary method). */
  function readBind(
    m: ts.MethodDeclaration,
    tsName: string,
    where: string,
    tags: Tags,
  ): MethodIR | null | undefined {
    const first = itemAt(m.parameters, 0);
    const rest = m.parameters.slice(1);
    if (!first || !ts.isIdentifier(first.name)) return undefined;
    const sym = checker.getNonNullableType(checker.getTypeAtLocation(first));
    const symName = sym.getSymbol()?.name ?? sym.aliasSymbol?.name;
    // wren-name-ok: sdk/std/signal.ts's types, which a bind<Stem> parameter takes
    if (symName !== "ReadSignal" && symName !== "Signal") return undefined;
    const param = first.name.text;
    const found: { setter: string | null; negate: boolean } = { setter: null, negate: false };
    const visit = (n: ts.Node) => {
      if (
        !found.setter &&
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        n.arguments.some((arg) => {
          // `value.get()`, or its negation (`this.hidden(!value.get())`).
          const negated =
            ts.isPrefixUnaryExpression(arg) && arg.operator === ts.SyntaxKind.ExclamationToken;
          const a = negated ? arg.operand : arg;
          const hit =
            ts.isCallExpression(a) &&
            ts.isPropertyAccessExpression(a.expression) &&
            ts.isIdentifier(a.expression.expression) &&
            a.expression.expression.text === param &&
            a.expression.name.text === "get";
          if (hit) found.negate = negated;
          return hit;
        })
      )
        found.setter = n.expression.name.text;
      ts.forEachChild(n, visit);
    };
    if (m.body) visit(m.body);
    if (!found.setter || rest.some((p) => !p.questionToken && !p.initializer)) {
      problems.push(
        `${where}: a bind method must call one fluent setter with ${param}.get() (this.${tsName.slice(4, 5).toLowerCase()}${tsName.slice(5)}(${param}.get())), so the Wren binding can call it.`,
      );
      return null;
    }
    // What the signal holds, for the editor's types (`bindText(s)` takes a
    // Signal of the text): the wire stays any, so a type the mapping cannot
    // place only loses the annotation.
    const isReference =
      (sym.flags & ts.TypeFlags.Object) !== 0 &&
      ((sym as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;
    const held =
      sym.aliasTypeArguments?.[0] ??
      (isReference ? checker.getTypeArguments(sym as ts.TypeReference)[0] : undefined);
    const before = problems.length;
    const follows = held ? mapType(held, { where, position: "param" }) : null;
    problems.length = before;
    return {
      name: tags.name ?? tsName,
      tsName,
      params: [
        {
          name: "signal",
          tsName: param,
          type: follows ? { k: "any", follows: { ...follows, optional: false } } : { k: "any" },
        },
      ],
      returns: { k: "void" },
      async: false,
      fluent: true,
      vm: { kind: "bind", setter: found.setter, ...(found.negate ? { negate: true } : {}) },
      ...documented(docOf(jsDocs(m)), where),
    };
  }

  // ── Events ─────────────────────────────────────────────────────────────

  const synthetic: ClassBuilder[] = [];

  /** An `on<Stem>(handler, …)` hook as an event, or undefined when the
   *  method is not a hook (its first parameter is not a function, or a
   *  later one is required): then it is an ordinary method. null: an
   *  error was reported. */
  function readEvent(
    ir: ClassBuilder,
    m: ts.MethodDeclaration,
    tsName: string,
    where: string,
    tags: Tags,
  ): EventIR | null | undefined {
    const first = itemAt(m.parameters, 0);
    const rest = m.parameters.slice(1);
    if (!first || rest.some((p) => !p.questionToken && !p.initializer)) return undefined;
    const ft = checker.getNonNullableType(checker.getTypeAtLocation(first));
    const sig = itemAt(ft.getCallSignatures(), 0);
    if (!sig) return undefined;
    if (tags.hold) {
      const sampleParam = sig.parameters.find((p) => {
        const value = checker.getTypeOfSymbol(p);
        const flag = value.getProperty("preventDefault");
        return flag?.declarations?.some((d) =>
          ts.getJSDocTags(d).some((tag) => tag.tagName.text === "wren-local"),
        );
      });
      if (!sampleParam) {
        problems.push(
          `${where}: @wren-hold key needs a sample with an @wren-local preventDefault flag.`,
        );
        return null;
      }
    }
    // A handler's return value is its answer to the event (a paste verdict,
    // "handled"). A script's block cannot give one back in time — a worker
    // VM answers later — so an event that reads one must take its answer as
    // `@wren-local` calls on its sample instead (onKeyDown's preventDefault).
    // The kernel's generic WidgetEventResponse is exempt: with no answer the
    // kernel does the default (a click bubbles on, a key is not consumed).
    const ret = checker.getReturnTypeOfSignature(sig);
    const generic = widgetEventResponseType();
    const answers = (t: ts.Type): boolean =>
      t.isUnion()
        ? t.types.some(answers)
        : !(
            t.flags &
            (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Unknown | ts.TypeFlags.Any)
          ) &&
          t.getSymbol()?.name !== "Promise" &&
          !(generic && checker.isTypeAssignableTo(t, generic));
    if (answers(ret)) {
      problems.push(
        `${where}: the handler's return value answers the event, which a script cannot do in time: take the answer as @wren-local calls on the sample (plan § 9 #1).`,
      );
      return null;
    }
    // A handler that may return a Promise, and is no input event the kernel
    // answers (a WidgetEventResponse), is one the host waits for (a Form's
    // Load): its fire settles once its blocks have run (EventDesc.awaited).
    const promises = (t: ts.Type): boolean =>
      t.isUnion() ? t.types.some(promises) : t.getSymbol()?.name === "Promise";
    const responds = (t: ts.Type): boolean =>
      t.isUnion()
        ? t.types.some(responds)
        : !!generic &&
          !(t.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) &&
          t.getSymbol()?.name !== "Promise" &&
          checker.isTypeAssignableTo(t, generic);
    const awaited = promises(ret) && !responds(ret);
    const name = tags.event ?? tsName.slice(2);
    const doc = documented(docOf(jsDocs(m)), where);
    // Caller-supplied parameters after the handler (`onPaint(fn, drawing?)`)
    // come from the program that subscribes; any other is left out.
    const contexts = rest.map((p) => contextOf(checker.getTypeAtLocation(p)));
    const context = contexts.some(Boolean) ? { context: contexts } : {};
    const params: { name: string; type: TypeIR }[] = [];
    for (const p of sig.parameters) {
      const pt = checker.getTypeOfSymbol(p);
      // An object sample written in place becomes the event's own class.
      const written = writtenTypeName(p.valueDeclaration) ?? `${ir.name}${name}Event`;
      const mapped = mapType(pt, {
        where: `${where} (${p.name})`,
        position: "return",
        recordName: written,
      });
      if (!mapped) return null;
      params.push({ name: p.name, type: mapped });
    }
    // One object parameter is the sample itself; scalars (or none) become
    // the fields of a value class made for the event.
    const only = params.length === 1 ? checkedInvariant(params[0], "required params[0]") : null;
    if (only && only.type.k === "value")
      return {
        name,
        tsName,
        sample: only.type.cls,
        params,
        spread: false,
        ...context,
        ...(tags.coalesce ? { coalesce: tags.coalesce } : {}),
        ...(tags.borrowed ? { borrowed: true } : {}),
        ...(awaited ? { awaited: true } : {}),
        ...(tags.hold ? { hold: tags.hold } : {}),
        ...(tags.design !== undefined ? { design: true } : {}),
        ...doc,
      };
    const sample = `${ir.name}${name}Event`;
    const fields: FieldIR[] =
      only && only.type.k === "record"
        ? [...only.type.fields]
        : params.map((p) => ({
            name: p.name,
            tsName: p.name,
            type: p.type,
            // The hook says what its parameters are (`The user moved the
            // thumb: the new value.`).
            description: doc.description,
          }));
    const home = classHome.get(ir) ?? ir.file;
    const cls: ClassBuilder = {
      name: sample,
      tsName: sample,
      kind: "value",
      declaration: "interface",
      file: ir.file,
      module: wrenModulePath(home),
      description: `What a ${ir.name}'s ${name} event carries.`,
      docs: "",
      fields,
      props: [],
      methods: [],
      statics: [],
      staticProps: [],
      constructor: null,
      extends: null,
      events: [],
      synthesized: true,
    };
    claimName(sample, `${ir.file} (${ir.name}.${tsName})`);
    synthetic.push(cls);
    classHome.set(cls, home);
    return {
      name,
      tsName,
      sample,
      params,
      spread: !(only && only.type.k === "record"),
      ...context,
      ...(tags.coalesce ? { coalesce: tags.coalesce } : {}),
      ...(tags.borrowed ? { borrowed: true } : {}),
      ...(awaited ? { awaited: true } : {}),
      ...(tags.hold ? { hold: tags.hold } : {}),
      ...(tags.design !== undefined ? { design: true } : {}),
      ...doc,
    };
  }

  // ── Modules ────────────────────────────────────────────────────────────

  const modules = new Map<
    string,
    { file: string; service: ServiceIR | null; sf: ts.SourceFile; thread?: "vm"; app?: string }
  >();

  /** An app service's bus property, `property("topic", initial)` with
   *  literals: the adapter opens the topic's cell itself, so a program
   *  reading it never loads the app (sdk/system/bus.ts: first caller wins). */
  function appBusLiteral(
    decl: ts.VariableDeclaration,
    where: string,
  ): { topic: string; initial: string } | undefined {
    const call = decl.initializer;
    const busCall = call && ts.isCallExpression(call) ? call : undefined;
    const [topic, initial] = busCall ? busCall.arguments : [];
    const value = initial && literalValue(initial);
    if (
      !topic ||
      !ts.isStringLiteralLike(topic) ||
      !value ||
      !busCall ||
      !callsBusProperty(busCall)
    ) {
      problems.push(
        `${where}: an app service's bus property is \`property("<topic>", <literal>)\` from sdk/system/bus.ts, so a program can read it without loading the app.`,
      );
      return undefined;
    }
    return { topic: topic.text, initial: JSON.stringify(value.v) };
  }

  /** Whether a call is sdk/system/bus.ts's `property`, resolved through
   *  imports and aliases (a same-named function elsewhere is not: the
   *  adapter opens the topic with the real one). */
  function callsBusProperty(call: ts.Expression): boolean {
    if (!ts.isCallExpression(call)) return false;
    let sym = checker.getSymbolAtLocation(call.expression);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const fn = sym?.declarations?.find(ts.isFunctionDeclaration);
    return fn?.name?.text === "property" && rel(fn.getSourceFile()) === "sdk/system/bus.ts";
  }

  /** A literal expression's value (`null`, a string, number or boolean, or
   *  arrays and objects of them), or null when it is not one. */
  function literalValue(e: ts.Expression): { v: unknown } | null {
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e))
      e = e.expression;
    if (e.kind === ts.SyntaxKind.NullKeyword) return { v: null };
    if (e.kind === ts.SyntaxKind.TrueKeyword) return { v: true };
    if (e.kind === ts.SyntaxKind.FalseKeyword) return { v: false };
    if (ts.isStringLiteralLike(e)) return { v: e.text };
    if (ts.isNumericLiteral(e)) return { v: Number(e.text) };
    if (
      ts.isPrefixUnaryExpression(e) &&
      e.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(e.operand)
    )
      return { v: -Number(e.operand.text) };
    if (ts.isArrayLiteralExpression(e)) {
      const out: unknown[] = [];
      for (const x of e.elements) {
        const v = literalValue(x);
        if (!v) return null;
        out.push(v.v);
      }
      return { v: out };
    }
    if (ts.isObjectLiteralExpression(e)) {
      const out: Record<string, unknown> = {};
      for (const p of e.properties) {
        if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
          return null;
        const v = literalValue(p.initializer);
        if (!v) return null;
        out[p.name.text] = v.v;
      }
      return { v: out };
    }
    return null;
  }

  /** An app's service (`apps/<id>/wren.ts`) is reached at run time through
   *  the app's instance: `create()` must publish a `wrenService` whose
   *  members are what the service file exports (the generated adapter calls
   *  them as if they were the exports). The generator is that type check:
   *  the adapter cannot import the app. */
  function checkAppService(
    app: string,
    file: string,
    sf: ts.SourceFile,
    moduleSym: ts.Symbol,
    service: ServiceIR,
  ): void {
    const entryFile = `apps/${app}/index.ts`;
    const entry = program.getSourceFile(join(root, entryFile));
    const entrySym = entry && checker.getSymbolAtLocation(entry);
    const aliased = (s: ts.Symbol) =>
      s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
    const create =
      entrySym && checker.getExportsOfModule(entrySym).find((e) => e.name === "create");
    if (!entry || !create) {
      problems.push(
        `${file}: ${entryFile} must export create(), whose instance publishes wrenService (the members ${file} exports).`,
      );
      return;
    }
    const sig = checker.getTypeOfSymbolAtLocation(aliased(create), entry).getCallSignatures()[0];
    const instance = sig?.getReturnType();
    const prop = instance?.getProperty("wrenService");
    if (!instance || !prop || prop.flags & ts.SymbolFlags.Optional) {
      problems.push(
        `${entryFile}: create()'s instance has no wrenService for ${file}; return it (and let create() return its own type, not AppInstance, which hides it).`,
      );
      return;
    }
    const published = checker.getTypeOfSymbolAtLocation(prop, entry);
    const exported = new Map(
      checker.getExportsOfModule(moduleSym).map((e) => [e.name, aliased(e)]),
    );
    // Functions only: a bus property is read from its topic's cell, never
    // through the app (so reading it never loads the app).
    const names = new Set(service.functions.filter((f) => !f.busChange).map((f) => f.tsName));
    for (const name of names) {
      const want = exported.get(name);
      const have = published.getProperty(name);
      if (!want) continue;
      const wantType = checker.getTypeOfSymbolAtLocation(want, sf);
      if (!have) {
        problems.push(`${entryFile}: wrenService has no ${name}, which ${file} exports.`);
        continue;
      }
      const haveType = checker.getTypeOfSymbolAtLocation(have, entry);
      if (!checker.isTypeAssignableTo(haveType, wantType))
        problems.push(
          `${entryFile}: wrenService.${name} is ${checker.typeToString(haveType)}, which is not ${file}'s ${name} (${checker.typeToString(wantType)}).`,
        );
    }
  }

  /** Whether `exp` reaches `sf` through another PUBLIC module (`export *
   *  from "./lists.ts"`, or `export { X } from` one): then it is that
   *  module's, not this one's (`gui/toolkit` re-exports `gui/lists`). */
  const viaPublic = (exp: ts.Symbol, sf: ts.SourceFile): boolean => {
    if (!(exp.flags & ts.SymbolFlags.Alias)) return false;
    const own = exp.declarations?.[0];
    if (own && own.getSourceFile() !== sf && !isInternal(own)) return true;
    const next = checker.getImmediateAliasedSymbol(exp);
    const at = next?.declarations?.[0];
    return (
      !!next &&
      !!at &&
      (next.flags & ts.SymbolFlags.Alias) !== 0 &&
      at.getSourceFile() !== sf &&
      !isInternal(at)
    );
  };

  // Classes a public module re-exports from internal/ live in that module.
  // Read before any class is built: a member's type may reach one first.
  for (const file of files) {
    const sf = program.getSourceFile(join(root, file));
    const moduleSym = sf && checker.getSymbolAtLocation(sf);
    for (const exp of moduleSym ? checker.getExportsOfModule(moduleSym) : []) {
      if (sf && viaPublic(exp, sf)) continue;
      const target = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
      const cls = target.declarations?.find(ts.isClassDeclaration);
      if (cls && (cls.getSourceFile() === sf || isInternal(cls))) exportedClasses.add(cls);
      if (!(exp.flags & ts.SymbolFlags.Alias)) continue;
      const decl = checker.getAliasedSymbol(exp).declarations?.[0];
      if (
        !decl ||
        !isInternal(decl) ||
        !(
          ts.isClassDeclaration(decl) ||
          ts.isInterfaceDeclaration(decl) ||
          ts.isTypeAliasDeclaration(decl)
        )
      )
        continue;
      const had = homes.get(decl);
      if (had && had !== file)
        problems.push(
          `${rel(decl.getSourceFile())}: ${exp.name} is re-exported by both ${had} and ${file}.`,
        );
      else homes.set(decl, file);
    }
  }

  for (const file of files) {
    const sf = program.getSourceFile(join(root, file));
    if (!sf) {
      problems.push(`${file}: not in the program.`);
      continue;
    }
    const mdoc = moduleDoc(sf);
    if (!mdoc) {
      problems.push(
        `${file}: mentions @wren-service but has no file-level /** … @wren-service */ block before its first statement.`,
      );
      continue;
    }
    const { tags: mtags, errors } = readTags(rawTags([mdoc]), "module", file);
    problems.push(...errors);
    // The naming rule (module-path.ts), unless the tag names the class.
    const serviceName = mtags.service?.name ?? wrenServiceName(file);
    const moduleSym = checker.getSymbolAtLocation(sf);
    const functions: FunctionIR[] = [];
    const constants: ConstantIR[] = [];
    const props: ServicePropIR[] = [];
    for (const exp of moduleSym ? checker.getExportsOfModule(moduleSym) : []) {
      const sym = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
      const decls = sym.declarations ?? [];
      const decl = itemAt(decls, 0);
      if (!decl) continue;
      // A re-export of a public module belongs to the module that declares
      // (or re-exports) it; one from internal/ is this module's own (see the
      // header).
      if (viaPublic(exp, sf) || (decl.getSourceFile() !== sf && !isInternal(decl))) continue;
      const where = `${file}: ${exp.name}`;
      if (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) continue;
      const site: TagSite = ts.isClassDeclaration(decl) ? "class" : "member";
      const tagNode = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
      const tags = tagsOf(tagNode, site, where);
      if (tags.hidden || exp.name.startsWith("_")) continue;
      if (isLeftOut(tags, exp.name, tagNode)) continue;
      if (ts.isClassDeclaration(decl)) {
        classFor(decl);
        continue;
      }
      if (refuseOperator(tagNode, where, "a module function or constant")) continue;
      let fnDecl: ts.SignatureDeclaration | null = null;
      if (ts.isFunctionDeclaration(decl)) {
        const bodies = decls.filter((d) => ts.isFunctionDeclaration(d));
        if (bodies.length > 1) {
          problems.push(
            `${where}: an overloaded function cannot be generated; split it into one signature per name.`,
          );
          continue;
        }
        fnDecl = decl;
      } else if (
        ts.isVariableDeclaration(decl) &&
        decl.initializer &&
        (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
      ) {
        fnDecl = decl.initializer;
      }
      if (fnDecl) {
        if (!serviceName) {
          problems.push(
            `${where}: exported functions need the module's service class: @wren-service <Name>.`,
          );
          continue;
        }
        if (tags.instance)
          problems.push(
            `${where}: @wren-instance lands with its first consumer; nothing uses it yet.`,
          );
        const fn = readFunction(fnDecl, tags.name ?? exp.name, where, tags);
        if (fn) functions.push({ ...fn, tsName: exp.name });
        continue;
      }
      if (ts.isVariableDeclaration(decl)) {
        const t = checker.getTypeAtLocation(decl);
        const bus = busPropertyValue(t);
        if (bus) {
          const name = tags.name ?? exp.name;
          const doc = documented(docOf(jsDocs(tagNode)), where);
          const type = mapType(bus, { where, position: "return" });
          if (!type) continue;
          const stem = checkedInvariant(name[0], "required name[0]").toUpperCase() + name.slice(1);
          const sample = `${stem}ChangeEvent`;
          const cls: ClassBuilder = {
            name: sample,
            tsName: sample,
            kind: "value",
            declaration: "interface",
            file,
            module: wrenModulePath(file),
            description: `What a change of ${serviceName}.${name} carries.`,
            docs: "",
            fields: [
              { name: "value", tsName: "value", type, description: "The new value." },
              {
                name: "previous",
                tsName: "previous",
                type: { ...type, optional: true },
                description: "The value before the change.",
              },
            ],
            props: [],
            methods: [],
            statics: [],
            staticProps: [],
            constructor: null,
            extends: null,
            events: [],
            synthesized: true,
          };
          claimName(sample, `${file} (${name})`);
          synthetic.push(cls);
          classHome.set(cls, file);
          const cell = appOfServiceFile(file) ? appBusLiteral(decl, where) : undefined;
          props.push({ name, tsName: exp.name, type, ...doc, ...(cell ? { bus: cell } : {}) });
          functions.push({
            name: `on${stem}Change`,
            tsName: exp.name,
            params: [
              {
                name: "fn",
                tsName: "fn",
                type: {
                  k: "fn",
                  params: [{ name: "e", tsName: "e", type: { k: "value", cls: sample } }],
                },
              },
              { name: "signal", tsName: "signal", type: { k: "any" }, context: "signal" },
            ],
            returns: { k: "void" },
            async: false,
            busChange: exp.name,
            description: `Fires each time ${name} changes, for as long as the program runs.`,
            docs: "`e.value` is the new value, `e.previous` the one before.",
          });
          continue;
        }
        if (t.isStringLiteral() || t.isNumberLiteral() || t.flags & ts.TypeFlags.BooleanLiteral) {
          const value =
            t.isStringLiteral() || t.isNumberLiteral()
              ? t.value
              : checker.typeToString(t) === "true";
          constants.push({
            name: tags.name ?? exp.name,
            tsName: exp.name,
            value: value,
            ...documented(docOf(jsDocs(tagNode)), where),
          });
          continue;
        }
      }
      problems.push(
        `${where}: cannot be generated (not a function, class or literal constant): export a function or class, or move it under internal/.`,
      );
    }
    let service: ServiceIR | null = null;
    // A module that exports only classes forms no service class, unless one
    // of its classes takes the name (its JSDoc is then that class's overview).
    // A class the module re-exports from internal/ counts: it is this
    // module's class (classHome), and its name is claimed where it is declared.
    const namesClass = [...classes.values()].some((c) => c.file === file && c.name === serviceName);
    const homesClass = [...classes.values()].some(
      (c) => c.file !== file && classHome.get(c) === file && c.name === serviceName,
    );
    if (functions.length || constants.length || props.length || namesClass || homesClass) {
      if (!homesClass) claimName(serviceName, file);
      service = {
        name: serviceName,
        functions,
        constants,
        props,
        ...documented(docOf([mdoc]), `${file} (module JSDoc)`),
      };
    }
    const app = appOfServiceFile(file);
    if (app) {
      if (mtags.thread)
        problems.push(
          `${file}: an app's service runs on the page, through the app; @wren-thread vm cannot apply.`,
        );
      const manifest = ts.sys.readFile(join(root, `apps/${app}/manifest.ts`)) ?? "";
      if (/\bwrenModule\s*[:(]/.test(manifest))
        problems.push(
          `${file}: apps/${app}/manifest.ts already has a hand-written wrenModule named "${app}"; an app has one or the other.`,
        );
      if (service && moduleSym) checkAppService(app, file, sf, moduleSym, service);
    }
    modules.set(file, {
      file,
      service,
      sf,
      ...(mtags.thread ? { thread: mtags.thread } : {}),
      ...(app ? { app } : {}),
    });
  }
  for (let pending = pendingClasses.shift(); pending; pending = pendingClasses.shift()) pending();

  // Every event's sample carries `source`: the object whose event it is, so
  // one handler (or block) serves several objects with the one signature
  // `(e)`. Typed as the nearest class every object firing it shares; the
  // bindings fill it in as the event fires (dispatch.ts).
  {
    const all = [...classes.values(), ...synthetic];
    const byName = new Map(all.map((c) => [c.name, c]));
    const chain = (c: ClassBuilder): string[] => {
      const out: string[] = [];
      for (
        let at: ClassBuilder | undefined = c;
        at;
        at = at.extends ? byName.get(at.extends) : undefined
      )
        out.push(at.name);
      return out;
    };
    const owners = new Map<string, ClassBuilder[]>();
    for (const c of all)
      for (const e of c.events) owners.set(e.sample, [...(owners.get(e.sample) ?? []), c]);
    for (const [sample, list] of owners) {
      const target = byName.get(sample);
      if (!target || target.kind !== "value") continue;
      if (target.fields.some((f) => f.name === "source")) {
        problems.push(
          `${target.file}: ${sample} has its own \`source\`, which every event sample carries.`,
        );
        continue;
      }
      const [first, ...rest] = list.map(chain);
      const common = checkedInvariant(first, "required first").find((name) =>
        rest.every((c) => c.includes(name)),
      );
      if (!common) continue;
      // Generic in the object: `PressSample(of Button)` is a Button's, and
      // its `source` a Button (design § 3.4); a bare `PressSample` is the
      // bound's.
      target.typeParams = [{ name: "T", bound: common }];
      target.fields.push({
        name: "source",
        tsName: "source",
        type: { k: "handle", cls: common, byName: true, optional: true, param: "T" },
        description: "The object the event happened to: the one whose handler or block it is.",
      });
    }
  }

  // `@wren-template` needs the on-request rows API, on the class or an
  // ancestor (a subclass inherits `items`). `default=<member>` names a
  // member of the lineage that makes an item's row from its text, and the
  // class gets `items(source)` with no block, rendering each item with it.
  {
    const byName = new Map([...classes.values()].map((c) => [c.name, c]));
    const lineageOf = (c: ClassBuilder): ClassBuilder[] => {
      const out: ClassBuilder[] = [];
      for (
        let at: ClassBuilder | undefined = c;
        at;
        at = at.extends ? byName.get(at.extends) : undefined
      )
        out.push(at);
      return out;
    };
    for (const c of byName.values()) {
      if (!c.template) continue;
      const chain = lineageOf(c);
      if (!chain.some((k) => k.methods.some((m) => m.vm?.kind === "items"))) {
        problems.push(
          `${c.file}: ${c.name}: @wren-template needs the on-request rows API (fluent rowKeys and selectedKey, onRowNeeded, onRowReleased, onSelectionChange).`,
        );
        continue;
      }
      // `across=` names an enum setter one of whose values lays the rows out
      // across; `picks=` a boolean setter saying a row may be picked;
      // `fills=` a boolean setter saying the rows share the list's length.
      const setterOf = (name: string) =>
        chain
          .flatMap((k) => k.methods)
          .find((m) => m.name === name && !m.vm && m.fluent && wrenParamCount(m) === 1);
      const across = c.template.across;
      if (across) {
        const type = setterOf(across.key)?.params[0]?.type;
        if (type?.k !== "enum" || !type.options.includes(across.value))
          problems.push(
            `${c.file}: ${c.name}: @wren-template across=${across.key}:${across.value} names no fluent setter of one enum that takes "${across.value}".`,
          );
      }
      for (const [key, member] of [
        ["picks", c.template.picks],
        ["fills", c.template.fills],
      ] as const)
        if (member !== undefined && setterOf(member)?.params[0]?.type.k !== "bool")
          problems.push(
            `${c.file}: ${c.name}: @wren-template ${key}=${member} names no fluent setter of one Bool.`,
          );
      const render = c.template.default;
      if (render === undefined) continue;
      const maker = chain
        .flatMap((k) => k.methods)
        .find((m) => m.name === render && !m.vm && wrenParamCount(m) === 1);
      if (!maker) {
        problems.push(
          `${c.file}: ${c.name}: @wren-template default=${render} names no method of one parameter (an item's text) that makes its row.`,
        );
        continue;
      }
      // An ancestor's own one-argument `items` (Widget's alignment setter)
      // keeps taking a String; anything else is the rows' source.
      const alignment = chain.some((k) =>
        k.methods.some((m) => m.name === "items" && !m.vm && wrenParamCount(m) === 1),
      );
      // A class that declares the rows API itself already has `items(source,
      // render)`: a descriptor holds one member per name, so its block
      // becomes optional and that one member renders the default row.
      const own = c.methods.findIndex((m) => m.vm?.kind === "items");
      if (own >= 0) {
        const rows = checkedInvariant(c.methods[own], "required c.methods[own]");
        const [source, block] = rows.params as [ParamIR, ParamIR];
        c.methods[own] = {
          ...rows,
          params: [source, { ...block, type: { ...block.type, optional: true } }],
          vm: { kind: "items", default: { render, alignment } },
          description: `Keeps one row per item of a List (or a Signal, Computed or Fn holding one): render makes an item's row, built only while the list shows it, and an item kept by identity keeps its row wherever it moves. With no block each row is the one ${render} makes from the item's text.`,
          docs: alignment
            ? `${rows.docs}\n\nA String with no block is still the alignment of the children (\`items("center")\`).`
            : rows.docs,
        };
        continue;
      }
      c.methods.push({
        name: "items",
        tsName: "items",
        params: [
          {
            name: "source",
            tsName: "source",
            type: { k: "any", follows: { k: "list", of: { k: "any" } }, orValue: true },
          },
        ],
        returns: { k: "void" },
        async: false,
        fluent: true,
        vm: { kind: "itemsDefault", render, alignment },
        description: `Keeps one row per item of a List (or a Signal, Computed or Fn holding one), each the row ${render} makes from the item's text: items with a block gives the rows of your own.`,
        docs: alignment
          ? 'A String is still the alignment of the children (`items("center")`).'
          : "",
      });
    }
  }

  // The designer capabilities a control class declares name members of its
  // lineage, checked here as `default=` is: `@wren-exclusive-group` a
  // fluent method of one String parameter, each `@wren-placed` call a fluent
  // method taking that many arguments, `@wren-design-outline` a reader.
  {
    const byName = new Map([...classes.values()].map((c) => [c.name, c]));
    const lineageMethods = (c: ClassBuilder): MethodIR[] => {
      const out: MethodIR[] = [];
      for (
        let at: ClassBuilder | undefined = c;
        at;
        at = at.extends ? byName.get(at.extends) : undefined
      )
        out.push(...at.methods);
      return out;
    };
    for (const c of byName.values()) {
      const setter = c.exclusiveGroup;
      if (setter === undefined) continue;
      const fits = lineageMethods(c).some(
        (m) =>
          m.name === setter &&
          m.fluent &&
          !m.vm &&
          wrenParamCount(m) === 1 &&
          checkedInvariant(
            m.params.find((p) => !p.context && !p.hidden),
            "required m.params.find((p) => !p.context && !p.hidden)",
          ).type.k === "string",
      );
      if (!fits)
        problems.push(
          `${c.file}: ${c.name}: @wren-exclusive-group ${setter} names no fluent method of one String (the set's name).`,
        );
    }
    for (const c of byName.values())
      for (const [member, ...args] of c.placed ?? []) {
        const takes = (m: MethodIR) => {
          const params = m.params.filter((p) => !p.context && !p.hidden);
          const required = params.filter((p) => !p.type.optional).length;
          return args.length >= required && args.length <= params.length;
        };
        if (!lineageMethods(c).some((m) => m.name === member && m.fluent && !m.vm && takes(m)))
          problems.push(
            `${c.file}: ${c.name}: @wren-placed ${member} names no fluent method taking ${String(args.length)} argument${args.length === 1 ? "" : "s"}.`,
          );
      }
    for (const c of byName.values()) {
      const reader = c.designOutline;
      if (reader === undefined) continue;
      let found = false;
      for (
        let at: ClassBuilder | undefined = c;
        at && !found;
        at = at.extends ? byName.get(at.extends) : undefined
      )
        found =
          at.props.some((p) => p.sugar?.get === reader || (p.viaMethod && p.tsName === reader)) ||
          at.methods.some((m) => m.name === reader && !m.fluent && wrenParamCount(m) === 0);
      if (!found)
        problems.push(
          `${c.file}: ${c.name}: @wren-design-outline ${reader} names no reader (a method of no arguments).`,
        );
    }
    // `@wren-tray-dispose <member>`: a tray class's own declaration, naming
    // an instance method of its lineage that a Wren caller calls with
    // nothing.
    for (const c of byName.values()) {
      if (c.trayDispose === undefined) continue;
      const where = `${c.file}: ${c.name}`;
      if (!c.tray) {
        problems.push(
          `${where}: @wren-tray-dispose is for a @wren-tray class (what lets its item go at unload).`,
        );
        continue;
      }
      const lineage: ClassBuilder[] = [];
      for (
        let at: ClassBuilder | undefined = c;
        at;
        at = at.extends ? byName.get(at.extends) : undefined
      )
        lineage.push(at);
      if (
        !lineage.some((k) =>
          k.methods.some((m) => m.name === c.trayDispose && wrenParamCount(m) === 0),
        )
      )
        problems.push(
          `${where}: @wren-tray-dispose ${c.trayDispose} names no instance method of the class that takes nothing.`,
        );
    }
    // `@wren-paint-surface event=… painter=… update=…`: events of the
    // lineage; the painter an object field of the paint event's sample, the
    // frame event's sample its seconds since the last (`elapsed`) and clock
    // (`now`).
    const lineageEvents = (c: ClassBuilder): EventIR[] => {
      const out: EventIR[] = [];
      for (
        let at: ClassBuilder | undefined = c;
        at;
        at = at.extends ? byName.get(at.extends) : undefined
      )
        out.push(...at.events);
      return out;
    };
    for (const c of byName.values()) {
      const surface = c.paintSurface;
      if (surface?.event === undefined) continue;
      const events = lineageEvents(c);
      const sampleOf = (name: string) => {
        const e = events.find((x) => x.name === name);
        return e ? byName.get(e.sample) : undefined;
      };
      const paint = events.find((e) => e.name === surface.event);
      if (!paint) {
        problems.push(
          `${c.file}: ${c.name}: @wren-paint-surface event=${surface.event} names no event of the class (an on${surface.event} hook).`,
        );
        continue;
      }
      const sample = sampleOf(surface.event);
      if (
        !sample?.fields.some(
          (f) => f.name === surface.painter && (f.type.k === "handle" || f.type.k === "value"),
        )
      )
        problems.push(
          `${c.file}: ${c.name}: @wren-paint-surface painter=${String(surface.painter)}: ${paint.sample} has no field ${String(surface.painter)} holding an object (what the program draws with).`,
        );
      if (surface.update === undefined) continue;
      const tick = sampleOf(surface.update);
      const numeric = (name: string) =>
        tick?.fields.some((f) => f.name === name && (f.type.k === "num" || f.type.k === "int"));
      if (!numeric("elapsed") || !numeric("now"))
        problems.push(
          `${c.file}: ${c.name}: @wren-paint-surface update=${surface.update} names no event whose sample has the numbers elapsed and now.`,
        );
    }
  }

  // `@wren-local <field>.<member>`: the field is the value's (its own or the
  // `source` every event sample carries), a handle, and its class (or an
  // ancestor) has that member callable with no arguments.
  {
    const byName = new Map([...classes.values(), ...synthetic].map((c) => [c.name, c]));
    for (const c of byName.values())
      for (const flag of c.flags ?? []) {
        if (!flag.alsoCalls) continue;
        const where = `${c.file}: ${c.name}.${flag.name}`;
        const [fieldName, member] = flag.alsoCalls.split(".") as [string, string];
        const field = c.fields.find((f) => f.name === fieldName);
        if (!field) {
          problems.push(
            `${where}: @wren-local ${flag.alsoCalls}: ${c.name} has no field ${fieldName}.`,
          );
          continue;
        }
        const cls = field.type.k === "handle" ? field.type.cls : null;
        let callable = false;
        for (
          let at = cls ? byName.get(cls) : undefined;
          at && !callable;
          at = at.extends ? byName.get(at.extends) : undefined
        )
          callable = at.methods.some(
            (m) =>
              m.name === member &&
              m.params.every((p) => p.type.optional === true || !!p.context || !!p.hidden),
          );
        if (!callable)
          problems.push(
            `${where}: @wren-local ${flag.alsoCalls}: ${fieldName} is ${cls ? `a ${cls}, which has no ${member}() to call` : "not a handle"}.`,
          );
      }
  }

  // Every public widget a program can make and place is a designer control
  // (G1.5: opt-out, not opt-in) — a Widget subclass with a public
  // constructor that is not a window or a floating surface. A widget that must not be one lives
  // under internal/; its Toolbox facts (icon, size) are its @wren-control
  // tag's, and the probe fails the build for one that lacks them.
  const byName = new Map([...classes.values()].map((c) => [c.name, c]));
  const isA = (c: ClassBuilder, name: string): boolean => {
    for (
      let at: ClassBuilder | undefined = c;
      at;
      at = at.extends ? byName.get(at.extends) : undefined
    )
      if (at.name === name) return true;
    return false;
  };
  for (const c of classes.values()) {
    const placeable =
      c.kind === "handle" &&
      c.name !== "Widget" &&
      c.constructor !== null &&
      isA(c, "Widget") &&
      // A window, and a floating surface over the desktop (Surface, Overlay,
      // Popover, Listbox), is a root a program opens, not a control on a form.
      !isA(c, "Window") &&
      !isA(c, "Surface") &&
      !isA(c, "Popover") &&
      !isA(c, "Listbox");
    if (placeable && !c.control) c.control = { spec: "", category: "General" };
    else if (!placeable && c.control)
      problems.push(
        `${c.file}: ${c.name} is not a widget a program can make and place; @wren-control, @wren-category and @wren-container are for one.`,
      );
  }

  // A service whose name is one of its module's classes merges into it.
  const out = new Map<
    string,
    {
      file: string;
      module: string;
      service: ServiceIR | null;
      classes: ClassBuilder[];
      thread?: "vm";
      app?: string;
    }
  >();
  const moduleFor = (file: string) => {
    let m = out.get(file);
    if (!m) {
      const app = appOfServiceFile(file);
      m = {
        file,
        module: wrenModulePath(file),
        service: null,
        classes: [],
        ...(app ? { app } : {}),
      };
      out.set(file, m);
    }
    return m;
  };
  for (const { file, service, thread } of modules.values()) {
    moduleFor(file).service = service;
    if (thread) moduleFor(file).thread = thread;
  }
  for (const cls of [...classes.values(), ...synthetic])
    moduleFor(classHome.get(cls) ?? cls.file).classes.push(cls);
  for (const m of out.values()) {
    const service = m.service;
    const cls = service && m.classes.find((c) => c.name === service.name);
    if (cls && m.service) {
      if (m.service.constants.length || m.service.props.length)
        problems.push(
          `${m.file}: constants and bus properties cannot merge into class ${cls.name}.`,
        );
      cls.statics.push(...m.service.functions.map((f) => ({ ...f, moduleFunction: true })));
      // The module's JSDoc is the merged class's overview.
      Object.assign(cls, { description: m.service.description, docs: m.service.docs });
      m.service = null;
    }
  }
  // A name the type notation reserves (`Any`, `Int`, `FilePath`,
  // `Printable`, `Bytes`) is never a class: an annotation naming it would
  // mean the notation's type, not the class.
  for (const name of [
    ...[...classes.values(), ...synthetic].map((c) => c.name),
    ...[...out.values()].flatMap((m) => (m.service ? [m.service.name] : [])),
  ])
    if (RESERVED_TYPE_NAMES.has(name))
      problems.push(
        `class ${name}: the name is reserved by the type notation (sdk/wren/typing/model.ts RESERVED_TYPE_NAMES); rename the class with @wren-name.`,
      );
  // A record's name is global in the notation (`opts as MessageBoxOptions`,
  // no import): one name is one shape, and never a class's or a reserved
  // type's.
  // A value class's interface taken as an argument is its record (its
  // TWIN): one name, the class's, and the same fields — a value of the
  // class passes where the record is taken (Ensure.map, Refs_.record).
  const values = new Map(
    [...classes.values(), ...synthetic]
      .filter((c) => c.kind === "value")
      .map((c) => [c.name, c] as const),
  );
  // A field's type with a record and its value twin spelled alike; `twin`
  // also reads a string-literal set as a String (a union's value class
  // widens its `kind`).
  const shapeOf = (fields: readonly FieldIR[], twin = false): string =>
    JSON.stringify(
      [...fields].map((f) => [f.name, f.type] as const).sort(([a], [b]) => a.localeCompare(b)),
      (_, v: unknown) => {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const o = v as { k?: unknown; name?: unknown; cls?: unknown };
          if (o.k === "record" && typeof o.name === "string") return `@${o.name}`;
          if (o.k === "value" && typeof o.cls === "string") return `@${o.cls}`;
          if (twin && (o.k === "enum" || (o.k === "string" && "literals" in o))) {
            const { options: _o, literals: _l, ...rest } = o as Record<string, unknown>;
            return { ...rest, k: "string" };
          }
        }
        return v;
      },
    );
  const typeNames = new Set([
    ...[...classes.values(), ...synthetic].map((c) => c.name),
    ...[...out.values()].flatMap((m) => (m.service ? [m.service.name] : [])),
  ]);
  const records = new Map<string, string>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const o = node as { k?: unknown; name?: unknown; fields?: unknown };
    if (o.k === "record" && !o.name && Array.isArray(o.fields) && o.fields.length)
      problems.push(
        `record { ${o.fields.map((f: FieldIR) => f.name).join(", ")} }: ${ANONYMOUS_RECORD}`,
      );
    if (o.k === "record" && typeof o.name === "string") {
      const fields = o.fields as readonly FieldIR[];
      const shape = shapeOf(fields);
      const seen = records.get(o.name);
      const twin = values.get(o.name);
      if (twin) {
        // The value may carry more (an event sample's `source`), never
        // anything required the record lacks.
        const taken = new Set(fields.map((f) => f.name));
        const agree =
          shapeOf(
            twin.fields.filter((f) => taken.has(f.name)),
            true,
          ) === shapeOf(fields, true) &&
          twin.fields.every((f) => taken.has(f.name) || ("optional" in f.type && f.type.optional));
        if (!agree) {
          problems.push(
            `record ${o.name}: its fields differ from the value class ${o.name}'s (a record taken and a value given share a name only as twins); make them agree or rename one.`,
          );
        } else
          Object.assign(twin, {
            twinRecord: {
              keys: fields.map((f) => f.name),
              required: fields
                .filter((f) => !("optional" in f.type && f.type.optional))
                .map((f) => f.name),
            },
          });
      } else if (typeNames.has(o.name) || RESERVED_TYPE_NAMES.has(o.name))
        problems.push(
          `record ${o.name}: a class or a reserved type has that name; rename the TypeScript type or give it @wren-name.`,
        );
      else if (seen !== undefined && seen !== shape)
        problems.push(
          `record ${o.name}: two different shapes share the name; rename one (a record's name is global in Wren).`,
        );
      records.set(o.name, shape);
    }
    for (const v of Object.values(node)) visit(v);
  };
  visit([...out.values()]);
  // An app's service is named after the app; that name must be free. And it
  // crosses data only: a handle (a Room, a Session, a Window, a Widget) the
  // app made with its own trust would be the program's to use ungated.
  const allClasses = new Map([...classes.values(), ...synthetic].map((c) => [c.name, c] as const));
  const handlesIn = (t: TypeIR, seen: Set<string>): string[] => {
    switch (t.k) {
      case "handle":
        return [t.cls];
      case "value": {
        if (seen.has(t.cls)) return [];
        seen.add(t.cls);
        const c = allClasses.get(t.cls);
        if (!c) return [];
        // A value class is a value of its fields; one with host members of
        // its own (a TypeScript class) is refused by classFor already.
        return c.fields.flatMap((f) => handlesIn(f.type, seen));
      }
      case "list":
      case "map":
        return handlesIn(t.of, seen);
      case "oneOf":
        return t.of.flatMap((x) => handlesIn(x, seen));
      case "record":
        return t.fields.flatMap((f) => handlesIn(f.type, seen));
      case "fn":
        return t.params.flatMap((p) => handlesIn(p.type, seen));
      default:
        return [];
    }
  };
  for (const m of out.values()) {
    if (!m.app || !m.service) continue;
    for (const f of m.service.functions) {
      const found = [
        ...f.params.flatMap((p) => handlesIn(p.type, new Set())),
        ...handlesIn(f.returns, new Set()),
      ];
      const contexts = f.params.filter((p) => p.context && p.context !== "signal");
      if (found.length)
        problems.push(
          `${m.file}: ${f.tsName} passes ${[...new Set(found)].join(", ")}; an app's service crosses data only (values, records, scalars, lists and maps of them, blocks), never a handle the app could make with its own trust.`,
        );
      if (contexts.length)
        problems.push(
          `${m.file}: ${f.tsName} takes the caller's ${contexts.map((p) => p.context).join(", ")}; an app's service is given only the caller's lifetime (an AbortSignal).`,
        );
    }
    for (const p of m.service.props) {
      const found = handlesIn(p.type, new Set());
      if (found.length)
        problems.push(
          `${m.file}: ${p.tsName} holds ${[...new Set(found)].join(", ")}; an app's service crosses data only, never a handle.`,
        );
    }
  }
  for (const m of out.values()) {
    if (!m.app) continue;
    const other = [...out.values()].find((o) => o !== m && o.module === m.module);
    if (RESERVED_MODULES.has(m.module) || other)
      problems.push(
        `${m.file}: the Wren module "${m.module}" is ${other ? `${other.file}'s` : "reserved"}; an app's service cannot take it.`,
      );
  }
  if (problems.length) throw new GenerationError([...new Set(problems)]);
  return {
    modules: [...out.values()].sort((a, b) => a.module.localeCompare(b.module)),
    leftOut: [...leftOut.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
  };
}

/** How many parameters a method takes from a Wren caller. */
/** Whether a `@wren-rows` class has what its rows and pick need: the
 *  setter (fluent, one List of records with an `id`), and the keyed pick
 *  (fluent `selectedKey`, `getSelectedKey`, the SelectionChange event). */
function rowValuesShape(ir: ClassBuilder, problems: string[]): boolean {
  const where = `${ir.file}: ${ir.name}: @wren-rows`;
  const setter = ir.methods.find((m) => m.name === ir.rowsSetter);
  const param =
    setter?.params.length === 1
      ? checkedInvariant(setter.params[0], "required setter.params[0]").type
      : undefined;
  if (
    !setter?.fluent ||
    param?.k !== "list" ||
    param.of.k !== "record" ||
    !param.of.fields.some((f) => f.name === "id")
  ) {
    problems.push(
      `${where} is for a fluent setter of one List of records with an id field (the rows).`,
    );
    return false;
  }
  if (
    ir.rowsDim !== undefined &&
    param.of.fields.find((f) => f.name === ir.rowsDim)?.type.k !== "bool"
  ) {
    problems.push(`${where} dim=${ir.rowsDim} is no boolean field of the row.`);
    return false;
  }
  const pick =
    ir.methods.some((m) => m.name === "selectedKey" && m.fluent && m.params.length === 1) &&
    ir.methods.some((m) => m.name === "getSelectedKey" && !m.fluent && m.params.length === 0) &&
    ir.events.some((e) => e.name === "SelectionChange");
  if (!pick) {
    problems.push(
      `${where} needs the keyed pick: fluent selectedKey(key), getSelectedKey() and onSelectionChange.`,
    );
    return false;
  }
  return true;
}

/** Whether a `@wren-cells` class has what its cells need: its rows are
 *  values (`@wren-rows`, whose keys are the row ids a cell request names)
 *  and it gives cells back (the CellReleased event); both events' sample
 *  carries the row's `key`, the `column` and the `cell`. */
function cellsShape(ir: ClassBuilder, problems: string[]): boolean {
  const where = `${ir.file}: ${ir.name}: @wren-cells`;
  if (!ir.rowsSetter) {
    problems.push(`${where} needs @wren-rows on the class (the rows whose cells it asks for).`);
    return false;
  }
  if (!["CellNeeded", "CellReleased"].every((n) => ir.events.some((e) => e.name === n))) {
    problems.push(`${where} needs onCellNeeded and onCellReleased.`);
    return false;
  }
  return true;
}

/** `cells(column) {|item, index| widget }`: the widget a column's cell
 *  shows for each item of a `@wren-cells` class's rows. */
function pushCellsMember(ir: ClassBuilder): void {
  const item = { k: "any", param: "T" } as const;
  ir.methods.push({
    name: "cells",
    tsName: "cells",
    params: [
      { name: "column", tsName: "column", type: { k: "string" } },
      {
        name: "render",
        tsName: "render",
        type: {
          k: "fn",
          params: [
            { name: "item", tsName: "item", type: item },
            { name: "index", tsName: "index", type: { k: "num" } },
          ],
        },
      },
    ],
    returns: { k: "void" },
    async: false,
    fluent: true,
    vm: { kind: "cells" },
    typeParams: [{ name: "T" }],
    description:
      "Fills a column's cells (a column whose cells are requested): render makes the widget the cell of an item's row shows, built when the table shows the row and kept, by the item's identity, until the row leaves.",
    docs: "Call it before items gives the rows: a cell the table asks for before the column has a render stays empty. render gets the item and its place when the cell was built.",
  });
}

function wrenParamCount(m: MethodIR): number {
  return m.params.filter((p) => !p.context && !p.hidden).length;
}

/** The VM members a list with the on-request rows API gets (the shape
 *  rule in the class walk): `items`, `selectedItem` with its link and
 *  bind, and the VM half of its own picks made in code. */
function pushRowsMembers(ir: ClassBuilder, values?: string): void {
  // A pick made in code (`selectedKey(key)`, `selectedIndex(index)` and the
  // properties over them) is not reported, yet it is a pick: after the post
  // the VM's own pick follows it, as a user's does, so a linked cell and
  // what reads selectedItem see it (std/signal's Rows_).
  const follows: Record<string, string> = {
    selectedKey: "Signal.codePick_",
    selectedIndex: "Signal.codePickAt_",
  };
  // Keys set in code (`rowKeys`, `spliceRowKeys`, `rowCount`, `entries`)
  // replace the keys a list bound to Items sent: after the post, the VM's
  // rows send their own whole on the next change of items instead of
  // splicing keys the host no longer holds (std/signal's Rows_).
  const setsKeys = new Set(["rowKeys", "spliceRowKeys", "rowCount", "entries"]);
  ir.methods = ir.methods.map((m) => {
    if (!m.fluent || m.vm) return m;
    if (setsKeys.has(m.name)) return { ...m, after: "Signal.keysSet_(this)" };
    const follow = follows[m.name];
    if (!follow || m.params.length !== 1) return m;
    return {
      ...m,
      after: `${follow}(this, ${checkedInvariant(m.params[0], "required m.params[0]").name})`,
    };
  });
  // The members a pick in code goes through, as this class has them.
  const codePicks = ["selectedIndex", "selectedKey"]
    .filter((n) => ir.methods.some((m) => m.name === n && m.fluent))
    .join(" or ");
  const item = { k: "any", param: "T" } as const;
  ir.methods.push(
    {
      name: "items",
      tsName: "items",
      params: [
        {
          name: "source",
          tsName: "source",
          type: { k: "any", follows: { k: "list", of: item }, orValue: true },
        },
        {
          name: "render",
          tsName: "render",
          type: {
            k: "fn",
            params: [
              { name: "item", tsName: "item", type: item },
              { name: "index", tsName: "index", type: { k: "num" } },
            ],
          },
        },
      ],
      returns: { k: "void" },
      async: false,
      fluent: true,
      vm: values ? { kind: "items", values } : { kind: "items" },
      typeParams: [{ name: "T" }],
      ...(values
        ? {
            description: `Keeps one row per item of a List (or a Signal, Computed or Fn holding one): render gives an item's row as a value (a Map of the row's fields), and every row goes to ${values} with the item's key as its id, kept as long as the item is (by identity) wherever it moves.`,
            docs: `render runs again for every item when the list changes or anything it read changes, so a changed field shows at once; the row's id stays the item's.`,
          }
        : {
            description:
              "Keeps one row per item of a List (or a Signal, Computed or Fn holding one): render makes an item's row, built only while the list shows it, and an item kept by identity keeps its row wherever it moves.",
            docs: 'render gets the item and, when it takes two parameters, its place when the row was built: a row kept as items move is not built again, so that index is not kept up to date.\n\n```wren\nimport "gui/lists" for Repeater\nimport "gui/toolkit" for Text\nimport "std/signal" for Signal\nvar names = Signal.new(["Ada", "Grace"])\nvar list = Repeater.new().items(names) {|name| Text.new(name) }\nnames.value = ["Hedy"] + names.value\n```',
          }),
    },
    {
      name: "linkSelectedItem",
      tsName: "linkSelectedItem",
      params: [{ name: "cell", tsName: "cell", type: { k: "any", cell: { k: "any" } } }],
      returns: { k: "void" },
      async: false,
      fluent: true,
      vm: { kind: "selectedItem", mode: "link" },
      description: `Links selectedItem both ways to a cell (a Signal): the cell picks the row holding its item, a pick (the user's, or one made in code with ${codePicks}) writes the row's item, and an item that leaves the list clears the cell.`,
      docs: "",
    },
    {
      name: "bindSelectedItem",
      tsName: "bindSelectedItem",
      params: [{ name: "source", tsName: "source", type: { k: "any", follows: { k: "any" } } }],
      returns: { k: "void" },
      async: false,
      fluent: true,
      vm: { kind: "selectedItem", mode: "bind" },
      description:
        "Follows a Signal, Computed or Fn with the picked item: the row holding it is picked (none when the list does not hold it).",
      docs: "",
    },
  );
  ir.props.push({
    name: "selectedItem",
    tsName: "selectedItem",
    type: { k: "any", optional: true },
    readOnly: false,
    vm: { kind: "selectedItem" },
    description:
      "The item whose row is picked (null: none), of the rows `items` keeps; setting it picks the row holding that item.",
    docs: "",
  });
}
