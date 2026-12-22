# Wren — the fork is the source of record

`vendor/wren/` is the Wren VM built as wasm. Scribe, droplets, Slide, net-web
and (later) Wrench run on it through `sdk/wren/`. Same rules as Executor and
Wine:

1. **The `codebutler/wren` fork is the source of record. VM changes go UP to
   the fork.**
2. **Never contact the original upstream.** No issues, PRs, discussions or
   comments on `wren-lang/wren`, and no contact with its authors.

## The fork

- **Source of record: https://github.com/codebutler/wren** (Eric's fork of
  `wren-lang/wren`). `vendor/wren/build.sh` clones it and builds the exact
  commit pinned in `WREN_REF`.
- **Fork-first.** Land VM changes (compiler, interpreter, C API) on a branch
  in the fork, open a PR **within the fork**, merge it once its own test
  suite passes (`make -C projects/make.mac wren_test` +
  `python3 util/test.py`), then bump `WREN_REF` to the merged commit and
  rebuild. Never re-vendor first and patch afterwards.
- **`gh` defaults a fork's PR base to its upstream parent.** Always pass
  `--repo codebutler/wren --base main`, and check the URL it prints is
  `github.com/codebutler/wren/pull/…`.
- **No pc-local VM patches.** There is no `vendor/wren/patches/` and there must
  not be one. `wren.wasm` is build output: never hand-edit it. There is no
  Emscripten JavaScript glue: `sdk/wren/wasm.ts` (below) is the loader.
- **Nothing pc-specific in the fork.** Its C API stays generic and usable by
  any embedder. pc's bridge lives in `vendor/wren/wren_host.c`, which is pc
  source: edit it, then rebuild.

## Where the boundary is

- **Fork (VM):** compiler, interpreter, core library, public C API
  (`wren.h`) — including the debugger surface: `wrenSetLineHook`, the
  compiler-recorded variable names, and the stack/variable inspection calls;
  and `wrenSetInterruptHook`, the safepoint every N loop iterations and calls
  that the watchdog ends runaway scripts from (`docs/wren-watchdog.md`).
  `wrenSetFiberReportsErrors` marks a fiber whose uncaught errors reach the
  error hook and trace even when its caller uses `try`.
  The interpreter loop lives in `src/vm/wren_interpreter.inc` and is compiled
  twice (plain and hooked) so a VM without a hook pays nothing for it.
- **pc bridge (`vendor/wren/wren_host.c`):** the multi-VM table, the
  `__Host.call`/`callBin` foreign bridge, `Callbacks_.reportErrors_` over
  `wrenSetFiberReportsErrors`, watchdog trace deduplication, and `wren_debug_*`
  — breakpoints, stepping, value display — over the fork's API.
- **pc JS (`sdk/wren/`):** `createVM`, the worker backend
  (`docs/wren-workers.md`), the debugger engine/protocol (`debug-engine.ts`,
  `debug-protocol.ts`), and user-line attribution (`source-lines.ts`).
- **pc JS, the editor side:** the source outline (`sdk/wren/outline.ts`), the
  reference parser Help and the language service share
  (`sdk/wren/reference.ts`), and the language service (`sdk/wren/language/`,
  below).

## The language service — one resolver for every Wren editor

Hover docs, completion and Go to Definition in any Wren editor (Wrench's
Code tabs, Scribe, and Slide's button-script editor) come from ONE
resolver, `createWrenLanguageService({ library, provider })` in
`sdk/wren/language/service.ts`, so the three cannot disagree. It is pure and
headless (bun-tested in `service.test.ts`); an app never re-implements name
lookup, and never hand-builds a completion list.

- **The library** (`library.ts`): the Wren core (member lists from the VM's
  own source, like Help), pc's desktop library (stdlib sources + binding
  descriptors, typed returns included) and every scriptable app's class.
  Descriptions are the authored `docs/wren/{core,desktop}/*.md` pages. Load
  it once with `loadWrenLibrary(fetchText, APPS)` (an injected fetch —
  nothing loads at import) and pass `library: () => signal.get()`; queries
  before it lands answer from the program alone. **Types come from
  annotations** (`language/declared.ts`, keyed by Wren signature so each
  overload keeps its own): the core's from `sdk/wren/typing/core.wren`, a
  body-less declaration file the VM never compiles (the members, names and
  docs still come from the VM's source; `typing/core.test.ts` fails when a
  head names a member or superclass the VM does not have), and a library
  module written in Wren from its own source (`std/signal`'s `Signal(of
  T)`). To type a core member, annotate its head in `core.wren`.
- **The provider** (`types.ts` `LanguageProvider`) is what an app adds.
  Every method but `units` is optional, and the service calls them on every
  query (cheap reads of current state — no invalidation):
  - `units()` — the program's source files `{ id, source, label }`. Classes
    in any unit are visible from every unit (Wren's `import … for` names
    resolve through this). A REPL prompt is a unit with `scratch: true`: it
    sees the program (completion, hover, signature help, diagnostics), but
    the program does not see it — its classes are not the program's, and
    references, rename and `problems()` leave it out (Scribe's Console,
    Wrench's Immediate window).
  - `classes()` — the runtime's object model as `LangClass`es (Wrench's
    `Windows`; Slide's Card/Button). Give each `help: { wrenClass }` so Open in
    Help lands on the class's page (Help places it: a core class, the API
    Reference, or App Classes), `superclass` for inheritance (`Button is Widget`), and `returns` on members whose
    class is known (a `text` property → `String`) so chains keep typing. A
    member with no `definition` goes to the class's generated declaration.
  - `classMembers(className)` — members the runtime adds to a USER class.
  - `globals(unit)` — names the runtime injects: `{ name, type, detail,
    description, definition }`. Wrench's controls are module variables of
    their control class; `Windows` is a class-typed global.
  - `receiver(unit)` — the class `this` is in TOP-LEVEL code (Slide: the
    card or button a script belongs to). Bare lowercase names then resolve
    to its members, exactly as inside a class body.
  - An `imported` unit (`{ module, library }`) is a module of another
    project the program imports (a Wrench library, F12): its classes are
    `origin: "project"` — built from source like the program's (hover
    "Declared in", Go to Definition into the unit, return inference), but
    another module's, so `not-imported`, Add Import and completion's import
    edit treat them like a desktop class, and rename refuses them. The unit
    gets no diagnostics, references or problems. Wrench's provider makes
    one per library module (`libraryUnits`) and marks resolver problems on
    the import line (`library-import`); `apps/wrench/library-watch.ts`
    re-resolves when the imports or a library file change.
  - An app's own Wren module (`import "buzz" for Chat`) comes from its
    manifest's `wrenModule` thunk, served to its VMs through `createVM`'s
    `modules` and read by the library into `WrenLibrary.modules` — a
    namespace of its own, so a class there may share a library class's
    name (Buzz's `Chat`, net/chat's): a program means the module's class
    only where it imports it from that module (`appImports`). That
    hand-written module runs only in the app's own VMs. An app's GENERATED
    service (`apps/<id>/wren.ts`, below) is an ordinary generated module
    every VM can import, and needs no manifest field.
  - `handlers(unit)` — the unit's event SLOTS: each object's events
    (`object`, `event`, `own` for the unit's own object — Wrench's form),
    the method the program wires to it (`method`, null for none) and the
    handler parameter's type as a stub writes it (`sample`:
    `PressSample(of Button)`). The wiring is the only thing that makes a
    method a handler (T3, design § 10 ruling 2): nothing reads a method's
    name, and a handler's `e` is typed by its annotation
    (`addContact(e as PressSample(of Button))`), like any parameter.
- **Definitions** are a union: `source` (a unit, line, col), `declaration`
  (a class with no user source — open `service.declaration(className)`, a
  read-only "metadata as source" Wren text with doc comments, whose unit id
  is `declarationUnit(className)` and which the service resolves inside like
  any unit), or `provider` (an opaque `ref` the app shows itself — Wrench
  selects the control in its designer).
- **Completion** stays a closed value: `service.completionScope(unit)` is a
  `CodeEditorCompletionScope` whose symbols carry `lines` (a local's scope,
  `this` per class) and `type` keys into its `types` table; the editor walks
  a dotted chain with `completionMembersAt` (`sdk/platform/renderer/
  code-editor-completion.ts`). Test a provider through that same function.
- **UI wiring** is shared too: `wireCodeLanguage(editor, { service, unit,
  window, goTo, openHelp, values?, moreMenuItems? })` (`moreMenuItems` gives
  fresh `Menu` items) (`sdk/wren/language/
  editor.ts`) hooks a `CodeEditor`'s hover, F12, right-click and completion
  to the service for one unit. The app supplies only where a `Definition`
  goes (`goTo`) and how Help opens; `values` lets a debugger's break-mode
  data tips win over docs. Wrench's provider is
  `apps/wrench/language-provider.ts`; the matrix over its samples is
  `language-provider.test.ts`.
  Scribe's provider is inline in its view (one script unit); Slide's is
  `apps/slide/script-language.ts` (the prelude's `Slide` class + `G`).
  Editors without tabs open declarations with
  `sdk/wren/language/declaration-window.ts` (`goToDefinition`); the view
  itself is `declaration-view.ts`, and the shared library loader and Help
  opener are `desktop.ts`.
- **Debug:** `localStorage["yore.wren.langDebug"]="1"` traces every resolve,
  hover, definition and scope as `[wren-lang]`; Wrench's tab wiring traces
  under `yore.wrench.navDebug` (`[wrench-nav]`).
- **Types** are the type model's `Type` (`sdk/wren/typing/`, T5c): a class
  with type arguments, a union, a literal, a record, a block, a type
  parameter, `Any`. What the resolver asks of one is `sdk/wren/typing/ops.ts`:
  `receiverClasses` (Null dropped; a refinement is its class — `Int` is
  Num, `FilePath` String; a union's alternatives),
  `subscriptElement`/`iterated` (through the ancestors: a
  `SortedList(of Edit)` gives Edit; iterating a Map gives MapEntries),
  `asSeenFrom` (a member's declared type with the owner's type parameters
  replaced by the receiver's arguments: a `PressSample(of Button)`'s
  `source` is a Button) and `label` — the annotation notation itself
  (`typing/print.ts`), less arguments that say nothing (T7). The service's `TypeEnv` reads
  `LangClass.typeParams`/`superclassType` (user classes from the outline,
  generated classes via `classDeclOf`). A union's members are those every
  alternative has; its completion type is keyed by its label.
- **Only what is certain is typed** (§ 3.8, T5b): an annotation; a literal;
  a list or map literal whose every item is certain and of one class; a
  `var` never assigned again; a constructor call; a member's declared type
  (a binding's, an annotation, or an override's, § 3.9); a loop variable
  from its sequence; a block parameter from what the callee passes. A
  field is its declaration line only. An unannotated member's body is read
  in two cases only (`OutlineMember.returnsNothing` / `expressionBody`): a
  block body with no `return` that gives a value is `Null` (Strict does
  not ask for `as Null`), and a one-line `{ expr }` body is `expr`'s type
  when that is certain (a getter `{ _display }` is its field's type).
  Any other body is never read. `Timers.every`'s block gets no argument
  (`t.fn({})`), so `{|t| … }` is untyped by design.
- **A generic's arguments come from the call** (§ 3.4, T6,
  `typing/infer.ts` `unify`/`close`): a constructor's class arguments and a
  generic method's own from each argument's certain type, then a trailing
  one-line block's body (`Signal.new(0)` is `Signal(of Num)`,
  `Signal.computed { n.value.count }` `Computed(of Num)`, `xs.map {|x|
  x.name }` `Sequence(of String)`). A block's parameters come from the
  declared `Fn(…)` the callee takes, seen from the receiver, with the
  method's parameters from the call's other arguments (`reduce(0) {|sum, x|
  … }`). Two disagreeing answers or an `Any` bind nothing, and what is left
  open is its bound or `Any` — a class whose arguments are all `Any` is the
  bare class (`ops.ts` `known`), so a bare `Map`'s entries are `MapEntry`.
  A generic given nothing stays bare (`Stack.new()` is `Stack`). The call
  sites ride the chain walk (`CallSite`: the argument list's and block's
  token spans).
- **One notation (T7):** everything the editor shows is written as a
  program would write it. Hover reads `(variable) words as List(of
  String)` (a class object stays `: class Button`), signature help and a
  member's hover print its head (`language/heads.ts` `memberHead`:
  `find(name as String) as Contact or Null`, `map(of U)(transformation as
  Fn(T) as U) as Sequence(of U)`), a binding's `typed` line and
  `docs/wren/SIGNATURES.md` use the same printer (a parameter without its
  `or Null`: the shorter arity is the absence), and a declaration tab is
  real annotated Wren (`class List(of T) is Sequence(of T) {`, every
  overload its own head). `parameterSpans` reads those labels bracket- and
  quote-aware, skipping a method's `(of U)`.
- **Narrowing (T8, § 5.2)** is `language/narrowing.ts`, pure: a guard
  table per analysis (`guardTable`, cached by `UnitScopes`) of REGIONS where
  one name is narrowed — `if (x == null) return|break|continue|Fiber.abort`
  (also `x == null || …`, and a `{…}` body with an exit of its own) for
  the rest of the block, `if (x != null)` / `if (x is Button)` (and `… &&
  …`) inside, the else of `if (x == null)`, and `x != null && …`, `x ==
  null || …`, `x == null ? a : …`, `x != null ? … : b`. An assignment
  inside the region ends it. `resolveHead` applies it at each use of a
  local or parameter, AFTER the memoized `localType` (one answer per
  declaration); a module variable never narrows (any method may assign it).
- **Checking (T8a):** `possibly-null` (info) is a member sent to a local or
  parameter whose type says `or Null` explicitly, with no guard before it
  and not a name Null answers (`toString`, `type`, `is`); never a module
  variable or field, which nothing can prove non-null. Its fix inserts
  `if (x == null) return` above a statement in a member body.
  `type-mismatch` (warning) checks call arguments (the one overload the
  count picks, a receiver of one class), `var x as T = v`, `x = v` and
  `_f = v` against their annotations (the DECLARED type, never a narrowed
  one), and `return v` in an annotated member (not inside a block
  literal). It settles only what it can: a lone literal token is checked
  as that literal, a String or Num of unknown value fits a union of their
  literals, and Null is possibly-null's (Standard). Fixes: `.toString`
  where a String is wanted and a Num or Bool given, and Change the
  annotation.
- **Levels (T8b, § 5.3):** `createWrenLanguageService({ typing })` →
  Standard (default), Strict (type-mismatch an error, possibly-null a
  warning, and `untyped` reported: a method's parameter, a field, a public
  method's result, each with Add annotation…), Off (no type rules;
  completion and hover unchanged). Scribe and Slide read the desktop's
  `wrenEditorPrefs().typing` (`yore.wren.typeChecking`); a Wrench project
  carries `project.typing` (written only when not Standard, set with
  `setInfo`, so one undo step). Every Wren editor's Code menu has Type
  Checking ▸ Standard/Strict/Off over `wireCodeLanguage({ typing })`
  (default the desktop's). `not-callable` (warning, every level but Off):
  a block declaring more parameters than the callee's `Fn(…)` passes —
  Wren would fail the call — fixed by keeping the first ones.
- **Records (T9a, § 3.5):** `record Contact { name as String, phone as
  String or Null }` in any unit makes `as Contact` a record type — held
  by NAME in signatures (`shallowRecord`, so a unit's cached classes depend
  only on which record names exist), its fields read from the declaration
  where used (`recordFields`; a field whose type may be null is optional).
  A class of the same name wins. `c["name"]` is the field's type (the
  chain walk and `chainParts` keep a plain string key as `[]"name"`); any
  other key gives nothing. `unknown-key` (a string subscript, or a key of
  a map literal where a record is expected — an annotated var,
  assignment, return, or argument, a binding's `t.record` options
  included — with did you mean) and `missing-key` (a required key a map
  literal lacks; Add fills a placeholder by type) are type rules (Strict
  makes unknown-key an error). Keys complete inside `c["…"]` and in a map
  argument (named records' fields filled in, `filledRecords`). **Convert
  map to record** turns `var contact = {"name": "Ada"}` into a `record
  Contact { … }` above the statement (above its class, inside one) and
  annotates the var. Generic records' arguments are not applied yet.
- **The bindings' records (T9b):** every record a binding takes or gives
  is NAMED — its TypeScript interface or alias, a named union's alias, an
  in-place event sample's event class — and generation fails on an
  anonymous object type, a record named like a handle class or a reserved
  type, and one name with two shapes. So give a new option bag an exported
  interface (an `Omit`/`Partial` parameter an alias of its own). A record
  named like a VALUE class is its twin (fields equal; the value may carry
  more optional ones): a value passes where the record is taken, and class
  `X` fits the record `X` (`assign.ts`). The other way round, a Map fits
  a value class that has a twin (`ClassDecl.record`; the library keeps the
  twins in `WrenLibrary.twins`), and a Map literal where one is declared is
  checked by the twin's keys (unknown-key, missing-key): `groups as
  List(of SidebarGroup)` may return literals. A run with Check types
  agrees: the value class's generated `static admits(value)` (the fork's
  `Class.admits`) admits a Map with only the twin's keys and every
  required one (`ValueDesc.record`, `Refs_.admitsRecord_`). The library's `records` map lets
  an annotation name one with no import; hover shows its keys and Go to
  Definition opens its `record` declaration. `build:wren-bindings` writes
  `docs/wren/declarations/<module>.wren` (records, then classes with typed
  heads — the declaration tab's printer, `language/declaration-source.ts`)
  and `--check`s them; `sdk/wren/declarations.test.ts` parses them back and
  holds every type to the descriptors.
- **Run-time checks (T11, § 5.4):** `createVM({ checkAnnotations: true })`
  turns on the fork's `WrenConfiguration.checkAnnotations`: annotated
  method parameters are tested on entry and annotated results at each
  return, and a mismatch aborts the fiber with `TypeError: expected String
  for 'who', got Num`. Only classes in scope where the method compiles are
  tested (`List(of T)` as List, `A or B`); literals, `Any`, records, type
  parameters, refinements, later classes and block parameters are not. A
  test asks the class, `A.admits(value)`: `value is A` unless the class
  defines `static admits(_)` (a value class with a record twin does).
  Wrench turns it on for an IDE run when `project.checkTypes` is set
  (Project Properties ▸ Check types while running in Wrench), never in a
  made app.
- **Known gaps:** a binding's record fields by string when the binding
  returns a Map rather than a record (`Files.list(p)[0]["name"]`), a parameter the runtime does not describe, and a block on several
  lines (its result is its `return`, which is not read); chains through
  them stop. Completion offers the members of a typed chain, never of an
  untyped one.

## Signature help and document highlight (slice 2)

- **Signature help** is `service.signatureHelp(unit, at)`: from the caret,
  back over balanced brackets to the unmatched `(` (a `{` first means a
  block body — none; a `[` resets the comma count), the callee chain before
  it resolved like any chain, and EVERY arity of that member
  (`overloadsOf`, nearest class first — `membersOf` keeps one per name).
  Labels come from `typed` (descriptors), the outline's parameter names
  (user), or a core page's heading (`insert(_,_)` → `insert(index,
  item)`); `LangMember.params` carries them. The active signature is the
  smallest arity ≥ the arguments written (an empty call: the smallest);
  the active parameter is the comma count. A trailing block counts as an
  argument.
- **Document highlight** is `service.documentHighlights(unit, at)` →
  `SymbolIndex.highlights`: the occurrence under the caret, then that one
  unit's occurrences with the same key (plus `send:` namesakes when the
  member is unique), kinds `declaration`, `write`
  (followed by `=`) or `read`. Only that unit's index is brought up to
  date, so a caret move costs microseconds and an edit one unit's re-index.
- **UI** (`wireCodeLanguage`): a typed `(` or `,` asks; while shown, every
  edit and caret move asks again and a null hides it. Escape pushes on the
  keyboard broker while the help is up, so it closes the help and not the
  window or dialog around the editor (Slide's). Highlights run 60 ms after
  the caret rests, and a lone occurrence marks nothing. The editor carries
  both as closed values: `CodeEditor.signatureHelp(value | null)` (a
  toolkit Popover constrained to the editor pane, like completion) and `CodeEditor.highlights(list)` (mark decorations that
  follow edits until replaced).
- **Declaration units** (`decl:Timer`) answer `symbolAt`/`references`/
  `prepareRename`/`rename` for the member on the caret's LINE
  (`declaredSymbolAt`), so Shift+F12 and F2 work in Wrench's declaration
  tabs; library members refuse the rename with why.
- **Debug:** `yore.wren.langDebug` adds `signatureHelp` and
  `documentHighlights` lines (with their ms).

## Diagnostics (slice 4)

`service.diagnostics(unit)` is one unit's problems as `LangDiagnostic`s (a
span on one line, 1-based, a `severity`, a rule `code`, and `suggestions` —
the text that would replace the span, what slice 5's quick fixes apply);
`service.problems()` is every unit's. The rules live in
`sdk/wren/language/diagnostics.ts` over a `DiagnosticsHost` the service hands
in, and read ONE unit: its tokens, `index.occurrencesIn(unit)` (that unit's
index alone brought up to date) and the resolver.

- **Codes:** `unknown-member` (a typed receiver's class lacks the name —
  did you mean), `unknown-name` (a bare lowercase name in a class nothing
  answers: M2's stale control, formerly `unknownSends`), `wrong-arity` (no
  overload takes that many arguments; a property called with `()`; a method
  read without them; a read-only property assigned), `unused-variable` (a
  `var` in a block), `hidden-member` (a user member a provider
  `classMembers` entry hides — they are the run class's and win, and
  `ownMembers` lists them first), `missing-import` (a module that is not
  importable, or a name it lacks), `not-imported` (a library class used
  with no `import` bringing it in — see "Imports" below; a class named in
  an annotation is a use), `missing-handler` (a slot wired to a method the
  `handlerClass` does not declare), `private-member` (a member a provider
  marks `private` — a UserControl's controls — sent from outside its own
  class; completion offers it only inside, F15 Decision 6) and
  `handler-mismatch` (a wired method
  with more than one parameter, or whose parameter's annotated class the
  slot's `sample` is not — an unannotated or union parameter is not
  checked). Compile errors stay the checker's;
  `compileErrorSpan` (`sdk/wren/diagnostics.ts`) turns `Error at 'tok'` into
  a column.
- **A false positive is worse than a miss.** Every query is certain (above):
  a variable assigned more than once and any expression the chain walk
  does not wholly read give no type, so nothing is reported through them,
  and a receiver that is not ONE class (a union) is never checked. A receiver whose class has an ancestor the service
  does not know is never checked (`membersOf` → null), nor is a name any
  DESCENDANT declares on the instance side (`definedBelow`: a `Control` may
  be a Button; `this` in a base class may be a subclass). Arity skips
  variadic members (`call(...)`) and app verbs (they take an args map). A
  bare name the member declares anywhere is never reported. The iterator
  protocol (`iterate`, `iteratorValue`) and attributes are not members.
- **Not reported, on purpose:** parameters (a method's are its signature; a
  block's say what the caller passes — and Wren has no opt-out: `{|_x| }`
  does not compile, `_x` is a field), loop variables, module variables
  (another unit, or Scribe's console after a run, may read them).
- **The gate:** `diagnostics.test.ts` runs every rule over every shipped
  Wrench sample, every Help example that runs and Buzz's seed scripts —
  zero findings, except the four that show a mistake on purpose (listed
  there). A new rule lands only with that test green. Wrench's seeds are
  `apps/wrench/problems.test.ts`.
- **Editors:** `wireCodeLanguage` asks for its unit 300 ms after typing
  rests (and when the library lands, and on `refreshDiagnostics()` — a load
  is no edit), merges `externalDiagnostics` (the compiler's, a Run's) and
  draws both; `problems` is the merged list (a status count), `goToProblem`
  is Alt+F8 / Alt+Shift+F8 (`NEXT_PROBLEM_CHORD`; F8 is the debugger's).
  `createProblemsView` (`problems-view.ts`) is the list: Wrench's Problems
  dock panel (every file, asked again 600 ms after the project is still),
  Scribe's Problems tab; Slide's dialog shows the count only.
- **Debug:** `yore.wren.langDebug` adds a `diagnostics` line per unit (count,
  ms) and `editor goToProblem`.

## Code actions, formatting and Go to Symbol (slice 5)

- **Code actions** are `service.codeActions(unit, { from, to })`
  (`sdk/wren/language/actions.ts`): quick fixes for the diagnostics on the
  range's lines, preferred first, then refactorings. A `CodeAction` is a
  closed value — `edit` (per-unit `UnitEdit`s, one named step; a
  `TextEdit` may now carry `endLine`), `rename` (the Rename prompt at a
  place, or straight to `name` through the app's rename path), `command`
  (`{ id, args }` only the app can do: Wrench's `wrench.addControl`),
  `reveal` (the caret after), `group` (a submenu), `disabled` (listed with
  why). Rules attach a `repair` to their diagnostic (`strip-parens`,
  `add-parens`, `add-args`, `unused`) so the fix never re-derives the rule.
  Fixes: unknown member/name and missing import → the suggestion;
  not-imported → add the import;
  wrong-arity → remove/add parentheses, add missing arguments (named after
  the parameters); unused-variable → remove it when its value is pure, else
  keep the value as a statement (never drop a call); hidden-member → Rename.
  missing-handler → Write the method (typed, with the imports its type
  needs: `sdk/wren/language/type-imports.ts`); handler-mismatch → change
  the annotation to the slot's `sample`. The provider adds its own through
  `LanguageProvider.codeActions(unit, diagnostic)`. Refactorings: **Extract
  Method** (whole statements or one expression inside a member; outer
  locals it reads become parameters, one declared-inside local used after
  is returned; refuses `return`, `super`, a `break`/`continue` leaving it,
  an assignment to an outer local, two results; top-level code becomes a
  `Fn` declared where the code was), **Generate Event Handler** (on an
  object's name, or the `handlerClass`'s name for `own` slots: an unwired
  slot is `NEW_HANDLER_COMMAND`, the app's to wire and write — Wrench's
  view runs it through its double-click path; a wired slot whose method is
  not written gets the method, via `sdk/wren/members.ts`'s `ensureMember`
  and `handlerParams`), **Add Import** (a class an
  importable module defines — `IMPORTABLE_MODULES` in `sdk/wren/reference.ts`:
  every generated module, `random`/`meta`, the hand-written library
  modules — and no import brings in).
  `service.fixableLines(unit, diagnostics)` are the lightbulb lines.
- **The formatter** (`sdk/wren/format.ts`, `formatWren` / `formatEdits`) never
  adds, moves or joins a line break (Wren's statements end at one): indent
  two spaces per line that opens brackets, continuation lines one level
  deeper (or their own deeper alignment), intra-line spacing, at most one
  blank line, trailing space trimmed. Strings, comments' text and attribute
  lines pass through. It re-tokenizes its output (`tokenize(source, {
  trivia: true })`) and returns the source unchanged when anything but
  layout would change. `format.test.ts` holds every shipped Wren text to
  idempotence, the same tokens and the same compile result on the real VM
  (also after stripping every indent), and prints the churn. `formatEdits`
  gives per-line minimal edits (a range formats only its lines).
- **Symbols**: `service.workspaceSymbols()` / `documentSymbols(unit)` —
  classes (`provider.classRole` says form/module), members, fields, module
  variables, provider controls. `symbolPalette` (`editor.ts`) shows them in
  the toolkit's `openQuickOpen`.
- **Editors** (`wireCodeLanguage`): lightbulbs (`CodeEditor.codeActions`),
  the actions menu (lightbulb click, `showCodeActions`, right-click Quick
  Fix / Refactor…), `formatDocument` / `formatSelection`, `goToSymbol`,
  `save` (formats first when `formatOnSave` is on), `commandMenuItems()`
  for a Code submenu. Keys are `sdk/wren/language/keys.ts`
  (`codeKeyCommand`, matched on the physical key: ⌥⇧F types "Ï"): Scribe
  and Slide call `handleKey` from their editor's key strokes; Wrench maps
  them in `wrenchKeyCommand`. Edits go through `opts.applyEdits` when the
  app has one (Wrench: the shared text's named step in a session).
- **Prompts** (a REPL command line on a scratch unit — Scribe's Console,
  Wrench's Immediate) pass `commandLine: true`: quick fixes only (Ctrl+.
  and right-click ▸ Quick Fix…), and Go to Symbol in Project. No lightbulb
  gutter beside a one-line prompt, no refactorings (Extract Method has no
  member to extract into), no formatting and no Go to Symbol in File —
  Shift+Alt+F and Ctrl+Shift+O are swallowed there so they never act on
  the Code tab behind. The app binds `handleKey` on the prompt editor's own
  key strokes, which run before Wrench's window keymap.
- **Debug:** `yore.wren.langDebug` adds `codeActions` (titles, ms),
  `editor codeAction`, `editor format`, `editor goToSymbol`.
- **Gaps:** `Ctrl+T` is the browser's new tab outside an installed app (the
  menu row always works); a compile error (`Variable is used but not
  defined`) has no lightbulb — Add Import is offered at the caret instead.

## Semantic colouring and inlay hints (slice 6)

- **Semantic tokens** are `service.semanticTokens(unit)`
  (`sdk/wren/language/semantic.ts`): every identifier the symbol index
  resolved, classified by its KEY and the class it names — never by
  re-tokenizing or a second resolver. Types: `class`, `method` (a
  constructor is a static method), `property` (getter, setter, constant),
  `field` (`__x` carries `static`), `parameter`, `variable`, `object` (a
  provider's control), `module` (an import's path string). Modifiers:
  `declaration`, `static`, `library` (not the program's), `binding` (a
  generated class — `LangClass.binding` — or a `foreign` member), `imported`
  (a class with a `module`), `deprecated`. A `send:` the index could not
  resolve gets NO token: the syntax colour stands rather than a guess. So a
  local named like a class reads as a local, and an imported binding (dotted
  underline) differs from the program's class.
- **`#deprecated`** (or `#deprecated = "Use load"`) above a class or member
  is Wren's own attribute syntax: the outline carries attributes
  (`OutlineMember.attributes`, `OutlineClass.attributes` — they were parsed
  as bogus members before), `LangMember`/`LangClass.deprecated` hold the
  text, hover says it, and every use is struck through. The binding
  generator has no `@deprecated` yet: nothing generated is deprecated, so
  add it with the first binding that is.
- **Inlay hints** are `service.inlayHints(unit, { parameters, types })`
  (`sdk/wren/language/hints.ts`), on the STRICT query diagnostics use:
  parameter names before arguments at calls into a known signature, and a
  `var`'s (or `for` variable's) class after its name. Left out, on purpose
  (each read as noise on the shipped samples): an argument already spelled
  like the parameter (a variable, `_field`, `r.height`, `a[0]`,
  `item["cents"]`), a one-argument call unless the argument is a bare
  `true`/`false`/`null`/number, an unnamed parameter (a core `_`), a block
  or map literal argument, a counting loop's variable, and a type the line
  spells (`Contact.new(…)`, a literal).
- **UI** (`wireCodeLanguage`): both are asked in their own task right after
  the diagnostics (300 ms after typing rests); between asks the marks and
  hints follow the edits. A prompt gets colours, never hints. Three
  desktop-wide toggles (`sdk/wren/language/editor-prefs.ts`, localStorage
  `yore.wren.semanticColors` / `inlayParameterNames` / `inlayTypes`, all on
  by default) are checkable rows in the Code menu of every Wren editor; a
  toggle reaches open editors at once.
- **Palette** (`code-editor-vendor.ts`): seven colour tokens cannot give nine
  kinds nine hues, so hue carries the four that matter most — class/module
  (accent+danger), method (warn), field (share), property/control (accent,
  close to the foreground in the dark theme) — and style carries the rest:
  italic for parameters and the class side, heavier declarations, a dotted
  underline for the host's, a line through deprecated. Locals keep the
  foreground.
- **Perf:** a 2000-line unit re-indexes in ~20 ms after an edit, classifies
  in ~2 ms and hints in ~8 ms; typing in Scribe on it shows no long task
  (the base was ~3.3 s a keystroke — see the blog post of this slice for
  the kernel and outline fixes that made it so). `semantic.test.ts` carries
  the check.
- **Debug:** `yore.wren.langDebug` adds `semanticTokens` and `inlayHints`
  lines (count, ms).

## The symbol index — references, rename, and what comes next

Find All References and Rename Symbol (and the later LSP-parity slices:
signature help, document highlight, diagnostics and semantic colouring) stand
on ONE project-wide index, `sdk/wren/language/symbols.ts`, built from the
service's own resolver (an `IndexHost` it hands in), so references can never
disagree with hover or Go to Definition. Query it through the service:
`symbolAt`, `references`, `prepareRename`, `rename(unit, at, name)`, and the
key-based `referencesOf(symbol)` / `renameSymbol(symbol, name)` a designer
uses (a control no code mentions yet still has a plan). A rename is a
`RenamePlan` — per-unit `TextEdit`s with before/after text — and nothing is
applied by the service.

- **Symbol keys** (`SymbolInfo.key`): `class:Book`; `member:<Root>:i|s:<name>`
  keyed by the TOPMOST program class declaring it, so an override is the same
  symbol and a getter/setter pair and every arity are one; `field:` and
  `local:` at their declaration; `provider:<ref>` for what the provider
  defines (Wrench's controls, `control:<form>:<id>`); `ext:…` for the
  library's (found, never renamed). An object-model member whose definition
  is a program declaration (Wrench's `Windows.Book`) IS that declaration's
  symbol.
- **Sends of unknown receivers** (`list[0].refresh_()`, an untyped
  parameter) are `send:<name>` occurrences: counted as references of — and
  renamed with — the one program member with that name when no other class
  (program, provider or library) answers it; otherwise listed as left alone.
- **Handlers are methods** (T3): renamed and referenced like any method.
  Renaming a control renames none of them; renaming a wired method carries
  its wiring along (Wrench's `refactor.ts` designer half, `repointHandlers`).
- **Provider rules:** `LanguageProvider.checkRename(symbol, name | null)`
  speaks first (M2's control/form/module name rules in Wrench's
  `wrenchRenameRule`); `null` asks whether a provider symbol is renamable at
  all — without the hook, provider symbols are fixed.
- **Interpolation** (`"%(count) items"`) is re-tokenized, so names inside it
  are ordinary occurrences.
- **Incremental:** a unit is re-indexed when its own text changes, or when
  the program's DECLARATIONS change anywhere (the "world" signature: class
  and member heads, getter bodies, provider classes/controls/globals/
  handlers, the library). Typing in a method body re-indexes one unit;
  nothing runs per keystroke. `symbols.test.ts` and Wrench's
  `references.test.ts` carry the perf checks (asserted only off CI);
  `indexStats.reindexed` counts re-indexes.
- **Applying a plan** is the app's: `CodeEditor.applyEdits(edits, label)`
  lands one unit's edits as ONE named undo step with the caret, bookmarks and
  breakpoints following (`editorEdits` in `sdk/wren/language/edits.ts`
  converts). Scribe and Slide apply their one unit; Wrench's engine
  (`apps/wrench/refactor.ts`) applies every file plus the designer's half
  and is the ONLY rename path in a project — (Name), the Outline's and
  Explorer's F2 and a command's or popup's Name (Text edits that carry
  the name along included) go through it via `ProjectStore.setRenameEngine`.
- **One undo across files:** `sdk/lib/history/linked.ts` links the step each
  history got; `wrap(h)` moves the group from the window's Undo/History
  panel, and every member is subscribed, so a code editor's own ⌘Z (which
  runs before the window sees the key) brings the rest along on a
  microtask. Files with no open editor join by value (restored only while
  they still hold what the rename left). Code members move before the form
  model (`order`), because the model's restore re-runs followNames.
- **UI** (`sdk/wren/language/refactor-view.ts`, wired by `wireCodeLanguage`'s
  `showReferences`/`rename` options): the Rename prompt pushes its own
  keyboard-broker handler so Enter/Escape are its own above a dialog's
  Enter-is-OK; `createReferencesView` is the grouped list (Wrench's
  References dock panel, Scribe's References tab) and `referencesPopover`
  the dialog-sized one (Slide). Keys: `FIND_REFERENCES_CHORD` (Shift+F12)
  and `RENAME_SYMBOL_CHORD` (F2) from `editor.ts`; no toolbar buttons.
- **Debug:** `yore.wren.langDebug` (`references`/`rename` lines),
  `yore.wrench.renameDebug` (`[wrench-rename]`), `yore.history.linkDebug`
  (`[linked-history]`).
- **Keeping up:** `createReferencesView({ query })` re-asks a shown list
  (`referencesOf`) 150 ms after `programChanged()` — Wrench calls it on every
  project change, Scribe on every edit — so rows follow edits and undos; a
  symbol that is gone empties the list with a note. A linked undo that must
  leave a member alone (edited since) reports it through
  `createLinkedSteps({ onSkipped })`; Wrench shows a notification.
- **Gaps (slice 1):** a rename's undo in a YoreLink session is this peer's
  per-file undo, linked the same way, but a closed file's share is
  restored by value (a new edit the others receive); sends through an untyped
  chain are matched by name only; string keys (`G["n"]`) and `Windows` members
  by string are not symbols.

## Rebuilding

Needs `emcc`. On macOS with Homebrew's emscripten, the bundled cache dir is
read-only; point `EM_CACHE` at a writable **real** path (not a `/tmp` symlink:
the system-library build computes relative paths from it):

```sh
EM_CACHE=/private/tmp/emcache bash vendor/wren/build.sh
```

`WREN_SRC=/path/to/fork-checkout` builds a local checkout while iterating on
a fork branch; commit only artifacts built from a merged fork commit.
Afterwards run `bun test sdk/wren apps/scribe`, and measure the hook's cost
with `bun scripts/bench-wren-hook.mjs <baseline wren.wasm>` when the
interpreter changed.

## The loader — typed TypeScript, no glue

`vendor/wren/build.sh` links `wren.wasm` as a standalone reactor
(`-sSTANDALONE_WASM`, `_initialize` runs its constructors) and vendors
nothing else. `sdk/wren/wasm.ts` (`loadWren(host, callbacks)`) instantiates
it and implements its imports in strict TypeScript, so the same code runs in
a page, a worker, Bun and a scriptc executable on Wasmtime:

- **Imports:** wren_host.c's host functions are plain wasm imports
  (`HOST_IMPORT(name)` = `import_module("env")`, `import_name(name)`), never
  `EM_JS` bodies; WASI `clock_time_get`; `emscripten_notify_memory_growth`,
  after which the heap views are taken again. `sdk/wren/wasm.test.ts` pins
  the exact import list: a rebuild that adds one fails there.
- **Asyncify:** only `env.host_call` and `env.host_call_bin` may suspend
  (build.sh's `ASYNCIFY_IMPORTS`). A new suspending import goes in that list
  AND gets the loader's `REWINDING` check; a synchronous one must never
  return a promise. `WrenWasm.interpret` is the one call that may suspend,
  one at a time per module (main.ts's `enqueue`).
- **Where the module comes from** is the realm's wasm host
  (`sdk/platform/wasm.ts`, `bindWasmHost`): the page (`shell/bootstrap-wasm.ts`),
  each Wren worker entry (`vm-worker.ts`, `compile-worker.ts`), the native
  desktop and `bun test`'s preload bind the engine's own WebAssembly
  (`engine-wasm.ts`, streaming in the browser); a scriptc executable binds
  `wasm-api.ts`'s Module and Instance over Wasmtime. An unbound realm throws.

## Type annotations (fork grammar, T1)

The fork's compiler parses optional type annotations and erases them
(`blog/2026-09-29-a-type-you-can-read.md`, codebutler/wren#11):
`as` after a parameter, a signature (return), `var`, a `for` variable, a
block parameter or a `_field`/`__field` line in a class body; types `A or B`,
`List(of T)`, `Fn(T) as U`, `"literal"`, `1` (a number literal, codebutler/wren#12), `(T)`; type parameters `(of T, V as
Bound)` after a class's, a record's or a method's name (`map(of U)(fn)`); and
`record Name { field as Type }`. An annotated program compiles to exactly the
unannotated one, debug information included (the fork's
`test/api/annotations` compares whole `ObjFn` trees). `of`, `or`, `record`
and `Fn` stay ordinary names outside a type.

pc reads the grammar (T2) without consuming types yet: `sdk/wren/outline.ts`
has `typeEnd`/`TypeSpan` (the one token-level type reader), and outlines
typed `parameters` (`params` stays the names), `returns`, `typeParams` on
members, classes and records, a class's `superclassType` and declared
`fields`, and top-level `records`. `scopes.ts` keeps each local's and
field's `annotation` as written and lists `typeWords` (`of`/`or`/`record`
and a record's field names), which the symbol index skips like attributes,
so no rule reads them as names. `reference.ts` reads annotated heads by
their names, inlay type hints skip annotated names, and the CodeMirror
tokenizer colours the contextual words.

Every annotation is a type (T5a): a parameter, a method's or getter's
result, a `var`, a field's declaration line, a block parameter and a loop
variable. An annotation answers before anything is inferred, and before
the strict query's reassignment check, so an annotated `var` assigned
again keeps its type in diagnostics and hints. An unannotated override
takes the overridden member's (same name, side and arity) parameter and
result types (§ 3.9). An annotation's type is exactly its parse, with the
class's and the member's type parameters in scope (`types` above).
Declared types are in the symbol index's world signature, so editing one
re-indexes the units that depend on it.

## Imports — nothing but the core is in scope

A Wren program sees only Wren's core, the bootstrap (`Ensure`, `Error`,
`ArgumentError`, `Runtime`, `Droplet` — a droplet's `class Main is
Droplet`, required, decision 10.10; plus `Host` and `_`-suffixed plumbing such as
the JSON engine `JSON_`), and what it imports. Every other Desktop Library
class — `JSON` included (`import "std/json" for JSON`, sdk/std/json.wren) — is
reached with `import`, in Scribe, droplets, Slide and Wrench alike (Wrench's
old implicit prelude of desktop classes is gone):

```wren
import "system/files" for Files
import "system/dialog" for Dialog
import "system/scripting/apps" for Apps, AppWindow
```

The VM loads a module lazily on its first `import` (`wren_host.c`'s
`loadModuleFn` → the per-VM modules map `createVM({ modules })` carries;
`loadStdlibModules()` builds it). A top-level import may repeat (the fork's
provenance check), so two modules can both import `vfs`.

The language service keeps imports cheap to write: completion offers
classes not yet imported and adds the import line when one is accepted
(`CodeEditorCompletionSymbol.additionalEdits`); a use without an import is
the `not-imported` diagnostic, whose quick fix adds it; Add Import is on the
right-click menu. The import helpers are `sdk/wren/language/imports.ts`.
Help's API Reference pages open with the import line, in Wren or
TypeScript (the reader's choice): every public module is one page that
documents both languages, built from the TypeScript source and the
generator's IR by `scripts/help-reference.ts` (see `apps/help/reference.ts`).
A member only one language has is shown with a note, never dropped;
`apps/help/reference.test.ts` fails when a generated Wren signature is
missing from the catalog. A TypeScript module whose Wren face is hand-written
(`sdk/std/signal.ts` ↔ `signal.wren`) is joined through `HAND_WRITTEN_TWINS`
in `sdk/wren/reference.ts`. `Runtime.modules` lists
what a program may import.

## Wren mirrors the TypeScript tree

A generated class is imported from the path of the TypeScript file it was
generated from, a leading `sdk/` and a trailing `/index` dropped:

| TypeScript | Wren |
|---|---|
| `sdk/std/time.ts` | `import "std/time" for Time, Date` |
| `sdk/system/files.ts` | `import "system/files" for Files` |
| `sdk/system/prefs.ts` | `import "system/prefs" for Prefs` |
| `sdk/system/scripting/bus.ts` | `import "system/scripting/bus" for Bus, Subscription` |
| `sdk/std/json.wren` (hand-written) | `import "std/json" for JSON` |

There is no module table and no module tag: `wrenModulePath` in
`sdk/wren/gen/module-path.ts` is the whole rule, and `wrenServiceName` beside
it names a module's service class after the file's basename in PascalCase
(`file-picker.ts` → `FilePicker`). A class is named by the basename and nothing
else (`files.ts` → `Files`, `timers.ts` → `Timers`); `@wren-service <Name>`
exists for a brand the basename cannot spell — `yorenet.ts` → `YoreNet` and
`yorelink.ts` → `YoreLink` are the modules that use it. Both are
table-tested in `sdk/wren/gen/gen.test.ts`, so moving TypeScript files (the
#1123 reorg) is a data change: the classes follow their files. The
hand-written library modules follow the same rule by their own path
(`sdk/wren/stdlib/folder-action.wren` → `"wren/stdlib/folder-action"`), and
`"apps"` holds the scriptable apps' generated classes.

**An app's own service** is the one module outside `sdk/`:
`apps/<id>/wren.ts`, with a file-level `@wren-service <Class>`, is the module
`<id>` (`apps/atlas/wren.ts` → `import "atlas" for Atlas`; no other file under
`apps/` names a module). It is generated into `sdk/wren/generated/apps/<id>/`,
never into the app, and joins `GENERATED_MODULES`/`GENERATED_BINDINGS` like any
module, so every VM's module map, the language library, Help (its "App
services" area) and SIGNATURES.md list it. Every other rule (types, records,
bus properties, tags, docs, examples) is the same, with these differences:

- **The adapter never imports the app** (`sdk/` may not import `apps/`, even
  `import type`). The app's `create()` instance publishes `wrenService`: the
  members `wren.ts` exports. The generator reads `apps/<id>/index.ts` and
  fails when `create()`'s instance has no `wrenService`, lacks a member, or
  has one not assignable to the export (let `create()` return its own type;
  `: AppInstance` hides it). The adapter calls
  `appWrenService(id, member, caller)` (`sdk/system/scripting/internal/
  app-service.ts`) and then the member.
- **Every call (a bus property's read and subscription included) asks for
  the calling program's permission**, the same "Allow scripts to control
  <App>?" that `Apps.tell` asks, through the one per-caller gate
  (`scripting/internal/app-control.ts`), so a "Once" covers both. The app's
  own trust never stands in for the program calling it. Then a function's
  call loads the app's instance. An app not installed is `UNKNOWN_APP`; a
  refusal is `PERMISSION_DENIED` and the app is never loaded.
- **A bus property never loads the app.** It is declared
  `property("<topic>", <literal>)` (the generator refuses anything else),
  and the adapter opens that topic's cell itself (`sdk/system/bus.ts`: the
  first caller wins), so a read or an `on<X>Change` works whether or not
  the app runs; `wrenService` publishes functions only. A subscription
  delivers each change only while the caller is still allowed
  (`appStillAllowed`), so a later Never stops it.
- **Data only, and no handles:** parameters and results are values,
  records, scalars, lists and maps of them, and blocks. A handle class (an
  SDK one included: a `Room`, a `Session`, a `Window`, a widget) is refused,
  since it would hand the script an object the app made with its own trust,
  never gated again; so is any caller context but the caller's
  `AbortSignal`. A class declared in the app, a named union of object types
  or a self-referential record declared there, and `@wren-thread vm` are
  refused too, since each needs the app's module. Use interfaces.
- **The name must be free:** not another module's path, not `apps`, `main`,
  `meta` or `random`, and not an app whose manifest has a hand-written
  `wrenModule` (Buzz keeps its own). A `worker:` app is refused: the page
  cannot reach its instance.

The fixture app is `sdk/wren/gen/fixtures/apps/demo/` (the real build skips
`fixtures/`); `gen.test.ts` and `modules.test.ts` generate it into a throwaway
tree and run it.

A generated class's name is global, whatever its module: the binding runtime
registers every class by its bare name (`Refs_.registerClass`,
`ClassModules_`), so generation fails when two modules would generate classes
of one name (`gui/styled-text`'s `Run` and a second `Run`). Rename one.

## The runtime keeps no per-widget code

The Wren runtime, the bindings generator and Wrench (`sdk/wren/runtime/`,
`sdk/wren/gen/`, `sdk/wren/bindings/`, `apps/wrench/`) never branch on a
widget or a tray kind. What one can do is DECLARED on it — `@wren-*` tags on
the TypeScript class (below), `#tray…` attributes on a Wren library class —
and the runtime reads the declarations. A new widget or kind that needs
something new gets a new tag or attribute, never an `if`, a `case`, a table
keyed by its name or a `Wrench<Name>_` bridge class.

**Gate:** `scripts/check-wren-runtime-widget-names.mjs`, run by
`bun run typecheck`, no ledger. Its names are every generated designer
control and tray kind/class (`sdk/wren/generated/designer`,
`sdk/wren/generated/tray`), not a list of its own. It flags a name used to
decide or look up — compared, a `case`, a list/Set element, an index, an
object key, `.has/.get/.startsWith/…("X")`, a literal type, a constant,
enum value or parameter default holding one, `instanceof X`,
`Wrench<Name>…_` — and, in the Wren the runtime emits, `is X` and `== "X"`.
It also flags one widget's OWN member read off a control by name: every
designer row key the generated `Widget` class does not have (`direction`,
`rowsSelectable`, `flow`, `iconName`…; a Widget row like `font` or `gap` is
everyone's) as `x.props.K`, `x.binds?.K`, `props["K"]`, or compared with a
row key (`key === "gridRowSizes"`). The widget declares which of its rows
plays the part (`@wren-template across=/picks=`, `@wren-container flow=`,
`@wren-design format=`) and the runtime reads the row the declaration
names. A member read through a getter taking its name
(`instance.get(key)`) is not caught; review it by eye.
A name as a property value or call argument (`label: "Text"`, template seed
data) is data and passes; comments and `*.test.ts` are skipped. A use that
is not per-widget handling carries `// wren-name-ok: <why>` on its line or
the line above (a Wren comment inside emitted Wren works too): std/signal's
`Signal`/`Computed` read as the reactive core a binding follows, a reserved
global, an event that shares a widget's name. A marker needs its reason and
must cover a hit. Wrench asks whether a type is a cell through
`apps/wrench/cell-type.ts` (`heldType`, `isCell`), the one marked place
there, rather than comparing class names at each site.

## Bindings — generated from the TypeScript

Every Wren class a script calls into on the host is **generated from the
TypeScript source** by `bun run build:wren-bindings`
(`scripts/build-wren-bindings.mjs`, on the TypeScript 6 API via
`typescript-api`). There are no hand-written descriptors, host adapters or
per-API Wren wrappers, and no side tables: the TypeScript types plus JSDoc
`@wren-*` tags settle everything, and anything the generator cannot place is
an error naming the declaration — never a guess. See
`blog/2026-09-24-wren-bindings-generated.md`.

The output is committed, one file per Wren class, under
`sdk/wren/generated/<module>/` (`<Class>.ts` descriptors, `host.ts` typed
adapters that call the real TypeScript, `index.ts`), plus the root
`index.ts` (`GENERATED_MODULES`) / `host.ts` (`GENERATED_BINDINGS`) and
`docs/wren/SIGNATURES.md`. `bun run typecheck` runs
`build-wren-bindings --check`, which fails when the tree is stale, has a
left-over file, or the generator errors. After a merge to `main` or
`wrench-integration`, `regenerate-wren-bindings.yml` pushes a
`chore: regenerate wren bindings` commit when two merged PRs left it stale.

**One public API: TypeScript visibility decides, not tags.** A TypeScript
app and a Wren script see exactly the same public API. Everything a
`@wren-service` module exports is generated; what Wren must not see is made
non-public in TypeScript itself:

- **System-made handles** (an AppWindow, a bus Subscription, a TimerHandle, a
  Notification) get a `private constructor`. The owning module creates them
  through a maker assigned in the class's `static {}` block — the only code
  that may call a private constructor:
  ```ts
  let timer: (ms: number, repeat: boolean, fn: () => void) => TimerHandle;
  export class TimerHandle {
    static {
      timer = (ms, repeat, fn) => new TimerHandle(ms, repeat, fn);
    }
    private constructor(ms: number, repeat: boolean, fn: () => void) { … }
  }
  ```
  The generator omits private and protected members, a private
  constructor included.
- **No TypeScript-only public helpers.** A convenience a TypeScript app can
  import from a service module is exposed to Wren too, or it is deleted and
  its callers fixed.
- **Plumbing and boot code live under an `internal/` directory**, which the
  generator never reads as a module (`scripts/check-public-imports.mjs`
  keeps apps out of it too). A re-export of another PUBLIC module
  (`export { x } from "./y.ts"`) is not a member of the re-exporting
  service, so nothing is generated twice. A re-export from `internal/` IS:
  one public file assembles a class from several internal files
  (`files.ts` re-exporting `files/internal/entries.ts`'s `Entry` makes it
  `import "system/files" for Entry`). A class under `internal/` that a
  member's type reaches without any public re-export fails generation.
- **`@wren-hidden` is for approved exceptions only**: something truly
  inexpressible in Wren, or an API Eric has ruled scripts must not have.
  Each one says why in its tag text. A new one needs Eric's approval. **None
  are in the tree today**, and none is approved: the later ones went the
  same way (a designer's `designMode` became an internal accessor;
  DocumentLayout's `pane`, `tabMenuItems` and `windowHost` became
  `onPaneNeeded`, `onTabMenu` and `onTearOff`, so a Wren program tears tabs
  off too). G0's 17 were each resolved with visibility
  instead: secrets (the identity's keys, `setPref`) and system-only
  plumbing (`vfs.mount`, `pickPath`) moved under `internal/`; a Blob field
  left the public record type (`readBlob` reads bytes); shapes a script
  could not call were redesigned for both languages (notification actions
  as labels + `onAction(label)`, `time.now()` as epoch ms); TypeScript-only
  conveniences were deleted (`dialogsFor`, `textFieldDialog`). An API whose
  argument is a widget tree (`customDialog`) lives in a public module that
  is not a `@wren-service` (`sdk/system/dialog/custom.ts`) until G1 brings
  the toolkit to Wren. Reach for those moves before a tag.

**Expose something to Wren:**

1. Give the module a file-level JSDoc with `@wren-service` (plus the
   module's overview and an `@example`). Its exported functions and
   literal constants become static members of the service class; its
   exported classes become generated classes (below).
2. Document every exported member with JSDoc: the first sentence is the
   one-line description (required: a member without one fails generation),
   then prose, then `@example` fences with ```` ```wren ```` (run by
   `apps/help/wren-examples.test.ts`: `//>` expected output). Examples
   `import` what they use. Give the most-used members a TypeScript example
   too, as a SEPARATE `@example` tag with a ```` ```ts ```` fence: Help's
   API Reference shows each reader the examples in their language (the
   other language's, captioned "In Wren:" / "In TypeScript:", only where a
   member has none of its own — `examplesFor` in
   `apps/help/reference-catalog.ts`), and the generator drops ```` ```ts ````
   examples from the Wren docs, so they never reach the generated tree or
   SIGNATURES.md. `apps/help/ts-examples.test.ts` compiles every
   ```` ```ts ```` fence in `sdk/{std,gui,system,net,lib}` (internal files
   included) in one program, with the apps' no-DOM options
   (`tsconfig.nodom.json`). The convention: an example is a module of its
   own placed as an app file would be, so it imports from
   `"../../sdk/<area>/<file>.ts"` (the line Help prints); top-level `await`
   is fine; `window` is in scope as the app's own `Window` (a view's
   `cx.window`) for examples that need one — a dialog's `parent`, a key
   handler; anything else it makes or `declare`s itself. A failure names
   the source file, line and member.
3. Type it properly. `unknown`/`any` is refused; tighten the signature
   (a `JsonValue` from `sdk/std/json-value.ts` is any script value). Use a tag
   only for what the types cannot say. `bun scripts/build-wren-bindings.mjs
   --explain <Class>` prints what the generator made of it;
   `--undocumented` lists members with no example.
4. `bun run build:wren-bindings` and commit the generated tree and
   SIGNATURES.md. Review the SIGNATURES diff: a removed or re-spelled line
   breaks users' droplets.
5. If the host behaviour cannot run headless, give the Help examples' fake
   desktop (`wren-examples.test.ts`) a `stub(Desc, …)` of it.

**How TypeScript maps.** A function is a static method; a `Promise` return
parks the fiber until it settles. A class with only public readonly data (or
`@wren-value`) is a VALUE: it crosses as its fields, and its methods,
getters and constructor run on the host against a revived copy (`Font`); an
interface a member returns is a value too, and one it takes is a record (a
Map literal). A value class's `static get x()` is a read-only static property
(`Color.accent`, no parentheses): a well-known value. The module functions
of a module whose `@wren-service` names its class merge into it as statics
(`Color.normalizeHex`). Any other class is a HANDLE: it crosses as an id and its
accessors and methods run on the live host object (`TimerHandle`,
`Notification`). A union of string literals is an enum; `T | undefined` is
optional (trailing optional parameters become shorter overloads); a function
parameter is a block. A class's Wren module is its own file's, whether or
not that file is tagged.

**Classes a script makes, and chains** (G1, the toolkit's widgets —
`import "gui/toolkit" for Button, Column`). A handle class with a PUBLIC
constructor is constructible from Wren: the host runs the constructor and
the object is the script's handle (`Button.new("OK")`); a system-made handle
keeps a private one. Each host constructor is also a late constructor,
`late<Name>_(…)` with every parameter (`lateNew_`): a subclass whose own
constructor never calls `super(…)` (Wren runs a superclass's constructor
only that way) makes its host object on first use with it. `extends` is the nearest generated superclass; a
private ancestor (under `internal/` or `sdk/platform/`) folds its members
into its subclass. One host object is one Wren object of its most specific
generated class (`handleClass` in `bindings/marshal.ts`: a Button a
`Widget`-typed member returns is still a Button). A method returning `this`
is FLUENT: the Wren method returns its receiver, nothing crosses back. **A
fluent method is a one-way post**, like a property setter and an event
subscription (`on<Stem>(block)`): it answers nothing, so the fiber never
parks on it (a waited call cost a Repeater row ~25 µs per setter). Its
arguments cross as positional typed slots
(`LocalHost_.local("__wren.postArgs", wire, receiver, …)`, classified by
`localSlot` like a `@wren-thread vm` call; what must still be JSON is
written in C by `RawHost_.json`), not a JSON map built in Wren
(PR #2254, `blog/2026-11-04-the-wire-was-the-garbage.md`). The page applies posts in order with the
waited calls, and a waited read sees every post made before it, inside a
reactive flush too. A host-side failure is a runtime error naming the
member, reported with the frames the post was made in (`wren_host.c`'s
`post_frames`, read inside the foreign call), so it is blamed on the line
that called it; the program goes on, and `Fiber.try` cannot catch it
(Wrench prints it in Output, counted once per place, and keeps the error
sheet for what stopped a fiber: the LAST runtime report). A block a post
fires on the page (`Window.close` firing Unload) runs after the current
turn, on a main-thread VM as on a worker: a post is applied one-way
(`JsonMethod`'s `oneWay`), never parked, so its blocks are delivered like
any host-initiated fire. The bridge's own control posts carry no frames.
Members with `t.bytes` keep the waited `Host.callBin`; there are no
per-member tags for this and no batched setter. A
one-parameter fluent method with a reader (`text(v)` + `getText()`,
`checked(v)` + `isChecked()`) is also a property, answered in the VM over
the two methods, typed by what the setter takes: `b.text = "Go"` and
`b.text("Go").tooltip("…")` are the same member. `on<Stem>(handler)` is the
event `Stem` (`b.onClick {|e| … }`): `e` is the hook's sample value class,
or a generated `<Class><Stem>Event` of its scalar parameters, and the hook
is subscribed LAZILY, the first time a script gives a block (subscribing
some hooks changes a widget: a press handler makes it the press target).
Subscribing is a post: the page applies it before anything the program
does next (a fire from the next waited call reaches the block), and a hook
that refuses is a runtime error at the subscribing line while the program
goes on.
Unions: scalars are a `oneOf`; literals the adapter narrows (`literal()`,
a heading's `1 | 2 | … | 6`); a named union of object types a member
TAKES is a record of every variant's fields (a Map literal: PropertyGrid's
specs, Select's entries; the variants' literal kinds an enum, the adapter
casts to the union), and one a member RETURNS (`Length`, `ThemeColor`) — or
that contains itself, or says `@wren-value` — is ONE value class
(`variant()`); a Map's values may be any scalars (`string | number |
boolean`); arrays and classes are
alternatives of their own; a rest parameter takes one item or a List
(`Label.new("hi")`, `Label.new(["a", "b"])`). A record's handle and value
fields are converted field by field in Wren (`Refs_.record`), so
`Dialog.custom({"body": column})` works.

**Bus properties (G6b).** An exported `BusProperty<T>` (`sdk/system/bus.ts`'s
`property(topic, initial)`) of a `@wren-service` module is a read-only static
property of the service (`YoreNet.networkState`, `Presence.buddies`) plus a
static `on<Name>Change {|e| … }` whose sample is a generated
`<Name>ChangeEvent` (`e.value`, `e.previous`); the block hears every change
after it is given (not the property's immediate bootstrap call) until the
program ends. TypeScript keeps the property object itself (`.get()`,
`.on()`), so both languages share one source of truth.

**Toolkit modules.** The toolkit is several Wren modules, so a program
compiles only what it imports: `gui/toolkit` is the core (Widget, Window,
Style, Menu, Box and the Common, Text, Values and Pictures groups), and
the Toolbox's Bars, Status and Lists groups are `gui/bars`, `gui/status`
and `gui/lists`; its Layout group (SplitView, ListDetail, TabbedPane,
Frame, FormRow, Spacer) is `gui/layout`; the Command Palette's searches (`PaletteSearch`,
`QuickOpen`) are `gui/palette`, and commands are `gui/commands`. A group is a public file (`sdk/gui/lists.ts`) that
re-exports its widgets; `toolkit.ts` re-exports it (`export *`), so
TypeScript imports are unchanged, and the generator gives a class re-exported
from another public module to that module. A handle or value whose module
the program never imported (a Wrench form's `listBox1`) loads its module on
arrival: the bootstrap's `ClassModules_` maps every generated class to its
module. A new family that would push a module past the 7500-line budget
(`bindings.test.ts`) gets a module of its own the same way.

**Signals, bindings, lists, windows (G1.2).** `std/signal`
(`sdk/std/signal.wren`, a library module like `json.wren`) is the reactive
core, run in the VM and named after `sdk/std/signal.ts` export for export
(`signal-vm.test.ts` fails when the TypeScript gains one the Wren lacks):
`Signal.new(v)`, `.value`/`.set(v)`, `Signal.computed`, `Signal.effect`,
`untrack`, `root`, `onCleanup`, `mapArray`. Three generic rules use it,
none per widget: a TypeScript `bind<Stem>(value: ReadSignal<T>)` becomes a
VM `bind<Stem>(signal)` calling the fluent setter its body calls with
`value.get()` (or its negation) — a bind whose body writes a slot directly
fails generation, so write it through its setter. A Wren bind REPLACES the
object's earlier bind of that property (`Signal.bind_`, keyed per object and
property, released with the scope that made it), where TypeScript's
`Widget.bind*` stacks a second effect (only `Command.bindEnabled`/
`bindChecked` replace there); a class with a fluent
`children(list)` gets `each(signal) {|item| … }` (keyed by identity,
`replaceChildren` on the host, a removed row disposed); a class with the
on-request rows API (fluent `rowKeys(list)`, `spliceRowKeys(at, removed,
list, expected)` and `selectedKey(key)`, and the RowNeeded, RowReleased and
SelectionChange events — found by the API's shape on any class, never by a
name: Repeater and every subclass, and Select, a Widget that declares the
API itself) gets `items(source) {|item, index| … }` (`Signal.rows_`: one
row per item, keyed by identity — two equal strings are two rows — built
only while the list shows it, moved and never rebuilt when its item moves,
its scope disposed when it is released; one key may have several rows live
at once — a drop-down's face and its open list — each with its own scope;
`Signal.rowIndex_` is the live index cell of the row being built; a change
of items in one place sends only the keys that came or went with
`spliceRowKeys`, whose `expected` is the count the list last sent, and the
host refuses a splice whose count is not its own. A list bound to Items
owns its keys: the program's own `rowKeys`, `spliceRowKeys`, `rowCount` or
`entries` is followed by `Signal.keysSet_` (the generator's `after`, by the
same shape rule), and the next change of items sends the keys whole
instead of splicing ones the host no longer holds — a one-way post's
refusal would reach the program as an error and never `Rows_`) and `selectedItem` with `linkSelectedItem` /
`bindSelectedItem` (`Signal.pick_`: the pick by item, read back through
`getSelectedKey()`, cleared — never moved to a neighbour — when its item
leaves); a class's own member of an inherited member's name decides that
name in the descriptor types (`items(source, render)` over the widget's
`items(value)`, which still answers its own wire); and a
reader-backed property that an event of its class reports (`Slider.value`
by `onInput`, `checked` by `onChange`) is LIVE — a computed that reads it
subscribes to that event and runs again. Every host-fired block runs in its own
fiber marked with the fork's `wrenSetFiberReportsErrors`: queued blocks enter
through `Callbacks_.fireQueue_`, and blocks fired while the script is parked
in a host call (`dialog.result()`) enter through `Callbacks_.early_`. The call
answers early with due blocks, then waits again (`Callbacks_.resume_`,
`__wren.resume` in `dispatch.ts`). An uncaught block error reaches the error
hook and trace while waiting code carries on. Even a failed queued block's
interpret returns rc 0; `__wren.failed` carries its failure to the host.
Early failures also send `onBlockSettled({ early: true })`. A block that calls
`Fiber.yield` yields its own fiber without taking the waiting fiber out of its
host call. `__wren.ended` marks an ended interpret.
`Window.new()`
builds a window in code; `show()` hands it to the window host of the
caller's environment (`Caller.environment`; the desktop's is
`shell/desktop-host-services.ts` → `sdk/system/windows/mount.ts`), as a
window of the calling program (its `Caller` window's app: Scribe passes its
own window). With no environment and no shown owner there is no window host,
and `show()` throws.

**Not generated: `@wren-ts-only` and `@wren-after-release`.** G1 generated
every toolkit widget's whole public API. What the bindings still leave out
of a service module says so on the declaration itself — a class, a member,
a field of a value interface or a module export — with the reason, in one of
two categories: `@wren-after-release <reason>` (work scheduled for later —
Slide's authoring surfaces) and `@wren-ts-only <reason>` (a member Wren
cannot have by design: a handler whose answer is due while the browser
event is still running, a live Yjs binding, transferred buffers). There is
no name list: the generator records each one on the IR (`ProgramIR.leftOut`:
key, kind, reason, file), and Help's API Reference shows the reason on the
Wren page from it (`scripts/help-reference.ts`). The reason is a sentence;
a declaration is left out for one reason (the two tags, and `@wren-hidden`,
contradict), and a member whose type reaches a left-out class must be left
out too. `not-generated.test.ts` pins the tagged set with its reasons, so
adding one is a review question. The module form of `@wren-ts-only` is a
public module that is not a Wren service (`sdk/gui/canvas-surface.ts`,
`sdk/gui/environment.ts`): what a Wren program gets another way.

**Caller context.** A parameter, or a field of a top-level options
parameter, typed `Window` (the semantic `sdk/gui` window) or `AbortSignal`
never crosses: the binding supplies the calling program's window and its
lifetime (`Caller`, `BindContext.caller` in `sdk/wren/bindings/`). So
`every(ms, fn, { signal })` stops when the script ends, and a dialog is
owned by the program's window, without the script passing either. A block runs as the caller that handed it over:
the bindings record `BindContext.caller` when a block crosses to the host,
the block runner posts `__wren.block` as the block starts and ends, so
its host calls get that caller (getters read when they run: a Wrench form's
window). A block whose recorded signal has aborted is not fired.
Every fire is one RUN with a token of its own: `__wren.block`,
`__wren.failed` and `__wren.dropped` name it, so an awaited run (a Window's
Load) settles exactly once with its own result however a block's runs
interleave (released mid-run, an ordinary run beside a queued awaited one).
An embedder can supply `blockCaller` when a newly handed block belongs to a
nested owner, and `onEventError` to label an event sample that cannot be
encoded. `onBlockSettled` reports the failing block and whether block delivery
is idle; `HostBindings.fire` sends an embedder's own block through the same
path as a subscription. `runningBlocks()`, `blocksBusy()` and `parked()` expose
the delivery state, and `park(result, onWait?)` gives an embedder's own host
call early answers. `VMOptions.debug.blocks` makes these callback interprets
debugged, including breakpoints and Step Into in the program lines they call.

**Errors.** Throw to abort the calling fiber; the message is what the script
sees. An error with a string `.code` reads `CODE: message`.

**The tags** (`sdk/wren/gen/tags.ts`, the complete vocabulary — an unknown
`@wren-*` tag or one in the wrong place fails generation):

| Tag | On | Meaning |
|---|---|---|
| `@wren-service [Name]` | module | The opt-in; `Name` only overrides the basename rule. |
| `@wren-thread vm` | module | Answered in the VM's own thread (the program's worker) through the synchronous `LocalHost_.local`, not by the page: for pure or thread-owned APIs a program calls many times a frame (`gui/drawing`, `std/color`, `std/font`). No caller context, no events. See `docs/wren-workers.md` § VM-thread modules. |
| `@wren-hidden [param \| reason…]` | class, member, field | Approved exceptions only (see "One public API" above); one word hides that optional parameter. |
| `@wren-name [param] Name` | class, member, field | The Wren spelling (`publicIdentity` → `me`, `LocalDate` → `Date`). |
| `@wren-value` / `@wren-handle` | class | Force how instances cross. |
| `@wren-type [param =] Type` | member, field | Last resort type, in the annotation notation (`Printable`, `List(of Num) or Null`, `"left" or "right"`, `Map(of String, Int)`, a generated class): the one way types are written (T7). |
| `@wren-int [param]`, `@wren-text [param]` | member, field | Refine a number to an integer, a string to "any value's text". |
| `@wren-callback param once\|held\|<member>` | member | Block lifetime: after one call, until the handle is released, or until `<member>` is called on the result. |
| `@wren-instance`, `@wren-static` | member | Pair a function with its first parameter's class, or keep it static. |
| `@wren-reads`, `@wren-event`, `@wren-nowait` | member | Widget/service refinements (plan § 5.4). |
| `@wren-coalesce [field=value] [per=field]` | an `on<Stem>(handler)` hook | A flood of the event merges for Wren blocks (`EventDesc.coalesce`, run by `dispatch.ts` for every program): a block's call still waiting takes a newer call's arguments. With `field=value` only calls whose sample has that value merge (`state=over`: DragOver's moves, never an enter or a leave); with `per=field` only calls agreeing on it (`per=id`: a bubbling Resize, per widget). A call merges only into the block's latest waiting call, so unmerged calls keep their order. In a parked host call's lists the merge is in place (one run, the newest); behind a queued interpret the later calls wait for it and the newest goes out after (at most one extra run per burst). Another block's call queued meanwhile sends the backlog first, so calls keep their arrival order across blocks (a Click after a burst of moves sees the newest move). Only for events whose samples are snapshots: never one carrying deltas (`onPointer`'s `movementX`, `onWheel`). Tagged: `onMouseMove`, `onResize per=id`, `onDragOver state=over`, `onOwnScroll`, `Timer.onTick`. |
| `@wren-coalesce <param> [field=value] [per=field]` | member with a block parameter | Apply the same merging rule to calls of the named block parameter. `Timers.every` uses this for ticks; `Timers.after` runs only once. A non-block parameter is a generation error naming the member. |
| `@wren-borrowed` | an `on<Stem>(handler)` hook | The event sample includes a value valid only during the current interpret, such as `Canvas.onPaint`'s `Painter`. If the event fires synchronously inside a host call, the bindings answer that call early with the block, before its frame can be flushed. Ordinary events fired inside a host call keep their deferred order. |
| `@wren-hold key` | a key `on<Stem>(handler)` hook whose sample has `@wren-local preventDefault()` | The toolkit holds a replayable key default for its Wren block. The VM posts `__wren.answer` when the block prevents, returns or first waits. Tagged: `Widget.onKeyDown`, `TextControl.onKeys`, `Window.onKey`. |
| `@wren-local [field.member]` | a value's no-argument method (an event sample's `preventDefault()`/`consume()`) | Answered in the VM: the call is recorded as `<name>Called_`; a held key also posts its answer immediately through `__wren.answer` (a worker VM cannot reply to an event synchronously). With `field.member` the VM body also calls that member of the value's field (`DragStartSample.preventDefault` is `@wren-local source.cancelDrag`: a block that calls it stops the drag itself). It leaves an interface a value. |
| `@wren-control`, `@wren-category`, `@wren-container`, `@wren-slot`, `@wren-design`, `@wren-default` | widget class / member | Designer metadata on `sdk/gui` classes (G1, plan § 5.5). Every placeable public widget is a control whether tagged or not (G1.5); `@wren-control` carries its glyph and size (and `order=<n>`, its own Toolbox place, never inherited, unique), `@wren-category` its Toolbox group. `@wren-container` (placed) / `@wren-container flow row\|column` (a Row/Column: its rows lay children out) / `… own` (the widget lays them out itself: Toolbar, StatusBar) / `@wren-container flow=<row> [columns=<row>] [rowSizes=<row>]` (placed until its own enum row says row, column or grid; `columns` a number row with a grid's column count, `rowSizes` a text row with its rows' shares — Box's Flow, Columns, Row Sizes; written as `flowBy`, read by `flowDirection`/`flowOf`; a row of the wrong kind is a generation error). `@wren-design format=icon\|tracks` on a text row says what the text is: a pixel icon's name (the Properties grid offers the icons) or a grid's track shares (text the widget would refuse is never stored). `@wren-slot <param> <name> [Label]` on a constructor's Widget parameter or a one-widget fluent setter (SplitView's `a`/`b`, ListDetail's `list`/`detail`, Artboard's `surface`): a named child container the designer fills with a fresh Box; a form control's `slot` names it (`ControlSpec.slot`, its container's first by default), and the instance answers `slot(name)` (G2). A KEYED slot, `@wren-slot <widgetParam> <keyParam>=<listRow> [Label]` on a method of a key and a widget (TabbedPane's `pane(value, widget)`, `@wren-slot widget value=tabLabels Page`), is one slot per value of that list row: `slotNames(spec)` reads them, and the instance makes each page the first time it is asked for. |
| `@wren-tray` | class | A non-visual class Wrench shows in its **component tray**: dropped on a form, its public properties edited in Properties, its events handled as `name_Event` like a control's (F15/F16 build it; reverses M1's "no invisible form controls" for the tray only). |
| `@wren-tray-dispose <member>` | a `@wren-tray` class (Timer: `cancel`) | The public instance method, taking nothing, that lets an item go when its form unloads. Written as the designer record's `trayDispose`, read as the tray kind's `dispose` (`sdk/wren/runtime/tray-model.ts`): the generated `trayDrop_()` hands `WrenchTray_.drop_` one list of `[id, Fn]` that calls it on each item, newest first (a Store before the Share it mirrors through). The kind's import is its record's `module` and class (`trayImports`), never a name the runtime knows. No `@wren-tray`, or a member the lineage does not have as an instance method of no arguments, is a generation error. Without it an item is simply let go with its form. **The unload gate:** from the start of a form's (or UserControl's) Unload until its items are disposed (`WrenchTray_.unloading_` … `drop_`), no tray item raises an event to it — a Timer due while a Store's unload save parks does not tick (`WrenchHost_.wireTray_` checks `WrenchTray_.live_`), whatever order the items go in. |
| `@wren-ts-only <reason>`, `@wren-after-release <reason>` | class, member, field, module export | Leave a public declaration out of Wren, by design or until the work lands; see "Not generated" above. |
| `@wren-template [default=<member>] [across=<setter>:<value>] [picks=<setter>] [fills=<setter>]` | the hook that asks for rows (`onRowNeeded`) of a class with the on-request rows API | A designer's row template fills the class's rows (Wrench's template controls). The generator writes `template: { items: "items", selected: "selectedItem" }` (plus `default`, the member whose rows show with no template; `across`, the enum row and value that lay the rows out across — each row one template wide, the list's height tall — Repeater's `across=direction:row`; `picks`, the boolean row saying a row may be picked, Repeater's `picks=rowsSelectable`, read off a freshly built widget when the control stores none; `fills`, the boolean row saying the rows share the list's length, Repeater's `fills=rowsFill`: a control that stores it true gets row boxes that Fill along the list instead of the template's size, and the widget builds every row in flow) into the class's `generated/designer/<Widget>.ts`, each field from the nearest class in the lineage that gives it, so a subclass inherits what it does not declare itself; Wrench derives the Items, Selected and Rows rows and `repeats` from that field alone, never from a type name. A subclass may declare its own on the hook it overrides (ListView's `onRowNeeded`). `default=<member>` names a method of the lineage taking an item's text and returning its row (ListView's `defaultRow(label)`): the class also gets `items(source)` with no block, each row `<member>(item.toString)`; when an ancestor has its own one-argument `items` (Widget's alignment), a String still goes there. A class that declares the rows API itself AND its own `default=` (Select) has both in one descriptor, which holds one member per name: it gets ONE `items(source, render)` whose block is optional (`vm: { kind: "items", default }`; no block renders the default row, and a String with no block is the alignment), where an inheriting class (ListView) gets a separate `itemsDefault` member. On a class whose lineage lacks the rows API, a `default=` naming no such method, an `across=` naming no fluent setter of one enum that takes the value, or a `picks=`/`fills=` naming no fluent setter of one Bool, it is a generation error. |
| `@wren-exclusive-group <setter>` | control class | The control is one of a set of exclusive options (Radio's `group`). A designer names each set through the fluent one-String `setter`: at run time one set per form and container (`wrench-<form>-<parent>`), in the designer a set of its own per control so placing one never turns another off. Written as `exclusiveGroup` in `generated/designer/<Widget>.ts`, found through the lineage so a subclass inherits it; a setter that is not a fluent method of one String is a generation error. |
| `@wren-placed <call> …` | control class | The fluent calls a designer makes on the control when it sits in a fixed box on a form, in order: `name` (no arguments) or `name=arg[,arg…]`, a number when it reads as one (Button's `minW=0 minH=0 overflow=hidden nowrap`, TextArea's `minH=0 resizable=none`). Wrench applies them to the widgets it builds and a running form's Wren emits them. Written as `placed`, found through the lineage (a subclass's own list replaces its ancestor's: ColorPicker has Button's); a call naming no fluent method of that arity is a generation error. |
| `@wren-design-outline <reader>` | control class | The reader whose falsy answer means the control shows nothing of itself (Box's `isBordered`, Image's `getFile`): Wrench's designer outlines it dashed so it can be found; a placed container (`@wren-container`) whose children sit where they were put also shows itself by anything it paints (a free Box with children or a background is not outlined), while one that lays them out (a row, column or grid) shows itself by its reader alone. A control without one is outlined when it paints nothing at all. Written as `designOutline`, inherited through the lineage; a name that is no reader is a generation error. |
| `@wren-role container` | control class | The one plain container (Box): what the runtime makes whenever it needs a box that holds placed controls — a slot's box, the stand-in for a control no one provides, Wrap in Box, a UserControl's surface (its Visible/Enabled/Tag rows). Written as `role`, NOT inherited; the runtime finds it with `containerDesign()` (`sdk/wren/runtime/controls/catalog.ts`). Exactly one control must declare it, a placed `@wren-container` with no slots, or generation fails. |
| `@wren-paint-surface [event=<Event> painter=<field> [update=<Event>]]` | control class (or a private ancestor that folds into it) | The control shows a picture. With `event=`, a program paints it: the event (Canvas's `Paint`) comes with a sample whose `painter` field is what it draws with, and `update=` names the event that starts each animated frame (its sample's `elapsed` and `now`). Bare, it paints itself (Shape, through the private `Drawn`). Written as `paintSurface`, inherited through the lineage; an event, painter field or frame event the class does not have is a generation error. Its widget answers the toolkit's paint-surface access (`definePaintSurface` / `paintSurfaceAccess`, `sdk/gui/internal/widgets/paint-surface.ts`: its picture at a size, its fixed backing, the preview operations), and the runtime reads both together through `sdk/wren/runtime/paint-surface.ts`: a UserControl's design-time `designPaint` preview (subscribing on the generated event's own wire), a test run's `paint`/`frame`/`formSnapshot`, and Wrench's designer. A test (`paint-surface.test.ts`) holds every declaring control's widget to the access and no other's. |
| `@wren-rows [dim=<field>]` | a fluent setter of one List of records with an `id` field (DataTable's `data`), on a class with the keyed pick (fluent `selectedKey(key)`, `getSelectedKey()`, `onSelectionChange`) | The class's rows are VALUES it takes whole, not widgets built on request. The generator gives it `items(source) {\|item, index\| row }` (`vm: { kind: "items", values: <setter> }`: std/signal's `Signal.valueRows_`, which keys each item by identity with the same `Rows_` the on-request rows use, as a String, runs `render` for every item whenever the list or anything it read changes, and hands every row Map to the setter with its key as `id`) and `selectedItem`/`linkSelectedItem`/`bindSelectedItem` over the keyed pick, with the `after` route for picks made in code. `dim=` names a boolean field of the row that a designer sets on the copies it sketches after the first (DataTable's `muted`). Written as `rowValues: { items, selected, setter, dim? }` in `generated/designer/<Widget>.ts`, inherited through the lineage: Wrench derives the Items and Selected rows (no Rows ghost row, no `repeats`) from it, never from a type name. A setter of another shape, or a class without the keyed pick, is a generation error. |
| `@wren-cells` | the hook that asks for cells (`onCellNeeded`) of a `@wren-rows` class that also has `onCellReleased` (DataTable) | The class's columns may take designed cells. Each request is `{ key, column, cell }`: `key` the row's key, `cell` a box the widget made for that row and column, kept while the row is shown and given back through `onCellReleased`. The generator gives the class `cells(column) {\|item, index\| widget }` (`vm: { kind: "cells" }`: std/signal's `Signal.cells_`, which builds the block's widget into each box from the same `Rows_` the value rows key by identity, its scope and widget disposed when the box is given back — give it before `items`), and a designer slot per template column: `{ kind: "cells", member, needed, released, spec, path, field }` in `generated/designer/<Widget>.ts`, from the one `@wren-cell-template` field of its specs. Wrench names a slot by the column's `id` (`slotNames`), builds one cell builder per template column (`row_<container>#<column>_`, `control-source.ts`), wires and binds its controls as a row's (`rowWire_`/`rowBindings_` by that key), sketches the template in the first sketched cell and faded copies in the others (`designCells`), and accepts drops on the control only in those cells. Without `@wren-rows`, the two hooks, or exactly one `@wren-cell-template` field, it is a generation error. Inherited through the lineage. |
| `@wren-cell-template` | a boolean field of a record in a list (with an `id` field) inside a `@wren-spec`'s record (DataTable's column `template`) | The entry is a template column: its cells are built from the controls placed in its slot (`@wren-cells`), and its other formulas that fill the row (`@wren-formula` with a target) give "" for it. The widget asks for that column's cells (`DataTableColumn.requested`). Not on a boolean, or more than one per class, is a generation error. |
| `@wren-spec <key>` | a fluent method of one record parameter (DataTable's `design`) | A structured design property: a designer stores its value under `specs.<key>` of the control (`ControlSpec.specs`, `sdk/wren/runtime/spec-model.ts`), checked by the schema the generator reads from the record's TypeScript type (`DesignSchema`: text, numbers, booleans, enums, lists, maps, records), and the run hands it whole to the method. `@wren-default <json>` on the method is the new control's value; a default that does not fit the schema is a generation error. Inherited through the lineage. |
| `@wren-editor <id>` | a `@wren-spec` method | The designer edits the spec with the editor registered under `<id>` (lowercase words joined by `-`) in `apps/wrench/designer-editors.ts` (`table-columns`), which gives its Properties button; an editor with `fromRecord` also gives Connect Store…. Never chosen by the widget's name. `@wren-editor` without `@wren-spec` is a generation error. |
| `@wren-formula [<target>] [or=<field>]` | a String field of a `@wren-spec`'s record (DataTable's column `cell` and `sort`) | The field is a Wren formula a designer evaluates per item (`item`, `index`) of the control's rows: each is a formula unit (`spec:<key>:<entry>:<field>`, typed, renamed and checked like a bound row). With `target`, the results go, in list order, into that list field of the row the `@wren-rows` setter takes (`cells`); an empty formula falls back to the `or` field's, else "". A target that is no list field of that row, or a target on a class without `@wren-rows`, is a generation error. |
| `@wren-rows-from <value>` | a top-level enum (or string-literal) field of a `@wren-spec`'s record (DataTable's `source`) | The control's rows come from its Items (`@wren-rows`) while the field holds `<value>`, and are the spec's own otherwise: the run emits the Items fill only then, and the designer sketches rows (blank where nothing is written) only then. Written as the spec's `rowsFrom: { field, value }`. Without it, Items bound (or a formula written) decides. A value the field never holds, two such fields, or no `@wren-rows` on the class is a generation error. |
| (folding) | a private ancestor's class tags | **A private ancestor folds into its subclass, its class-level designer facts included.** A class under `internal/` (or `sdk/platform/`) is not generated; its members fold into the nearest generated subclass, and so do the class-level designer facts a subclass inherits — `@wren-exclusive-group`, `@wren-placed`, `@wren-design-outline`, `@wren-paint-surface` (`FOLDED_CLASS_FACTS`, `sdk/wren/gen/program.ts`) — each one the subclass does not declare itself, the nearest folded ancestor's. Own-only facts never fold: `@wren-role`, `@wren-control` (its `order=` included). A folded ancestor's tags are read once, however many subclasses fold it. |
| `@wren-operator []` | a handle class's public instance method | Wren calls it as `object[index]` instead of by its TypeScript name: `/** The control named name. @wren-operator [] */ lookup(name: string): Widget` is `form["ok"]`. Canonical signature `[_]`, display `[name]`, typed head `[name as String] as Widget`; the host wire is `<module>.<Class>.[]` and the adapter still calls `o.lookup(a.name)`. Exactly one required index (no optional, defaulted, rest, hidden or context parameter) and a result (not void, not fluent). Refused anywhere else — a field, accessor, constructor, static, interface member, module function or value class — and with `@wren-name` (on the member; `@wren-name key name` still renames the index), `@wren-static`, `@wren-instance`, `@wren-nowait`, `@wren-local`, `@wren-hidden`, `@wren-reads`, `@wren-event`, `@wren-callback`, `@wren-slot`, `@wren-design` or `@wren-default`. One subscript per class; `[]=` and other operators are not generated. `@wren-name` takes identifiers only: it is no operator escape hatch. |

**Tray kinds a Wren library class declares (`#tray`).** A Wren class
cannot carry JSDoc, so a library module's class (std/signal's Signal and
Computed, lib/store's Store, lib/share's Share) says it is a component-tray
kind with Wren attributes, which the compiler drops. The bindings build
reads them from every `STDLIB_MODULE_FILES` module's outline
(`sdk/wren/gen/tray-kinds.ts`) and emits `sdk/wren/generated/tray/index.ts`
(`WREN_TRAY_KINDS`, `WREN_ITEM_SOURCES`; `--check` keeps it current);
`TRAY_KINDS_ALL` (`sdk/wren/runtime/tray-model.ts`) is those, then every
`@wren-tray` TypeScript class. Nothing in `sdk/wren/runtime`, `gen`,
`bindings` or `apps/wrench` names a kind: what an item does comes from these.
An unknown `#tray…` attribute, an unknown key, a missing required key, a bad
role or row kind, or a member the class does not have is a generation error
naming the class.

| Attribute | Meaning |
|---|---|
| `#tray(label = …, icon = …, description = …, make = …)` | The class is a kind (all four required). `make` is a static method taking one map: the item's rows (each as its role says), its other props and its `"name"` (`Signal.tray_(rows) { Signal.new(rows["value"]) }`). Validation that needs the kind's sense (a Store with no Record) lives there. |
| `#trayRow(key = …, label = …, description = …, role = …, kind = …)` | A Properties row, in order. `kind` is the grid row (`text` default, `multiline`, `path`, `boolean`, `number`, `list`, `readonly`). `role`: `type` (type text — the item's type argument, never passed), `expression` (a Wren expression evaluated once at load; not a binding, no cycle edge), `formula` (passed as a `Fn`; a cord, a cycle edge, a connect-drag target), `record` (one of the project's Records: an enum of them in the grid, the item's type argument, passed as the class), `component` (another tray item by name), `invite` (empty: the program's launch invite, first form-owned item), `title` (empty: the owner's name). No role: a plain value. The rows `type`, `of`, `value`, `formula` are kept as the item's own file fields (`TRAY_FIELD_KEYS`), the rest under `props`. At most one `type`/`record` row. |
| `#trayEvent(name = …, sample = …, description = …)` | An event, wired as `name_Event`; `sample` the class `e` is (absent: none). |
| `#trayDispose = "member"` | `@wren-tray-dispose`'s twin: the instance method of no arguments that lets an item go at unload. |
| `#trayEditor(id = …, data = …)` | Wrench's editor for an item, from the same registry as `@wren-editor` (`apps/wrench/designer-editors.ts`), and the prop it keeps its value in (a prop of its own, never a row's key; the kind's maker reads the same key from its rows map). `record-data` is a tab of rows of the item's `record` row's Record, kept as JSON in that prop: a Store declares `#trayEditor(id = "record-data", data = "initial")`. |
| `#trayHistory = "getter"` | A form's first such item gives its window History, Undo and Redo, following that getter's timeline. |
| `#trayCommand(id, label, icon, group, run, enabled)` | A form's first such item gives its window this command (Share's Share…): `run` a method of no arguments, `enabled` a getter it follows. |
| `#connect` / `#connect(a, b)` | What a connect drag offers from an item: the item itself (a cell), or those getters, typed from the language service's class model with the item's type argument. |
| `#items = "getter"` | (any class, tray kind or not) Its rows are this member: a Repeater's Items reads it (`WrenchItems_`), a list-shaped binding source (`binding-fit.ts`), a row source Connect Store… offers when its kind also has a `record` row (its `selection` is the getter that is a Signal of its type parameter). Imported with a kind from the same module (a Store's Query). |

**Hand-written Wren that stays:** the bootstrap (`sdk/wren/stdlib/{json-parser,
ensure,runtime}.wren`, in `STDLIB_FILES`: plumbing compiled into "main",
the JSON engine as `JSON_`) and library modules written in Wren
(`sdk/std/json.wren` — the public `JSON` — and `folder-action.wren`, in
`STDLIB_MODULE_FILES`, keyed by their path-derived module names). They
are not bindings: they call generated classes through imports like any
program. The one exception to the path rule is wren-testie
(`sdk/wren/stdlib/testie/*.wren`): its modules keep upstream's names
(`wren-testie/testie`, `wren-testie/src/expect`, …) so a wren-testie test
file runs as written; the bootstrap's `TestieHost_` (`testing-host.wren`)
is the runner's handle on the suites it registered.

**Descriptors below the generator.** The DSL the generated files use lives
in `sdk/wren/bindings/`. Nothing authors descriptors by hand any more:
Wrench's controls, forms, commands and popups are the generated toolkit
classes, and
Help documents them in the API Reference (there is no Wrench Object Model
section).

**The vocabulary** (`t.*`, `sdk/wren/bindings/types.ts`): `string int num bool
any void bytes path`, `text` (any value, the host gets its text: a
Wrench control's `text = 42` shows 42), `enum([...])`, `list(of)`,
`record({fields}?)`, `handle(ClassDesc)` (an instance proxy; identity
survives), `value(ValueDesc)` (plain data, a class on the Wren side),
`fn({params})` (a block the host calls back, `release()` when done),
`oneOf(a, b)` (only where arity can't disambiguate, alternatives of different
Wren classes — handles of different classes count), `optional(x)` (trailing
params become shorter arity overloads; the host sees null), `default(x, v)`.
`classRef("Menu")` names a class inside its own descriptor (`Menu.add(item)`).
`follows(of)` is any value on the wire that the editor types as a std/signal
`Signal(of X) or Computed(of X) or Fn() as X` (a generated `bind<X>(signal)`
follows what its setter takes; `each(items)` a `List(of T)`); a method's
`typeParams` option (`[{ name: "T" }]`) makes it generic (`each(of T)`: its
`t.typeParam("T", t.any)` params are bound at a call from what it is given,
so `list.each(names) {|name| … }` types `name`).
`defineService` (methods, static `props`, `constants`), `defineClass`
(props/methods/events → `on<Event>(fn)`, `constructors`), `defineValue`
(fields and `fieldDocs`, `extends`, host `statics`, VM `constructors`,
`props` and `methods`), `defineEvent` (bus topic + payload) cover the rest.

**Where a member runs.** A member is the HOST's unless it says otherwise. A
member with a `wren` body is answered in the VM — a value's constructor or
copy written in Wren, state only the VM holds
(`PrintDocument.line`, a Wrench control's `tag`), a lifecycle written in Wren
(`Window.showDialog`). It is still declared, so Help, completions, the
snapshot (`(Wren)` instead of a host method) and the lint see it; the host
implements nothing for it. `designOnly` props exist only for a designer's
Properties grid (a Wrench form's BorderStyle): no Wren member at all.
`internal` members (`name_`) are plumbing a fragment calls: emitted and
dispatched, never documented. A descriptor's `wren` string is a FRAGMENT of
Wren members emitted verbatim into its class (constructors a class builds
itself, operators, helpers). Bodies rely on the storage emit-wren.ts
documents: a class's `_id`, a value's `toMap_`/`setMap_(m)`.

**Embedder-owned classes** (Wrench's controls and forms):
`listeners: "vm"` keeps the on<Event> blocks in the VM (the fragment's
`on_(event, fn)`; the embedder runs them in its own order), `idGetter: false`
lets the fragment's `id_` run a preamble before every host member (a control
loads its form), `construct: false` lets the fragment construct instances,
and `createVM({ hosts: { classes, instances } })` resolves the embedder's
own ids (`c_9f2`) on every call instead of minting handle ids. Register every
such object with `Refs_.add(id, this)` so a handle the host sends back is the
object code holds.

**Design metadata** (`prop(type, description, { design })`): the Properties
row's `label`, `row` (derived from the type when absent), `options` labels,
`min`/`max`, `exclusive`, and the stored `default` (`NAME`: the object's
name). `designRows`/`designProps` (`sdk/wren/bindings/model.ts`) read it;
Wrench's `control()` derives a control type's rows, defaults and Events rows
from it, so a Properties row cannot disagree with the setter's checks.

**Every public widget has Wrench designer metadata (G1.5).** A public
(non-`internal/`) `Widget` subclass with a public constructor that is not a
window has metadata with no step: its `@wren-control` tag gives its
designer facts — `icon=<a px- glyph, unique in the Toolbox when visible> size=WxH` (both
required: the generator fails the build without them), `min=`, `rows=`,
`omit=`, `event=`, `order=` and optional `toolbox=hidden` for a specialized control that
existing forms may still load but the Toolbox does not offer for new placement.
`@wren-category` gives its group (else "General"),
`@wren-container` whether it holds others, and `@wren-design`/
`@wren-default` its Properties and Events rows. The generic
`widgetControlType` builds it from `generated/designer/<Widget>.ts`, found
in the toolkit by name; `@wren-control order=<n>` (the class's own, never
inherited, unique) puts the classic controls first in the Toolbox, and the
rest follow by group and name (`toolboxDesigns` in
`sdk/wren/runtime/controls/catalog.ts`; there is no hand-written order). A widget that
must not be a control (system-owned) moves under `internal/`.
`widget-control.test.ts` is the gate: every placeable generated widget has
designer metadata, every visible one is in the Toolbox, and visible glyphs
are unique.

**Rules the lint enforces** (`sdk/wren/bindings/lint.ts`, run by
`bindings.test.ts`): classes and events PascalCase, members and params
lowerCamel with no trailing `_` or reserved word (an internal member's name
ends in `_`; a VM method may be an operator), every member described in one
line, a VM member has a body (a settable VM prop a setter), a class
constructor has a body, design options match the enum, constants UPPER_SNAKE
or lowerCamel, optionals trail, at most one whole `t.bytes` parameter per
member, enums of two or more, no two members with one Wren signature.

**`sdk/wren/bindings/impl.typecheck.ts` is a gate, not dead code.** Nothing
imports it; it exists so the strict typecheck compiles its `@ts-expect-error`
pins (tests are excluded from `tsconfig.json`, so a pin in a `*.test.ts` is
never checked). Removing its directives must produce ten errors; if it
produces none, the pins have stopped working.

**What the generated code guarantees:** arguments are checked in Wren with
`Ensure` (same messages as the hand-written stdlib; a setter's names its
prop); the wire arg is a Map by
param name to `<module>.<Class>.<member>` (a hand-authored descriptor
without a module: `<lowercased class>.<member>`); a member with a whole
`t.bytes` parameter or return rides `Host.callBin`, and bytes anywhere else
(a value's or record's field, a block's parameter — a Room's byte message)
cross the JSON wire as text, one character per byte, and reach the script as
a String of those bytes like a whole bytes return (`Refs_.bytes` /
`byteText`); generated frames are library frames. Test doubles use
`stub(Desc, { member })` (partial) or `implement` (full) through `bindHost`,
never a hand-written `"ns.member"` JSON handler. Top-level
`List(of String)` parameters on waited host members also ride `Host.callBin`:
the embedder's `RawHost_.encodeLists` walks Wren lists in C, and
`bindings/string-lists.ts` decodes the WLS1 frame in one UTF-8 pass. The
small non-list arguments stay in a JSON header; an optional list may be null.
One-way posts retain their JSON channel.
`localStorage["yore.wren.listFrameDebug"]="1"` logs each decoded frame's
member name, byte length, and list sizes for bridge diagnostics.
`localStorage["yore.wren.bindingsDebug"]="1"` dumps the generated source,
numbered, when the stdlib is assembled. `bun run report:wrench-coverage`
(`scripts/report-wrench-app-coverage.mjs`) prints how many of the 64
in-scope apps (docs/superpowers/plans/2026-09-23-wrench-coverage-track.md)
could be rebuilt as Wrench projects today, against the checked-in ledger
`docs/wrench/app-coverage.json` — informational only, never a gate.
