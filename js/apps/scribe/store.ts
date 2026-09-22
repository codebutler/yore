// store.ts — Scribe's pure, headless-importable logic: the Dictionary panel's
// data model (built from js/scripting/dictionary.js — no DOM) and small pure
// helpers (path labels, split-ratio clamping). The VM/REPL/save lifecycle and
// window mounting stay in index.ts, which owns real I/O and the toolkit's
// DOM-free window seams — this module is the part that's cheap to unit-test.

import { listDictionaries, verbSnippet, eventSnippet } from "../../scripting/dictionary.ts";
import type {
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
  CodeEditorDiagnostic,
} from "../../../sdk/gui/toolkit.ts";

export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.85;
export const SPLIT_DEFAULT = 0.6;
export const DICT_MIN_PX = 200;
export const DICT_DEFAULT_PX = 320;

export function clampSplit(r: number): number {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Scribe";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Scribe";
}

// ── App registry shapes this module reads (the scripting-dictionary field of
// js/app-registry.js's APPS map — see js/scripting/dictionary.js's own header
// comment for the full contract) ────────────────────────────────────────

interface TypeSpec {
  readonly type?: string;
  readonly optional?: boolean;
}
interface VerbDecl {
  readonly description?: string;
  readonly args?: Record<string, TypeSpec | string>;
}
interface EventDecl {
  readonly description?: string;
  readonly topic?: string;
  readonly payload?: Record<string, TypeSpec | string>;
}
export interface AppRegistryEntry {
  readonly label?: string;
  readonly icon?: string;
  readonly verbs?: Record<string, VerbDecl>;
  readonly events?: Record<string, EventDecl>;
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
export function buildDictionaryGroups(apps: AppsRegistry): DictGroup[] {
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
export function buildDictionaryTree(apps: AppsRegistry): DictGroup[] {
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
export function parseWrenSymbols(source: string): CodeEditorCompletionSymbol[] {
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
    if (member && !isPrivateWrenName(member.name)) current.members.push(member);
    if (depth === 0) {
      finishSymbol(symbols, current);
      current = null;
    }
  }
  if (current) finishSymbol(symbols, current);
  return symbols.filter((s) => !isPrivateWrenName(s.name));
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
export function buildAppSymbols(apps: AppsRegistry): CodeEditorCompletionSymbol[] {
  const dictionaries = listDictionaries(apps) as DictionaryEntry[];
  return dictionaries.map((app): CodeEditorCompletionSymbol => {
    const members: CodeEditorCompletionMember[] = [];
    for (const [verb, decl] of Object.entries(app.verbs)) {
      members.push({
        name: verb,
        kind: "method",
        detail: decl.description || renderVerbSignature(app.className, verb, decl),
      });
    }
    return {
      name: app.className,
      kind: "class",
      detail: app.label,
      members,
    };
  });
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
export function buildCompletionScope(
  apps: AppsRegistry,
  stdlibSource: string,
): CodeEditorCompletionScope {
  const fromApps = buildAppSymbols(apps);
  const appByName = new Map(fromApps.map((symbol) => [symbol.name, symbol]));
  const merged: CodeEditorCompletionSymbol[] = [];
  const seen = new Set<string>();
  for (const parsed of parseWrenSymbols(stdlibSource)) {
    const dictionary = appByName.get(parsed.name);
    if (!dictionary) {
      merged.push(parsed);
      seen.add(parsed.name);
      continue;
    }
    // Dictionary verbs carry the real descriptions. Parsed members (the
    // standard-suite forwarders the synthesized class also declares) fill
    // in anything the dictionary doesn't name.
    const dictNames = new Set(dictionary.members.map((member) => member.name));
    merged.push({
      ...dictionary,
      members: [
        ...dictionary.members,
        ...parsed.members.filter((member) => !dictNames.has(member.name)),
      ],
    });
    seen.add(parsed.name);
  }
  for (const app of fromApps) {
    if (!seen.has(app.name)) merged.push(app);
  }
  const symbols = merged.sort((a, b) => a.name.localeCompare(b.name));
  return { symbols };
}

// ── Run errors → editor diagnostics (roadmap I1b) ────────────────────────
// Wren reports through the embedder's errorFn, which js/wren/index.ts
// surfaces verbatim as (type, module, line, message) — there is no text to
// re-parse. The three WrenErrorType values are:
//
//   0 COMPILE      module + line + message, one record per error
//   1 RUNTIME      module "" and line -1: the message, with no location yet
//   2 STACK_TRACE  module + line + the FRAME's function name as `message`,
//                  innermost first, following the runtime record
//
// So a compile error maps straight across, while a runtime error has to
// borrow its line from the stack. Every interpret — stdlib bootstrap, the
// REPL, and the editor — compiles into the module "main", so the innermost
// frames of `App.launch(42)` are unqualified stdlib signatures (`raise()`,
// `launch(_)`) with stdlib line numbers. The blamed frame has to be the
// user's own source, not whichever library raised.

export const WREN_ERROR_COMPILE = 0;
export const WREN_ERROR_RUNTIME = 1;
export const WREN_ERROR_STACK_TRACE = 2;

/** One record exactly as `createVM({ onError })` delivers it. */
export interface WrenErrorRecord {
  readonly type: number;
  readonly module: string;
  readonly line: number;
  readonly message: string;
}

/** Class names, member names, and setter spellings (`title=`) from a
 *  completion scope. Wren's stack often drops the class (`launch(_)`, not
 *  `App.launch(_)`), so an unqualified member name is a library frame.
 *  Private helpers are not in the completion scope; `isUserFrame` still
 *  treats an unqualified trailing `_` or `=` as library plumbing. */
export function libraryFrameNames(
  symbols: readonly CodeEditorCompletionSymbol[],
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const symbol of symbols) {
    names.add(symbol.name);
    for (const member of symbol.members) {
      names.add(member.name);
      if (member.detail?.includes("=(")) names.add(`${member.name}=`);
    }
  }
  return names;
}

/** A stack frame belongs to the user's source unless it is library code.
 *  Wren prints `(script)` for the top-level script. A qualified name is
 *  library only when its class is a library class — a user method that
 *  shares a stdlib verb (`Widget.show()`) stays a user frame. An
 *  unqualified name is library when it is a known member, or when it is
 *  private-helper / setter plumbing (`invoke_()`, `title=(_)`) that the
 *  completion scope never lists. */
function isUserFrame(frameName: string, libraryNames: ReadonlySet<string>): boolean {
  if (frameName === "(script)" || frameName.startsWith("(script)")) return true;
  const paren = frameName.indexOf("(");
  const head = (paren >= 0 ? frameName.slice(0, paren) : frameName).trim();
  if (!head) return true;
  const dot = head.lastIndexOf(".");
  if (dot > 0) return !libraryNames.has(head.slice(0, dot));
  if (libraryNames.has(head)) return false;
  if (head.endsWith("_") || head.includes("=")) return false;
  return true;
}

/**
 * Map one Run's error records onto editor diagnostics.
 *
 * `libraryClasses` names the classes and methods whose frames are library
 * code (pass `libraryFrameNames` of the completion scope). A runtime error is
 * attributed to the innermost frame that ISN'T library code, falling back to
 * the outermost frame — never to line 1, which a location-less record would
 * otherwise be clamped to.
 */
export function wrenErrorsToDiagnostics(
  records: readonly WrenErrorRecord[],
  libraryClasses: ReadonlySet<string> = new Set(),
): CodeEditorDiagnostic[] {
  const out: CodeEditorDiagnostic[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!;
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.line > 0) out.push({ line: rec.line, message: rec.message, severity: "error" });
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;

    const frames: WrenErrorRecord[] = [];
    for (let j = i + 1; j < records.length && records[j]!.type === WREN_ERROR_STACK_TRACE; j++) {
      frames.push(records[j]!);
    }
    const blamed =
      frames.find((f) => f.line > 0 && isUserFrame(f.message, libraryClasses)) ??
      frames.filter((f) => f.line > 0).at(-1);
    if (blamed) out.push({ line: blamed.line, message: rec.message, severity: "error" });
  }
  return out;
}

/**
 * Format Wren's error records for the REPL transcript, streaming.
 *
 * A runtime error's record carries no location at all (module "", line -1) —
 * the line lives on the stack frames that follow it. Printing each record as
 * it arrives therefore labelled every runtime error `main:-1:`, so the
 * message is held back until the first frame supplies its line. Compile
 * errors and the frames themselves print straight through.
 *
 * Returns a push/flush pair rather than a whole-list function so the caller
 * can keep interleaving these with the script's own `System.print` output.
 * `flush()` releases a runtime error that never got a frame. Pass `onIdle`
 * and that same release runs on its own when the turn ends, so a bare async
 * failure is not stuck until the next interpret.
 */
export function createWrenErrorPrinter(onIdle?: (lines: readonly string[]) => void): {
  push(record: WrenErrorRecord): string[];
  flush(): string[];
} {
  let pending: string | null = null;
  let idle = false;
  const at = (line: number, message: string) => `main:${line}: ${message}`;
  const releaseIdle = () => {
    idle = false;
    if (!onIdle || pending === null) return;
    const out = [pending];
    pending = null;
    onIdle(out);
  };
  // A runtime record often has no location; the line arrives on a following
  // frame in the same turn. If the turn ends with the message still held —
  // an async failure that never got a frame — hand it to `onIdle`.
  const armIdle = () => {
    if (!onIdle || idle) return;
    idle = true;
    queueMicrotask(releaseIdle);
  };
  return {
    push(record: WrenErrorRecord): string[] {
      if (record.type === WREN_ERROR_RUNTIME) {
        const out = pending ? [pending] : [];
        pending = record.message;
        armIdle();
        return out;
      }
      if (record.type === WREN_ERROR_STACK_TRACE) {
        const frame = at(record.line, record.message);
        if (pending === null) return [frame];
        const out = [at(record.line, pending), frame];
        pending = null;
        return out;
      }
      const out = pending ? [pending] : [];
      pending = null;
      return [...out, at(record.line, record.message)];
    },
    flush(): string[] {
      if (pending === null) return [];
      const out = [pending];
      pending = null;
      return out;
    },
  };
}
