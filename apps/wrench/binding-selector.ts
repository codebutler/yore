// Source choices come from the same typed scope as expression completion.
// A row's binding picker lists the form's objects, then what each holds, a
// level at a time: through a cell (`.value`) into a record and its fields,
// so `contacts.selection.value.name` is picked, never typed. Each source
// says whether it fits the row (its expectation, binding-fit.ts); those
// that fit come first, and a source that does not fit itself but holds one
// that does says so (`leads`).
import type { WrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { Type } from "../../sdk/wren/language/types.ts";
import type { WindowDoc } from "../../sdk/wren/runtime/form-model.ts";
import { templateMap } from "../../sdk/wren/runtime/repeater-model.ts";
import { fitsExpectation, isCell, isReadCell, type BindingExpectation } from "./binding-fit.ts";

export type { BindingExpectation } from "./binding-fit.ts";

export interface BindingSource {
  readonly object: string;
  /** The steps after the object, as the picker shows them ([]: the object
   *  itself). A cell crossed on the way is not a step. */
  readonly path: readonly string[];
  /** The last step's label ("Value" for a cell itself, "(itself)" for any
   *  other object itself). */
  readonly property: string;
  /** A direct binding may return the cell itself (and can then be two-way). */
  readonly expression: string;
  /** A transform receives the value inside a cell. */
  readonly valueExpression: string;
  readonly writable: boolean;
  /** It fits the row's expectation (always, with none). */
  readonly fits: boolean;
  /** It holds fields to pick from (a record, or a cell holding one). */
  readonly drill: boolean;
  /** A field under it fits the row. */
  readonly leads: boolean;
  /** A writable cell under it fits the row (what a two-way row wants). */
  readonly leadsToCell: boolean;
  /** Its value's completion type (the scope's `types` key), to step in. */
  readonly typeKey?: string;
}

export interface BindingContext {
  readonly doc: WindowDoc;
  readonly scope: ReturnType<WrenLanguageService["completionScope"]>;
  /** The certain type of an expression in the row's scope (the language
   *  service's `resolve`); absent, a source's kind is read off its key. */
  readonly typeOf?: (expression: string) => Type | null;
  /** What the row takes; null or absent, every source fits. */
  readonly expected?: BindingExpectation | null;
  /** The project's record names: the classes a source's fields are picked from. */
  readonly records?: ReadonlySet<string>;
  /** The row can be two-way: a writable cell that fits ranks first. */
  readonly link?: boolean;
}

/** How many steps below an object the picker goes. */
const MAX_DEPTH = 4;

const SIGNAL_KEY = /^instance:Signal(?:\(|$)/;
const CELL_KEY = /^instance:(Signal|Computed)(?:\(|$)/;

function typeTable(scope: BindingContext["scope"]) {
  return new Map((scope.types ?? []).map((t) => [t.name, t.members]));
}

/** The properties a value of `typeKey` offers, as steps. */
function propertiesOf(
  types: ReturnType<typeof typeTable>,
  typeKey: string | undefined,
): { name: string; type?: string }[] {
  return ((typeKey && types.get(typeKey)) || []).filter(
    (m) =>
      m.kind === "property" &&
      /^[a-z][A-Za-z0-9_]*$/.test(m.name) &&
      !/^(on|bind|link|get|is)[A-Z]/.test(m.name),
  );
}

/** The class a type key names (`instance:Store(of Contact)` → Store). */
function keyClass(typeKey: string | undefined): string | null {
  return /^instance:([A-Za-z_][A-Za-z0-9_]*)/.exec(typeKey ?? "")?.[1] ?? null;
}

interface Walk {
  readonly ctx: BindingContext;
  readonly types: ReturnType<typeof typeTable>;
}

function makeSource(
  walk: Walk,
  object: string,
  path: readonly string[],
  expression: string,
  typeKey: string | undefined,
  deep: boolean,
): BindingSource {
  const { ctx, types } = walk;
  const type = ctx.typeOf?.(expression) ?? null;
  const writable = type ? isCell(type) : SIGNAL_KEY.test(typeKey ?? "");
  const cell = type ? isReadCell(type) : CELL_KEY.test(typeKey ?? "");
  // What a step into it reads: a cell's value, else the source itself.
  const held = cell ? types.get(typeKey ?? "")?.find((m) => m.name === "value")?.type : typeKey;
  const drill =
    path.length < MAX_DEPTH && !!ctx.records?.has(keyClass(held) ?? "") && !!types.get(held ?? "");
  const base: BindingSource = {
    object,
    path,
    property: path.at(-1) ?? (cell ? "Value" : "(itself)"),
    expression,
    valueExpression: cell ? `${expression}.value` : expression,
    writable,
    fits: !ctx.expected || fitsExpectation(type, ctx.expected),
    drill,
    leads: false,
    leadsToCell: false,
    ...(held ? { typeKey: held } : {}),
  };
  if (!deep || !drill || !ctx.expected) return base;
  const children = childrenOf(walk, base, false);
  return {
    ...base,
    leads: children.some((c) => c.fits),
    leadsToCell: children.some((c) => c.fits && c.writable),
  };
}

function childrenOf(walk: Walk, parent: BindingSource, deep: boolean): BindingSource[] {
  if (!parent.drill) return [];
  return propertiesOf(walk.types, parent.typeKey).map((m) =>
    makeSource(
      walk,
      parent.object,
      [...parent.path, m.name],
      `${parent.valueExpression}.${m.name}`,
      m.type,
      deep,
    ),
  );
}

/** Where a source sorts: what fits, then what leads to a fit; on a row that
 *  can be two-way, a writable cell (or the way to one) before the rest. */
function rank(ctx: BindingContext, s: BindingSource): number {
  if (!ctx.link) return s.fits ? 0 : s.leads ? 1 : 2;
  if (s.fits && s.writable) return 0;
  if (s.leadsToCell) return 1;
  return s.fits ? 2 : s.leads ? 3 : 4;
}

/** Arranged by `rank`, in the scope's order within one rank; on a row that
 *  writes back (`cell`), only cells and what leads to one. */
function arrange(ctx: BindingContext, sources: BindingSource[]): BindingSource[] {
  const kept =
    ctx.expected?.kind === "cell" ? sources.filter((s) => s.writable || s.leads) : sources;
  return kept
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(ctx, a.s) - rank(ctx, b.s) || a.i - b.i)
    .map(({ s }) => s);
}

/** Each object a row can bind to — a tray item itself (a Store, a Signal)
 *  and the item and index of a template row — and what it holds, one step
 *  down. Deeper steps come from `bindingChildren`. */
export function bindingSources(ctx: BindingContext): BindingSource[] {
  const { doc, scope } = ctx;
  const types = typeTable(scope);
  const walk: Walk = { ctx, types };
  const self = scope.symbols.find((s) => s.name === "this");
  const members = self?.type ? (types.get(self.type) ?? []) : (self?.members ?? []);
  // A template's controls exist once per row, not on the form (a row's
  // formulas reach its item instead).
  const rowControls = templateMap(doc.controls);
  const controls = new Set(doc.controls.filter((o) => !rowControls.has(o.id)).map((o) => o.name));
  const names = new Set([...controls, ...(doc.tray ?? []).map((o) => o.name)]);
  const roots = [
    ...members.filter((m) => m.kind === "property" && names.has(m.name)),
    ...scope.symbols.filter((s) => s.name === "item" || s.name === "index"),
  ];
  const out: BindingSource[] = [];
  for (const root of roots) {
    const itself = makeSource(walk, root.name, [], root.name, root.type, true);
    // A control is picked by its properties; anything else may be the
    // source itself (a Store's items, a Signal's value, the row's item).
    if (!controls.has(root.name)) out.push(itself);
    if (CELL_KEY.test(root.type ?? "") || root.name === "index") {
      out.push(...childrenOf(walk, itself, true));
      continue;
    }
    for (const member of propertiesOf(types, root.type))
      out.push(
        makeSource(
          walk,
          root.name,
          [member.name],
          `${root.name}.${member.name}`,
          member.type,
          true,
        ),
      );
  }
  return arrange(ctx, out);
}

/** The fields under a source (a record's, through its cell), arranged as
 *  `bindingSources` arranges its own. */
export function bindingChildren(source: BindingSource, ctx: BindingContext): BindingSource[] {
  return arrange(ctx, childrenOf({ ctx, types: typeTable(ctx.scope) }, source, true));
}

/** Where a pick of `source` lands: itself when it fits (on a two-way row,
 *  unless a writable cell under it fits instead), else the best under it,
 *  walking down; null when nothing there fits. One walk for an object's
 *  pick (`defaultSource`) and a level's (the editor). `children` may cache
 *  the levels below. */
export function settleSource(
  source: BindingSource | null,
  ctx: BindingContext,
  children: (s: BindingSource) => readonly BindingSource[] = (s) => bindingChildren(s, ctx),
): BindingSource | null {
  let at = source;
  for (let depth = 0; at && depth <= MAX_DEPTH; depth++) {
    if (!at.fits && !at.leads) return null;
    if (at.fits && !(ctx.link && !at.writable && at.leadsToCell)) return at;
    // Arranged already: the first is the best there is a level down.
    at = children(at)[0] ?? null;
  }
  return null;
}

/** What picking `object` binds: its best source (arranged first), settled. */
export function defaultSource(
  sources: readonly BindingSource[],
  object: string,
  ctx: BindingContext,
): BindingSource | null {
  return settleSource(sources.find((s) => s.object === object && s.path.length <= 1) ?? null, ctx);
}

/** A lexical parameter avoids textual substitution (including inside strings). */
export function transformedBinding(source: BindingSource, transform: string): string {
  return transform.trim()
    ? `Fn.new {|value| ${transform.trim()} }.call(${source.valueExpression})`
    : source.expression;
}

/** The source whose `key` is `text`: among `sources`, or, with a context,
 *  under one of them (a drilled path, stepped down a level at a time). */
function findSource(
  sources: readonly BindingSource[],
  text: string,
  key: (s: BindingSource) => string,
  ctx: BindingContext | undefined,
): BindingSource | null {
  const found = sources.find((s) => key(s) === text);
  if (found || !ctx) return found ?? null;
  const parent = sources.find((s) => s.drill && text.startsWith(`${s.valueExpression}.`));
  return parent ? findSource(bindingChildren(parent, ctx), text, key, ctx) : null;
}

/** Only our exact generated form round-trips into the picker. Arbitrary
 *  expressions stay untouched in Custom expression mode. */
export function selectedBinding(
  formula: string,
  sources: readonly BindingSource[],
  ctx?: BindingContext,
): {
  source: BindingSource;
  transform: string;
} | null {
  const text = formula.trim();
  if (!text) return null;
  const direct = findSource(sources, text, (s) => s.expression, ctx);
  if (direct) return { source: direct, transform: "" };
  const match = /^Fn\.new \{\|value\| ([\s\S]*) \}\.call\(([^()]*)\)$/.exec(text);
  if (!match) return null;
  const transform = match[1];
  const valueExpression = match[2];
  if (transform === undefined || valueExpression === undefined) return null;
  const source = findSource(sources, valueExpression, (s) => s.valueExpression, ctx);
  if (!source || transformedBinding(source, transform) !== text) return null;
  return { source, transform };
}
