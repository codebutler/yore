import { itemAt } from "../../sdk/std/array.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Proof of concept for generating Wren bindings from TypeScript source
// (docs/superpowers/plans/2026-09-23-wren-bindings-generation.md § 5, § 10).
//
// Outside every tsconfig and the `bun test` glob. Run:
//   bun scripts/poc/wren-gen.poc.ts            the whole demonstration
//   bun scripts/poc/wren-gen.poc.ts --explain Slider   classify one widget
//
// What it proves, end to end on the real VM:
//   1. A toolkit widget class (Slider) is read with the TypeScript 6 compiler
//      API, its fluent setters classified by the retained-state slot their
//      body writes, its `bind*`/`on*` members mapped, its JSDoc read — and
//      the result is a `defineClass` descriptor (the existing DSL as IR).
//   2. ONE generic widget host constructs the real widget headlessly, applies
//      a Wren property through the setter by name, reads it back from
//      `widget.state.<slot>.<key>`, and fires the widget's own `on*` hook
//      into a Wren block — no per-widget code.
//   3. A service module (the tagged fixture, plus untagged `sdk/std/time.ts` and
//      `sdk/platform/clipboard.ts` named on the command line where the
//      `@wren-service` tag would be) becomes a `defineService` descriptor
//      plus a generated adapter that calls the real exports; the `@wren-*`
//      tags rename, hide and refine.
//   4. The whole toolkit (every Widget export) is classified and emitted, to
//      size the bootstrap against the compile budget and to count the
//      members a tag would have to settle.

import ts from "typescript-api";
import { performance } from "node:perf_hooks";
import {
  defineClass,
  defineService,
  event,
  instanceOf,
  method,
  prop,
  type AnyDesc,
  type ClassDesc,
  type EventDesc,
  type MethodDesc,
  type PropDesc,
} from "../../sdk/wren/bindings/index.ts";
import { bindHost } from "../../sdk/wren/bindings/dispatch.ts";
import { emitWren, reachable } from "../../sdk/wren/bindings/emit-wren.ts";
import { bindingSignatures } from "../../sdk/wren/bindings/signatures.ts";
import { t, type Params, type WrenType } from "../../sdk/wren/bindings/types.ts";
import { createTestVM } from "../../sdk/wren/test-vm.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import * as toolkit from "../../sdk/gui/toolkit.ts";
import { bindWasmHost } from "../../sdk/platform/wasm.ts";
import { engineWasmHost } from "../../sdk/platform/engine-wasm.ts";

// A CLI realm is a Bun host: compile wasm with Bun's own WebAssembly.
bindWasmHost(engineWasmHost);
import { bindGeneratedBindingsSource } from "../../sdk/wren/generated-bindings-source.ts";
import { fullGeneratedBindings } from "../../sdk/wren/full-generated-bindings.ts";
bindGeneratedBindingsSource(fullGeneratedBindings);

const root = process.cwd();
const TOOLKIT = "sdk/gui/toolkit.ts";
const SERVICE_MODULES: Record<string, string> = {
  // Where `@wren-service <Name>` would sit in the module's file-level JSDoc.
  // (Named *Gen here only because the PoC boots beside the hand stdlib, whose
  // Time and Clipboard classes G0 deletes.)
  "sdk/std/time.ts": "TimeGen",
  "sdk/platform/clipboard.ts": "ClipboardGen",
  "scripts/poc/wren-gen.fixture.ts": "", // tagged in the file itself
};
const NATIVE = new Set([
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "Document",
  "Window",
  "ShadowRoot",
  "CanvasRenderingContext2D",
  "ImageBitmap",
  "ImageData",
  "OffscreenCanvas",
  "WidgetRenderer",
  "UiEnvironment",
]);
// Slots a property may read back from; layout/paint are the designer's.
const SEMANTIC_SLOTS = new Set(["control", "content", "semantics"]);
const STYLE_SLOTS = new Set(["layout", "paint", "interactions"]);

// ── Program ──────────────────────────────────────────────────────────────

const config = ts.readConfigFile("tsconfig.json", (path) => ts.sys.readFile(path));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const program = ts.createProgram([TOOLKIT, ...Object.keys(SERVICE_MODULES)], {
  ...parsed.options,
  noEmit: true,
});
const checker = program.getTypeChecker();

const resolveAlias = (s: ts.Symbol | undefined) =>
  s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;

function moduleSymbol(path: string): ts.Symbol {
  const sf = program.getSourceFile(path);
  const sym = sf && checker.getSymbolAtLocation(sf);
  if (!sym) throw new Error(`no module symbol for ${path}`);
  return sym;
}

// ── JSDoc ────────────────────────────────────────────────────────────────

interface Tags {
  readonly hidden: boolean;
  readonly name?: string;
  readonly reads?: string;
  readonly int: ReadonlySet<string>;
  readonly service?: string;
  readonly other: readonly string[];
}

function tagsOf(node: ts.Node | undefined): Tags {
  const int = new Set<string>();
  const other: string[] = [];
  let hidden = false;
  let name: string | undefined;
  let reads: string | undefined;
  let service: string | undefined;
  if (node) {
    for (const tag of ts.getJSDocTags(node)) {
      const tagName = tag.tagName.text;
      if (!tagName.startsWith("wren-")) continue;
      const text = typeof tag.comment === "string" ? tag.comment.trim() : "";
      switch (tagName) {
        case "wren-hidden":
          hidden = true;
          break;
        case "wren-name":
          name = text;
          break;
        case "wren-reads":
          reads = text;
          break;
        case "wren-int":
          int.add(text);
          break;
        case "wren-service":
          service = text;
          break;
        default:
          other.push(tagName);
      }
    }
  }
  return { hidden, name, reads, int, service, other };
}

function description(sym: ts.Symbol): string {
  return ts.displayPartsToString(sym.getDocumentationComment(checker)).split("\n")[0].trim();
}

/** The file-level JSDoc tags: the first statement's leading doc comments. */
function fileTags(path: string): Tags {
  const sf = requiredFixtureValue(
    program.getSourceFile(path),
    "Expected fixture value: program.getSourceFile(path)",
  );
  const first = itemAt(sf.statements, 0);
  const ranges = first ? (ts.getLeadingCommentRanges(sf.text, first.pos) ?? []) : [];
  for (const r of ranges) {
    const text = sf.text.slice(r.pos, r.end);
    const m = /@wren-service\s+([A-Za-z_]\w*)/.exec(text);
    if (m) return { hidden: false, int: new Set(), other: [], service: m[1] };
  }
  return { hidden: false, int: new Set(), other: [] };
}

// ── Types: TypeScript → t.* ──────────────────────────────────────────────

type Mapped =
  | { readonly ok: true; readonly type: WrenType }
  | { readonly ok: false; readonly why: string };

function mapType(type: ts.Type, wantInt = false, depth = 0): Mapped {
  if (depth > 4) return { ok: false, why: "recursive type needs a value class (t.value)" };
  const flags = type.flags;
  if (flags & ts.TypeFlags.String) return { ok: true, type: t.string };
  if (flags & ts.TypeFlags.Number) return { ok: true, type: wantInt ? t.int : t.num };
  if (flags & ts.TypeFlags.Boolean) return { ok: true, type: t.bool };
  if (flags & ts.TypeFlags.Void || flags & ts.TypeFlags.Undefined)
    return { ok: true, type: t.void };
  if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
    return { ok: false, why: "unknown/any needs @wren-type" };
  if (type.isUnion()) {
    const members = type.types;
    const nullish = members.filter((m) => m.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
    const rest = members.filter((m) => !(m.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
    if (rest.every((m) => m.isStringLiteral())) {
      const options = rest.map((m) => m.value);
      if (options.length >= 2) {
        const en = t.enum(options as unknown as readonly [string, string, ...string[]]);
        return { ok: true, type: nullish.length ? t.optional(en) : en };
      }
      return { ok: true, type: t.string };
    }
    if (rest.every((m) => m.flags & ts.TypeFlags.BooleanLiteral)) {
      return { ok: true, type: nullish.length ? t.optional(t.bool) : t.bool };
    }
    if (rest.length === 1) {
      const inner = mapType(rest[0], wantInt, depth + 1);
      return inner.ok
        ? { ok: true, type: nullish.length ? t.optional(inner.type) : inner.type }
        : inner;
    }
    return { ok: false, why: `union of ${String(rest.length)} shapes needs @wren-type or oneOf` };
  }
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const elem = itemAt(checker.getTypeArguments(type as ts.TypeReference), 0);
    const inner = elem
      ? mapType(elem, false, depth + 1)
      : { ok: false as const, why: "untyped array" };
    return inner.ok ? { ok: true, type: t.list(inner.type) } : inner;
  }
  const name = type.getSymbol()?.name ?? checker.typeToString(type);
  if (name === "Promise") {
    const inner = itemAt(checker.getTypeArguments(type as ts.TypeReference), 0);
    return inner ? mapType(inner, wantInt, depth + 1) : { ok: true, type: t.void };
  }
  if (NATIVE.has(name)) return { ok: false, why: `native type ${name} would leak` };
  if (name === "Uint8Array" || name === "ArrayBuffer" || name === "Blob")
    return { ok: true, type: t.bytes };
  if (type.getCallSignatures().length) return { ok: false, why: "function type" };
  if (flags & ts.TypeFlags.Object) {
    // An inline record: map each property; a class/interface would become a
    // value class in the real generator (t.value); the PoC keeps it a record.
    const fields: Record<string, WrenType> = {};
    for (const p of checker.getPropertiesOfType(type)) {
      const pt = checker.getTypeOfSymbol(p);
      if (pt.getCallSignatures().length) continue;
      const m = mapType(pt, false, depth + 1);
      if (!m.ok) return { ok: false, why: `${name}.${p.name}: ${m.why}` };
      fields[p.name] = p.flags & ts.SymbolFlags.Optional ? t.optional(m.type) : m.type;
    }
    return { ok: true, type: t.record(fields) };
  }
  return { ok: false, why: `unmapped ${checker.typeToString(type)}` };
}

// ── Widgets ──────────────────────────────────────────────────────────────

interface PropInfo {
  readonly type: WrenType;
  readonly description: string;
  readonly setter?: string; // fluent method name
  readonly reader:
    | { readonly kind: "state"; readonly slot: string; readonly key: string }
    | { readonly kind: "call"; readonly method: string }
    | { readonly kind: "signal" }
    | { readonly kind: "none" };
}
interface EventInfo {
  readonly hook: string;
  readonly fields: Params;
  readonly description: string;
}
interface WidgetInfo {
  readonly name: string;
  readonly base: string | null;
  readonly description: string;
  readonly props: Record<string, PropInfo>;
  readonly events: Record<string, EventInfo>;
  readonly methods: Record<
    string,
    { readonly params: Params; readonly returns: WrenType; readonly description: string }
  >;
  readonly style: string[]; // layout/paint members, not exposed (the designer's)
  readonly hidden: string[];
  readonly unresolved: { readonly member: string; readonly why: string }[];
  readonly undocumented: string[];
}

/** Which retained-state slot keys a method body writes: `this.control({ x })`. */
function slotWrites(
  decl: ts.MethodDeclaration,
  cls: ts.ClassDeclaration,
  depth = 0,
): { slot: string; keys: string[] }[] {
  const out: { slot: string; keys: string[] }[] = [];
  if (!decl.body || depth > 2) return out;
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const target = n.expression;
      const isThis = target.expression.kind === ts.SyntaxKind.ThisKeyword;
      const isSuper = target.expression.kind === ts.SyntaxKind.SuperKeyword;
      if (isThis || isSuper) {
        const callee = target.name.text;
        if (SEMANTIC_SLOTS.has(callee) || STYLE_SLOTS.has(callee)) {
          const arg = itemAt(n.arguments, 0);
          const keys: string[] = [];
          if (arg && ts.isObjectLiteralExpression(arg)) {
            for (const p of arg.properties) {
              if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
                keys.push(p.name.getText());
              else if (ts.isSpreadAssignment(p)) keys.push("…");
            }
          } else keys.push("…");
          out.push({ slot: callee, keys });
        } else if (callee.startsWith("#")) {
          out.push({ slot: "paint", keys: [callee] }); // #stateStyle refinements
        } else if (isThis) {
          const other = cls.members.find(
            (m): m is ts.MethodDeclaration =>
              ts.isMethodDeclaration(m) && m.name.getText() === callee,
          );
          if (other) out.push(...slotWrites(other, cls, depth + 1));
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(decl.body);
  return out;
}

function paramsOf(
  sig: ts.Signature,
  intNames: ReadonlySet<string>,
): { ok: true; params: Params } | { ok: false; why: string } {
  const params: Record<string, WrenType> = {};
  for (const p of sig.getParameters()) {
    const decl = p.valueDeclaration as ts.ParameterDeclaration | undefined;
    const ptype = checker.getTypeOfSymbolAtLocation(p, decl ?? sig.getDeclaration());
    const m = mapType(ptype, intNames.has(p.name));
    if (!m.ok) return { ok: false, why: `param ${p.name}: ${m.why}` };
    const optional = !!decl && (!!decl.questionToken || !!decl.initializer);
    params[p.name] = optional ? t.optional(m.type) : m.type;
  }
  return { ok: true, params };
}

function classifyWidget(sym: ts.Symbol, wrenName = sym.name): WidgetInfo {
  const decl = requiredFixtureValue(
    requiredFixtureValue(sym.declarations, "Expected fixture value: sym.declarations").find(
      ts.isClassDeclaration,
    ),
    "Expected fixture value: sym.declarations!.find(ts.isClassDeclaration)",
  );
  const type = checker.getDeclaredTypeOfSymbol(sym);
  const base = itemAt(checker.getBaseTypes(type as ts.InterfaceType), 0);
  const info: WidgetInfo = {
    name: wrenName,
    base: base?.getSymbol()?.name ?? null,
    description: description(sym),
    props: {},
    events: {},
    methods: {},
    style: [],
    hidden: [],
    unresolved: [],
    undocumented: [],
  };
  for (const member of decl.members) {
    if (!ts.isMethodDeclaration(member)) continue;
    const name = member.name.getText();
    const msym = checker.getSymbolAtLocation(member.name);
    if (!msym) continue;
    const mods = ts.getCombinedModifierFlags(member);
    const isPrivate =
      name.startsWith("#") || !!(mods & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected));
    const isStatic = !!(mods & ts.ModifierFlags.Static);
    const tags = tagsOf(member);
    const doc = description(msym);
    if (
      isPrivate ||
      isStatic ||
      tags.hidden ||
      name.startsWith("_") ||
      name.endsWith("FromRenderer")
    ) {
      info.hidden.push(name);
      continue;
    }
    const sig = checker.getSignatureFromDeclaration(member);
    if (!sig) continue;
    const ret = sig.getReturnType();
    const retIsThis =
      !!(ret.flags & ts.TypeFlags.TypeParameter) && ret.getSymbol()?.name === undefined
        ? true
        : ret === type || checker.typeToString(ret) === "this";
    const params = sig.getParameters();
    const wrenName = tags.name ?? name;

    // on<Stem>(handler) → event
    if (
      /^on[A-Z]/.test(name) &&
      params.length &&
      checker.getTypeOfSymbol(params[0]).getCallSignatures().length
    ) {
      const handler = checker.getTypeOfSymbol(params[0]).getCallSignatures()[0];
      const stem = name.replace(/^on/, "").replace(/Event$/, "");
      const hp = handler.getParameters();
      const fields: Record<string, WrenType> = {};
      let why: string | null = null;
      const hret = handler.getReturnType();
      if (
        !(hret.flags & (ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Undefined)) &&
        !hret.isUnion()
      ) {
        why = `handler returns ${checker.typeToString(hret)}`;
      }
      if (hp.length === 1) {
        const pt = checker.getTypeOfSymbol(hp[0]);
        if (pt.flags & ts.TypeFlags.Object && !checker.isArrayType(pt)) {
          for (const f of checker.getPropertiesOfType(pt)) {
            const ft = checker.getTypeOfSymbol(f);
            if (ft.getCallSignatures().length) continue;
            const m = mapType(ft);
            if (m.ok) fields[f.name] = m.type;
          }
        } else {
          const m = mapType(pt);
          if (m.ok) fields[hp[0].name] = m.type;
          else why = m.why;
        }
      } else {
        for (const p of hp) {
          const m = mapType(checker.getTypeOfSymbol(p));
          if (m.ok) fields[p.name] = m.type;
          else why = `${p.name}: ${m.why}`;
        }
      }
      if (why) info.unresolved.push({ member: name, why });
      else {
        info.events[stem] = { hook: name, fields, description: doc };
        if (!doc) info.undocumented.push(name);
      }
      continue;
    }
    // bind<Stem>(signal) → property backed by a signal
    if (/^bind[A-Z]/.test(name) && params.length === 1) {
      const stem = name.replace(/^bind/, "");
      const key = stem[0].toLowerCase() + stem.slice(1);
      const st = checker.getTypeOfSymbol(params[0]);
      const arg = itemAt(checker.getTypeArguments(st as ts.TypeReference), 0);
      const m = arg ? mapType(arg) : { ok: false as const, why: "no signal type argument" };
      if (!m.ok) info.unresolved.push({ member: name, why: m.why });
      else {
        const existing = ownEntry(info.props, key);
        info.props[key] = {
          type: m.type,
          description: existing?.description || doc,
          setter: existing?.setter,
          reader: existing?.reader.kind === "state" ? existing.reader : { kind: "signal" },
        };
        if (!info.props[key].description) info.undocumented.push(name);
      }
      continue;
    }
    // fluent setter
    if (retIsThis) {
      if (params.length === 0) {
        info.style.push(name);
        continue;
      }
      const writes = slotWrites(member, decl);
      const semantic = writes.filter((w) => SEMANTIC_SLOTS.has(w.slot));
      const style = writes.filter((w) => STYLE_SLOTS.has(w.slot));
      const fnParam = params.find((p) => checker.getTypeOfSymbol(p).getCallSignatures().length);
      if (fnParam) {
        info.unresolved.push({
          member: name,
          why: `callback parameter ${fnParam.name} (sync-return / refinement)`,
        });
        continue;
      }
      if (semantic.length === 1 && semantic[0].keys.length === 1 && semantic[0].keys[0] !== "…") {
        const m = mapType(checker.getTypeOfSymbol(params[0]), tags.int.has(params[0].name));
        if (!m.ok) {
          info.unresolved.push({ member: name, why: m.why });
          continue;
        }
        const existing = ownEntry(info.props, wrenName);
        info.props[wrenName] = {
          type: m.type,
          description: doc || existing?.description || "",
          setter: name,
          reader: { kind: "state", slot: semantic[0].slot, key: semantic[0].keys[0] },
        };
        if (!info.props[wrenName].description) info.undocumented.push(name);
        continue;
      }
      if (semantic.length === 0 && style.length > 0) {
        info.style.push(name);
        continue;
      }
      if (tags.reads) {
        const m = mapType(checker.getTypeOfSymbol(params[0]));
        if (m.ok) {
          const [slot, key] = tags.reads.split(".");
          info.props[wrenName] = {
            type: m.type,
            description: doc,
            setter: name,
            reader: key
              ? { kind: "state", slot, key }
              : { kind: "call", method: slot.replace(/\(\)$/, "") },
          };
          continue;
        }
      }
      info.unresolved.push({
        member: name,
        why: semantic.length
          ? `writes ${semantic.map((w) => `${w.slot}{${w.keys.join(",")}}`).join(",")} — several keys; needs @wren-reads`
          : "body is not a slot write; needs @wren-reads or @wren-hidden",
      });
      continue;
    }
    // zero-arg reader → read-only prop (or the reader of a setter's prop)
    if (params.length === 0 && !(ret.flags & ts.TypeFlags.Void)) {
      const m = mapType(ret);
      if (!m.ok) {
        info.unresolved.push({ member: name, why: m.why });
        continue;
      }
      const stem = name.replace(/^(is|get)([A-Z])/, (_, __, c: string) => c.toLowerCase());
      const existing = ownEntry(info.props, stem);
      info.props[stem] = {
        type: existing?.type ?? m.type,
        description: existing?.description || doc,
        setter: existing?.setter,
        reader: { kind: "call", method: name },
      };
      if (!info.props[stem].description) info.undocumented.push(name);
      continue;
    }
    // a method
    const ps = paramsOf(sig, tags.int);
    const r = mapType(ret);
    if (!ps.ok) info.unresolved.push({ member: name, why: ps.why });
    else if (!r.ok) info.unresolved.push({ member: name, why: `returns: ${r.why}` });
    else {
      info.methods[wrenName] = { params: ps.params, returns: r.type, description: doc };
      if (!doc) info.undocumented.push(name);
    }
  }
  return info;
}

/** The generated descriptor (the IR) for a classified widget. */
function widgetDescriptor(info: WidgetInfo, base: ClassDesc | null): ClassDesc {
  const props: Record<string, PropDesc> = {};
  for (const [k, p] of Object.entries(info.props)) {
    props[k] = prop(
      p.type,
      p.description || `(undocumented: ${k})`,
      p.setter ? {} : { readOnly: true },
    ) as PropDesc;
  }
  const events: Record<string, EventDesc> = {};
  for (const [k, e] of Object.entries(info.events)) {
    events[k] = event(e.fields, e.description || `(undocumented: ${k})`);
  }
  const methods: Record<string, MethodDesc> = {};
  for (const [k, m] of Object.entries(info.methods)) {
    methods[k] = method(m.params, m.returns, m.description || `(undocumented: ${k})`);
  }
  return defineClass(info.name, {
    description: info.description || `(undocumented: ${info.name})`,
    extends: base,
    props,
    events,
    methods,
    listeners: "host",
  });
}

/** What the committed `generated/widgets/<Widget>.ts` would read like. */
function printDescriptor(info: WidgetInfo): string {
  const lines = [`export const ${info.name} = defineClass("${info.name}", {`];
  lines.push(`  description: ${JSON.stringify(info.description)},`);
  if (info.base) lines.push(`  extends: ${info.base},`);
  lines.push("  props: {");
  for (const [k, p] of Object.entries(info.props)) {
    const reader =
      p.reader.kind === "state"
        ? `state.${p.reader.slot}.${p.reader.key}`
        : p.reader.kind === "call"
          ? `${p.reader.method}()`
          : p.reader.kind;
    lines.push(
      `    ${k}: prop(${typeText(p.type)}, ${JSON.stringify(p.description)}${p.setter ? "" : ", { readOnly: true }"}), // set: ${p.setter ?? "—"} · read: ${reader}`,
    );
  }
  lines.push("  },");
  lines.push("  events: {");
  for (const [k, e] of Object.entries(info.events)) {
    lines.push(
      `    ${k}: event({ ${Object.entries(e.fields)
        .map(([f, ty]) => `${f}: ${typeText(ty)}`)
        .join(", ")} }, ${JSON.stringify(e.description)}), // hook: ${e.hook}`,
    );
  }
  lines.push("  },");
  if (Object.keys(info.methods).length) {
    lines.push("  methods: {");
    for (const [k, m] of Object.entries(info.methods)) {
      lines.push(
        `    ${k}: method({ ${Object.entries(m.params)
          .map(([f, ty]) => `${f}: ${typeText(ty)}`)
          .join(", ")} }, ${typeText(m.returns)}, ${JSON.stringify(m.description)}),`,
      );
    }
    lines.push("  },");
  }
  lines.push("});");
  return lines.join("\n");
}

function typeText(ty: WrenType): string {
  const opt = (s: string) => ((ty as { optional?: boolean }).optional ? `t.optional(${s})` : s);
  switch (ty.type) {
    case "enum":
      return opt(`t.enum(${JSON.stringify((ty as unknown as { options: string[] }).options)})`);
    case "list":
      return opt(
        `t.list(${typeText(requiredFixtureValue(ty.of, "Expected fixture value: ty.of"))})`,
      );
    case "record":
      return opt(
        ty.fields
          ? `t.record({ ${Object.entries(ty.fields)
              .map(([k, v]) => `${k}: ${typeText(v)}`)
              .join(", ")} })`
          : "t.record()",
      );
    default:
      return opt(`t.${ty.type}`);
  }
}

// ── The generic widget host ──────────────────────────────────────────────

type AnyWidget = WidgetNode;
function ownEntry<T>(record: Record<string, T>, key: string): T | undefined {
  return record[key];
}
function invokeWidget(widget: WidgetNode, name: string, args: unknown[]): unknown {
  const fn: unknown = Reflect.get(widget, name);
  if (typeof fn !== "function") throw new TypeError(`Widget has no ${name} method`);
  const result: unknown = Reflect.apply(fn, widget, args);
  return result;
}

function genericInstance(desc: ClassDesc, info: WidgetInfo, widget: AnyWidget) {
  const signals = new Map<string, ReturnType<typeof toolkit.signal<unknown>>>();
  const props: Record<string, { get(): unknown; set?(v: unknown): void }> = {};
  for (const [k, p] of Object.entries(info.props)) {
    const get = (): unknown => {
      switch (p.reader.kind) {
        case "state": {
          const slot: unknown = Reflect.get(widgetKernel(widget).state, p.reader.slot);
          if (slot === null || typeof slot !== "object")
            throw new TypeError(`Widget has no ${p.reader.slot} state slot`);
          const result: unknown = Reflect.get(slot, p.reader.key);
          return result;
        }
        case "call":
          return invokeWidget(widget, p.reader.method, []);
        case "signal":
          return signals.get(k)?.get() ?? null;
        default:
          return null;
      }
    };
    const set = p.setter
      ? (v: unknown) => {
          invokeWidget(widget, requiredFixtureValue(p.setter, "Expected fixture value: p.setter"), [
            v,
          ]);
        }
      : p.reader.kind === "signal"
        ? (v: unknown) => {
            if (!signals.has(k)) {
              const s = toolkit.signal<unknown>(v);
              signals.set(k, s);
              invokeWidget(widget, `bind${k[0].toUpperCase()}${k.slice(1)}`, [s]);
            } else
              requiredFixtureValue(signals.get(k), "Expected fixture value: signals.get(k)").set(v);
          }
        : undefined;
    props[k] = set ? { get, set } : { get };
  }
  const methods: Record<string, (args: Record<string, unknown>) => unknown> = {};
  for (const [k, m] of Object.entries(info.methods)) {
    methods[k] = (args) =>
      invokeWidget(
        widget,
        k,
        Object.keys(m.params).map((n) => args[n]),
      );
  }
  return instanceOf(desc, {
    props,
    methods,
    wire: (fire: Record<string, (args: Record<string, unknown>) => void>) => {
      if (process.env.POC_DEBUG) console.log("wire", Object.keys(info.events), Object.keys(fire));
      for (const [k, e] of Object.entries(info.events)) {
        invokeWidget(widget, e.hook, [
          (...a: unknown[]) => {
            if (process.env.POC_DEBUG) console.log("hook", e.hook, "→ fire", k, a);
            const names = Object.keys(e.fields);
            const payload: Record<string, unknown> = {};
            if (
              a.length === 1 &&
              typeof a[0] === "object" &&
              a[0] !== null &&
              !(names.length === 1 && names[0] in {})
            ) {
              for (const n of names) payload[n] = Reflect.get(a[0], n);
              if (names.length === 1 && payload[names[0]] === undefined) payload[names[0]] = a[0];
            } else names.forEach((n, i) => (payload[n] = a[i]));
            fire[k](payload);
          },
        ]);
      }
    },
  });
}

// ── Services ─────────────────────────────────────────────────────────────

interface ServiceInfo {
  readonly name: string;
  readonly module: string;
  readonly members: Record<
    string,
    {
      readonly fn: string;
      readonly params: Params;
      readonly returns: WrenType;
      readonly description: string;
    }
  >;
  readonly unresolved: { readonly member: string; readonly why: string }[];
  readonly hidden: string[];
}

function classifyService(path: string, nameOverride: string): ServiceInfo {
  const ft = fileTags(path);
  const name = ft.service || nameOverride;
  if (!name) throw new Error(`${path}: no @wren-service tag and no name given`);
  const info: ServiceInfo = { name, module: path, members: {}, unresolved: [], hidden: [] };
  for (const exp of checker.getExportsOfModule(moduleSymbol(path))) {
    const sym = requiredFixtureValue(
      resolveAlias(exp),
      "Expected fixture value: resolveAlias(exp)",
    );
    if (!(sym.flags & ts.SymbolFlags.Function)) continue;
    const decl = sym.valueDeclaration as ts.FunctionDeclaration;
    const tags = tagsOf(decl);
    if (tags.hidden) {
      info.hidden.push(exp.name);
      continue;
    }
    const sig = requiredFixtureValue(
      checker.getSignatureFromDeclaration(decl),
      "Expected fixture value: checker.getSignatureFromDeclaration(decl)",
    );
    const ps = paramsOf(sig, tags.int);
    const r = mapType(sig.getReturnType());
    if (!ps.ok) info.unresolved.push({ member: exp.name, why: ps.why });
    else if (!r.ok) info.unresolved.push({ member: exp.name, why: `returns: ${r.why}` });
    else
      info.members[tags.name ?? exp.name] = {
        fn: exp.name,
        params: ps.params,
        returns: r.type,
        description: description(sym),
      };
  }
  return info;
}

function serviceDescriptor(info: ServiceInfo) {
  const methods: Record<string, MethodDesc> = {};
  for (const [k, m] of Object.entries(info.members))
    methods[k] = method(m.params, m.returns, m.description || `(undocumented: ${k})`);
  return defineService(info.name, { description: `Generated from ${info.module}.`, methods });
}

/** The generated adapter: what `generated/services/<Name>.host.ts` contains,
 *  built here in memory from the real module. */
async function serviceAdapter(info: ServiceInfo) {
  const mod = (await import(`${root}/${info.module}`)) as Record<
    string,
    (...a: unknown[]) => unknown
  >;
  const impl: Record<string, (args: Record<string, unknown>) => unknown> = {};
  for (const [k, m] of Object.entries(info.members)) {
    const order = Object.keys(m.params);
    impl[k] = (args) => mod[m.fn](...order.map((n) => args[n]));
  }
  return impl;
}

function printAdapter(info: ServiceInfo): string {
  const lines = [
    `import * as mod from "${info.module.replace(/^/, "../../../")}";`,
    `export const ${info.name[0].toLowerCase()}${info.name.slice(1)}Host = implement(${info.name}, {`,
  ];
  for (const [k, m] of Object.entries(info.members)) {
    const order = Object.keys(m.params);
    lines.push(
      `  ${k}: (${order.length ? `{ ${order.join(", ")} }` : "_"}) => mod.${m.fn}(${order.join(", ")}),`,
    );
  }
  lines.push("});");
  return lines.join("\n");
}

// ── Toolkit walk ─────────────────────────────────────────────────────────

function isWidget(sym: ts.Symbol): boolean {
  if (!sym.declarations?.some(ts.isClassDeclaration)) return false;
  let type: ts.Type | undefined = checker.getDeclaredTypeOfSymbol(sym);
  for (let depth = 0; depth < 20 && type; depth++) {
    if (type.getSymbol()?.name === "Widget") return true;
    type = itemAt(checker.getBaseTypes(type as ts.InterfaceType), 0);
  }
  return false;
}

const widgets = new Map<string, ts.Symbol>();
const seenClass = new Set<ts.Symbol>();
for (const exp of checker.getExportsOfModule(moduleSymbol(TOOLKIT))) {
  const target = resolveAlias(exp);
  // One Wren class per declaration: an alias export (Para/Paragraph) is the
  // same class, and the declaration's own name wins.
  if (target && target.flags & ts.SymbolFlags.Class && isWidget(target) && !seenClass.has(target)) {
    seenClass.add(target);
    // `Slide` collides with the Slide APP's synthesized script class (the
    // dictionary names verb classes after apps); the real generator reports
    // the collision and `@wren-name SlidePlayer` settles it. Done here inline.
    widgets.set(target.name === "Slide" ? "SlidePlayer" : target.name, target);
  }
}

// ── Demonstration ────────────────────────────────────────────────────────

const explain = process.argv.indexOf("--explain");
if (explain > 0) {
  const name = process.argv[explain + 1];
  const sym = widgets.get(name);
  if (!sym) throw new Error(`no widget ${String(name)}`);
  const info = classifyWidget(sym);
  console.log(printDescriptor(info));
  console.log(
    `\nstyle/layout (not exposed): ${String(info.style.length)} — ${info.style.join(", ")}`,
  );
  console.log(`hidden: ${info.hidden.join(", ") || "—"}`);
  console.log(`unresolved (need a tag): ${String(info.unresolved.length)}`);
  for (const u of info.unresolved) console.log(`  ${u.member}: ${u.why}`);
  console.log(`undocumented: ${info.undocumented.join(", ") || "—"}`);
  process.exit(0);
}

const med = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];

console.log("# 1. Slider → descriptor (the IR the generator would commit)\n");
const widgetInfo = classifyWidget(
  requiredFixtureValue(widgets.get("Widget"), 'Expected fixture value: widgets.get("Widget")'),
);
const sliderInfo = classifyWidget(
  requiredFixtureValue(widgets.get("Slider"), 'Expected fixture value: widgets.get("Slider")'),
);
console.log(printDescriptor(sliderInfo));
console.log(
  `\nSlider: props ${String(Object.keys(sliderInfo.props).length)}, events ${String(Object.keys(sliderInfo.events).length)}, style ${String(sliderInfo.style.length)}, unresolved ${String(sliderInfo.unresolved.length)}, undocumented ${String(sliderInfo.undocumented.length)}`,
);
for (const u of sliderInfo.unresolved) console.log(`  unresolved ${u.member}: ${u.why}`);
console.log(`Widget (base): props [${Object.keys(widgetInfo.props).join(", ")}]`);
console.log(`Widget (base): events [${Object.keys(widgetInfo.events).join(", ")}]`);
console.log(`Widget (base): methods [${Object.keys(widgetInfo.methods).join(", ")}]`);
console.log(
  `Widget (base): ${String(widgetInfo.style.length)} layout/paint members not exposed; ${String(widgetInfo.unresolved.length)} need a tag; ${String(widgetInfo.undocumented.length)} undocumented`,
);
for (const u of widgetInfo.unresolved) console.log(`  unresolved ${u.member}: ${u.why}`);

console.log("\n# 2. Services from modules (+ the tag reader on the fixture)\n");
const services = Object.entries(SERVICE_MODULES).map(([path, name]) => classifyService(path, name));
for (const s of services) {
  console.log(
    `${s.name} (${s.module}): ${Object.keys(s.members).join(", ")} | hidden: ${s.hidden.join(", ") || "—"}`,
  );
  for (const u of s.unresolved) console.log(`  unresolved ${u.member}: ${u.why}`);
}
const fixture = requiredFixtureValue(
  services.find((s) => s.name === "Fixture"),
  'Expected fixture value: services.find((s) => s.name === "Fixture")',
);
console.log("\n" + printAdapter(fixture));

console.log("\n# 3. Round trip on the real VM (worker backend)\n");
{
  // The generic Widget base + Slider, and the services, as one bootstrap.
  const WidgetDesc = widgetDescriptor(widgetInfo, null);
  const SliderDesc = widgetDescriptor(sliderInfo, WidgetDesc);
  const serviceDescs = services.map(serviceDescriptor);
  const adapters = await Promise.all(services.map(serviceAdapter));
  // A `Ui.make(kind)` factory stands in for the form model handing the VM
  // a control it placed: the only hand-written line is this factory.
  const live: AnyWidget[] = [];
  const Ui = defineService("Ui", {
    description: "PoC factory.",
    methods: { make: method({ kind: t.string }, t.handle(SliderDesc), "Makes a widget.") },
  });
  let vmRef: Awaited<ReturnType<typeof createTestVM>> | null = null;
  const currentVm = () => {
    if (vmRef === null) throw new Error("PoC VM is not initialized");
    return vmRef;
  };
  const binding = bindHost(
    [
      ...serviceDescs.map((desc, i) => ({ desc, impl: adapters[i] }) as never),
      {
        desc: Ui,
        impl: {
          make: ({ kind }: { kind: string }) => {
            const constructor: unknown = Reflect.get(toolkit, kind);
            if (typeof constructor !== "function")
              throw new TypeError(`Toolkit has no ${kind} constructor`);
            const widget: unknown = Reflect.construct(constructor, []);
            if (!(widget instanceof WidgetNode))
              throw new TypeError(`${kind} is not a toolkit widget`);
            live.push(widget);
            return genericInstance(SliderDesc, sliderInfo, widget);
          },
        },
      } as never,
    ],
    {
      classes: [WidgetDesc, SliderDesc],
      interpretLibrary: (src) => currentVm().interpret(src, { library: true }),
    },
  );
  const library = emitWren(reachable([WidgetDesc, SliderDesc, ...serviceDescs, Ui]));
  if (process.env.POC_DUMP) await Bun.write(process.env.POC_DUMP, library);
  const thread = process.env.POC_THREAD ?? "worker";
  if (thread !== "main" && thread !== "worker")
    throw new TypeError(`Unknown PoC VM thread ${thread}`);
  const vm = await createTestVM({
    thread,
    stdlib: true,
    library,
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  vmRef = vm;
  if (vm.errors().length) console.log("bootstrap errors:", JSON.stringify(vm.errors(), null, 1));
  const code = `
var s = Ui.make("Slider")
s.value = 40
s.pageStep = 5
s.orientation = "vertical"
System.print([s.value, s.pageStep, s.orientation])
s.onInput { |value| System.print("Input %(value)") }
System.print(Fixture.add(2, 3))
System.print(Fixture.at(["a", "b", "c"], 1))
System.print(Fixture.mood("sad"))
System.print(Fixture.later(5))
System.print(TimeGen.yyyymmdd().count == 8)
var clip = Fiber.new { ClipboardGen.readClipboardText() }
clip.try()
System.print("clipboard error: %(clip.error)")
`;
  const rc = await vm.interpret(code);
  console.log(`interpret → ${String(rc)}; errors: ${JSON.stringify(vm.errors())}`);
  // The renderer reports a user drag: the widget's own onInput hook fires
  // the generated event into the Wren block, and state.control.value reads
  // what the user saw.
  const renderer = new RecordingRenderer();
  const widget = requiredFixtureValue(itemAt(live, 0), "PoC Slider was not constructed");
  const mounted = widgetKernel(widget).mount(renderer, "root");
  // What the DOM renderer does on a drag: a native slider operation that
  // shared policy adopts (the same call slider.test.ts makes) — it updates
  // control state AND runs the widget's onInput hook.
  const inputs = requiredFixtureValue(
    renderer.mounts.at(-1),
    "Expected fixture value: renderer.mounts.at(-1)",
  ).inputs;
  const operation = inputs.beginSliderOperation(widget.id, "assistive");
  inputs.slider({
    type: "slider-native-input",
    id: widget.id,
    operation,
    cause: "assistive",
    observedValue: "12",
  });
  await new Promise((r) => setTimeout(r, 50));
  await vm.interpret('System.print("after drag: %(s.value)")');
  console.log(vm.output());
  if (vm.errors().length > 1) console.log("later errors:", JSON.stringify(vm.errors().slice(1)));
  mounted.dispose();
  await vm.dispose();
  binding.dispose();
}

console.log("\n# 4. The whole toolkit: size against the compile budget\n");
{
  const infos = new Map<string, WidgetInfo>();
  for (const [name, sym] of widgets) infos.set(name, classifyWidget(sym, name));
  const descs = new Map<string, ClassDesc>();
  const build = (name: string): ClassDesc | null => {
    if (descs.has(name))
      return requiredFixtureValue(descs.get(name), "Expected fixture value: descs.get(name)");
    const info = infos.get(name);
    if (!info) return null;
    const base = info.base && infos.has(info.base) ? build(info.base) : null;
    const d = widgetDescriptor(info, base);
    descs.set(name, d);
    return d;
  };
  for (const name of widgets.keys()) build(name);
  const all = [...descs.values()] as AnyDesc[];
  const totals = {
    props: 0,
    events: 0,
    methods: 0,
    style: 0,
    unresolved: 0,
    undocumented: 0,
    members: 0,
  };
  const unresolvedWhy = new Map<string, number>();
  for (const info of infos.values()) {
    totals.props += Object.keys(info.props).length;
    totals.events += Object.keys(info.events).length;
    totals.methods += Object.keys(info.methods).length;
    totals.style += info.style.length;
    totals.unresolved += info.unresolved.length;
    totals.undocumented += info.undocumented.length;
    for (const u of info.unresolved) {
      const key = u.why.replace(/\s.*$/, "");
      unresolvedWhy.set(key, (unresolvedWhy.get(key) ?? 0) + 1);
    }
  }
  totals.members = totals.props + totals.events + totals.methods;
  const source = emitWren(reachable(all));
  if (process.env.POC_DUMP_ALL) await Bun.write(process.env.POC_DUMP_ALL, source);
  const lines = source.split("\n").length;
  const signatures = all.reduce((n, d) => n + bindingSignatures(d as never).length, 0);
  console.log(
    `widgets: ${String(widgets.size)}; exposed members: ${String(totals.members)} (props ${String(totals.props)}, events ${String(totals.events)}, methods ${String(totals.methods)}); layout/paint not exposed: ${String(totals.style)}; need a tag: ${String(totals.unresolved)}; undocumented: ${String(totals.undocumented)}`,
  );
  console.log(
    `unresolved by cause: ${[...unresolvedWhy].map(([k, v]) => `${k} ${String(v)}`).join(" · ")}`,
  );
  console.log(
    `emitted Wren: ${String(lines)} lines, ${(source.length / 1024).toFixed(0)} KB, ${String(signatures)} signatures`,
  );
  for (const thread of ["main", "worker"] as const) {
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const vm = await createTestVM({ thread, stdlib: true, library: source });
      times.push(performance.now() - t0);
      if (vm.errors().length) {
        console.log(`  ${thread}: compile errors: ${JSON.stringify(vm.errors().slice(0, 3))}`);
        await vm.dispose();
        break;
      }
      await vm.dispose();
    }
    console.log(
      `boot (stdlib + all ${String(widgets.size)} widget classes, ${thread}): median ${med(times).toFixed(1)} ms over ${String(times.length)}`,
    );
  }
  // The lazy rule: a six-control form.
  const six = ["Widget", "Button", "Checkbox", "Input", "Slider", "SelectList", "Label"]
    .map((n) => descs.get(n))
    .filter((desc): desc is ClassDesc => desc !== undefined);
  const sixSource = emitWren(reachable(six));
  const t0 = performance.now();
  const vm = await createTestVM({ thread: "worker", stdlib: true, library: sixSource });
  console.log(
    `boot (stdlib + a six-control form's classes, worker): ${(performance.now() - t0).toFixed(1)} ms, ${String(sixSource.split("\n").length)} lines`,
  );
  await vm.dispose();
}
process.exit(0);
