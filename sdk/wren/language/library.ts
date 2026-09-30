// The Wren library as the language service reads it: the core classes (List,
// Fiber — from the VM's own source), pc's desktop library (VFS, Dialog — the
// stdlib sources and binding descriptors) and the scriptable apps' classes
// (Calc). Member LISTS come from source exactly as Help's reference builds
// them (sdk/wren/reference.ts); DESCRIPTIONS from the same authored pages
// under docs/wren/. Pure: `buildWrenLibrary` takes strings; `loadWrenLibrary`
// fetches them through an injected `fetchText`, so nothing loads at import.

import { fromWrenType } from "../typing/binding.ts";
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
import type { LangClass, LangMember, LangMemberKind, LangParam, TypeRef } from "./types.ts";

/** The module the scriptable apps' classes are imported from
 *  (`import "apps" for Calc`), assembled at boot (sdk/wren/stdlib.ts). */
export const APPS_MODULE = "apps";

export interface WrenLibrary {
  /** Every library class by name. */
  readonly classes: ReadonlyMap<string, LangClass>;
}

/** A registry entry as far as the library reads it: a scriptable app. */
export interface LibraryApp {
  readonly label?: string;
  readonly verbs?: Record<string, unknown>;
  readonly events?: Record<string, unknown>;
}

export interface LibrarySources {
  /** The VM's core: wren_core.c, wren_core.wren, the optional modules. */
  readonly core: CoreSources;
  /** sdk/wren/stdlib/*.wren, in STDLIB_FILES order. */
  readonly stdlib: readonly string[];
  /** Authored pages by class name: docs/wren/core/*.md, docs/wren/desktop/*.md. */
  readonly docs: ReadonlyMap<string, string>;
  /** The app registry: every app with `verbs` has a class. */
  readonly apps?: Record<string, LibraryApp>;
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
  if (setter) return `${setter[1]}=`;
  return d.replace(/[([].*$/, "");
}

/** The parameter names a display spells: `insert(index, item)` → index,
 *  item; a getter has none. */
export function displayParams(display: string): string[] {
  const open = display.indexOf("(");
  const close = display.lastIndexOf(")");
  if (open < 0 || close < open) return [];
  return display
    .slice(open + 1, close)
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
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

/** What the core's members return, where it is always one class — the VM's
 *  source declares no types, so this is the one table of them. A chain like
 *  `text.trim().split(",")` walks through it. */
const CORE_RETURNS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Object: { toString: "String", type: "Class", is: "Bool" },
  Class: { name: "String", supertype: "Class" },
  Bool: { toString: "String" },
  Num: {
    toString: "String",
    abs: "Num",
    ceil: "Num",
    floor: "Num",
    round: "Num",
    truncate: "Num",
    sqrt: "Num",
    min: "Num",
    max: "Num",
    clamp: "Num",
    fraction: "Num",
    sign: "Num",
    isInteger: "Bool",
    isNan: "Bool",
    isInfinity: "Bool",
    fromString: "Num",
  },
  String: {
    count: "Num",
    trim: "String",
    trimStart: "String",
    trimEnd: "String",
    replace: "String",
    split: "List",
    indexOf: "Num",
    contains: "Bool",
    startsWith: "Bool",
    endsWith: "Bool",
    toString: "String",
    bytes: "Sequence",
    codePoints: "Sequence",
    fromCodePoint: "String",
    fromByte: "String",
    isEmpty: "Bool",
  },
  Sequence: {
    count: "Num",
    isEmpty: "Bool",
    contains: "Bool",
    all: "Bool",
    any: "Bool",
    join: "String",
    map: "Sequence",
    where: "Sequence",
    skip: "Sequence",
    take: "Sequence",
    toList: "List",
  },
  List: {
    count: "Num",
    indexOf: "Num",
    filled: "List",
    sort: "List",
    swap: "List",
  },
  Map: { count: "Num", containsKey: "Bool", keys: "Sequence", values: "Sequence" },
  Range: { from: "Num", to: "Num", min: "Num", max: "Num", isInclusive: "Bool" },
  Fiber: { isDone: "Bool", current: "Fiber" },
  Fn: { arity: "Num" },
};

function fromWrenClass(
  cls: WrenClass,
  origin: LangClass["origin"],
  doc: ClassDoc | null,
  library: string,
): LangClass {
  const members = cls.members.map((m): LangMember => {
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
      params: params.map((n) => ({ name: n })),
      ...(constructs
        ? { returns: { className: cls.name } }
        : CORE_RETURNS[cls.name]?.[name] && origin === "core"
          ? { returns: { className: CORE_RETURNS[cls.name]![name]! } }
          : {}),
      definition: { kind: "declaration", className: cls.name, member: name, isStatic: m.isStatic },
    };
  });
  const description = docSummary(doc?.intro);
  return {
    name: cls.name,
    origin,
    superclass: cls.superclass ?? (cls.name === "Object" ? null : "Object"),
    ...(description ? { description } : {}),
    members,
    help: { wrenClass: cls.name },
    definition: { kind: "declaration", className: cls.name },
    library,
  };
}

/** The class a binding type returns, when it is one: `t.string` → String,
 *  `t.handle(TimerHandle)` → TimerHandle. */
function bindingReturn(type: WrenType | undefined): TypeRef | undefined {
  if (!type) return undefined;
  switch (type.type) {
    case "string":
    case "text":
    case "path":
    case "enum":
      return { className: "String" };
    case "int":
    case "num":
      return { className: "Num" };
    case "bool":
      return { className: "Bool" };
    case "list": {
      const element = bindingReturn(type.of);
      return { className: "List", ...(element ? { element } : {}) };
    }
    case "record":
      return { className: "Map" };
    case "handle":
    case "value":
      return type.cls ? { className: type.cls.name } : undefined;
    case "fn":
      return { className: "Fn" };
    default:
      return undefined;
  }
}

type ClassyDesc = Exclude<AnyDesc, { kind: "topic" }>;

function methodDesc(desc: ClassyDesc, name: string, isStatic: boolean): MethodDesc | undefined {
  if (desc.kind === "value" && isStatic) return desc.statics[name];
  return desc.methods[name];
}

function bindingPropType(desc: ClassyDesc, name: string): WrenType | undefined {
  if (desc.kind === "value" && desc.fields[name]) return desc.fields[name];
  if (desc.kind === "value" && desc.staticProps[name]) return desc.staticProps[name].type;
  return desc.props[name]?.type;
}

/** A binding type's own class, looking through `optional`/`default`. */
function paramOf(name: string, type: WrenType | undefined): LangParam {
  if (!type) return { name };
  const cls = bindingReturn(type);
  const block =
    type.type === "fn" && type.params ? Object.values(type.params).map(bindingReturn) : null;
  return {
    name,
    ...(cls ? { type: cls } : {}),
    declared: fromWrenType(type),
    ...(block ? { blockParams: block.map((b) => b ?? null) } : {}),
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
    const entry = desc.constructors[name];
    params = entry
      ? ctorList(entry).find((c) => names.every((n) => n in c.params))?.params
      : undefined;
  } else if (s.kind === "method") {
    params = methodDesc(desc, name, s.isStatic)?.params;
    if (!params && desc.kind === "class") {
      // `on<Event>(fn)`: the block gets the event's arguments.
      const event = Object.entries(desc.events).find(([e]) => eventMethodName(e) === name);
      if (event) return [paramOf("fn", { type: "fn", params: event[1].args })];
    }
  } else if (s.kind === "setter") {
    params = { value: bindingPropType(desc, name.replace(/=$/, ""))! };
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
    const callReturns: TypeRef | undefined =
      both.has(name) && !fluent
        ? bindingReturn(methodDesc(desc, name, s.isStatic)?.returns)
        : undefined;
    const returns: TypeRef | undefined = both.has(name)
      ? bindingReturn(bindingPropType(desc, name))
      : s.kind === "constructor"
        ? { className: desc.name }
        : s.kind === "method"
          ? // A fluent method returns its receiver: a chain keeps its class.
            methodDesc(desc, name, s.isStatic)?.fluent
            ? { className: desc.name }
            : bindingReturn(methodDesc(desc, name, s.isStatic)?.returns)
          : s.kind === "getter"
            ? bindingReturn(bindingPropType(desc, name))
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
      params: bindingParams(desc, s),
      definition: { kind: "declaration", className: desc.name, member: name, isStatic: s.isStatic },
    };
  });
  const superclass = desc.kind !== "service" && desc.extends ? desc.extends.name : "Object";
  return {
    name: desc.name,
    origin,
    superclass,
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
    .filter((d) => apps[d.appId]?.verbs && d.className)
    .map((d): LangClass => {
      const className = d.className!;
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
  for (const [name, cls] of coreClasses(src.core)) {
    const optional = (OPTIONAL_CLASSES as readonly string[]).includes(name);
    const lang = fromWrenClass(cls, "core", doc(name), "Wren core library");
    classes.set(name, optional ? { ...lang, module: name.toLowerCase() } : lang);
  }
  const desktop = new Map(DESKTOP_CLASSES.map((c) => [c.name, c]));
  for (const source of src.stdlib)
    for (const cls of parseWrenClasses(source)) {
      const entry = desktop.get(cls.name);
      if (!entry) continue;
      const lang = fromWrenClass(cls, "desktop", doc(cls.name), "Desktop library");
      classes.set(cls.name, entry.module ? { ...lang, module: entry.module } : lang);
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
  return { classes };
}

/** Every file `loadWrenLibrary` reads, relative to the site root. */
export function librarySourcePaths(): {
  core: { c: string; wren: string; optional: string[] };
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
  const [c, wren, optional, stdlib, docs] = await Promise.all([
    fetchText(paths.core.c),
    fetchText(paths.core.wren),
    Promise.all(paths.core.optional.map(fetchText)),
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
    stdlib,
    docs: new Map(docs.filter((d): d is readonly [string, string] => d !== null)),
    apps,
  });
}
