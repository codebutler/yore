import { defined } from "./invariants.ts";
import { propertyAt } from "../std/record.ts";
// The Wren reference, parsed from source: Help renders its class pages from
// it, and the Wren language service (sdk/wren/language/) its hover docs and
// declaration tabs. String in, string out, no DOM/fetch, so it imports
// cleanly under `bun test`.
//
// Member LISTS come from source, never from prose, so the reference cannot
// drift from what runs:
//   - the core library from the fork's own source, vendored pristine under
//     vendor/wren-docs/src/ (the C primitives in wren_core.c + the Wren half in
//     wren_core.wren + the optional modules' .wren declarations);
//   - the desktop library from pc's stdlib sources (sdk/wren/stdlib/*.wren)
//     and, for the generated classes, their binding descriptors
//     (sdk/wren/bindings/model.ts `bindingClass`).
// DESCRIPTIONS are authored markdown under docs/wren/, keyed by signature
// (`### atan(x)` documents the canonical `atan(_)`). apps/help/
// wren-ref.test.ts fails when a member has no description, or a description
// names a member that no longer exists.

import { GENERATED_MODULES } from "./generated/index.ts";
import type { ClassDesc, ServiceDesc, ValueDesc } from "./bindings/define.ts";
import { bindingSignatures } from "./bindings/signatures.ts";

// ── Signatures ───────────────────────────────────────────────────────────

/** Wren's own signature spelling: arity, not parameter names. `atan(x)` →
 *  `atan(_)`, `[index]=(value)` → `[_]=(_)`, `abs` → `abs`. A static member
 *  carries a `static ` prefix, so `Num.fromString(_)` and an instance
 *  `fromString(_)` would stay distinct. */
export function canonicalSignature(display: string): string {
  let s = display.trim();
  let isStatic = false;
  const staticPrefix = /^static\s+/.exec(s);
  if (staticPrefix) {
    isStatic = true;
    s = s.slice(staticPrefix[0].length);
  }
  // `Num.fromString(value)` / `Fiber.new(fn)` — a class-qualified heading is
  // a static member of that class.
  const qualified = /^[A-Z]\w*\.(?=[^.])/.exec(s);
  if (qualified) {
    isStatic = true;
    s = s.slice(qualified[0].length);
  }
  const collapse = (list: string) => {
    const inner = list.trim();
    if (inner === "") return "";
    if (/^(\.\.\.|…)$/.test(inner) || /(\.\.\.|…)\s*$/.test(inner)) return "...";
    return inner
      .split(",")
      .map(() => "_")
      .join(",");
  };
  s = s
    .replace(/\[([^\]]*)\]/g, (_m, inner: string) => `[${collapse(inner)}]`)
    .replace(/\(([^)]*)\)/g, (_m, inner: string) => `(${collapse(inner)})`)
    .replace(/\s+/g, "");
  return (isStatic ? "static " : "") + s;
}

export type WrenMemberKind = "constructor" | "method" | "getter" | "setter" | "operator";

export interface WrenMember {
  /** Canonical, e.g. `static new(_)`, `[_]=(_)`, `count`. */
  readonly signature: string;
  /** As written in source, e.g. `new(seed)`, `[index]=(value)`. */
  readonly display: string;
  readonly kind: WrenMemberKind;
  readonly isStatic: boolean;
}

export interface WrenClass {
  readonly name: string;
  readonly superclass: string | null;
  readonly isForeign: boolean;
  readonly members: WrenMember[];
}

/** Wren's reserved-name convention: a trailing underscore is private, and
 *  so is the stdlib's `__` plumbing. Setters keep the mark before the `=`. */
export function isPrivateName(name: string): boolean {
  const bare = name.replace(/=$/, "");
  return bare.endsWith("_") || bare.startsWith("__");
}

function memberName(signature: string): string {
  return signature.replace(/^static /, "").replace(/[([].*$/, "");
}

// ── Wren source ─────────────────────────────────────────────────────────

/** Blank out comments and string bodies (interpolations included) so a
 *  brace count cannot be fooled by `"}"`, `"%(a["b"])"` or `// class Foo {`.
 *  Newlines are kept, so line numbers survive. */
export function stripWrenLiterals(source: string): string {
  let out = "";
  let i = 0;
  const n = source.length;
  // Skip a string starting at source[i] === '"'; returns the index after it.
  const skipString = (start: number): number => {
    let j = start + 1;
    while (j < n && source[j] !== '"') {
      if (source[j] === "\\") {
        j += 2;
        continue;
      }
      if (source[j] === "%" && source[j + 1] === "(") {
        j += 2;
        let depth = 1;
        while (j < n && depth > 0) {
          if (source[j] === '"') {
            j = skipString(j);
            continue;
          }
          if (source[j] === "(") depth++;
          else if (source[j] === ")") depth--;
          j++;
        }
        continue;
      }
      j++;
    }
    return j + 1;
  };
  while (i < n) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      // Wren block comments nest.
      let depth = 0;
      while (i < n) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth--;
          i += 2;
          if (depth === 0) break;
        } else {
          if (source[i] === "\n") out += "\n";
          i++;
        }
      }
      continue;
    }
    if (ch === '"') {
      const end = skipString(i);
      out += '""' + "\n".repeat((source.slice(i, end).match(/\n/g) || []).length);
      i = end;
      continue;
    }
    out += source.charAt(i);
    i++;
  }
  return out;
}

// Longest spellings first, so `<=(other)` is not read as `<` + junk.
const OPERATOR_NAME = /^(\.\.\.|\.\.|<<|>>|<=|>=|==|!=|-|!|~|\+|\*|\/|%|<|>|&|\||\^|is)/;

// Type annotations (`find(name as String) as Contact or Null`, `map(of U)(fn)`)
// are read past and left out of the display: a member reads as its names.

/** The index just past the bracket group opening at `s[i]`, or -1 when it
 *  never closes on this line. */
function groupEnd(s: string, i: number): number {
  const open = s[i];
  const close = open === "[" ? "]" : ")";
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === open) depth++;
    else if (s[k] === close && --depth === 0) return k + 1;
  }
  return -1;
}

/** A written parameter list with its annotations dropped: `a as Num, b` →
 *  `a, b`. Commas inside a type's parentheses do not separate parameters. */
function paramNames(list: string): string {
  const names: string[] = [];
  let depth = 0;
  let from = 0;
  const take = (to: number) => {
    const name = /^\s*([A-Za-z_]\w*)/.exec(list.slice(from, to));
    if (name) names.push(defined(name[1], "required name[1]"));
  };
  for (let k = 0; k < list.length; k++) {
    const ch = list[k];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      take(k);
      from = k + 1;
    }
  }
  if (list.trim()) take(list.length);
  return names.join(", ");
}

/** What follows a member's head once a return annotation (`as Type`) is
 *  skipped: the text from its body's `{`, or "" at the line's end. */
function afterReturn(rest: string): string {
  if (!/^\s*as\b/.test(rest)) return rest;
  const brace = rest.indexOf("{");
  return brace < 0 ? "" : rest.slice(brace);
}

/** `(of T, V as Widget)` at the start of `rest` (a generic's type
 *  parameters), skipped. */
function skipTypeParams(rest: string): string {
  const m = /^\s*\(\s*of\s+[A-Za-z_]/.exec(rest);
  if (!m) return rest;
  const at = rest.indexOf("(");
  const end = groupEnd(rest, at);
  return end < 0 ? rest : rest.slice(end);
}

function parseMember(line: string): WrenMember | null {
  let s = line.trim();
  let isStatic = false;
  let isConstruct = false;
  for (;;) {
    const m = /^(foreign|static|construct)\s+/.exec(s);
    if (!m) break;
    if (m[1] === "static") isStatic = true;
    if (m[1] === "construct") isConstruct = true;
    s = s.slice(m[0].length);
  }
  // Subscripts: `[index]`, `[index]=(value)`.
  if (s.startsWith("[")) {
    const close = groupEnd(s, 0);
    if (close < 0) return null;
    const index = paramNames(s.slice(1, close - 1));
    let rest = s.slice(close);
    const setter = /^\s*=\s*(?=\()/.exec(rest);
    let value: string | null = null;
    if (setter) {
      const open = setter[0].length;
      const end = groupEnd(rest, open);
      if (end < 0) return null;
      value = paramNames(rest.slice(open + 1, end - 1));
      rest = rest.slice(end);
    }
    const display = value !== null ? `[${index}]=(${value})` : `[${index}]`;
    return {
      display,
      signature: canonicalSignature(display),
      kind: value !== null ? "setter" : "method",
      isStatic: false,
    };
  }
  const named = /^([A-Za-z_]\w*)/.exec(s);
  if (named && !(named[1] === "is" && !isConstruct)) {
    const name = defined(named[1], "required named[1]");
    if (/^(if|else|for|while|return|break|continue|import|var|class|in|super|this)$/.test(name))
      return null;
    let rest = s.slice(name.length);
    const setter = /^\s*=\s*(?=\()/.exec(rest);
    if (setter) rest = rest.slice(setter[0].length);
    else rest = skipTypeParams(rest);
    let args: string | undefined;
    const open = /^\s*\(/.exec(rest);
    if (open) {
      const at = open[0].length - 1;
      const end = groupEnd(rest, at);
      if (end < 0) return null;
      args = paramNames(rest.slice(at + 1, end - 1));
      rest = rest.slice(end);
    }
    const tail = /^\s*(\{|$)/.exec(afterReturn(rest));
    if (!tail) return null;
    if (args === undefined) {
      if (setter || tail[1] !== "{") return null; // a bare identifier, not a getter
      return {
        display: name,
        signature: (isStatic ? "static " : "") + name,
        kind: "getter",
        isStatic,
      };
    }
    const display = setter ? `${name}=(${args})` : `${name}(${args})`;
    const staticLike = isStatic || isConstruct;
    return {
      display,
      signature: canonicalSignature((staticLike ? "static " : "") + display),
      kind: isConstruct ? "constructor" : setter ? "setter" : "method",
      isStatic: staticLike,
    };
  }
  const op = OPERATOR_NAME.exec(s);
  if (op) {
    let rest = s.slice(op[0].length);
    let args: string | undefined;
    const open = /^\s*\(/.exec(rest);
    if (open) {
      const at = open[0].length - 1;
      const end = groupEnd(rest, at);
      if (end < 0) return null;
      args = paramNames(rest.slice(at + 1, end - 1));
      rest = rest.slice(end);
    }
    if (args !== undefined || /^\s*(\{|$)/.test(afterReturn(rest))) {
      const operator = defined(op[1], "operator name");
      const display = args !== undefined ? `${operator}(${args})` : operator;
      return { display, signature: canonicalSignature(display), kind: "operator", isStatic: false };
    }
  }
  return null;
}

/** Every class in a Wren source file with its declared members, in source
 *  order. Private members (`name_`) are dropped unless `includePrivate`. */
export function parseWrenClasses(
  source: string,
  options?: { readonly includePrivate?: boolean },
): WrenClass[] {
  const includePrivate = options?.includePrivate === true;
  const clean = stripWrenLiterals(source);
  const classes: WrenClass[] = [];
  let current: WrenClass | null = null;
  let depth = 0;
  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    const depthBefore = depth;
    for (const ch of raw) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depthBefore === 0) {
      const cls = /^(foreign\s+)?class\s+([A-Za-z_]\w*)/.exec(line);
      if (cls) {
        // After the name: type parameters `(of T)`, then `is Superclass`.
        const superclass = /^\s*is\s+([A-Za-z_]\w*)/.exec(
          skipTypeParams(line.slice(cls[0].length)),
        );
        current = {
          name: defined(cls[2], "required cls[2]"),
          superclass: superclass?.[1] ?? null,
          isForeign: Boolean(cls[1]),
          members: [],
        };
        classes.push(current);
        // A one-line class body (`class Bool {}`) closes on the same line.
        if (depth === 0) current = null;
        continue;
      }
    }
    if (!current) continue;
    if (depthBefore === 1) {
      const member = parseMember(line);
      if (member && (includePrivate || !isPrivateName(memberName(member.signature)))) {
        if (!current.members.some((m) => m.signature === member.signature))
          current.members.push(member);
      }
    }
    if (depth === 0) current = null;
  }
  return classes;
}

// ── Core primitives (wren_core.c) ───────────────────────────────────────

const RECEIVERS: Record<string, { cls: string; isStatic: boolean }> = {
  objectMetaclass: { cls: "Object", isStatic: true },
  "systemClass->obj.classObj": { cls: "System", isStatic: true },
};

/** `PRIMITIVE(vm->numClass, "abs", num_abs)` and friends → (class, member).
 *  A primitive bound on a metaclass (`->obj.classObj`) is static. */
export function parseCorePrimitives(cSource: string): { cls: string; member: WrenMember }[] {
  const out: { cls: string; member: WrenMember }[] = [];
  const re = /\b(?:PRIMITIVE|FUNCTION_CALL)\(\s*([\w>.-]+)\s*,\s*"([^"]+)"/g;
  for (const m of cSource.matchAll(re)) {
    const receiver = defined(m[1], "required m[1]");
    let target = propertyAt(RECEIVERS, receiver);
    if (!target) {
      const vm = /^vm->(\w+)Class(->obj\.classObj)?$/.exec(receiver);
      if (!vm) continue;
      target = {
        cls:
          defined(defined(vm[1], "required vm[1]")[0], "required vm[1][0]").toUpperCase() +
          defined(vm[1], "required vm[1]").slice(1),
        isStatic: Boolean(vm[2]),
      };
    }
    const raw = defined(m[2], "required m[2]");
    const isOperator = !/^[A-Za-z_[]/.test(raw);
    const kind: WrenMemberKind = isOperator
      ? "operator"
      : raw.includes("=(")
        ? "setter"
        : raw.includes("(") || raw.startsWith("[")
          ? "method"
          : "getter";
    const signature = (target.isStatic ? "static " : "") + raw;
    out.push({
      cls: target.cls,
      member: { display: raw, signature, kind, isStatic: target.isStatic },
    });
  }
  return out;
}

/** The classes documented as Wren's core library, in page order. */
export const CORE_CLASSES = [
  "Object",
  "Class",
  "Bool",
  "Null",
  "Num",
  "String",
  "Sequence",
  "List",
  "Map",
  "MapEntry",
  "Range",
  "Fn",
  "Fiber",
  "System",
] as const;

/** The optional modules our VM links (vendor/wren/build.sh compiles
 *  src/optional/*.c), reached with `import "random" for Random`. */
export const OPTIONAL_CLASSES = ["Random", "Meta"] as const;

/** Every module an `import` can name, with the classes each defines: Wren's
 *  optional modules, every module generated from the TypeScript source
 *  (named after its TypeScript path: `import "system/files" for Files`) and the
 *  hand-written library modules. pc's Wren has no loader for a script's own
 *  files (docs/wren/guide/modules.md). The per-app verb classes' module
 *  ("apps") depends on the registry; the language service adds it. */
export const IMPORTABLE_MODULES: Readonly<Record<string, readonly string[]>> = {
  random: ["Random"],
  meta: ["Meta"],
  ...Object.fromEntries(
    GENERATED_MODULES.map((m) => [
      m.path,
      m.descriptors.flatMap((d) => (d.kind === "topic" ? [] : [d.name])),
    ]),
  ),
  "wren/stdlib/folder-action": ["FolderAction"],
  "std/json": ["JSON"],
  "std/signal": ["Signal", "Computed"],
  "lib/store": ["Store", "Query", "StoreHistory"],
  "lib/share": ["Share"],
  // The testie module first: moduleOfClass("Expect") answers the import a
  // test file writes (`import "wren-testie/testie" for Testie, Expect`).
  "wren-testie/testie": ["Testie", "Expect", "HostReporter"],
  "wren-testie/src/expect": ["Expect", "DeepEqual", "ExpectError"],
  "wren-testie/vendor/colors": ["Colors"],
  "wren-testie/reporters/tap": ["TapReporter"],
};

/** The module that defines a class a program must import, or null for a
 *  class in scope without one (Wren's core, the bootstrap's Ensure). */
export function moduleOfClass(name: string): string | null {
  for (const [module, names] of Object.entries(IMPORTABLE_MODULES))
    if (names.includes(name)) return module;
  return null;
}

/** Iterator-protocol and bootstrap members that every sequence has but a
 *  reader never calls; documented once on Sequence, not per class. */
const PROTOCOL = new Set(["iterate(_)", "iteratorValue(_)"]);

/** Collapse a run of arity overloads (`call()` … `call(_,…16)`) into one
 *  `call(...)` member when a class has four or more of them. */
function collapseArities(members: WrenMember[]): WrenMember[] {
  const byName = new Map<string, WrenMember[]>();
  for (const m of members) {
    if (m.kind !== "method" && m.kind !== "constructor") continue;
    const key = (m.isStatic ? "static " : "") + memberName(m.signature);
    if (!byName.has(key)) byName.set(key, []);
    defined(byName.get(key), "byName.get(key) must exist").push(m);
  }
  const collapsed = new Set<string>();
  for (const [, group] of byName)
    if (group.length >= 4) collapsed.add(defined(group[0], "required group[0]").signature);
  const out: WrenMember[] = [];
  const done = new Set<string>();
  for (const m of members) {
    const key = (m.isStatic ? "static " : "") + memberName(m.signature);
    const group = byName.get(key);
    if (group && group.length >= 4) {
      if (done.has(key)) continue;
      done.add(key);
      const name = memberName(m.signature);
      out.push({
        ...m,
        display: `${name}(...)`,
        signature: (m.isStatic ? "static " : "") + `${name}(...)`,
      });
      continue;
    }
    out.push(m);
  }
  return out;
}

export interface CoreSources {
  readonly c: string;
  readonly wren: string;
  readonly optional: readonly string[];
}

/** Every public member of the documented core classes and optional-module
 *  classes, keyed by class name. */
export function coreClasses(src: CoreSources): Map<string, WrenClass> {
  const result = new Map<string, WrenClass>();
  const parsed = new Map<string, WrenClass>();
  for (const cls of parseWrenClasses(src.wren)) parsed.set(cls.name, cls);
  for (const text of src.optional)
    for (const cls of parseWrenClasses(text)) parsed.set(cls.name, cls);
  const primitives = parseCorePrimitives(src.c);
  for (const name of [...CORE_CLASSES, ...OPTIONAL_CLASSES]) {
    const fromWren = parsed.get(name);
    const members: WrenMember[] = [];
    const seen = new Set<string>();
    const add = (m: WrenMember) => {
      if (seen.has(m.signature) || isPrivateName(memberName(m.signature))) return;
      if (name !== "Sequence" && PROTOCOL.has(m.signature)) return;
      seen.add(m.signature);
      members.push(m);
    };
    for (const p of primitives) if (p.cls === name) add(p.member);
    for (const m of fromWren?.members ?? []) add(m);
    result.set(name, {
      name,
      // Object is the root; the metaclass-built ones name no superclass in
      // source but still inherit Object.
      superclass: name === "Object" ? null : (fromWren?.superclass ?? "Object"),
      isForeign: fromWren?.isForeign ?? false,
      members: collapseArities(members),
    });
  }
  return result;
}

// ── Authored member docs ────────────────────────────────────────────────

export interface MemberDoc {
  readonly heading: string;
  readonly body: string;
}

export interface ClassDoc {
  /** `# Title` line's text, if the file has one. */
  readonly title: string | null;
  /** Everything between the title and the first `### ` member heading. */
  readonly intro: string;
  /** Canonical signature → the authored heading + description. */
  readonly members: Map<string, MemberDoc>;
  /** Headings in file order (so a page reads in the author's order). */
  readonly order: string[];
}

/** Split an authored class page into its intro and `### signature` entries.
 *  Headings may carry markdown emphasis (`### **abs**`); it is ignored when
 *  keying. Code fences are respected (a `###` inside one is content). */
export function parseClassDoc(markdown: string): ClassDoc {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let title: string | null = null;
  const intro: string[] = [];
  const members = new Map<string, MemberDoc>();
  const order: string[] = [];
  let current: { key: string; heading: string; body: string[] } | null = null;
  let fence = false;
  const flush = () => {
    if (!current) return;
    members.set(current.key, { heading: current.heading, body: current.body.join("\n").trim() });
    order.push(current.key);
  };
  for (const line of lines) {
    if (line.startsWith("```")) fence = !fence;
    if (
      !fence &&
      title === null &&
      !current &&
      line.startsWith("# ") &&
      intro.every((l) => !l.trim())
    ) {
      title = line.slice(2).trim();
      continue;
    }
    const h = fence ? null : /^### (.+)$/.exec(line);
    if (h) {
      flush();
      const heading = defined(h[1], "required h[1]")
        .replace(/\*\*|`/g, "")
        .trim();
      current = { key: canonicalSignature(heading), heading, body: [] };
      continue;
    }
    if (current) current.body.push(line);
    else intro.push(line);
  }
  flush();
  return { title, intro: intro.join("\n").trim(), members, order };
}

/** Members with no authored description, and descriptions that name no
 *  member — both are failures (apps/help/wren-ref.test.ts). */
export function docCoverage(
  cls: WrenClass,
  doc: ClassDoc,
): { missing: string[]; orphaned: string[] } {
  const have = new Set(cls.members.map((m) => m.signature));
  return {
    missing: cls.members.filter((m) => !doc.members.get(m.signature)?.body).map((m) => m.signature),
    orphaned: [...doc.members.keys()].filter((k) => !have.has(k)),
  };
}

// ── Page rendering ──────────────────────────────────────────────────────

export interface ClassPageOptions {
  /** `help://` value for a class name, when it has a page (for `is` links). */
  readonly linkFor?: (className: string) => string | null;
  /** Appended after the members (attribution, see-also). */
  readonly footer?: string;
  /** How the class is reached, e.g. `import "random" for Random`. */
  readonly importLine?: string;
}

function kindLabel(m: WrenMember): string {
  switch (m.kind) {
    case "constructor":
      return "Constructor";
    case "getter":
      return m.isStatic ? "Static property" : "Property";
    case "setter":
      return "Setter";
    case "operator":
      return "Operator";
    default:
      return m.isStatic ? "Static method" : "Method";
  }
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** First sentence of a description, for the summary table. */
function summary(body: string): string {
  const para = defined(body.split(/\n\s*\n/)[0], "required body\n    .split(/\\n\\s*\\n/)[0]")
    .replace(/\s+/g, " ")
    .trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(para);
  return (m ? defined(m[1], "required m[1]") : para).replace(/```[\s\S]*$/, "").trim();
}

/** A reference page for one class: heading, lineage, the authored intro, a
 *  member summary table, then every member's full description. Members are
 *  listed in the authored page's order; the heading is the authored one
 *  (parameter names) when there is one. */
export function classPageMarkdown(
  cls: WrenClass,
  doc: ClassDoc,
  opts: ClassPageOptions = {},
): string {
  const link = (name: string) => {
    const v = opts.linkFor?.(name);
    return v ? `[${name}](help://${v})` : `\`${name}\``;
  };
  const lines: string[] = [`# ${doc.title ?? cls.name}`, ""];
  const lineage: string[] = [];
  if (cls.superclass) lineage.push(`Inherits from ${link(cls.superclass)}.`);
  if (opts.importLine) lineage.push(`Import it with \`${opts.importLine}\`.`);
  if (lineage.length) lines.push(lineage.join(" "), "");
  if (doc.intro) lines.push(doc.intro, "");
  // The author's order when the page has one (it reads like the upstream
  // docs); anything undocumented falls to the end, statics first.
  const rank = (m: WrenMember) => {
    const i = doc.order.indexOf(m.signature);
    return i >= 0 ? i : doc.order.length + (m.isStatic ? 0 : 1);
  };
  const members = [...cls.members].sort((a, b) => rank(a) - rank(b));
  if (members.length === 0) {
    lines.push("_This class declares no members of its own._", "");
  } else {
    const heading = (m: WrenMember) => {
      const authored = doc.members.get(m.signature)?.heading;
      if (authored) return authored.replace(/^static\s+/, "");
      return m.isStatic ? `${cls.name}.${m.display}` : m.display;
    };
    lines.push("| Member | Kind | Summary |", "| --- | --- | --- |");
    for (const m of members) {
      const body = doc.members.get(m.signature)?.body ?? "";
      lines.push(
        `| \`${escapeCell(heading(m))}\` | ${kindLabel(m)} | ${escapeCell(summary(body))} |`,
      );
    }
    lines.push("");
    for (const m of members) {
      lines.push(`### \`${heading(m)}\``, "");
      const body = doc.members.get(m.signature)?.body;
      lines.push(body || "_Not documented yet._", "");
    }
  }
  if (opts.footer) lines.push(opts.footer.trim(), "");
  return lines.join("\n");
}

// ── The desktop library (pc's stdlib) ───────────────────────────────────

/** One Desktop Library class: where it is declared and how a program
 *  reaches it. */
export interface DesktopClass {
  readonly name: string;
  /** The stdlib `.wren` file that declares it (repo-relative), or null for a class
   *  generated from the TypeScript source (its members, docs and examples
   *  come from its descriptor, sdk/wren/generated/). */
  readonly file: string | null;
  /** The module a program imports it from, or null when it is in scope
   *  without an import (the bootstrap's Ensure, Error, Runtime). */
  readonly module: string | null;
}

/** The classes documented as the Desktop Library, in page order: every
 *  generated class (by module), then the hand-written Wren library. */
export const DESKTOP_CLASSES: readonly DesktopClass[] = [
  ...GENERATED_MODULES.flatMap((m) =>
    m.descriptors.flatMap((d) =>
      d.kind === "topic" ? [] : [{ name: d.name, file: null, module: m.path }],
    ),
  ),
  {
    name: "FolderAction",
    file: "sdk/wren/stdlib/folder-action.wren",
    module: "wren/stdlib/folder-action",
  },
  { name: "JSON", file: "sdk/std/json.wren", module: "std/json" },
  { name: "Mirror", file: "sdk/std/mirror.wren", module: "std/mirror" },
  { name: "ClassMirror", file: "sdk/std/mirror.wren", module: "std/mirror" },
  { name: "MethodMirror", file: "sdk/std/mirror.wren", module: "std/mirror" },
  { name: "ObjectMirror", file: "sdk/std/mirror.wren", module: "std/mirror" },
  { name: "FiberMirror", file: "sdk/std/mirror.wren", module: "std/mirror" },
  { name: "Signal", file: "sdk/std/signal.wren", module: "std/signal" },
  { name: "Computed", file: "sdk/std/signal.wren", module: "std/signal" },
  { name: "Store", file: "sdk/lib/store.wren", module: "lib/store" },
  { name: "Query", file: "sdk/lib/store.wren", module: "lib/store" },
  { name: "StoreHistory", file: "sdk/lib/store.wren", module: "lib/store" },
  { name: "Share", file: "sdk/lib/share.wren", module: "lib/share" },
  { name: "Testie", file: "sdk/wren/stdlib/testie/testie.wren", module: "wren-testie/testie" },
  { name: "Expect", file: "sdk/wren/stdlib/testie/expect.wren", module: "wren-testie/testie" },
  {
    name: "DeepEqual",
    file: "sdk/wren/stdlib/testie/expect.wren",
    module: "wren-testie/src/expect",
  },
  {
    name: "TapReporter",
    file: "sdk/wren/stdlib/testie/tap.wren",
    module: "wren-testie/reporters/tap",
  },
  { name: "Ensure", file: "sdk/wren/stdlib/ensure.wren", module: null },
  { name: "Error", file: "sdk/wren/stdlib/ensure.wren", module: null },
  { name: "ArgumentError", file: "sdk/wren/stdlib/ensure.wren", module: null },
  { name: "Runtime", file: "sdk/wren/stdlib/runtime.wren", module: null },
  { name: "Droplet", file: "sdk/wren/stdlib/droplet.wren", module: null },
];

/** Every generated class's markdown (its overview, each member's prose and
 *  `@example` fences), by `<module> <Class>[.member]`: where Help's
 *  examples for generated classes live (they are JSDoc on the TypeScript). */
export function generatedDocs(): { readonly name: string; readonly markdown: string }[] {
  const out: { name: string; markdown: string }[] = [];
  const members = (prefix: string, list: Readonly<Record<string, { readonly docs?: string }>>) => {
    for (const [name, m] of Object.entries(list))
      if (m.docs) out.push({ name: `${prefix}.${name}`, markdown: m.docs });
  };
  for (const mod of GENERATED_MODULES)
    for (const d of mod.descriptors) {
      if (d.kind === "topic") continue;
      const prefix = `${mod.path} ${d.name}`;
      if (d.docs) out.push({ name: prefix, markdown: d.docs });
      if (d.kind === "service") {
        members(prefix, d.methods);
        members(prefix, d.props);
      } else {
        members(prefix, d.methods);
        members(prefix, d.props);
        for (const [name, entry] of Object.entries(d.constructors))
          for (const c of Array.isArray(entry) ? Array.from<unknown>(entry) : [entry])
            if (
              typeof c === "object" &&
              c !== null &&
              "docs" in c &&
              typeof c.docs === "string" &&
              c.docs
            )
              out.push({ name: `${prefix}.${name}`, markdown: c.docs });
        if (d.kind === "value") {
          members(prefix, d.statics);
          members(prefix, d.staticProps);
        }
      }
    }
  return out;
}

/** A generated class's page content, from its descriptor: the class's
 *  JSDoc as the intro, each member's (description, then prose and
 *  `@example` fences) keyed by signature — the shape `parseClassDoc` gives
 *  an authored page. */
export function descriptorClassDoc(desc: ServiceDesc | ClassDesc | ValueDesc): ClassDoc {
  const members = new Map<string, MemberDoc>();
  const order: string[] = [];
  // A class's own members: an inherited one is documented on the class that
  // declares it, which the page links as its superclass.
  for (const s of bindingSignatures(desc)) {
    const body = [s.description, s.docs ?? ""].filter(Boolean).join("\n\n");
    members.set(s.signature, {
      heading: s.isStatic ? `${desc.name}.${s.display}` : s.display,
      body,
    });
    order.push(s.signature);
  }
  return {
    title: desc.name,
    intro: [desc.description, desc.docs].filter(Boolean).join("\n\n"),
    members,
    order,
  };
}

/** A TypeScript module whose Wren face is written by hand in Wren rather
 *  than generated: each TypeScript export (`signal`, or `Type.member`) and
 *  the Wren member it is spelled as. Help's unified reference joins the two
 *  through it (scripts/help-reference.ts), and sdk/wren/signal-vm.test.ts
 *  holds both sides to it. */
export interface HandWrittenTwin {
  /** The TypeScript module. */
  readonly file: string;
  /** The Wren module a script imports. */
  readonly wrenModule: string;
  /** TypeScript type → the Wren class that stands for it. */
  readonly classes: Readonly<Record<string, string>>;
  readonly members: readonly {
    readonly ts: string;
    readonly wrenClass: string;
    /** Canonical Wren signature (`static new(_)`, `get`). */
    readonly signature: string;
  }[];
}

export const HAND_WRITTEN_TWINS: readonly HandWrittenTwin[] = [
  {
    file: "sdk/std/signal.ts",
    wrenModule: "std/signal",
    classes: { Signal: "Signal", ReadSignal: "Computed" },
    members: [
      { ts: "signal", wrenClass: "Signal", signature: "static new(_)" },
      { ts: "computed", wrenClass: "Signal", signature: "static computed(_)" },
      { ts: "computed", wrenClass: "Signal", signature: "static computed(_,_)" },
      { ts: "effect", wrenClass: "Signal", signature: "static effect(_)" },
      { ts: "effect", wrenClass: "Signal", signature: "static effect(_,_)" },
      { ts: "batch", wrenClass: "Signal", signature: "static batch(_)" },
      { ts: "root", wrenClass: "Signal", signature: "static root(_)" },
      { ts: "onCleanup", wrenClass: "Signal", signature: "static onCleanup(_)" },
      { ts: "untrack", wrenClass: "Signal", signature: "static untrack(_)" },
      { ts: "mapArray", wrenClass: "Signal", signature: "static mapArray(_,_)" },
      { ts: "ReadSignal.get", wrenClass: "Computed", signature: "get" },
      { ts: "Signal.get", wrenClass: "Signal", signature: "get" },
      { ts: "Signal.set", wrenClass: "Signal", signature: "set(_)" },
    ],
  },
  {
    // TypeScript's module functions are the Wren class JSON's statics; no
    // TypeScript type stands for JSON itself (its `tokenize` is Wren-only).
    file: "sdk/std/json.ts",
    wrenModule: "std/json",
    classes: {},
    members: [
      { ts: "parse", wrenClass: "JSON", signature: "static parse(_)" },
      { ts: "stringify", wrenClass: "JSON", signature: "static stringify(_)" },
    ],
  },
];

/** Public stdlib classes that are implementation, not API. A NEW stdlib
 *  class must be added to DESKTOP_CLASSES or here — the coverage test fails
 *  until it is. (The JSON engine's classes are `_`-suffixed plumbing, which
 *  the test already skips.) */
export const DESKTOP_INTERNAL: ReadonlySet<string> = new Set<string>([
  // wren-testie's plumbing, documented with the classes that use them
  "Test",
  "Skipper",
  "HostReporter",
  "PlainReporter",
  "ExpectError",
  "Colors",
]);

/** docs/wren/<dir>/<file>.md for a class name (`MapEntry` → `mapentry.md`). */
export function classDocPath(dir: "core" | "desktop", name: string): string {
  return `docs/wren/${dir}/${name.toLowerCase()}.md`;
}
