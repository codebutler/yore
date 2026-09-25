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
// Caller context: a parameter, or a field of an options parameter, typed
// `Window` (the semantic sdk/gui window; a `DialogParent` union counts) or
// `AbortSignal` never crosses the wire. The binding context supplies it:
// the calling program's window and its lifetime (bindings/define.ts Caller).

import ts from "typescript-api";
import type {
  ClassIR,
  ConstantIR,
  ContextIR,
  DocIR,
  FieldIR,
  FunctionIR,
  MethodIR,
  ParamIR,
  ProgramIR,
  ServiceIR,
  TypeIR,
} from "./ir.ts";
import { wrenModulePath, wrenServiceName } from "./module-path.ts";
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
const SKIP_DIR = /(^|\/)(node_modules|vendor|generated|internal)(\/|$)/;

const join = (...parts: string[]) => parts.join("/").replace(/\/+/g, "/");
const relative = (root: string, file: string) =>
  file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;

/** Repo-relative paths of every module whose source says `@wren-service`. */
export function findTaggedModules(root: string): string[] {
  const out: string[] = [];
  for (const r of ROOTS) {
    for (const full of ts.sys.readDirectory(join(root, r), [".ts", ".tsx"])) {
      const rel = relative(root, full);
      if (SKIP_DIR.test(rel) || /\.test\.tsx?$/.test(rel) || rel.endsWith(".d.ts")) continue;
      if (TAG_LINE.test(ts.sys.readFile(full) ?? "")) out.push(rel);
    }
  }
  return out.sort();
}

type Position = "param" | "return" | "field";

/** A ClassIR while it is being read: its lists grow. */
type ClassBuilder = {
  -readonly [K in keyof ClassIR]: ClassIR[K] extends readonly (infer E)[] ? E[] : ClassIR[K];
};

interface Ctx {
  readonly where: string;
  readonly position: Position;
  readonly int?: boolean;
  readonly text?: boolean;
  readonly typeExpr?: string;
}

/** Read `files` (repo-relative) into the IR. Throws GenerationError. */
export function readProgram(root: string, files: readonly string[]): ProgramIR {
  const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(
    files.map((f) => join(root, f)),
    { ...parsed.options, noEmit: true },
  );
  const checker = program.getTypeChecker();
  const problems: string[] = [];
  const rel = (sf: ts.SourceFile) => relative(root, sf.fileName).replaceAll("\\", "/");
  /** A declaration in a file under an `internal/` directory. */
  const isInternal = (decl: ts.Declaration) =>
    rel(decl.getSourceFile()).split("/").slice(0, -1).includes("internal");
  /** A class re-exported from internal/ → the public file that re-exports it. */
  const homes = new Map<ts.Declaration, string>();
  /** A class → the file whose Wren module it is in. */
  const classHome = new Map<ClassBuilder, string>();

  // ── JSDoc ──────────────────────────────────────────────────────────────

  /** The module's own JSDoc: the block that carries `@wren-service`. */
  const moduleDocs = new Set<ts.Node>();
  function moduleDoc(sf: ts.SourceFile): ts.JSDoc | null {
    const first = sf.statements[0];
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
    const examples = docs
      .flatMap((d) => d.tags ?? [])
      .filter((t) => t.tagName.text === "example")
      .map((t) => commentText(t.comment));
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

  function contextOf(type: ts.Type): ContextIR | null {
    const parts = type.isUnion() ? type.types : [type];
    for (const p of parts) {
      const sym = p.getSymbol();
      const file = declFile(sym);
      if (sym?.name === "Window" && file?.startsWith("sdk/gui/")) return "window";
      if (sym?.name === "AbortSignal" && file && /typescript|lib\./.test(file)) return "signal";
      if (sym?.name === "AbortSignal" && file?.includes("node_modules")) return "signal";
    }
    return null;
  }

  function parseTypeExpr(expr: string, where: string): TypeIR | null {
    const e = expr.trim();
    const opt = /^optional\((.+)\)$/.exec(e);
    if (opt) {
      const inner = parseTypeExpr(opt[1]!, where);
      return inner ? { ...inner, optional: true } : null;
    }
    const list = /^list\((.+)\)$/.exec(e);
    if (list) {
      const inner = parseTypeExpr(list[1]!, where);
      return inner ? { k: "list", of: inner } : null;
    }
    if (e === "bytes") return { k: "bytes", native: "Uint8Array" };
    if (/^(string|int|num|bool|any|text|color|path)$/.test(e)) return { k: e as "string" };
    problems.push(`${where}: @wren-type "${expr}" is not a t.* type expression.`);
    return null;
  }

  function mapType(type: ts.Type, ctx: Ctx, depth = 0): TypeIR | null {
    const fail = (why: string): null => {
      problems.push(`${ctx.where}: ${why}`);
      return null;
    };
    if (ctx.typeExpr) return parseTypeExpr(ctx.typeExpr, ctx.where);
    if (depth > 6)
      return fail("the type is too deep to map; name it (an interface) or use @wren-type.");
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
      type.aliasSymbol?.name === "JsonValue" &&
      declFile(type.aliasSymbol) === "sdk/std/json-value.ts"
    )
      return { k: "any" };
    const flags = type.flags;
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      return fail(
        `type ${checker.typeToString(type)} is not a wire type: tighten the TypeScript signature (last resort: @wren-type).`,
      );
    if (flags & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral | ts.TypeFlags.TemplateLiteral))
      return { k: ctx.text ? "text" : "string" };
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
      let inner: TypeIR | null;
      if (rest.length && rest.every((t) => t.isStringLiteral())) {
        const options = rest.map((t) => (t as ts.StringLiteralType).value);
        inner = options.length >= 2 ? { k: "enum", options } : { k: "string" };
      } else if (rest.length && rest.every((t) => t.flags & ts.TypeFlags.BooleanLiteral)) {
        inner = { k: "bool" };
      } else if (rest.length === 1) {
        inner = mapType(rest[0]!, ctx, depth + 1);
      } else {
        return fail(
          `the union ${checker.typeToString(type)} has no single wire type: split the member or use @wren-type.`,
        );
      }
      if (!inner) return null;
      if (!nullish) return inner;
      if (inner.k === "void") return inner;
      const nullOnly =
        type.types.some((t) => t.flags & ts.TypeFlags.Null) &&
        !type.types.some((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
      return { ...inner, optional: true, ...(nullOnly ? { nullable: true } : {}) };
    }
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      const args = checker.getTypeArguments(type as ts.TypeReference);
      if (checker.isTupleType(type) && new Set(args.map((a) => checker.typeToString(a))).size > 1)
        return fail(`the tuple ${checker.typeToString(type)} mixes types: use an interface.`);
      const elem = args[0];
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
      const arg = checker.getTypeArguments(type as ts.TypeReference)[0];
      return arg ? mapType(arg, ctx, depth + 1) : { k: "void" };
    }
    if (name === "Uint8Array" || name === "ArrayBuffer" || name === "Blob")
      return { k: "bytes", native: name };
    if (isBytes(type)) return { k: "bytes", native: "Uint8Array" };
    if (contextOf(type))
      return fail(
        "a Window or AbortSignal is supplied by the caller: it can only be a parameter or an options field.",
      );
    const calls = type.getCallSignatures();
    if (calls.length) {
      if (ctx.position !== "param")
        return fail("a function is only a parameter type (a block the script passes).");
      return mapFn(calls[0]!, ctx);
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
    if (
      decl &&
      (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) &&
      ctx.position === "return"
    ) {
      const cls = classFor(decl);
      return cls ? { k: cls.kind, cls: cls.name } : null;
    }
    const rec = mapRecord(type, ctx, depth);
    if (!rec) return null;
    if (rec.context.length)
      return fail(
        "caller-supplied fields (Window, AbortSignal) belong in a top-level options parameter.",
      );
    return { k: "record", fields: rec.fields };
  }

  function mapRecord(
    type: ts.Type,
    ctx: Ctx,
    depth: number,
  ): { fields: FieldIR[]; context: { tsName: string; context: ContextIR }[] } | null {
    const fields: FieldIR[] = [];
    const context: { tsName: string; context: ContextIR }[] = [];
    let ok = true;
    for (const prop of checker.getPropertiesOfType(type)) {
      const decl = prop.valueDeclaration ?? prop.declarations?.[0];
      const where = `${ctx.where} field ${prop.name}`;
      const tags = decl ? tagsOf(decl, "field", where) : undefined;
      if (tags?.hidden || prop.name.startsWith("_")) continue;
      const pt = checker.getTypeOfSymbol(prop);
      const cx = contextOf(pt);
      if (cx) {
        context.push({ tsName: prop.name, context: cx });
        continue;
      }
      const mapped = mapType(
        pt,
        {
          where,
          position: ctx.position === "return" ? "return" : "field",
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
      fields.push({
        name: tags?.name ?? prop.name,
        tsName: prop.name,
        type: optional && !mapped.optional ? { ...mapped, optional: true } : mapped,
        description: decl ? docOf(jsDocs(decl)).description : "",
      });
    }
    return ok ? { fields, context } : null;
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
      const mapped = mapType(pt, { where: `${ctx.where} (${p.name})`, position: "return" });
      if (!mapped) return null;
      params.push({ name: p.name, tsName: p.name, type: mapped });
    }
    return { k: "fn", params };
  }

  // ── Classes ────────────────────────────────────────────────────────────

  function claimName(name: string, where: string) {
    const prior = classNames.get(name);
    if (prior && prior !== where)
      problems.push(
        `${where}: the Wren class ${name} is also generated from ${prior}; rename one with @wren-name.`,
      );
    classNames.set(name, where);
  }

  function isPublic(member: ts.ClassElement | ts.TypeElement): boolean {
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
      : members.every((m) => !ts.isMethodSignature(m));
    const kind: "value" | "handle" = tags.value
      ? "value"
      : tags.handle
        ? "handle"
        : dataOnly
          ? "value"
          : "handle";
    const ir: ClassBuilder = {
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
    };
    claimName(ir.name, file);
    classes.set(decl, ir);
    classHome.set(ir, home);
    // Members are read after every class is registered (types may refer
    // back to this one).
    pendingClasses.push(() => fillClass(ir, decl, members));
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
        // An interface or type alias: its properties are the value's fields.
        const rec = mapRecord(type, { where: `${ir.file}: ${ir.tsName}`, position: "return" }, 0);
        if (rec) ir.fields = rec.fields;
        return;
      }
      // An interface with methods: a handle over the object that
      // implements it; its properties read (and, unless readonly, write)
      // that object's.
      for (const m of members as ts.NodeArray<ts.TypeElement>) {
        if (!isPublic(m)) continue;
        const tsName = m.name!.getText();
        const where = `${ir.file}: ${owner}.${tsName}`;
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
    for (const m of members as ts.NodeArray<ts.ClassElement>) {
      const isStatic = (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) !== 0;
      if (ts.isConstructorDeclaration(m)) {
        const flags = ts.getCombinedModifierFlags(m);
        if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
        const where = `${ir.file}: ${owner} constructor`;
        const tags = tagsOf(m, "member", where);
        if (tags.hidden) continue;
        if (ir.kind === "handle") {
          problems.push(
            `${where}: a handle is made by the host, not by a script: make the constructor private or make the class a value.`,
          );
          continue;
        }
        const fn = readFunction(m, "new", where, tags);
        if (fn) ir.constructor = fn;
        continue;
      }
      if (!isPublic(m)) continue;
      const tsName = m.name!.getText();
      const where = `${ir.file}: ${owner}.${tsName}`;
      if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        const a = accessors.get(`${isStatic ? "static " : ""}${tsName}`) ?? { isStatic };
        if (ts.isGetAccessorDeclaration(m)) a.get = m;
        else a.set = m;
        accessors.set(`${isStatic ? "static " : ""}${tsName}`, a);
        continue;
      }
      const tags = tagsOf(m, "member", where);
      if (tags.hidden) continue;
      if (ts.isPropertyDeclaration(m)) {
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
        const fn = readFunction(m, tags.name ?? tsName, where, tags);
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
        else ir.methods.push(fn as MethodIR);
        continue;
      }
      problems.push(`${where}: this kind of class member cannot be generated; hide it.`);
    }
    for (const [key, { get, set, isStatic }] of accessors) {
      const tsName = key.replace(/^static /, "");
      const where = `${ir.file}: ${owner}.${tsName}`;
      const node = get ?? set!;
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
      ir.props.push({ name: tags.name ?? tsName, tsName, type: mapped, readOnly: !set, ...doc });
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
        problems.push(`${pWhere}: a rest parameter cannot be generated.`);
        ok = false;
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
      const ctx: Ctx = {
        where: pWhere,
        position: "param",
        ...(tags.intParams.has(tsName) ? { int: true } : {}),
        ...(tags.textParams.has(tsName) ? { text: true } : {}),
        ...(tags.paramTypes.has(tsName) ? { typeExpr: tags.paramTypes.get(tsName)! } : {}),
      };
      // An options object: its caller-supplied fields drop out.
      const erased =
        pt.flags & ts.TypeFlags.TypeParameter ? (checker.getBaseConstraintOfType(pt) ?? pt) : pt;
      const nonNull = erased.isUnion() ? erased.types.filter((t) => !isNullish(t)) : [erased];
      let mapped: TypeIR | null;
      let contextFields: { tsName: string; context: ContextIR }[] = [];
      const objectLike =
        nonNull.length === 1 &&
        nonNull[0]!.flags & ts.TypeFlags.Object &&
        !nonNull[0]!.getCallSignatures().length &&
        !checker.isArrayType(nonNull[0]!) &&
        !(
          nonNull[0]!.getSymbol()?.declarations?.[0] &&
          ts.isClassDeclaration(nonNull[0]!.getSymbol()!.declarations![0]!)
        ) &&
        !ctx.typeExpr;
      if (
        objectLike &&
        !["Uint8Array", "ArrayBuffer", "Blob"].includes(nonNull[0]!.getSymbol()?.name ?? "")
      ) {
        const rec = mapRecord(nonNull[0]!, ctx, 0);
        mapped = rec ? { k: "record", fields: rec.fields } : null;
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
          context: contextFields[0]!.context,
          contextFields,
        });
        continue;
      }
      const lifetime = tags.callbacks.get(tsName);
      if (lifetime && mapped.k !== "fn")
        problems.push(`${pWhere}: @wren-callback is for a block parameter.`);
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
    ])
      if (!decl.parameters.some((d) => paramName(d) === p))
        problems.push(`${where}: a tag names a parameter "${p}" it does not have.`);
    const rt = checker.getReturnTypeOfSignature(sig);
    const isAsync = rt.getSymbol()?.name === "Promise";
    let returns: TypeIR | null = { k: "void" };
    if (!ts.isConstructorDeclaration(decl)) {
      if (tags.nowait) returns = { k: "void" };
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

  // ── Modules ────────────────────────────────────────────────────────────

  const modules = new Map<string, { file: string; service: ServiceIR | null; sf: ts.SourceFile }>();

  // Classes a public module re-exports from internal/ live in that module.
  // Read before any class is built: a member's type may reach one first.
  for (const file of files) {
    const sf = program.getSourceFile(join(root, file));
    const moduleSym = sf && checker.getSymbolAtLocation(sf);
    for (const exp of moduleSym ? checker.getExportsOfModule(moduleSym) : []) {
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
    for (const exp of moduleSym ? checker.getExportsOfModule(moduleSym) : []) {
      const sym = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
      const decls = sym.declarations ?? [];
      const decl = decls[0];
      if (!decl) continue;
      // A re-export of a public module belongs to the module that declares
      // it; one from internal/ is this module's own (see the header).
      if (decl.getSourceFile() !== sf && !isInternal(decl)) continue;
      const where = `${file}: ${exp.name}`;
      if (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) continue;
      const site: TagSite = ts.isClassDeclaration(decl) ? "class" : "member";
      const tagNode = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
      const tags = tagsOf(tagNode, site, where);
      if (tags.hidden || exp.name.startsWith("_")) continue;
      if (ts.isClassDeclaration(decl)) {
        classFor(decl);
        continue;
      }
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
        if (t.isStringLiteral() || t.isNumberLiteral() || t.flags & ts.TypeFlags.BooleanLiteral) {
          const value =
            t.isStringLiteral() || t.isNumberLiteral()
              ? t.value
              : checker.typeToString(t) === "true";
          constants.push({
            name: tags.name ?? exp.name,
            tsName: exp.name,
            value: value as string | number | boolean,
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
    const namesClass = [...classes.values()].some((c) => c.file === file && c.name === serviceName);
    if (functions.length || constants.length || namesClass) {
      claimName(serviceName, file);
      service = {
        name: serviceName,
        functions,
        constants,
        ...documented(docOf([mdoc]), `${file} (module JSDoc)`),
      };
    }
    modules.set(file, { file, service, sf });
  }
  while (pendingClasses.length) pendingClasses.shift()!();

  // A service whose name is one of its module's classes merges into it.
  const out = new Map<
    string,
    { file: string; module: string; service: ServiceIR | null; classes: ClassBuilder[] }
  >();
  const moduleFor = (file: string) => {
    let m = out.get(file);
    if (!m) {
      m = { file, module: wrenModulePath(file), service: null, classes: [] };
      out.set(file, m);
    }
    return m;
  };
  for (const { file, service } of modules.values()) moduleFor(file).service = service;
  for (const cls of classes.values()) moduleFor(classHome.get(cls) ?? cls.file).classes.push(cls);
  for (const m of out.values()) {
    const cls = m.service && m.classes.find((c) => c.name === m.service!.name);
    if (cls && m.service) {
      if (m.service.constants.length)
        problems.push(`${m.file}: constants cannot merge into class ${cls.name}.`);
      cls.statics.push(...m.service.functions.map((f) => ({ ...f, moduleFunction: true })));
      // The module's JSDoc is the merged class's overview.
      Object.assign(cls, { description: m.service.description, docs: m.service.docs });
      m.service = null;
    }
  }
  if (problems.length) throw new GenerationError([...new Set(problems)]);
  return {
    modules: [...out.values()].sort((a, b) => a.module.localeCompare(b.module)),
  };
}
