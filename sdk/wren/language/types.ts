// The Wren language service's vocabulary — plain values, no DOM, no fetch.
//
// Every class the service knows is a LangClass, whoever defined it: the Wren
// core (List, Fiber), pc's desktop library (VFS, Dialog), a scriptable app's
// class (Calc), an app's object model (Wrench's Form and Button, Slide's
// Card), or the user's own source. Hover, completion and Go to Definition all
// resolve over the same classes (./service.ts), so the three cannot disagree.

import type { Type } from "../typing/model.ts";

export type { Type };

/** Where something is written. */
export type Definition =
  /** A place in one of the provider's source units, 1-based. */
  | { readonly kind: "source"; readonly unit: string; readonly line: number; readonly col: number }
  /** A class with no user source (core, desktop, app, object model): the
   *  service's generated read-only declaration of it — `declaration()` —
   *  at `member` when there is one. */
  | {
      readonly kind: "declaration";
      readonly className: string;
      readonly member?: string;
      readonly isStatic?: boolean;
    }
  /** Something only the provider can show (Wrench: a control in its form's
   *  designer). `ref` is the provider's own; the service never reads it. */
  | { readonly kind: "provider"; readonly ref: string };

/** One parameter of a method, constructor or block-taking member. */
export interface LangParam {
  readonly name: string;
  /** Its declared type (sdk/wren/typing): a descriptor's whole type —
   *  literals and record keys included — or an annotation's. */
  readonly type?: Type;
  /** A block argument: the type of each value it is called with, by
   *  position (null: unknown) — `onClick {|e| … }`'s `e` is an Event. */
  readonly blockParams?: readonly (Type | null)[];
}

export type LangMemberKind = "method" | "getter" | "setter" | "constructor" | "event" | "constant";

export interface LangMember {
  /** As code names it: `read`, `text`, `text=`, `[]`. */
  readonly name: string;
  readonly kind: LangMemberKind;
  readonly isStatic: boolean;
  /** How the declaration reads: `read(path)`, `count`, `new(seed)`. */
  readonly display: string;
  /** A typed one-liner when the library knows the types:
   *  `read(path: path) → string`. */
  readonly typed?: string;
  readonly description?: string;
  /** What a read or call returns, when known (`Date.now()` → Date). A
   *  constructor always returns an instance of its class. */
  readonly returns?: Type;
  /** What `name(…)` gives back when it differs from reading `name` and is
   *  not the receiver (a property whose setter of the same name returns
   *  something else). */
  readonly callReturns?: Type;
  /** Calling it gives the receiver back (a fluent setter): `b.text("OK")`
   *  is the Button `b` is, whatever class declares `text`. A property
   *  whose fluent setter shares its name still READS as the property. */
  readonly fluent?: boolean;
  /** Its parameters, for a method, constructor or setter (this arity). */
  readonly params?: readonly LangParam[];
  /** A generic method's own type parameters (`map(of U)(fn)`): bound at a
   *  call from what it is given (sdk/wren/typing/infer.ts). */
  readonly typeParams?: readonly { readonly name: string; readonly bound?: Type }[];
  /** Where it is written; a library member's is its declaration. */
  readonly definition?: Definition;
  /** Declared `foreign`: its body is the host's. */
  readonly foreign?: boolean;
  /** Written in source with no result annotation and a body that can only
   *  give back null (`OutlineMember.returnsNothing`): its result is Null
   *  unless it overrides a member that says otherwise (§ 3.9). */
  readonly returnsNothing?: boolean;
  /** Written in source with no result annotation and a one-line `{ expr }`
   *  body: `expr`'s offsets in its definition's unit. Its result is
   *  `expr`'s type when that is certain (§ 3.8). */
  readonly resultExpression?: readonly [number, number];
  /** Marked `#deprecated` (the attribute's text, or ""): still works, but
   *  code should move off it. */
  readonly deprecated?: string;
  /** Reached only from inside its own class (a UserControl's controls,
   *  F15 Decision 6): completion offers it there alone, and a send from
   *  anywhere else is the `private-member` error. */
  readonly private?: true;
}

/** Who defined a class. "project" is another project the program imports
 *  (a Wrench library, F12): written in source like the program's own, but
 *  not the program's. */
export type ClassOrigin = "core" | "desktop" | "app" | "model" | "user" | "project";

/** What Help calls a class's page: `show({ wrenClass })`. */
export interface HelpRef {
  readonly wrenClass: string;
}

export interface LangClass {
  readonly name: string;
  readonly origin: ClassOrigin;
  /** Null for Object; everything else inherits Object when it names none. */
  readonly superclass: string | null;
  /** Its superclass with type arguments, when it passes some on
   *  (`class SortedList(of T) is List(of T)`). */
  readonly superclassType?: Type;
  /** Its type parameters (`Stack(of T)`, a sample's `T as Widget`). */
  readonly typeParams?: readonly { readonly name: string; readonly bound?: Type }[];
  readonly description?: string;
  readonly members: readonly LangMember[];
  /** Help's page for it; none for the user's own classes. */
  readonly help?: HelpRef;
  /** Where it is written: a user class's source; else its declaration. */
  readonly definition?: Definition;
  /** The line a declaration tab's header names: "Wren core library". */
  readonly library?: string;
  /** The module a program imports it from (`import "system/files" for Files`): it is
   *  in scope only where the program imports it. Absent: always in scope. */
  readonly module?: string;
  /** Generated from TypeScript (a desktop binding, an app's verbs, an
   *  object model): its members run on the host. */
  readonly binding?: boolean;
  /** Marked `#deprecated` (the attribute's text, or ""). */
  readonly deprecated?: string;
}

/** One source file the provider's program is made of. */
/** The one notation every type is written in (T7): re-exported here so a
 *  program (Wrench's formula popover) prints a type without reaching the
 *  typing layer. */
export { printType } from "../typing/print.ts";
/** A declared type with type parameters replaced by what they are bound to:
 *  a member's type as a generic class's instance sees it (Wrench's connect
 *  drag reads a Store(of Todo)'s members with it). */
export { substitute } from "../typing/members.ts";

export interface SourceUnit {
  readonly id: string;
  readonly source: string;
  /** The name a hover says it is declared in ("Book", "Contacts.wren"). */
  readonly label?: string;
  /** A scratch unit — a REPL prompt: it sees the program (completion,
   *  hover, signature help and diagnostics work in it), but the program does
   *  not see it: its classes are not the program's, and project-wide
   *  queries (references, rename, `problems()`) leave it out. */
  readonly scratch?: boolean;
  /** A formula unit (a designer's Properties formula, F16 § 11.1): scratch
   *  for what it declares (nothing), but indexed for references and rename
   *  and listed in `problems()`, so renaming a control rewrites it and a
   *  bad formula is a Problem. */
  readonly formula?: boolean;
  /** A module of another project the program imports (a Wrench library,
   *  F12): its classes are that module's — in scope only where the program
   *  imports them, hovered and opened from their source — and it is not the
   *  program's: no diagnostics, references or rename, and project-wide
   *  queries leave it out. */
  readonly imported?: ImportedUnit;
}

/** Where an imported unit comes from. */
export interface ImportedUnit {
  /** The module the program imports it as (the library's absolute path). */
  readonly module: string;
  /** What a hover or a refusal calls it: "the Contacts library". */
  readonly library: string;
}

/** A name visible in a unit beyond Wren's own scoping — a control, `Forms`,
 *  a deck's `G` map. */
export interface LangGlobal {
  readonly name: string;
  /** Its value's type (`ListBox`), or the class it is (`Forms`, static). */
  readonly type?: Type;
  /** A one-line headline for the hover and completion row: `Names: ListBox`. */
  readonly detail?: string;
  readonly description?: string;
  readonly definition?: Definition;
  /** Completion row icon; "object" when absent. */
  readonly kind?: "object" | "class" | "variable";
}

/** One event of one object, and the method the program wires it to
 *  (Wrench: a control's or the form's `handlers:` entry, a menu item's
 *  `handler:`). The wiring is the only thing that makes a method a handler:
 *  a method's name means nothing. */
export interface LangHandler {
  /** The object whose event it is: a control's or menu item's name, or the
   *  program's own word for the unit's own object (Wrench's "Form"). */
  readonly object: string;
  /** The unit's own object (Wrench's form): offered on its class's name. */
  readonly own?: boolean;
  readonly event: string;
  /** The method the event runs, or null: nothing is wired to it yet. */
  readonly method: string | null;
  /** The handler's parameter's type as a stub writes it
   *  (`PressSample(of Button)`), or null when the event passes nothing
   *  typed. */
  readonly sample: string | null;
  /** Parameters the event passes after its value, as a stub writes them
   *  (`item as Todo`, `index as Num` for a Repeater row's control): a
   *  handler may declare any prefix of them. Absent: the value alone. */
  readonly extra?: readonly string[];
  readonly description?: string;
}

/**
 * What an application adds to the Wren language: its program's source files
 * and its runtime's object model. Every method but `units` is optional; a
 * plain script editor supplies only its files.
 *
 * The service calls these on every query (they are cheap reads of the app's
 * current state), so a provider over reactive state needs no invalidation.
 */
export interface LanguageProvider {
  /** The program's own source files. */
  units(): readonly SourceUnit[];
  /** The runtime's object-model classes (Wrench's Form, Button…; Slide's
   *  Card). They win a name clash with a library class. */
  classes?(): readonly LangClass[];
  /** Members the runtime adds to a user class beyond its source. They are
   *  the run class's, so they hide a member of the user's class with the
   *  same name (a diagnostic says so). */
  classMembers?(className: string): readonly LangMember[];
  /** Names visible in `unit` beyond Wren's scoping (module variables the
   *  runtime declares, objects it injects). */
  globals?(unit: string): readonly LangGlobal[];
  /** The class `this` is in `unit`'s top-level code (outside any class):
   *  Slide's card or button. Inside a class body `this` is always that
   *  class. Null or absent: top-level code has no receiver. */
  receiver?(unit: string): string | null;
  /** `unit`'s objects' events and the methods wired to them. */
  handlers?(unit: string): readonly LangHandler[];
  /** The program's own rules for renaming a symbol (Wrench: a control's
   *  name is unique on its form). `name` null asks whether it can be renamed
   *  at all — a symbol the provider defines (a control) can only be renamed
   *  when this says so. A refusal message, or null. */
  checkRename?(symbol: SymbolInfo, name: string | null): string | null;
  /** The program's own checks of one unit, in its vocabulary (Wrench: a
   *  verb nothing answers). Merged with the service's; asked as often as
   *  they are (per edit, for the unit edited). */
  diagnostics?(unit: string): readonly LangDiagnostic[];
  /** Fixes for one of the provider's own diagnostics. */
  codeActions?(unit: string, diagnostic: LangDiagnostic): readonly CodeAction[];
  /** The class a new handler of `unit` goes in (Wrench: the form's).
   *  Absent: the class around the caret. */
  handlerClass?(unit: string): string | null;
  /** What a class of the program is, for a symbol list's icon (Wrench: a
   *  form's class, a module's). */
  classRole?(className: string): "form" | "module" | "usercontrol" | null;
}

/** A resolved name or chain: what hover shows, Go to Definition opens, and
 *  completion offers members of. */
export interface Resolution {
  readonly kind: "local" | "param" | "field" | "member" | "class" | "global" | "this" | "type";
  readonly name: string;
  /** The value's type after this step, when known. */
  readonly type?: Type;
  /** The class and member, for a member. */
  readonly owner?: LangClass;
  readonly member?: LangMember;
  /** The class, for a class name. */
  readonly cls?: LangClass;
  readonly global?: LangGlobal;
  readonly definition?: Definition;
  /** For a name in a type position that is no class (T5d). */
  readonly typeName?: TypeNameInfo;
}

/** A name that exists only in types: a type parameter (`T` of `Stack`), a
 *  record (`Contact`), or one of the notation's own (`Any`, `Int`, …). */
export interface TypeNameInfo {
  readonly kind: "param" | "record" | "builtin";
  /** A type parameter's class, record or member (`Stack`, `map`). */
  readonly owner?: string;
  /** A type parameter's bound. */
  readonly bound?: Type;
  /** A record's fields as written (`name as String, phone as String or Null`). */
  readonly fields?: string;
  /** A built-in name's meaning. */
  readonly description?: string;
}

/** A hover: a headline, the documentation under it, and Help's page. */
export interface HoverDoc {
  readonly text: string;
  readonly detail?: string;
  readonly help?: HelpRef;
}

/** A read-only declaration of a class with no user source ("metadata as
 *  source"): Wren text with its documentation as comments. */
export interface Declaration {
  readonly className: string;
  /** The declaration's unit id: `declarationUnit(className)`. */
  readonly unit: string;
  readonly source: string;
  readonly help?: HelpRef;
  /** The 1-based line of a member's declaration (`static read`, `count`). */
  lineOf(member: string, isStatic?: boolean): number | null;
}

/** A position in a unit, 1-based. */
export interface Position {
  readonly line: number;
  readonly col: number;
}

// ── The symbol index: references and rename (./symbols.ts) ─────────────────

export type SymbolKind =
  | "class"
  | "method"
  | "property"
  | "constructor"
  | "field"
  | "variable"
  | "parameter"
  | "object"
  /** A record or a type parameter: a name that exists only in types. */
  | "type";

/** One named thing the program declares or uses, whoever declared it. */
export interface SymbolInfo {
  /** Stable while the program's declarations stand: `class:Book`,
   *  `member:Book:i:refresh_`, `local:<unit>:<line>:<col>`, `field:…`,
   *  `provider:<ref>` (a control), `ext:…` (the library's). */
  readonly key: string;
  /** As code spells it (a setter's base name: `text`, not `text=`). */
  readonly name: string;
  readonly kind: SymbolKind;
  /** Its class, for a member or field. */
  readonly owner?: string;
  readonly definition?: Definition;
  /** Why it cannot be renamed (the library's, a handler), or null. */
  readonly fixed: string | null;
}

/** One place a symbol is written. Offsets and 1-based line/columns. */
export interface SymbolReference {
  readonly unit: string;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  readonly endCol: number;
  readonly declaration: boolean;
  /** A send whose receiver's class is not known, matched by name only. */
  readonly possible: boolean;
  /** The line's text, for a result list. */
  readonly lineText: string;
}

export interface ReferencesResult {
  readonly symbol: SymbolInfo;
  /** In program order: unit by unit (the provider's order), then by place. */
  readonly references: readonly SymbolReference[];
}

export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  /** The end's line, when it is not `line` (a code action's edit may span
   *  lines; a rename's never does). */
  readonly endLine?: number;
  readonly endCol: number;
  readonly text: string;
}

/** A rename's edits to one unit, with its text before and after. */
export interface UnitEdit {
  readonly unit: string;
  readonly label: string;
  readonly edits: readonly TextEdit[];
  readonly before: string;
  readonly after: string;
}

export type RenamePlan =
  | { readonly ok: false; readonly error: string; readonly symbol?: SymbolInfo }
  | {
      readonly ok: true;
      readonly symbol: SymbolInfo;
      readonly oldName: string;
      readonly newName: string;
      /** The History step's name: "Rename refresh_ → reload". */
      readonly label: string;
      readonly units: readonly UnitEdit[];
      /** Sends by name to a receiver of unknown class that another class
       *  also answers — listed, not renamed. */
      readonly leftAlone: readonly SymbolReference[];
    };

// ── Signature help and document highlight ──────────────────────────────────

/** One way to call a member: its label (`Timers.every(ms: num, fn: Fn) →
 *  TimerHandle`) and where each parameter is written in it. */
export interface SignatureInfo {
  readonly label: string;
  readonly parameters: readonly { readonly start: number; readonly end: number }[];
  readonly documentation?: string;
}

/** The call the caret is inside: every overload (by arity), the one the
 *  arguments written so far match, and the argument being typed. `line` and
 *  `col` are the call's opening parenthesis (1-based). */
export interface SignatureHelp {
  readonly line: number;
  readonly col: number;
  readonly signatures: readonly SignatureInfo[];
  readonly active: number;
  /** -1 when the argument is past the active signature's last parameter. */
  readonly activeParameter: number;
}

/** One occurrence of the symbol under the caret, in the same unit. */
export interface DocumentHighlight {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  readonly endCol: number;
  readonly kind: "declaration" | "write" | "read";
}

// ── Diagnostics (./diagnostics.ts) ─────────────────────────────────────────

export type DiagnosticSeverity = "error" | "warning" | "info";

/** Which rule a diagnostic comes from — slice 5's quick fixes key on it. */
export type DiagnosticCode =
  /** A typed receiver's class has no member by that name. */
  | "unknown-member"
  /** A member only its own class reaches (`LangMember.private`), sent from
   *  outside that class. */
  | "private-member"
  /** A name in a type position that no class, record, type parameter or
   *  built-in type answers. */
  | "unknown-type"
  /** A bare name inside a class that is no local and no member of `this`
   *  (a misspelt or renamed control). */
  | "unknown-name"
  /** A call whose argument count no overload takes, a property called
   *  with parentheses, a method read without them, a read-only property
   *  assigned. */
  | "wrong-arity"
  /** A `var` in a block nothing uses. */
  | "unused-variable"
  /** An event wired to a method the handler class does not declare. */
  | "missing-handler"
  /** A wired method that cannot take its event: more than one parameter,
   *  or a parameter annotated with a class the event's value is not. */
  | "handler-mismatch"
  /** A verb the project declares that no `Verbs` static method answers
   *  (Wrench's rule, Project Properties ▸ Scripting). */
  | "unanswered-verb"
  /** A document format the project exports that nothing answers: no
   *  `Exports` static method, and not one the document is on its own
   *  (Wrench's rule, Project Properties ▸ Document). */
  | "unanswered-export"
  /** A form's control whose type nothing the project has provides: not a
   *  Toolbox control, a UserControl of the project, or one of an imported
   *  library (Wrench's rule, F15). */
  | "unknown-control-type"
  /** A design row whose stored text cannot be read as its colour, font…, so
   *  it is drawn as if it were not set (Wrench's rule). */
  | "unread-value"
  /** A UserControl's getter/setter pair whose setter's parameter is not
   *  annotated with a type a Properties row edits, so a form cannot set it
   *  (Wrench's rule, F15.3). */
  | "unannotated-property"
  /** A UserControl's forwarded property whose control or property is gone
   *  (Wrench's rule, F15.3). */
  | "dangling-forward"
  /** An import of another project that cannot be used: no file there, not
   *  a project, or a name it does not declare (Wrench's rule, F12). */
  | "library-import"
  /** A Properties formula (F16 § 11.2): a cycle through formulas, `↔` on a
   *  formula that is not a cell, or a formula whose certain type does not
   *  fit the row. */
  | "binding-cycle"
  | "not-linkable"
  | "formula-type"
  /** A member hidden by one the runtime adds under its name (a control). */
  | "hidden-member"
  /** A class used where the program imports it from nowhere (its repair:
   *  add the import). */
  | "not-imported"
  /** An `import` of a module that does not exist, or of a name it lacks. */
  | "missing-import"
  /** A member sent to a local whose type may be Null, with no guard before
   *  it (§ 5.2 narrowing). */
  | "possibly-null"
  /** A value that does not fit where it goes: an argument, an annotated
   *  variable or field, a `return` of an annotated member. */
  | "type-mismatch"
  /** A block that declares more parameters than the callee's `Fn(…)`
   *  gives it. */
  | "not-callable"
  /** A parameter, field or public method result with no type (Strict). */
  | "untyped"
  /** A string key a record does not have: a subscript (`c["nmae"]`) or a
   *  map literal where a record is expected. */
  | "unknown-key"
  /** A map literal where a record is expected that lacks a required key. */
  | "missing-key";

/** How much a program's types are checked (design § 5.3): Standard, the
 *  default; Strict (mismatches are errors, possibly-null a warning, and
 *  untyped declarations are reported); Off (no type diagnostics at all —
 *  completion and hover are unchanged). No level blocks a Run. */
export type TypingLevel = "standard" | "strict" | "off";

/** A text that probably is what was meant: replacing the diagnostic's span
 *  with it is the quick fix. */
export interface DiagnosticSuggestion {
  readonly text: string;
}

/** A fix a rule knows how to make beyond replacing its span (offsets in the
 *  unit): what the code actions build their edits from. */
export type DiagnosticRepair =
  /** A class from a module nothing imports: import it. */
  | { readonly kind: "import"; readonly module: string }
  /** A property called with `()`: delete the parentheses. */
  | { readonly kind: "strip-parens"; readonly start: number; readonly end: number }
  /** A method read without them: add `(…)` after the name, with a
   *  placeholder per parameter of the smallest overload. */
  | { readonly kind: "add-parens"; readonly at: number; readonly params: readonly string[] }
  /** A call short of arguments: each overload that takes more, and the
   *  names of the parameters missing, added before its `)`. */
  | {
      readonly kind: "add-args";
      readonly at: number;
      readonly written: number;
      readonly overloads: readonly (readonly string[])[];
    }
  /** An unused `var`: the whole statement, and its value's span (none for
   *  a bare `var x`); `pure` when dropping the value drops no effect. */
  | {
      readonly kind: "unused";
      readonly start: number;
      readonly end: number;
      readonly value: { readonly start: number; readonly end: number } | null;
      readonly pure: boolean;
    }
  /** An event wired to a method nobody wrote: write it, taking the event. */
  | {
      readonly kind: "handler-stub";
      readonly method: string;
      readonly sample: string | null;
      readonly extra?: readonly string[];
    }
  /** Fixes the rule spelled out itself: each a title and the text spans it
   *  replaces (a guard to insert, an annotation to change, a value to wrap). */
  | {
      readonly kind: "edits";
      readonly fixes: readonly {
        readonly title: string;
        readonly spans: readonly {
          readonly start: number;
          readonly end: number;
          readonly text: string;
        }[];
      }[];
    };

/** One problem in one unit: a span on one line, 1-based, end exclusive. */
export interface LangDiagnostic {
  readonly unit: string;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  readonly endCol: number;
  readonly severity: DiagnosticSeverity;
  readonly code: DiagnosticCode;
  readonly message: string;
  readonly suggestions?: readonly DiagnosticSuggestion[];
  readonly repair?: DiagnosticRepair;
}

// ── Code actions (./actions.ts) ────────────────────────────────────────────

/** A span of a unit, 1-based, `from` before `to` (equal: the caret). */
export interface Range {
  readonly from: Position;
  readonly to: Position;
}

/** Something only the app can do (Wrench: add a control to a form). */
export interface CodeActionCommand {
  readonly id: string;
  readonly args: Readonly<Record<string, string>>;
}

/**
 * A quick fix for a diagnostic, or a refactoring at a place. What it does is
 * one of: edits (one named History step, every unit together), a rename (the
 * Rename prompt at a symbol, or straight to `name`), an app command — or
 * edits followed by a rename (Extract Method names its new method).
 */
export interface CodeAction {
  readonly title: string;
  readonly kind: "quickfix" | "refactor";
  /** The problem it fixes. */
  readonly diagnostic?: LangDiagnostic;
  /** The fix to reach for first (Ctrl+. puts it on top). */
  readonly preferred?: boolean;
  /** Rows sharing a group show in one submenu ("Generate Event Handler"). */
  readonly group?: string;
  readonly edit?: { readonly label: string; readonly units: readonly UnitEdit[] };
  readonly rename?: { readonly unit: string; readonly at: Position; readonly name?: string };
  readonly command?: CodeActionCommand;
  /** Where the caret goes once the edits are in (a new handler's body). */
  readonly reveal?: { readonly unit: string; readonly at: Position };
  /** Why it cannot be done here: listed, but not offered (Extract Method
   *  over a `return`). */
  readonly disabled?: string;
}

// ── Symbol search (Go to Symbol) ───────────────────────────────────────────

export type WorkspaceSymbolKind = SymbolKind | "form" | "module" | "usercontrol" | "control";

/** One thing the program declares, for Go to Symbol. */
export interface WorkspaceSymbol {
  readonly name: string;
  readonly kind: WorkspaceSymbolKind;
  /** The class it is in (a member, a field, a control). */
  readonly container?: string;
  /** Where it is written; a control's is its designer. */
  readonly definition: Definition;
  /** The unit it is in, when it has source. */
  readonly unit?: string;
}

// ── Semantic tokens and inlay hints (./semantic.ts, ./hints.ts) ────────────

/** What an identifier is, as the service resolved it. */
export type SemanticTokenType =
  | "class"
  | "method"
  /** A getter, setter or constant. */
  | "property"
  /** `_x`; `__x` carries `static`. */
  | "field"
  | "parameter"
  /** A `var`, a loop variable. */
  | "variable"
  /** Something the provider defines (Wrench's controls). */
  | "object"
  /** A name that exists only in types: a record, a type parameter, `Any`,
   *  `Int`, `FilePath`, `Printable`, `Bytes`. */
  | "type"
  /** An import's module path (`"system/files"`). */
  | "module";

export type SemanticTokenModifier =
  /** Where it is declared. */
  | "declaration"
  /** On the class side: a static member or field, a constructor. */
  | "static"
  /** Not the program's: Wren's core, the desktop library, an app's class. */
  | "library"
  /** The host's: generated from TypeScript, or declared `foreign`. */
  | "binding"
  /** A class the program imports (`import "…" for Files`). */
  | "imported"
  /** Marked `#deprecated`. */
  | "deprecated";

/** One classified identifier: a span on one line, 1-based, end exclusive. */
export interface SemanticToken {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  readonly endCol: number;
  readonly type: SemanticTokenType;
  readonly modifiers: readonly SemanticTokenModifier[];
}

/** Which inlay hints a unit shows. */
export interface InlayHintOptions {
  /** `name:` before an argument, at a call into a known signature. */
  readonly parameters: boolean;
  /** `: Type` after a `var` whose class the service is sure of. */
  readonly types: boolean;
}

/** A label drawn in the text that is not in it: before an argument
 *  (`parameter`, `path:`) or after a variable's name (`type`, `: Date`). */
export interface InlayHint {
  readonly offset: number;
  readonly line: number;
  readonly col: number;
  readonly kind: "parameter" | "type";
  readonly label: string;
  /** What writing the hint into the text inserts at its place: a type
   *  hint's annotation (` as Contact or Null`). */
  readonly insert?: string;
}
