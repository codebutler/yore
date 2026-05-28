// Cross-app scripting dictionary — see docs/cross-app-scripting.md §7.
//
// Apps OPTIONALLY add two manifest fields:
//
//   verbs: {
//     <verb>: {
//       description: string,
//       args: { <name>: TypeSpec | "string"|"int"|"num"|"bool"|"list"|"record"|"any" },
//       returns?: TypeSpec,
//       jsMethod?: string,    // defaults to <verb>; lets the public verb
//                             // name differ from the back-compat JS method
//                             // (e.g. compose → openCompose)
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
//   Mail.compose({"to": "alice"})  // ≡ App.tell("mail", "compose", {...})
//
// At boot, synthesizeAppClasses() walks every registered manifest with
// `verbs:` and produces a single Wren source string defining the per-app
// classes — that source is appended to the stdlib bootstrap.

const PRIMITIVE_TYPES = new Set([
  "string",
  "int",
  "num",
  "bool",
  "list",
  "record",
  "any",
  "void",
]);

class ValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new ValidationError(code, message);
};

// ── Normalisation ───────────────────────────────────────────────────────

// Shorthand "string" → { type: "string" }. Full form { type, optional?,
// default?, of? } passes through.
function normalizeSpec(s) {
  if (typeof s === "string") return { type: s };
  if (s && typeof s === "object") return { ...s };
  return { type: "any" };
}

export function normalizeVerb(decl) {
  const args = {};
  for (const [k, v] of Object.entries(decl.args || {})) {
    args[k] = normalizeSpec(v);
  }
  return {
    description: decl.description || "",
    args,
    returns: decl.returns ? normalizeSpec(decl.returns) : { type: "void" },
    jsMethod: decl.jsMethod,
  };
}

export function normalizeEvent(decl, defaultTopic) {
  const payload = {};
  for (const [k, v] of Object.entries(decl.payload || {})) {
    payload[k] = normalizeSpec(v);
  }
  return {
    description: decl.description || "",
    payload,
    topic: decl.topic || defaultTopic,
  };
}

// ── Inspection ──────────────────────────────────────────────────────────

export function getVerbDecl(apps, appId, verb) {
  const raw = apps[appId]?.verbs?.[verb];
  return raw ? normalizeVerb(raw) : null;
}

export function getEventDecl(apps, appId, eventName) {
  const raw = apps[appId]?.events?.[eventName];
  return raw ? normalizeEvent(raw, `${appId}.${eventName}`) : null;
}

/**
 * Set of every topic string declared by any app's `events:` block.
 * Used by Bus.emit's gate (scripts can't forge an app-owned event).
 */
export function listOwnedTopics(apps) {
  const out = new Set();
  for (const [appId, entry] of Object.entries(apps)) {
    for (const [name, raw] of Object.entries(entry.events || {})) {
      out.add(raw.topic || `${appId}.${name}`);
    }
  }
  return out;
}

/** {topic: {appId, eventName, decl}} for Dictionary tab + emit lookup. */
export function listEventTopics(apps) {
  const out = new Map();
  for (const [appId, entry] of Object.entries(apps)) {
    for (const [name, raw] of Object.entries(entry.events || {})) {
      const decl = normalizeEvent(raw, `${appId}.${name}`);
      out.set(decl.topic, { appId, eventName: name, decl });
    }
  }
  return out;
}

// ── Validation ──────────────────────────────────────────────────────────

function typeMatches(spec, value) {
  if (value == null) return !!spec.optional || spec.type === "any";
  switch (spec.type) {
    case "string":
      return typeof value === "string";
    case "int":
      return Number.isInteger(value);
    case "num":
      return typeof value === "number" && !Number.isNaN(value);
    case "bool":
      return typeof value === "boolean";
    case "list":
      return Array.isArray(value);
    case "record":
      return typeof value === "object" && !Array.isArray(value);
    case "any":
      return true;
    case "void":
      return false; // void only meaningful for returns; reject as arg
    default:
      return false;
  }
}

/**
 * Coerce + validate `args` against a verb declaration. Drops unknown
 * fields silently (forward-compat), applies defaults for missing
 * optional fields, throws BAD_ARGS on type mismatch.
 *
 * @returns the validated/filled args object (a fresh copy).
 */
export function validateArgs(decl, args, ctx = "") {
  const provided = args == null ? {} : args;
  if (typeof provided !== "object" || Array.isArray(provided)) {
    fail("BAD_ARGS", `${ctx}: args must be a record (got ${describeKind(provided)})`);
  }
  const out = {};
  for (const [name, spec] of Object.entries(decl.args || {})) {
    const has = Object.prototype.hasOwnProperty.call(provided, name);
    if (!has) {
      if (spec.default !== undefined) out[name] = spec.default;
      else if (!spec.optional && spec.type !== "any") {
        fail("BAD_ARGS", `${ctx}: missing required arg "${name}" (${spec.type})`);
      }
      continue;
    }
    const value = provided[name];
    if (!typeMatches(spec, value)) {
      fail(
        "BAD_ARGS",
        `${ctx}: arg "${name}" expected ${spec.type}, got ${describeKind(value)}`,
      );
    }
    out[name] = value;
  }
  return out;
}

function describeKind(v) {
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
export function pascalCaseLabel(label, appId) {
  const src = (label || appId || "").toString();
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

export function scriptClassFor(apps, appId) {
  const entry = apps[appId];
  if (!entry) return null;
  return entry.scriptClass || pascalCaseLabel(entry.label, appId);
}

/**
 * Throws on duplicate synthesized class names. Per decision §16.4 — loud
 * boot failure beats silent stomp. Apps that genuinely need to share a
 * label set `scriptClass: "Foo"` explicitly.
 */
export function assertNoClassCollisions(apps) {
  const claimed = new Map(); // className -> appId
  for (const appId of Object.keys(apps)) {
    if (!apps[appId].verbs) continue;
    const className = scriptClassFor(apps, appId);
    if (!className) continue;
    if (claimed.has(className)) {
      throw new Error(
        `[dictionary] scriptClass collision: "${claimed.get(className)}" and ` +
          `"${appId}" both produce "${className}". Set \`scriptClass: "..."\` ` +
          `on one of the manifests to disambiguate.`,
      );
    }
    claimed.set(className, appId);
  }
}

/**
 * Generate the Wren source for every app's synthesized class. One class
 * per app with verbs declared; methods route through App.tell. Verb
 * overloads cover the no-arg and with-arg cases. Skips apps without
 * `verbs:`.
 */
export function synthesizeAppClasses(apps) {
  assertNoClassCollisions(apps);
  const parts = [
    "// Auto-generated per-app classes from each manifest's verbs: block.",
    "// See js/scripting/dictionary.js#synthesizeAppClasses.",
  ];
  for (const [appId, entry] of Object.entries(apps)) {
    if (!entry.verbs) continue;
    const className = scriptClassFor(apps, appId);
    parts.push(`class ${className} {`);
    for (const verb of Object.keys(entry.verbs)) {
      // Two overloads: no-arg + with-args. Both route through App.tell.
      parts.push(
        `  static ${verb}() { App.tell(${JSON.stringify(appId)}, ${JSON.stringify(verb)}) }`,
      );
      parts.push(
        `  static ${verb}(args) { App.tell(${JSON.stringify(appId)}, ${JSON.stringify(verb)}, args) }`,
      );
    }
    parts.push(`}`);
  }
  return parts.join("\n") + "\n";
}

export { ValidationError };
