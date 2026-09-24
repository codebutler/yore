// Shared, headless dictionary groups and editor completion vocabulary.
// Callers supply the registry and Wren source; no app or runtime is loaded here.

import { listDictionaries, verbSnippet, eventSnippet } from "./dictionary.ts";
import { bindingCompletionSymbols } from "../wren/bindings/model.ts";
import { GENERATED_MODULES } from "../wren/generated/index.ts";
import type {
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
} from "../../sdk/gui/toolkit.ts";

// ── App registry shapes this module reads (the scripting-dictionary field of
// js/app-registry.js's APPS map — see js/scripting/dictionary.js's own header
// comment for the full contract) ────────────────────────────────────────

interface TypeSpec {
  readonly type?: string;
  readonly optional?: boolean;
}
/** Raw manifest fields, the same slice `listDictionaries` normalizes.
 *  `verbs`/`events` stay `unknown` and `scriptClass` is part of the contract
 *  so `APPS` (`Record<string, AppManifest>`) is assignable without a cast. */
export interface AppRegistryEntry {
  readonly label?: string;
  readonly icon?: string | null;
  readonly description?: string | null;
  readonly scriptClass?: string;
  readonly verbs?: Record<string, unknown>;
  readonly events?: Record<string, unknown>;
}
export type AppsRegistry = Record<string, AppRegistryEntry>;

interface NormalizedVerb {
  readonly description: string;
  readonly args: Record<string, TypeSpec>;
}
interface NormalizedEvent {
  readonly description: string;
  readonly topic: string;
  readonly payload: Record<string, TypeSpec>;
}
interface DictionaryEntry {
  readonly appId: string;
  readonly label: string;
  readonly className: string;
  readonly icon: string | null;
  readonly description: string | null;
  readonly verbs: Record<string, NormalizedVerb>;
  readonly events: Record<string, NormalizedEvent>;
}

// ── Dictionary panel data model ─────────────────────────────────────────

export interface Snippet {
  readonly text: string;
  readonly cursorOffset: number | null;
}

export type DictItem =
  | { readonly kind: "subhead"; readonly text: string }
  | { readonly kind: "grouphead"; readonly text: string }
  | {
      readonly kind: "row";
      readonly sig: string;
      readonly desc: string;
      readonly snippet: Snippet;
    };

export interface DictGroup {
  readonly id: string;
  readonly label: string;
  readonly idLabel: string | null;
  readonly icon: string; // bare px- suffix, e.g. "bookmark" (Icon prepends "px-")
  readonly defaultOpen: boolean;
  readonly items: readonly DictItem[];
}

const STANDARD_VERBS_DOC: readonly { verb: string; description: string }[] = [
  { verb: "launch", description: "Launch the app (start a visual; show a windowed app)." },
  { verb: "activate", description: "Launch and bring a window to the front." },
  { verb: "quit", description: "Graceful quit — runs close prompts." },
  { verb: "kill", description: "Forceful quit — no prompts, no cancel." },
  { verb: "show", description: "Show the app's window (windowed apps only)." },
  { verb: "hide", description: "Hide the app's window (windowed apps only)." },
  { verb: "isVisible", description: "Bool — is the app visible right now?" },
  { verb: "isRunning", description: "Bool — does the app have a live process record?" },
  { verb: "windows", description: "List of window snapshots." },
  { verb: "windowCount", description: "Number of open windows." },
];

function folderActionSnippet(): Snippet {
  const text = [
    `FolderAction.watch("/Home/Inbox", {`,
    `  "onAdd": Fn.new {|e|`,
    `    System.print("added: %(e["path"])")`,
    `  },`,
    `})`,
  ].join("\n");
  const pathStart = text.indexOf('"/Home/Inbox"');
  return { text, cursorOffset: pathStart >= 0 ? pathStart + 1 : null };
}

function renderVerbSignature(className: string, verb: string, decl: NormalizedVerb): string {
  const argList = Object.entries(decl.args)
    .map(([name, spec]) => (spec.optional ? `${name}?` : name))
    .join(", ");
  return `${className}.${verb}(${argList ? "{" + argList + "}" : ""})`;
}

function standardSuiteGroup(): DictGroup {
  const items: DictItem[] = [
    { kind: "subhead", text: "Available on every app via App.<verb>(id):" },
    ...STANDARD_VERBS_DOC.map(
      ({ verb, description }): DictItem => ({
        kind: "row",
        sig: `App.${verb}(id)`,
        desc: description,
        snippet: { text: `App.${verb}("")`, cursorOffset: `App.${verb}("`.length },
      }),
    ),
    { kind: "grouphead", text: "Folder Actions" },
    {
      kind: "row",
      sig: "FolderAction.watch(path, handlers)",
      desc: "Run handlers when items are added / removed / changed under a folder. Returns a handle; .stop() unsubscribes.",
      snippet: folderActionSnippet(),
    },
  ];
  return {
    id: "__standard__",
    label: "Standard Suite",
    idLabel: null,
    icon: "bookmark",
    defaultOpen: true,
    items,
  };
}

/** Build the app-owned dictionary groups (Mail, Buddies, …) — every app that
 *  declares a scriptable surface via its registry `verbs`/`events`. */
export function buildDictionaryGroups<T extends AppRegistryEntry>(
  apps: Record<string, T>,
): DictGroup[] {
  const dictionaries = listDictionaries(apps) as DictionaryEntry[];

  return dictionaries.map((app): DictGroup => {
    const items: DictItem[] = [];
    if (app.description) items.push({ kind: "subhead", text: app.description });

    const verbEntries = Object.entries(app.verbs);
    if (verbEntries.length > 0) {
      items.push({ kind: "grouphead", text: "Verbs" });
      for (const [verb, decl] of verbEntries) {
        items.push({
          kind: "row",
          sig: renderVerbSignature(app.className, verb, decl),
          desc: decl.description,
          snippet: verbSnippet(app.className, verb, decl),
        });
      }
    }

    const eventEntries = Object.entries(app.events);
    if (eventEntries.length > 0) {
      items.push({ kind: "grouphead", text: "Events" });
      for (const [, decl] of eventEntries) {
        items.push({
          kind: "row",
          sig: `Bus.on("${decl.topic}")`,
          desc: decl.description,
          snippet: eventSnippet(decl.topic, decl),
        });
      }
    }

    return {
      id: app.appId,
      label: app.label,
      idLabel: app.appId,
      icon: (app.icon || "px-app").replace(/^px-/, ""),
      defaultOpen: false,
      items,
    };
  });
}

/** The full Dictionary panel model: Standard Suite (always first, always
 *  open) followed by every app's group, alphabetically (listDictionaries
 *  already sorts). */
export function buildDictionaryTree<T extends AppRegistryEntry>(
  apps: Record<string, T>,
): DictGroup[] {
  return [standardSuiteGroup(), ...buildDictionaryGroups(apps)];
}

// ── Completion scope (roadmap I1b) ───────────────────────────────────────
// The editor's completion vocabulary is plain data (see
// sdk/platform/renderer/code-editor-contract.ts) built from the two places
// that already describe Scribe's world: the app registry's scripting
// dictionary, and the Wren stdlib's own source. Nothing is hand-maintained,
// so a new stdlib method or a new app verb shows up without touching this
// file.

/** Reserved names a completion list should never offer: private helpers
 *  (Wren convention: a trailing underscore) and the stdlib's internal
 *  dispatch plumbing. */
function isPrivateWrenName(name: string): boolean {
  // Setters are stored as `foo_=`, so the private mark sits before the `=`.
  const bare = name.endsWith("=") ? name.slice(0, -1) : name;
  return bare.endsWith("_") || bare.startsWith("__");
}

const WREN_STATEMENT_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "return",
  "break",
  "continue",
  "import",
  "var",
  "class",
  "is",
  "in",
]);

/** Strip comments and string bodies so a brace/keyword scan can't be fooled
 *  by punctuation inside a literal (`"}"`, `// class Foo {`). String
 *  contents become empty, which also removes `%(…)` interpolation. */
function stripWrenLiterals(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === '"') {
      out += '""';
      i++;
      while (i < source.length && source[i] !== '"') {
        if (source[i] === "\\") i++;
        i++;
      }
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

interface ParsedMember {
  readonly name: string;
  readonly kind: "property" | "method";
  readonly isStatic: boolean;
  readonly detail: string;
}

/** Match one class-body member declaration. Wren spells a getter as
 *  `name { … }`, a method as `name(a, b) { … }`, a setter as `name=(v) { … }`,
 *  and a foreign method with no body at all. */
function parseWrenMember(line: string): ParsedMember | null {
  const m = /^(foreign\s+)?(static\s+)?([A-Za-z_]\w*)(=)?\s*(\(([^)]*)\))?\s*(\{|$)/.exec(
    line.trim(),
  );
  if (!m) return null;
  const name = m[3]!;
  if (WREN_STATEMENT_KEYWORDS.has(name) || name === "construct") return null;
  const setter = Boolean(m[4]);
  const args = m[6];
  const isStatic = Boolean(m[2]);
  // A getter has no argument list; a method does (possibly empty). A setter
  // is `name=(v)` — the `=` sits between the name and the argument list.
  if (args === undefined) {
    if (setter || m[7] !== "{") return null; // a bare identifier, not a getter
    return { name, kind: "property", isStatic, detail: name };
  }
  const prefix = isStatic ? "static " : "";
  const spell = setter ? `${name}=` : name;
  return { name: spell, kind: "method", isStatic, detail: `${prefix}${spell}(${args})` };
}

/**
 * Derive completion symbols from Wren source — used on the concatenated
 * stdlib (`loadStdlibSource()`), which also carries the synthesized per-app
 * classes. A class that declares any static members offers only those (you
 * type `App.launch`, never `App.someInstanceGetter`); a purely instance class
 * offers its getters and methods.
 */
export function parseWrenSymbols(
  source: string,
  options?: { readonly includePrivate?: boolean },
): CodeEditorCompletionSymbol[] {
  // Completions hide private classes (`BusDispatch_`) and their members.
  // Stack traces still name those methods (`fire()`, `register(_)`), so
  // frame classification asks for them with `includePrivate`.
  const includePrivate = options?.includePrivate === true;
  const clean = stripWrenLiterals(source);
  const symbols: CodeEditorCompletionSymbol[] = [];
  let current: { name: string; members: ParsedMember[] } | null = null;
  let depth = 0;

  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    const depthBefore = depth;
    for (const ch of raw) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depthBefore === 0) {
      const cls = /^class\s+([A-Za-z_]\w*)/.exec(line);
      if (cls) {
        current = { name: cls[1]!, members: [] };
        symbols.push({ name: current.name, kind: "class", members: [] });
        continue;
      }
      if (current && depth === 0) current = null;
    }
    if (!current || depthBefore !== 1) continue;
    const member = parseWrenMember(line);
    if (member && (includePrivate || !isPrivateWrenName(member.name))) current.members.push(member);
    if (depth === 0) {
      finishSymbol(symbols, current);
      current = null;
    }
  }
  if (current) finishSymbol(symbols, current);
  return includePrivate ? symbols : symbols.filter((s) => !isPrivateWrenName(s.name));
}

function finishSymbol(
  symbols: CodeEditorCompletionSymbol[],
  parsed: { name: string; members: ParsedMember[] },
): void {
  const statics = parsed.members.filter((m) => m.isStatic);
  const chosen = statics.length > 0 ? statics : parsed.members;
  const seen = new Set<string>();
  const members: CodeEditorCompletionMember[] = [];
  for (const m of chosen) {
    if (seen.has(m.name)) continue; // Wren overloads by arity; one row is enough
    seen.add(m.name);
    members.push({ name: m.name, kind: m.kind, detail: m.detail });
  }
  const index = symbols.findIndex((s) => s.name === parsed.name);
  if (index >= 0) symbols[index] = { ...symbols[index]!, members };
}

/** Completion symbols for the scriptable apps, from the same dictionary the
 *  Dictionary panel renders — so a verb's description doubles as its
 *  completion detail. */
export function buildAppSymbols<T extends AppRegistryEntry>(
  apps: Record<string, T>,
): CodeEditorCompletionSymbol[] {
  const dictionaries = listDictionaries(apps) as DictionaryEntry[];
  return dictionaries.flatMap((app): CodeEditorCompletionSymbol[] => {
    // `synthesizeAppClasses` emits a class only when the manifest has
    // `verbs`. An events-only app is in the dictionary and not in the stdlib.
    if (!apps[app.appId]?.verbs) return [];
    const members: CodeEditorCompletionMember[] = [];
    for (const [verb, decl] of Object.entries(app.verbs)) {
      members.push({
        name: verb,
        kind: "method",
        detail: decl.description || renderVerbSignature(app.className, verb, decl),
      });
    }
    return [
      {
        name: app.className,
        kind: "class",
        detail: app.label,
        members,
      },
    ];
  });
}

function mergeMembers(
  parsed: readonly CodeEditorCompletionMember[],
  registry: readonly CodeEditorCompletionMember[],
): CodeEditorCompletionMember[] {
  const byName = new Map(parsed.map((member) => [member.name, member]));
  for (const member of registry) byName.set(member.name, member);
  const order = parsed.map((member) => member.name);
  for (const member of registry) if (!order.includes(member.name)) order.push(member.name);
  return order.map((name) => byName.get(name)!);
}

/**
 * The editor's whole completion vocabulary: the Wren stdlib's classes parsed
 * from their own source, with the registry dictionary's richer app entries
 * (real descriptions, declared verbs) taking precedence over the synthesized
 * app classes the same source carries.
 *
 * Deliberately NOT included: Wren's own core (`System`, `Fiber`, `List`, …),
 * which has no machine-readable source here, and local variables.
 */
export function buildCompletionScope<T extends AppRegistryEntry>(
  apps: Record<string, T>,
  stdlibSource: string,
): CodeEditorCompletionScope {
  const fromApps = buildAppSymbols(apps);
  // Generated classes (VFS, Clipboard) carry their descriptors' typed
  // signatures and descriptions. They enrich the same classes parsed out of
  // the source; a source without them offers none.
  const fromBindings = bindingCompletionSymbols(GENERATED_MODULES.flatMap((m) => m.descriptors));
  const used = new Set<CodeEditorCompletionSymbol>();
  const symbols = parseWrenSymbols(stdlibSource).map((symbol) => {
    const match =
      fromApps.find((app) => app.name === symbol.name && !used.has(app)) ??
      fromBindings.find((b) => b.name === symbol.name);
    if (!match) return symbol;
    used.add(match);
    // Registry verbs carry real descriptions; parsed members keep the
    // Standard Suite forwarders the synthesizer adds to every app class.
    return {
      ...symbol,
      detail: match.detail ?? symbol.detail,
      ...(match.info ? { info: match.info } : {}),
      members: mergeMembers(symbol.members, match.members),
    };
  });
  for (const app of fromApps) if (!used.has(app)) symbols.push(app);
  symbols.sort((a, b) => a.name.localeCompare(b.name));
  return { symbols };
}
