import { defined as checkedInvariant } from "../invariants.ts";
import { propertyAt } from "../../std/record.ts";
// The Wren library as the language service reads it: the core classes (List,
// Fiber — from the VM's own source), pc's desktop library (VFS, Dialog — the
// stdlib sources and binding descriptors) and the scriptable apps' classes
// (Calc). Member LISTS come from source exactly as Help's reference builds
// them (sdk/wren/reference.ts); DESCRIPTIONS from the same authored pages
// under docs/wren/; TYPES from annotations — the core's from its declaration
// file, sdk/wren/typing/core.wren, a library module's from its own source. Pure: `buildWrenLibrary` takes strings; `loadWrenLibrary`
// fetches them through an injected `fetchText`, so nothing loads at import.

import { classDeclOf, followsType, fromWrenType } from "../typing/binding.ts";
import { union } from "../typing/model.ts";
import {
  CORE_CLASSES,
  DESKTOP_CLASSES,
  OPTIONAL_CLASSES,
  classDocPath,
  descriptorClassDoc,
  coreClasses,
  parseClassDoc,
  parseWrenClasses,
  type ClassDoc,
  type CoreSources,
  type WrenClass,
  type WrenMember,
} from "../reference.ts";
import { STDLIB_FILES, STDLIB_MODULE_FILES } from "../stdlib-files.ts";
import { GENERATED_MODULES } from "../generated/index.ts";
import { bindingSignatures } from "../bindings/signatures.ts";
import { ctorList, type AnyDesc, type MethodDesc } from "../bindings/define.ts";
import { eventMethodName } from "../bindings/emit-wren.ts";
import type { WrenType } from "../bindings/types.ts";
import { listDictionaries } from "../../system/scripting/dictionary.ts";
import type { LangClass, LangMember, LangMemberKind, LangParam, Type } from "./types.ts";
import { declaredTypes, type DeclaredClass } from "./declared.ts";

/** The module the scriptable apps' classes are imported from
 *  (`import "apps" for Calc`), assembled at boot (sdk/wren/stdlib.ts). */
export const APPS_MODULE = "apps";

export interface WrenLibrary {
  /** Every library class by name. */
  readonly classes: ReadonlyMap<string, LangClass>;
  /** Every record the bindings take or give, by name (T9): a program
   *  writes one in an annotation with no import (`opts as MessageBoxOptions`). */
  readonly records: ReadonlyMap<string, Type>;
  /** The records twinned with a value class of their name, by name (T9b):
   *  left out of `records` (the class is what an annotation names), kept so
   *  a Map literal where the class is declared is checked by the record's
   *  keys, the way a binding takes it. */
  readonly twins?: ReadonlyMap<string, Type>;
  /** The apps' own modules (`import "buzz" for Chat`), each module's classes
   *  by name. Kept apart from `classes`: a name here may also be a library
   *  class (Buzz's `Chat` and net/chat's), and it means this one only in a
   *  program that imports it from this module. */
  readonly modules: ReadonlyMap<string, ReadonlyMap<string, LangClass>>;
}

/** Every named record inside `type`, into `into`. */
function collectRecords(type: Type | null | undefined, into: Map<string, Type>): void {
  if (!type) return;
  switch (type.kind) {
    case "record":
      if (type.name) {
        if (into.has(type.name)) return;
        into.set(type.name, type);
      }
      for (const f of Object.values(type.fields)) collectRecords(f.type, into);
      return;
    case "union":
      for (const t of type.of) collectRecords(t, into);
      return;
    case "class":
      for (const t of type.args ?? []) collectRecords(t, into);
      return;
    case "fn":
      for (const t of type.params) collectRecords(t, into);
      collectRecords(type.returns, into);
      return;
    default:
      return;
  }
}

/** Every named record a class's members take or give, into `into`. */
export function classRecords(cls: LangClass, into: Map<string, Type>): void {
  for (const m of cls.members) {
    collectRecords(m.returns, into);
    for (const p of m.params ?? []) {
      collectRecords(p.type, into);
      for (const b of p.blockParams ?? []) collectRecords(b, into);
    }
  }
}

/** The records a library's generated classes name. */
function libraryRecords(classes: Iterable<LangClass>): Map<string, Type> {
  const into = new Map<string, Type>();
  for (const cls of classes) classRecords(cls, into);
  return into;
}

/** A registry entry as far as the library reads it: a scriptable app. */
export interface LibraryApp {
  readonly label?: string;
  readonly verbs?: Record<string, unknown>;
  readonly events?: Record<string, unknown>;
  readonly wrenModule?: () => Promise<string>;
}

export interface LibrarySources {
  /** The VM's core: wren_core.c, wren_core.wren, the optional modules. */
  readonly core: CoreSources;
  /** sdk/wren/stdlib/*.wren, in STDLIB_FILES order. */
  readonly stdlib: readonly string[];
  /** sdk/wren/typing/core.wren: the core's types. */
  readonly coreTypes?: string;
  /** Authored pages by class name: docs/wren/core/*.md, docs/wren/desktop/*.md. */
  readonly docs: ReadonlyMap<string, string>;
  /** The app registry: every app with `verbs` has a class. */
  readonly apps?: Record<string, LibraryApp>;
  /** The apps' own modules' sources, by app id (LibraryApp.wrenModule,
   *  resolved by loadWrenLibrary). */
  readonly appModules?: Readonly<Record<string, string>>;
}

/** The first paragraph of an authored description, as plain text: links
 *  lose their targets, code fences and examples go. */
export function docSummary(body: string | undefined): string | undefined {
  if (!body) return undefined;
  const para = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p && !p.startsWith("```"));
  if (!para) return undefined;
  return para
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** A member's bare name from its display: `read(path)` → read, `[index]` →
 *  [], `text=(value)` → text=, `+(other)` → +. */
export function memberName(display: string): string {
  const d = display.replace(/^static\s+/, "");
  if (d.startsWith("[")) return d.includes("]=") ? "[]=" : "[]";
  const setter = /^([A-Za-z_]\w*)=\(/.exec(d);
  if (setter) return `${String(setter[1])}=`;
  return d.replace(/[([].*$/, "");
}

/** The parameter names a display spells: `insert(index, item)` → index,
 *  item; a getter has none. */
export function displayParams(display: string): string[] {
  const list = (inner: string) =>
    inner
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
  // A subscript's index comes first: `[index]`, `[index]=(value)`.
  const bare = display.replace(/^static /, "");
  const index = bare.startsWith("[") ? list(bare.slice(1, bare.indexOf("]"))) : [];
  const rest = bare.startsWith("[") ? bare.slice(bare.indexOf("]") + 1) : bare;
  const open = rest.indexOf("(");
  const close = rest.lastIndexOf(")");
  if (open < 0 || close < open) return index;
  return [...index, ...list(rest.slice(open + 1, close))];
}

function wrenMemberKind(m: WrenMember): LangMemberKind {
  switch (m.kind) {
    case "constructor":
      return "constructor";
    case "getter":
      return "getter";
    case "setter":
      return "setter";
    default:
      return "method";
  }
}

function fromWrenClass(
  cls: WrenClass,
  origin: LangClass["origin"],
  doc: ClassDoc | null,
  library: string,
  declared?: DeclaredClass,
): LangClass {
  const members = cls.members.map((m): LangMember => {
    // What its annotations say (the core's from core.wren), matched by
    // Wren's signature so each overload gets its own.
    const typed = declared?.members.get(m.signature);
    const name = memberName(m.display);
    const authored = doc?.members.get(m.signature);
    const description = docSummary(authored?.body);
    // A primitive's display is `insert(_,_)`; its page's heading names them.
    const shown = displayParams(m.display);
    const headed = authored ? displayParams(authored.heading.replace(/\*/g, "")) : [];
    const params = shown.every((p) => p === "_") && headed.length === shown.length ? headed : shown;
    // The core's primitive `static new(_)` (Fiber, Fn, Random) constructs
    // like a `construct new`.
    const constructs = m.kind === "constructor" || (m.isStatic && name === "new");
    return {
      name,
      kind: constructs ? "constructor" : wrenMemberKind(m),
      isStatic: m.isStatic,
      display: m.display,
      ...(description ? { description } : {}),
      params: params.map((n, i) => {
        const type = typed?.params[i];
        return type ? { name: n, type } : { name: n };
      }),
      ...(constructs
        ? { returns: typed?.returns ?? { kind: "class", name: cls.name } }
        : typed?.returns
          ? { returns: typed.returns }
          : {}),
      ...(typed?.typeParams ? { typeParams: typed.typeParams } : {}),
      definition: { kind: "declaration", className: cls.name, member: name, isStatic: m.isStatic },
    };
  });
  const description = docSummary(doc?.intro);
  return {
    name: cls.name,
    origin,
    superclass: cls.superclass ?? (cls.name === "Object" ? null : "Object"),
    ...(declared?.typeParams.length ? { typeParams: declared.typeParams } : {}),
    ...(declared?.superclassType ? { superclassType: declared.superclassType } : {}),
    ...(description ? { description } : {}),
    members,
    help: { wrenClass: cls.name },
    definition: { kind: "declaration", className: cls.name },
    library,
  };
}

/** What a binding gives back, as a type (sdk/wren/typing/binding.ts): a
 *  `t.text` reads back as a String (the host gets any value's text, and
 *  returns it), and a `void` result is nothing to type. */
function bindingReturn(type: WrenType | undefined): Type | undefined {
  if (!type || type.type === "void") return undefined;
  if (type.type === "text") {
    const text: Type = { kind: "class", name: "String" };
    return type.optional ? { kind: "union", of: [text, { kind: "class", name: "Null" }] } : text;
  }
  return fromWrenType(type);
}

type ClassyDesc = Exclude<AnyDesc, { kind: "topic" }>;

function methodDesc(desc: ClassyDesc, name: string, isStatic: boolean): MethodDesc | undefined {
  if (desc.kind === "value" && isStatic)
    return Object.hasOwn(desc.statics, name) ? desc.statics[name] : undefined;
  return Object.hasOwn(desc.methods, name) ? desc.methods[name] : undefined;
}

function bindingPropType(desc: ClassyDesc, name: string): WrenType | undefined {
  // Own keys only: `toString` must not find Object.prototype's.
  if (desc.kind === "value" && Object.hasOwn(desc.fields, name)) return desc.fields[name];
  if (desc.kind === "value" && Object.hasOwn(desc.staticProps, name))
    return checkedInvariant(desc.staticProps[name], "required desc.staticProps[name]").type;
  return Object.hasOwn(desc.props, name)
    ? checkedInvariant(desc.props[name], "required desc.props[name]").type
    : undefined;
}

/** What reading a property gives back: its reader's result when that is
 *  narrower than what the setter takes (`reads`), else its type. */
function bindingReadType(desc: ClassyDesc, name: string): WrenType | undefined {
  if (desc.kind !== "value" || !Object.hasOwn(desc.fields, name)) {
    const prop = Object.hasOwn(desc.props, name) ? desc.props[name] : undefined;
    if (prop?.reads) return prop.reads;
  }
  return bindingPropType(desc, name);
}

/** A binding type's own class, looking through `optional`/`default`. */
function paramOf(name: string, type: WrenType | undefined): LangParam {
  if (!type) return { name };
  // A block parameter is given what the host passes it: a result.
  const block =
    type.type === "fn" && type.params ? Object.values(type.params).map(bindingReturn) : null;
  return {
    name,
    type: fromWrenType(type),
    ...(block ? { blockParams: block.map((b) => b ?? null) } : {}),
  };
}

/** A generic method's own type parameters (`each(of T)`). */
function methodTypeParams(m: MethodDesc | undefined): { typeParams?: LangMember["typeParams"] } {
  if (!m?.typeParams?.length) return {};
  return {
    typeParams: m.typeParams.map((p) =>
      p.bound ? { name: p.name, bound: { kind: "class", name: p.bound } } : { name: p.name },
    ),
  };
}

/** The typed parameters of one signature of a descriptor member. */
function bindingParams(
  desc: ClassyDesc,
  s: { kind: string; display: string; isStatic: boolean },
): LangParam[] {
  const name = memberName(s.display);
  const names = displayParams(s.display);
  let params: Readonly<Record<string, WrenType>> | undefined;
  if (s.kind === "constructor" && desc.kind !== "service") {
    const entry = propertyAt(desc.constructors, name);
    params = entry
      ? ctorList(entry).find((c) => names.every((n) => n in c.params))?.params
      : undefined;
  } else if (s.kind === "method" || s.kind === "operator") {
    // A generated subscript (`[name]`) takes its method's parameters.
    params = methodDesc(desc, name, s.isStatic)?.params;
    if (!params && desc.kind === "class") {
      // `on<Event>(fn)`: the block gets the event's arguments.
      const event = Object.entries(desc.events).find(([e]) => eventMethodName(e) === name);
      if (event) return [paramOf("fn", { type: "fn", params: event[1].args })];
    }
  } else if (s.kind === "setter") {
    const prop = name.replace(/=$/, "");
    const type = bindingPropType(desc, prop);
    if (!type) throw new Error(`Missing property descriptor for ${prop}`);
    // A bindable property's setter also takes a reactive value: assigning
    // a Signal, Computed or Fn binds it (F16 § 2.1).
    const bindable =
      desc.kind !== "value" &&
      Object.hasOwn(desc.props, prop) &&
      checkedInvariant(desc.props[prop], "required desc.props[prop]").bind;
    if (bindable) {
      const value = fromWrenType(type);
      return [{ name: names[0] ?? "value", type: union(value, followsType(value)) }];
    }
    params = { value: type };
  }
  return names.map((n) => paramOf(n, params?.[n]));
}

/** A descriptor-generated class (VFS, Timer — and an app's object model,
 *  Wrench's controls): members with their typed signatures, descriptions
 *  and return classes. */
export function bindingLangClass(
  desc: ClassyDesc,
  doc: ClassDoc | null,
  origin: LangClass["origin"] = "desktop",
): LangClass {
  // A property with a fluent setter of the same name (`text`, `text(v)`):
  // every entry of that name reads as the property and carries what a call
  // gives back (`callReturns`) — the chain walk knows which one it is on,
  // and member lookup keeps only the first entry of a name.
  const signatures = bindingSignatures(desc);
  const both = new Set(
    signatures
      .filter((s) => s.kind === "getter")
      .map((s) => memberName(s.display))
      .filter((n) => signatures.some((m) => m.kind === "method" && memberName(m.display) === n)),
  );
  const members = signatures.map((s): LangMember => {
    const name = memberName(s.display);
    const fluent = methodDesc(desc, name, s.isStatic)?.fluent === true;
    const callReturns: Type | undefined =
      both.has(name) && !fluent
        ? bindingReturn(methodDesc(desc, name, s.isStatic)?.returns)
        : undefined;
    const returns: Type | undefined = both.has(name)
      ? bindingReturn(bindingReadType(desc, name))
      : s.kind === "constructor"
        ? { kind: "class", name: desc.name }
        : // An operator (a generated subscript, `[name]`) gives what its
          // method does.
          s.kind === "method" || s.kind === "operator"
          ? // A fluent method returns its receiver: a chain keeps its class.
            methodDesc(desc, name, s.isStatic)?.fluent
            ? { kind: "class", name: desc.name }
            : bindingReturn(methodDesc(desc, name, s.isStatic)?.returns)
          : s.kind === "getter"
            ? bindingReturn(bindingReadType(desc, name))
            : undefined;
    const description = s.description || docSummary(doc?.members.get(s.signature)?.body);
    return {
      name,
      kind: s.kind === "operator" ? "method" : s.kind,
      isStatic: s.isStatic,
      display: s.display,
      typed: s.typed,
      ...(description ? { description } : {}),
      ...(returns ? { returns } : {}),
      ...(callReturns ? { callReturns } : {}),
      ...(fluent && !s.isStatic && s.kind !== "constructor" ? { fluent } : {}),
      ...methodTypeParams(methodDesc(desc, name, s.isStatic)),
      params: bindingParams(desc, s),
      definition: { kind: "declaration", className: desc.name, member: name, isStatic: s.isStatic },
    };
  });
  const superclass = desc.kind !== "service" && desc.extends ? desc.extends.name : "Object";
  // A generated class's type parameters (an event sample's `T as Widget`).
  const typeParams = desc.kind === "value" ? (classDeclOf(desc).params ?? []) : [];
  return {
    name: desc.name,
    origin,
    superclass,
    ...(typeParams.length ? { typeParams } : {}),
    description: desc.description,
    members,
    help: { wrenClass: desc.name },
    definition: { kind: "declaration", className: desc.name },
    library: "Desktop library",
    binding: true,
  };
}

/** Every scriptable app's class, from the registry dictionary. */
export function appLangClasses(apps: Record<string, LibraryApp>): LangClass[] {
  return listDictionaries(apps)
    .filter((d): d is typeof d & { className: string } => !!(apps[d.appId]?.verbs && d.className))
    .map((d): LangClass => {
      const className = d.className;
      const members = Object.entries(d.verbs).map(([verb, decl]): LangMember => {
        const params = Object.keys(decl.args);
        return {
          name: verb,
          kind: "method",
          isStatic: true,
          display: `${verb}(${params.join(", ")})`,
          ...(decl.description ? { description: decl.description } : {}),
          definition: {
            kind: "declaration",
            className,
            member: verb,
            isStatic: true,
          },
        };
      });
      return {
        name: className,
        origin: "app",
        superclass: "Object",
        description: `The ${d.label} app's scripting class: ${className}.<verb>(…) is Apps.tell("${d.appId}", "<verb>", […]).`,
        members,
        help: { wrenClass: className },
        definition: { kind: "declaration", className },
        library: `${d.label} app`,
        binding: true,
      };
    });
}

/** The library from its sources. Pure. */
export function buildWrenLibrary(src: LibrarySources): WrenLibrary {
  const classes = new Map<string, LangClass>();
  const doc = (name: string) => {
    const md = src.docs.get(name);
    return md ? parseClassDoc(md) : null;
  };
  const coreTypes = src.coreTypes ? declaredTypes(src.coreTypes) : new Map<string, DeclaredClass>();
  for (const [name, cls] of coreClasses(src.core)) {
    const optional = (OPTIONAL_CLASSES as readonly string[]).includes(name);
    const lang = fromWrenClass(cls, "core", doc(name), "Wren core library", coreTypes.get(name));
    classes.set(name, optional ? { ...lang, module: name.toLowerCase() } : lang);
  }
  const desktop = new Map(DESKTOP_CLASSES.map((c) => [c.name, c]));
  for (const source of src.stdlib) {
    // Its own annotations type it (std/signal's `Signal(of T)`).
    let declared: Map<string, DeclaredClass> | undefined;
    for (const cls of parseWrenClasses(source)) {
      const entry = desktop.get(cls.name);
      if (!entry) continue;
      declared ??= declaredTypes(source);
      const lang = fromWrenClass(
        cls,
        "desktop",
        doc(cls.name),
        "Desktop library",
        declared.get(cls.name),
      );
      classes.set(cls.name, entry.module ? { ...lang, module: entry.module } : lang);
    }
  }
  // Every class generated from the TypeScript source: its members, docs
  // and module from its descriptor.
  for (const m of GENERATED_MODULES)
    for (const desc of m.descriptors) {
      if (desc.kind === "topic") continue;
      classes.set(desc.name, {
        ...bindingLangClass(desc, descriptorClassDoc(desc)),
        module: m.path,
      });
    }
  for (const app of appLangClasses(src.apps ?? {}))
    if (!classes.has(app.name)) classes.set(app.name, { ...app, module: APPS_MODULE });
  // A record twinned with a value class is written as the class.
  const records = libraryRecords(classes.values());
  const twins = new Map<string, Type>();
  for (const [name, record] of records)
    if (classes.has(name)) {
      twins.set(name, record);
      records.delete(name);
    }
  // An app's own module: its classes typed by their annotations, like a
  // library module written in Wren.
  const modules = new Map<string, Map<string, LangClass>>();
  for (const [id, source] of Object.entries(src.appModules ?? {})) {
    const declared = declaredTypes(source);
    const label = src.apps?.[id]?.label ?? id;
    const own = new Map<string, LangClass>();
    for (const cls of parseWrenClasses(source)) {
      if (cls.name.endsWith("_")) continue;
      own.set(cls.name, {
        ...fromWrenClass(cls, "desktop", null, `${label} app`, declared.get(cls.name)),
        module: id,
      });
    }
    modules.set(id, own);
  }
  return { classes, records, twins, modules };
}

/** What `loadWrenLibrary` reads (`librarySourcePaths`), named by URL: a
 *  packaged app whose code reaches this module carries every file and
 *  folder named so (build-app.ts, module-workers.ts), and the library reads
 *  them by path, which no build can follow. library.test.ts holds the two
 *  lists together. */
export const LIBRARY_CONTENT: readonly URL[] = [
  new URL("../../../vendor/wren-docs/src/", import.meta.url),
  new URL("../typing/core.wren", import.meta.url),
  new URL("../stdlib/", import.meta.url),
  new URL("../../std/json.wren", import.meta.url),
  new URL("../../std/mirror.wren", import.meta.url),
  new URL("../../std/signal.wren", import.meta.url),
  new URL("../../lib/store.wren", import.meta.url),
  new URL("../../lib/share.wren", import.meta.url),
  new URL("../../../docs/wren/core/", import.meta.url),
  new URL("../../../docs/wren/desktop/", import.meta.url),
];

/** Every file `loadWrenLibrary` reads, relative to the site root. */
export function librarySourcePaths(): {
  core: { c: string; wren: string; optional: string[] };
  coreTypes: string;
  stdlib: string[];
  docs: Map<string, string>;
} {
  const docs = new Map<string, string>();
  for (const name of [...CORE_CLASSES, ...OPTIONAL_CLASSES])
    docs.set(name, classDocPath("core", name));
  // Generated classes' docs are in their descriptors (their JSDoc).
  for (const { name, file } of DESKTOP_CLASSES)
    if (file) docs.set(name, classDocPath("desktop", name));
  return {
    core: {
      c: "vendor/wren-docs/src/wren_core.c",
      wren: "vendor/wren-docs/src/wren_core.wren",
      optional: [
        "vendor/wren-docs/src/wren_opt_random.wren",
        "vendor/wren-docs/src/wren_opt_meta.wren",
      ],
    },
    coreTypes: "sdk/wren/typing/core.wren",
    stdlib: [...STDLIB_FILES, ...Object.values(STDLIB_MODULE_FILES)],
    docs,
  };
}

/** Fetch and build the library. `fetchText(path)` reads a site-relative
 *  path; a missing doc page only costs that class its descriptions. */
export async function loadWrenLibrary(
  fetchText: (path: string) => Promise<string>,
  apps: Record<string, LibraryApp> = {},
): Promise<WrenLibrary> {
  const paths = librarySourcePaths();
  const [c, wren, optional, coreTypes, stdlib, docs] = await Promise.all([
    fetchText(paths.core.c),
    fetchText(paths.core.wren),
    Promise.all(paths.core.optional.map(fetchText)),
    fetchText(paths.coreTypes),
    Promise.all(paths.stdlib.map(fetchText)),
    Promise.all(
      [...paths.docs].map(async ([name, path]) => {
        try {
          return [name, await fetchText(path)] as const;
        } catch {
          return null;
        }
      }),
    ),
  ]);
  return buildWrenLibrary({
    core: { c, wren, optional },
    coreTypes,
    stdlib,
    docs: new Map(docs.filter((d): d is readonly [string, string] => d !== null)),
    apps,
    appModules: Object.fromEntries(
      await Promise.all(
        Object.entries(apps).flatMap(([id, app]) =>
          app.wrenModule ? [app.wrenModule().then((source) => [id, source] as const)] : [],
        ),
      ),
    ),
  });
}
