import { requiredValue as checkedInvariant } from "../../platform/required-value.ts";
import { propertyAt } from "../../std/record.ts";
import { wrenString } from "../../std/wren-literal.ts";
// Cross-app scripting dictionary — see docs/cross-app-scripting.md §7.
//
// Apps OPTIONALLY add two manifest fields:
//
//   verbs: {
//     <verb>: {
//       description: string,
//       args: { <name>: TypeSpec | "string"|"int"|"num"|"bool"|"list"|"record"|"any" },
//       returns?: TypeSpec,
//       raises?: boolean,     // defaults to true: after the verb succeeds the
//                             // dispatcher restores + raises the target window
//                             // so the effect is visible (issue #440). Set
//                             // false on read-only queries (display/content/
//                             // pending) and on verbs a raise would undo
//                             // (filer.showDesktop).
//     }
//   }
//
//   events: {
//     <name>: {
//       description: string,
//       payload: { <field>: TypeSpec },
//       topic?: string,       // defaults to `${appId}.${name}`
//     }
//   }
//
//   scriptClass?: "Foo"       // overrides the synthesized class name;
//                             // defaults to PascalCase(label) stripped of
//                             // non-alnum (e.g. "snake-app" → "SnakeApp").
//
// Scripts call declared verbs via the synthesized per-app classes:
//
//   Mail.compose({"to": "alice"})  // ≡ Apps.tell("mail", "compose", {...})
//
// At boot, synthesizeAppClasses() walks every registered manifest with
// `verbs:` and produces a single Wren source string defining the per-app
// classes — that source is appended to the stdlib bootstrap.

// A normalized arg/return type spec (`type` may be absent on malformed
// manifest input — typeMatches falls through to its default: reject).
// Manifests use the primitive words; the Wren binding descriptors
// (sdk/wren/bindings/types.ts) extend the same shape with the richer kinds
// below, so one validator serves both.
export type TypeSpec = {
  type?: string;
  optional?: boolean;
  default?: unknown;
  /** `list`: the element type; a `record` with no fields: every value's. */
  of?: TypeSpec;
  /** `record`/`value`: the declared fields (absent = any record). */
  fields?: Readonly<Record<string, TypeSpec>>;
  /** `enum`: the allowed strings. */
  options?: readonly string[];
  /** `oneOf`: the alternatives. */
  anyOf?: readonly TypeSpec[];
};
type RawSpec = string | TypeSpec;

// The shapes manifests declare (loose: manifest verb/event blocks are
// `Record<string, unknown>` in the registry, so declarations are narrowed
// here at the dictionary boundary, not trusted).
export type VerbDecl = {
  description?: string;
  args?: Record<string, RawSpec>;
  returns?: RawSpec;
  raises?: boolean;
};
export type EventDecl = {
  description?: string;
  payload?: Record<string, RawSpec>;
  topic?: string;
};

// The slice of a registry app entry this module reads. app-registry's
// AppManifest is assignable to this (verbs/events ride as unknown there).
type DictionaryApp = {
  /** Registered at runtime (a made app), not shipped with the desktop. */
  _dynamic?: boolean;
  label?: string;
  icon?: string | null;
  description?: string | null;
  scriptClass?: string;
  verbs?: Record<string, unknown>;
  events?: Record<string, unknown>;
};
type AppsMap = Record<string, DictionaryApp>;

class ValidationError extends YoreError {
  constructor(code: string, message: string) {
    super(message, code);
  }
}
const fail = (code: string, message: string): never => {
  throw new ValidationError(code, message);
};

// ── Normalisation ───────────────────────────────────────────────────────

// Shorthand "string" → { type: "string" }. Full form { type, optional?,
// default?, of? } passes through.
function normalizeSpec(s: unknown): TypeSpec {
  if (typeof s === "string") return { type: s };
  if (s && typeof s === "object") return { ...(s as TypeSpec) };
  return { type: "any" };
}

export function normalizeVerb(decl: unknown) {
  const d = decl as VerbDecl;
  const args: Record<string, TypeSpec> = {};
  for (const [k, v] of Object.entries(d.args || {})) {
    args[k] = normalizeSpec(v);
  }
  return {
    description: d.description || "",
    args,
    returns: d.returns ? normalizeSpec(d.returns) : { type: "void" },
    raises: d.raises !== false,
  };
}

export function normalizeEvent(decl: unknown, defaultTopic: string) {
  const d = decl as EventDecl;
  const payload: Record<string, TypeSpec> = {};
  for (const [k, v] of Object.entries(d.payload || {})) {
    payload[k] = normalizeSpec(v);
  }
  return {
    description: d.description || "",
    payload,
    topic: d.topic || defaultTopic,
  };
}

// ── Inspection ──────────────────────────────────────────────────────────

export function getVerbDecl(apps: AppsMap, appId: string, verb: string) {
  const raw = apps[appId]?.verbs?.[verb];
  return raw ? normalizeVerb(raw) : null;
}

export function getEventDecl(apps: AppsMap, appId: string, eventName: string) {
  const raw = apps[appId]?.events?.[eventName];
  return raw ? normalizeEvent(raw, `${appId}.${eventName}`) : null;
}

/**
 * Set of every topic string declared by any app's `events:` block.
 * Used by Bus.emit's gate (scripts can't forge an app-owned event).
 */
export function listOwnedTopics(apps: AppsMap) {
  const out = new Set<string>();
  for (const [appId, entry] of Object.entries(apps)) {
    for (const [name, raw] of Object.entries(entry.events || {})) {
      out.add((raw as EventDecl).topic || `${appId}.${name}`);
    }
  }
  return out;
}

/** {topic: {appId, eventName, decl}} for Dictionary tab + emit lookup. */
export function listEventTopics(apps: AppsMap) {
  const out = new Map<
    string,
    { appId: string; eventName: string; decl: ReturnType<typeof normalizeEvent> }
  >();
  for (const [appId, entry] of Object.entries(apps)) {
    for (const [name, raw] of Object.entries(entry.events || {})) {
      const decl = normalizeEvent(raw, `${appId}.${name}`);
      out.set(decl.topic, { appId, eventName: name, decl });
    }
  }
  return out;
}

// ── Validation ──────────────────────────────────────────────────────────

/** Whether a value passes a type's wire check, without throwing: what
 *  `validateArgs` checks of one argument. A caller that tries alternatives
 *  (a oneOf's, per element of a long list) asks this, never a try/catch
 *  around `validateArgs`, which builds an error for every miss. */
export function typeMatches(spec: TypeSpec, value: unknown): boolean {
  // `text` (a Wren binding kind) takes any value as its text, null included.
  if (value == null) return !!spec.optional || spec.type === "any" || spec.type === "text";
  switch (spec.type) {
    case "text":
      return true;
    case "string":
    case "path":
    case "color":
      return typeof value === "string";
    case "bytes":
      return typeof value === "string" || value instanceof Uint8Array;
    case "enum":
      return typeof value === "string" && (spec.options ?? []).includes(value);
    case "oneOf":
      return (spec.anyOf ?? []).some((alt) => typeMatches(alt, value));
    // A handle crosses the wire as {"__ref": [className, id]}.
    case "handle": {
      const ref = (value as { __ref?: unknown }).__ref;
      return Array.isArray(ref) && ref.length === 2 && ref.every((p) => typeof p === "string");
    }
    // A callback crosses as the VM-side Callbacks_ id.
    case "fn":
      return Number.isInteger(value);
    case "value":
      return fieldsMatch(spec, value);
    case "int":
      return Number.isInteger(value);
    case "num":
      return typeof value === "number" && !Number.isNaN(value);
    case "bool":
      return typeof value === "boolean";
    case "list": {
      const element = spec.of;
      return Array.isArray(value) && (!element || value.every((v) => typeMatches(element, v)));
    }
    case "record":
      return fieldsMatch(spec, value);
    case "any":
      return true;
    case "void":
      return false; // void only meaningful for returns; reject as arg
    default:
      return false;
  }
}

// A record: any object when no fields are declared, else every declared field
// present-or-optional and matching (undeclared extra keys are allowed).
function fieldsMatch(spec: TypeSpec, value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!spec.fields) {
    const element = spec.of;
    return !element || Object.values(value).every((v) => typeMatches(element, v));
  }
  const rec = value as Record<string, unknown>;
  return Object.entries(spec.fields).every(([k, f]) => typeMatches(f, rec[k]));
}

/**
 * Coerce + validate `args` against a verb declaration. Drops unknown
 * fields silently (forward-compat), applies defaults for missing
 * optional fields, throws BAD_ARGS on type mismatch.
 *
 * @returns the validated/filled args object (a fresh copy).
 */
export function validateArgs(decl: { args?: Record<string, TypeSpec> }, args: unknown, ctx = "") {
  const provided = (args == null ? {} : args) as Record<string, unknown>;
  if (typeof provided !== "object" || Array.isArray(provided)) {
    fail("BAD_ARGS", `${ctx}: args must be a record (got ${describeKind(provided)})`);
  }
  const out: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(decl.args || {})) {
    const has = Object.prototype.hasOwnProperty.call(provided, name);
    if (!has) {
      if (spec.default !== undefined) out[name] = spec.default;
      else if (!spec.optional && spec.type !== "any") {
        fail("BAD_ARGS", `${ctx}: missing required arg "${name}" (${String(spec.type)})`);
      }
      continue;
    }
    const value = provided[name];
    if (!typeMatches(spec, value)) {
      fail(
        "BAD_ARGS",
        `${ctx}: arg "${name}" expected ${specLabel(spec)}, got ${describeKind(value)}`,
      );
    }
    out[name] = value;
  }
  return out;
}

/** A type spec as a validation message says it: `list of num`, `one of a, b`. */
function specLabel(spec: TypeSpec): string {
  if (spec.type === "list" && spec.of) return `list of ${specLabel(spec.of)}`;
  if (spec.type === "enum") return `one of ${(spec.options ?? []).join(", ")}`;
  if (spec.type === "oneOf") return (spec.anyOf ?? []).map(specLabel).join(" or ");
  return String(spec.type);
}

function describeKind(v: unknown) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "list";
  return typeof v;
}

// ── Class naming + synthesis ────────────────────────────────────────────

/**
 * Strip non-alnum from `label`, then PascalCase. Empty input falls back
 * to a sanitized form of `appId`. Examples (per docs/cross-app-scripting.md §16.7):
 *   "Mail" → "Mail"
 *   "snake-app" → "SnakeApp"
 *   "settings-screensaver" → "SettingsScreensaver"
 */
export function pascalCaseLabel(
  label: string | null | undefined,
  appId: string | null | undefined,
) {
  const src = label || appId || "";
  let out = "";
  let upcaseNext = true;
  for (const ch of src) {
    if (/[a-zA-Z0-9]/.test(ch)) {
      out += upcaseNext ? ch.toUpperCase() : ch;
      upcaseNext = false;
    } else {
      upcaseNext = true;
    }
  }
  // A class name must start with a letter; fallback if it doesn't.
  if (!/^[A-Za-z]/.test(out)) out = "App" + out;
  return out || "App";
}

export function scriptClassFor<T extends DictionaryApp>(apps: Record<string, T>, appId: string) {
  const entry = propertyAt(apps, appId);
  if (!entry) return null;
  return entry.scriptClass || pascalCaseLabel(entry.label, appId);
}

/**
 * Throws on duplicate synthesized class names. Per decision §16.4 — loud
 * boot failure beats silent stomp. Apps that genuinely need to share a
 * label set `scriptClass: "Foo"` explicitly.
 */
export function assertNoClassCollisions(apps: AppsMap) {
  const claimed = new Map<string, string>(); // className -> appId
  for (const appId of Object.keys(apps)) {
    const app = apps[appId];
    if (!app?.verbs) continue;
    const className = scriptClassFor(apps, appId);
    if (!className) continue;
    if (claimed.has(className)) {
      throw new Error(
        `[dictionary] scriptClass collision: "${String(claimed.get(className))}" and ` +
          `"${appId}" both produce "${className}". Set \`scriptClass: "..."\` ` +
          `on one of the manifests to disambiguate.`,
      );
    }
    claimed.set(className, appId);
  }
}

// Standard Suite verbs every synthesized class also gets — same set
// the dispatcher's standardCall implements (sdk/wren/app-dispatch.js#
// STANDARD_VERBS). Listed by (name, isNoOp) so the synthesizer can emit
// the right Apps.<verb>(id) sugar.
const STANDARD_SUITE_PROXIES = [
  "launch",
  "activate",
  "quit",
  "kill",
  "show",
  "hide",
  "isVisible",
  "isRunning",
  "windows",
  "windowCount",
];

/** A name Wren can declare a member by. */
const MEMBER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Generate the Wren source for every app's synthesized class. One class
 * per app with verbs declared; methods route through Apps.tell. Verb
 * overloads cover the no-arg, with-arg, and with-arg-plus-opts cases
 * (opts: {"timeout": ms} — see Apps.tell). Every synthesized class
 * ALSO carries the Standard Suite (launch/activate/quit/show/hide/...)
 * forwarded to Apps.<verb>(id) so scripts can stay inside the per-app
 * class (e.g. `Calc.activate(); Calc.press(...)`) without switching to
 * the generic App namespace mid-flow.
 *
 * Standard-Suite names declared by an app's own `verbs:` block win over
 * the synthesized proxy — the dispatcher already shadows-rejects them,
 * but adding the proxy after the declared overload would compile-fail
 * with "method already defined." So we filter the proxies against the
 * declared set per app.
 */
export function synthesizeAppClasses(apps: AppsMap) {
  // A runtime app (a made app) whose class name another app already has
  // gets no class: it can still be told through Apps.tell. The manifests
  // shipped with the desktop must never collide (a loud boot failure).
  const fixed = Object.fromEntries(Object.entries(apps).filter(([, a]) => !a._dynamic));
  assertNoClassCollisions(fixed);
  const taken = new Set(
    Object.keys(fixed)
      .filter((id) => checkedInvariant(fixed[id], "required fixed[id]").verbs)
      .map((id) => scriptClassFor(fixed, id)),
  );
  apps = Object.fromEntries(
    Object.entries(apps).filter(([id, a]) => {
      if (!a._dynamic || !a.verbs) return true;
      const name = scriptClassFor(apps, id);
      if (!name || taken.has(name)) return false;
      taken.add(name);
      return true;
    }),
  );
  const parts = [
    "// Auto-generated per-app classes from each manifest's verbs: block.",
    "// See sdk/system/scripting/dictionary.js#synthesizeAppClasses.",
  ];
  for (const [appId, entry] of Object.entries(apps)) {
    if (!entry.verbs) continue;
    const className = scriptClassFor(apps, appId);
    parts.push(`class ${String(className)} {`);
    // A verb becomes a member, so its name must be one. (A made app's verbs
    // come from its file, read loosely; another name still works through
    // Apps.tell.)
    const declared = new Set(Object.keys(entry.verbs).filter((verb) => MEMBER_NAME.test(verb)));
    for (const verb of declared) {
      const decl = normalizeVerb(entry.verbs[verb]);
      const bytesArg = Object.entries(decl.args).find(([, s]) => s.type === "bytes")?.[0] ?? null;
      const returnsBytes = decl.returns.type === "bytes";
      const idLit = wrenString(appId);
      const verbLit = wrenString(verb);
      if (bytesArg !== null) {
        const keyLit = wrenString(bytesArg);
        if (returnsBytes) {
          parts.push(`  static ${verb}() { Apps.tellBin(${idLit}, ${verbLit}) }`);
          parts.push(`  static ${verb}(args) { ${verb}(args, null) }`);
          parts.push(`  static ${verb}(args, opts) {`);
          parts.push(`    var b = args is Map ? args[${keyLit}] : null`);
          parts.push(`    var rest = args is Map ? {} : args`);
          parts.push(
            `    if (args is Map) for (k in args.keys) if (k != ${keyLit}) rest[k] = args[k]`,
          );
          parts.push(`    return Apps.tellBin(${idLit}, ${verbLit}, rest, b, opts)`);
          parts.push(`  }`);
        } else {
          parts.push(`  static ${verb}() { Apps.tellBytes(${idLit}, ${verbLit}, "") }`);
          parts.push(`  static ${verb}(args) { ${verb}(args, null) }`);
          parts.push(`  static ${verb}(args, opts) {`);
          parts.push(`    var b = args is Map && args[${keyLit}] != null ? args[${keyLit}] : ""`);
          parts.push(`    var rest = args is Map ? {} : args`);
          parts.push(
            `    if (args is Map) for (k in args.keys) if (k != ${keyLit}) rest[k] = args[k]`,
          );
          parts.push(`    return Apps.tellBytes(${idLit}, ${verbLit}, b, rest, opts)`);
          parts.push(`  }`);
        }
      } else if (returnsBytes) {
        parts.push(`  static ${verb}() { Apps.tellBin(${idLit}, ${verbLit}) }`);
        parts.push(`  static ${verb}(args) { Apps.tellBin(${idLit}, ${verbLit}, args) }`);
        parts.push(
          `  static ${verb}(args, opts) { Apps.tellBin(${idLit}, ${verbLit}, args, null, opts) }`,
        );
      } else {
        parts.push(`  static ${verb}() { Apps.tell(${idLit}, ${verbLit}) }`);
        parts.push(`  static ${verb}(args) { Apps.tell(${idLit}, ${verbLit}, args) }`);
        parts.push(`  static ${verb}(args, opts) { Apps.tell(${idLit}, ${verbLit}, args, opts) }`);
      }
    }
    // Standard Suite forwarders — only those NOT already declared (so
    // an app that legitimately defines its own `launch` verb wins).
    for (const verb of STANDARD_SUITE_PROXIES) {
      if (declared.has(verb)) continue;
      parts.push(`  static ${verb}() { Apps.${verb}(${wrenString(appId)}) }`);
    }
    parts.push(`}`);
  }
  return parts.join("\n") + "\n";
}

// ── UI / discovery helpers ──────────────────────────────────────────────

/**
 * Flat list of every app that exposes a scriptable surface — verbs
 * and/or events. The Scribe Dictionary tab renders this; the LLM
 * tool-list generator (Butler) consumes the same shape.
 *
 * @returns Array<{
 *   appId: string,
 *   label: string,
 *   className: string,
 *   icon: string|null,
 *   description: string|null,
 *   verbs: Record<string, ReturnType<typeof normalizeVerb>>,
 *   events: Record<string, ReturnType<typeof normalizeEvent>>,
 * }>
 */
export function listDictionaries<T extends DictionaryApp>(apps: Record<string, T>) {
  const out = [];
  for (const [appId, entry] of Object.entries(apps)) {
    const verbs: Record<string, ReturnType<typeof normalizeVerb>> = {};
    for (const [name, raw] of Object.entries(entry.verbs || {})) {
      verbs[name] = normalizeVerb(raw);
    }
    const events: Record<string, ReturnType<typeof normalizeEvent>> = {};
    for (const [name, raw] of Object.entries(entry.events || {})) {
      events[name] = normalizeEvent(raw, `${appId}.${name}`);
    }
    if (Object.keys(verbs).length === 0 && Object.keys(events).length === 0) continue;
    out.push({
      appId,
      label: entry.label || appId,
      className: scriptClassFor(apps, appId),
      icon: entry.icon || null,
      description: entry.description || null,
      verbs,
      events,
    });
  }
  // Stable alphabetical so Scribe's tree doesn't jitter on rerender.
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

/**
 * Build a Wren snippet that calls a declared verb. Empty string literals
 * are placeholders the user fills in; cursor lands at the first one if
 * the snippet has args, otherwise at the end. Args appear in
 * declaration order.
 */
export function verbSnippet(
  className: string,
  verb: string,
  decl: { args?: Record<string, TypeSpec> },
) {
  // An app's class lives in the "apps" module (sdk/wren/stdlib.ts).
  const head = `import "apps" for ${className}\n`;
  const args = Object.entries(decl.args || {});
  if (args.length === 0) return { text: `${head}${className}.${verb}()`, cursorOffset: null };
  const fields = args
    .map(([name, spec]) => `${wrenString(name)}: ${argPlaceholder(spec)}`)
    .join(", ");
  const text = `${head}${className}.${verb}({${fields}})`;
  // Position cursor between the first pair of "" for strings, or at the
  // first 0/[] otherwise. Simple find — works for the literal we emit.
  const firstQuote = text.indexOf('""');
  return {
    text,
    cursorOffset: firstQuote >= 0 ? firstQuote + 1 : null,
  };
}

function argPlaceholder(spec: TypeSpec) {
  switch (spec.type) {
    case "string":
    case "bytes":
      return `""`;
    case "int":
    case "num":
      return `0`;
    case "bool":
      return `false`;
    case "list":
      return `[]`;
    case "record":
      return `{}`;
    default:
      return `null`;
  }
}

/**
 * Bus.on snippet for an event. Cursor lands inside the handler body
 * so the user can drop their logic in immediately.
 */
export function eventSnippet(topic: string, decl: { payload?: Record<string, TypeSpec> }) {
  const sample = Object.keys(decl.payload || {})[0] || null;
  const handlerBody = sample ? `  System.print(e[${wrenString(sample)}])` : `  System.print(e)`;
  const text = `import "system/scripting/bus" for Bus\nBus.on(${wrenString(topic)}) {|e|\n${handlerBody}\n}`;
  // Cursor at the System.print line.
  const lineStart = text.indexOf("System.print");
  return {
    text,
    cursorOffset: lineStart >= 0 ? lineStart + "System.print".length : null,
  };
}

export { ValidationError };
import { YoreError } from "../../std/errors.ts";
