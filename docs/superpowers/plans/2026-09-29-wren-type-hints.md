# Wren type annotations — design

**Status:** design, for review. Nothing here is implemented.
**Date:** 2026-09-29
**Branch of record:** `wrench-integration`
**Scope:** an optional, erased type notation for Wren (in the `codebutler/wren` fork), the type model and checker in `sdk/wren/language/`, the sources that supply types with no annotation at all (generated bindings, Wrench's designer, callers, runs), and how every Wren editing surface gets them.
**Depends on:** the bindings generator (`2026-09-23-wren-bindings-generation.md`), G1 (`2026-09-25-wrench-g1.md`), the language service slices 1–6 (`.claude/rules/wren.md`).
**Prior art read (read-only, never contacted):** wren-lang/wren issue #519 and its closed PR #527.

A word on names. "Type hints" already names a shipped feature: the inlay labels after a `var` (`yore.wren.inlayTypes`, `sdk/wren/language/hints.ts`). In this document an **annotation** is a type the programmer wrote in the source; a **hint** stays the inlay label the editor draws; a **known type** is one the service is sure of, whoever supplied it.

## 0. Summary

1. **Most of the fix needs no syntax.** The whole system API is generated from TypeScript, and the designer knows every control and event. The types exist; they are thrown away between the generator's `TypeIR` and the language service's `TypeRef` (`{ className, static?, element? }`), and several Wrench cases never ask for them. Slices 1 and 2 repair that and touch no grammar.
2. **`button1_Click(e)` is already typed** (`e: PressSample`, tested in `apps/wrench/language-provider.test.ts:344`). What is not: a handler the designer assigns by name (`handlers: { Click: settingsChanged }`, a menu's `handler:`), a helper that is passed `e` (`pick_(e)`), `Form_Load(arg)`, a click handler whose stub was generated bare (`button1_Click()` — typing `e.` in it has no `e`), `e.source` (typed `Widget?`, never the control's class), and every parameter, return and field of the user's own classes. § 4 lists each with its repair.
3. **Annotations are real grammar in the fork, parsed and erased**: Pascal's colon everywhere a name is declared, and words for generics.

   ```wren
   total(items: List of Item, taxRate: Num): Num { … }
   var byName: Map of String to Contact = {}
   find(name: String): Contact? { … }
   names.each {|c: Contact| … }
   ```

   No attribute or comment form: attributes attach only to classes and methods, so they cannot reach a local, a field or a block parameter, which is most of the problem.
4. **Two tiers, one rule.** A *known* type (annotation, binding, designer) is checked. A *guessed* type (first item of a list, inferred from callers, observed in a run) drives completion and hover and is never the ground of a diagnostic. This is the existing `strict` query, widened. An unannotated program gets no new diagnostics.
5. **Runtime semantics do not change.** Annotations compile to nothing. Opt-in runtime checks at annotated boundaries (debug runs only) are the last slice and may never ship.
6. **First slice** (§ 7, T1): Wrench's provider types designer-assigned handlers, menu handlers and `Form_Load`; narrows `e.source` to the control's class; helpers called only with a typed `e` inherit it; the editor offers to add `e` to a bare handler. One PR in `apps/wrench/` and `sdk/wren/language/`, no fork change.

## 1. Goals and non-goals

### Goals

- Completion, hover, signature help and diagnostics work inside form handlers, blocks, user methods, fields, and on values from JSON and Prefs.
- **Zero annotations for the common case.** A Wrench form written today gets full completion with no edit to its code.
- **Gradual.** Every existing Wren text compiles and behaves identically. An annotation is never required.
- **One notation.** What the programmer writes, what hover shows, what Help's API Reference prints, what `SIGNATURES.md` records and what a declaration tab displays are the same spelling.
- **No main-thread stalls.** Budgets in § 6.4, measured, with a stated threshold for moving the service to a worker.
- **False positives stay worse than misses** (the rule `sdk/wren/language/diagnostics.ts` already states).

### Non-goals

- Soundness. A `List of Contact` may hold a Num at run time; the checker reports what it can prove from declarations.
- Type-directed behaviour: no overloading by type, no dispatch on annotations, no reflection over them in v1.
- Structural typing of classes, variance annotations, higher-kinded anything, conditional or mapped types.
- A second syntax for the same thing (no comment or attribute form alongside the grammar).
- Anything pc-specific in the fork. The grammar is generic Wren; the checker is pc's.
- Back-compat shims for the notation's own early revisions (Wrench's no-back-compat rule). Existing unannotated Wren is not "back-compat", it is the language.

## 2. Syntax

### 2.1 The constraint that decides it

The fork's compiler runs on every Wren text pc touches: the editor's live compile check (`sdk/wren/compile-check.ts`), `format.test.ts` ("compiles the same on the real VM before and after"), `wren-examples.test.ts`, `samples.test.ts`. So a notation the compiler does not accept is a compile error everywhere. Three options follow.

| | A. Attributes / comments | B. Grammar in the fork, erased | C. pc strips before compile |
|---|---|---|---|
| Fork change | none | ~200 lines in `wren_compiler.c` + tests | none |
| Parameters, returns | `#types(e = "KeySample", returns = "Bool")` above the method | `f(e: KeySample): Bool` | same as B |
| Locals, fields, block and `for` variables | **no site** (attributes attach to classes and methods only) | yes | yes |
| One source for debugger, hot-swap, line attribution | yes | yes | **no**: every consumer needs the stripped text and a map back |
| Reads as | configuration | the language | the language |

**Recommendation: B.** A cannot express most of the list in the problem statement. C breaks the one-source assumption of `source-lines.ts`, `hot-swap.ts`, the debugger and the formatter gate, and it means a `.wren` file is not Wren.

### 2.2 What upstream's discussion settled

- **#519** proposed `foo: Foo`, a `: Type` return, unions with `/` (`Foo/null`), generics in square brackets (`List[Foo/Num]`), and insisted the notation be "purely a tool for programming", not run-time assertions. One maintainer confirmed the intent was compile-time only; another participant objected to generic arguments as a precedent; a later comment suggested `|` for unions. No decision was recorded.
- **#527** implemented colon annotations on variables, parameters, returns, subscripts and setters by parsing the type **as an expression** and emitting a `CODE_POP`. It was questioned for generating bytecode for something ignored, and closed unmerged.

What this design takes: the colon (parameters and returns both, no new token), tooling-only semantics, no new reserved words. What it changes: a **type grammar of its own** (not an expression, so nothing is emitted and `?`, `of`, `|` mean what types need), `|` for unions, and words instead of brackets for generics.

### 2.3 The notation

```ebnf
annotation  = ":" type
type        = union
union       = postfix { "|" postfix }
postfix     = primary [ "?" ]
primary     = NAME [ "of" type [ "to" type ] ]
            | "Fn" "(" [ type { "," type } ] ")" [ ":" type ]
            | STRING                         (* a literal: "left" | "right" *)
            | "(" type ")"
```

`of` and `to` are **contextual**: identifiers everywhere else, words only in a type position. A type is written on one line.

| Site | Written |
|---|---|
| Parameter | `add(item: Item, count: Num)` |
| Return | `find(name: String): Contact?` |
| Getter | `count: Num { _items.count }` |
| Setter | `text=(value: String) { … }` |
| Subscript | `[index: Num]: Item { … }` and `[index: Num]=(value: Item) { … }` |
| Operator | `+(other: Vec): Vec { … }`, `-: Vec { … }` |
| Constructor | `construct new(name: String) { … }` (no return: it is the class) |
| Static | `static load(path: String): List of Contact { … }` |
| Foreign | `foreign static now(): Num` |
| Local | `var total: Num = 0`, `var pending: Contact?` |
| Loop variable | `for (c: Contact in contacts) { … }` |
| Block parameter | `contacts.each {\|c: Contact\| … }` |
| Field | a line in the class body: `_items: List of Item` / `__all: Map of String to Contact` |
| Record (§ 3.5) | `record Contact { name: String, phone: String?, email: String }` |
| Generic class | `class Stack of T { push(item: T) { … } }` (§ 3.4) |
| Generic method | `static computed of U(fn: Fn(): U): Computed of U` (a type parameter between the name and the parameters; § 3.4) |

Rules that keep it unambiguous:

- A union inside block parameters takes parentheses: `{|v: (Num | String)| … }`. The closing `|` is otherwise indistinguishable.
- `T?` is `T | Null`. `Fn(Item): Bool?` is a function returning `Bool?`; a nullable function is `(Fn(Item): Bool)?`.
- Generics are right-associative: `Map of String to List of Num` is a map from String to `List of Num`. Parenthesize the rare other reading.
- A field declaration is a class-body line beginning `_name` or `__name` followed by `:`. Class bodies hold only members today, so nothing else starts that way. It declares; it does not assign.
- `record Name {` at statement level is two identifiers in a row, which is a compile error today, so no existing program changes meaning. `record` stays usable as an identifier.

### 2.4 Why words for generics

This is where the branch point is. Two spellings work:

| | `List of Contact`, `Map of String to Num` | `List<Contact>`, `Map<String, Num>` |
|---|---|---|
| Lexer | no new token, no split | `>>` is one token in the fork's lexer **and** in `sdk/wren/outline.ts` (`PUNCTS`); nested generics need a split in the type parser of both, and in the CodeMirror stream parser |
| Formatter | `of`/`to` are words: existing spacing is already right | `gap()` is token-local; `<` and `>` are in `BINARY`, so it must learn type positions or it prints `List < Num >` (measured today: `Map < String, List < Num >>`) |
| Lineage | Pascal's `array of`, Wren's own `is` and `in` | C++/Java/TypeScript |
| What people already know | readable cold | familiar |
| What pc prints today | would change `typeLabel` (one function) | matches `SIGNATURES.md`, hover, Help |

**Recommendation: words.** They cost less in three tokenizers and one formatter, they sit beside `class Book is Form` and `for (c in list)` as if Wren had always had them, and they are the choice a visitor from our timeline would pause at and then find obvious. The angle-bracket form is the fallback if Eric prefers familiarity (open question 1); the rest of the design is unchanged either way, since only the parser and the printer know the spelling.

### 2.5 Erasure in the fork

- `wren_compiler.c` gains `typeAnnotation()`: a recursive-descent parser over the grammar above that **consumes tokens and emits nothing**. No expression parse, no `CODE_POP` (the fault found in #527), no constant-table entries.
- Call sites: after a parameter name in `finishParameterList` (methods, setters, subscripts, block parameters), after a signature (return), after the name in `variableDefinition` and in `forStatement`, at a field token in a class body, at `record NAME {` in `definition()`, after `class NAME` for `of T`, and between a method's name and its `(` for `of U`.
- The parser's existing one-token lookahead (`current`, `next`) suffices: every annotation is introduced by `:` in a position where `:` is an error today, or by `record NAME`.
- The compiled bytecode of an annotated program is byte-identical to the same program with annotations deleted. The fork's test suite asserts it (compile both, compare the `ObjFn` dumps).
- Optional, behind a compile flag off by default: record each parameter's and local's annotation text in `FnDebug` beside the variable names the fork already records. Only the run-time checks (§ 5.4) and a debugger display need it; T3 ships without it.
- Cost estimate: ~200 lines of C, ~40 test files under `test/language/types/`, one fork PR (`--repo codebutler/wren --base main`), then `WREN_REF` bump and rebuild. Interpreter untouched, so `bench-wren-hook.mjs` should show no change; run it anyway.

### 2.6 What the formatter does

`sdk/wren/format.ts` never moves a line break; annotations add spacing rules only.

- `name: Type` — no space before the colon, one after (the map-colon rule it already applies).
- A return: `)` then `: Type` — `find(name: String): Contact?`. Getter: `count: Num {`.
- `T?` — no space before `?`, and the `?` **does not** bump the ternary counter (measured today: it does, which turns a later `b:` into `b : String`).
- `|` in a type — one space each side. `of` and `to` — one space each side.
- `Fn(A, B): C` — as a call and a return.
- Field declaration lines indent as members.

The formatter learns type positions from the outline (member heads, field lines, record bodies) and from two local patterns (`var NAME :`, `|NAME :`). `sameShape` compares token texts, so it would pass a mangled layout; `format.test.ts` gains golden cases per row of § 2.3 and the corpus gate gains the annotated samples.

## 3. Type system

### 3.1 The model

`TypeRef` becomes a closed union, in a new `sdk/wren/typing/model.ts` (pure, headless), used by the language service **and** produced by the generator's descriptors, so there is one model:

```ts
export type Type =
  | { kind: "class"; name: string; args?: readonly Type[]; static?: true;
      /** Members this use narrows (an event's `source`). */
      refine?: Readonly<Record<string, Type>> }
  | { kind: "union"; of: readonly Type[] }          // T? is union with Null
  | { kind: "literal"; value: string | number }      // "left"
  | { kind: "record"; name?: string; fields: Readonly<Record<string, Field>> }
  | { kind: "fn"; params: readonly Type[]; returns: Type }
  | { kind: "param"; name: string }                  // T inside a generic declaration
  | { kind: "any" };                                 // dynamic: anything goes

export interface Typed { type: Type; tier: "known" | "guessed" }
```

Beside it: `parse.ts` (type text → `Type`, used on annotations and declaration files), `print.ts` (the one printer: hover, hints, Help, `SIGNATURES.md`), `assign.ts` (assignability), `members.ts` (members of a type, substitution of type arguments).

### 3.2 Classes are nominal

A class type is its name; subclasses are assignable to superclasses (`Button` to `Widget`). `Object` is the checked top: a value typed `Object` has Object's members only. `Null` is a class; `Bool`, `Num`, `String`, `List`, `Map`, `Range`, `Fn`, `Fiber`, `Sequence`, `Class` are the core.

### 3.3 Dynamic

- **No annotation and no known source = dynamic.** Members are not checked, anything is assignable to and from it. This is every parameter today.
- Written, it is `Any` — a type-only name, not a class. `Prefs.get` returns `Any`; `JSON.parse` returns `Any`.
- `Any` is contagious through a chain (a member of `Any` is `Any`) and silent in diagnostics.

### 3.4 Core library and generics

- The core classes get a **declaration file**, `sdk/wren/typing/core.wren`: annotated, body-less Wren that the language service parses and the VM never sees. It replaces the hand-kept `CORE_RETURNS` and `ELEMENT_BLOCKS` tables.

  ```wren
  class Sequence of T {
    each(fn: Fn(T)): Null
    map of U(fn: Fn(T): U): Sequence of U
    where(fn: Fn(T): Bool): Sequence of T
    toList: List of T
    count: Num
  }
  class List of T is Sequence of T {
    add(item: T): T
    [index: Num]: T
  }
  class Map of K to V is Sequence of MapEntry of K to V { [key: K]: V? }
  ```

- **Depth.** Type arguments nest without limit in the model. Inference through them is capped at three levels in one chain (a guard, not a language rule).
- **User generics** (`class Stack of T`, and a method's own `of U`) parse everywhere, since library sources the VM compiles need them (`sdk/std/signal.wren`'s `computed of U`). They are documented as a library author's tool; Wrench's templates and samples do not use them.
- **Type arguments are inferred at a call**: a constructor of a generic class takes them from its arguments (`Signal.new(0)` is `Signal of Num`; `Signal.new([])` is `Signal of List of Any` until annotated), and a generic method from its arguments and its block's result.
- `Fn` is always written with its signature when it matters: `Fn(Contact): Bool`. A bare `Fn` is a function of unknown shape.
- `Fiber` is `Fiber of T` for what `call()`/`yield` give; bare `Fiber` is `Fiber of Any`.

### 3.5 Records

A `record` describes a **Map with known string keys**. It is erased: no class exists at run time, `is` cannot test it.

```wren
record Contact { name: String, phone: String?, email: String }

var c: Contact = JSON.parse(text)     // Any assigns to anything: the annotation is the claim
c["name"]                             // String
c["nmae"]                             // unknown-key, did you mean "name"
```

- Subscript by a string **literal** reads the field's type. Subscript by a computed key gives the union of the field types.
- Records are structural among themselves: a map literal with those keys is a `Contact`.
- The generator's `t.record({ … })` becomes the same kind, so `Dialog.show(msg, { "title": …, "buttons": … })` checks its keys and completes them inside the braces.
- A field with `?` may be absent.

### 3.6 Nullability

`T?` is `T | Null`. Descriptor `optional` and `nullable` both map to it. Nothing is nullable unless declared or inferred so. Narrowing (§ 5.2) removes `Null` after a guard. Until narrowing ships, `possibly-null` is not reported at all.

### 3.7 Num and Int

Wren has one number class. `Int`, `Path`, `Text` and `Bytes` are **refinement names**: type-only aliases the generator already distinguishes (`t.int`, `t.path`, `t.text`, `t.bytes`).

| Name | Is | Checked as |
|---|---|---|
| `Int` | a Num that is whole | Num; a literal `1.5` passed to an `Int` is reported; nothing else is |
| `Path` | a String naming a file | String; completion may offer paths |
| `Text` | any value, shown as text | Any |
| `Bytes` | a String used as bytes | String |

User code may write `Int`. The other three exist so generated declarations read truthfully.

`Any` and the four refinement names are built into the notation: they name no class and live in no module, so `unknown-type` and `not-imported` never apply to them, and a program's own class of the same name wins (with an info diagnostic saying so).

### 3.8 Inference

In order; the first that answers wins. The tier is what the source says.

| Thing | Rule | Tier |
|---|---|---|
| Anything annotated | the annotation | known |
| `Foo.new(…)` | `Foo`; for a generic class, its type arguments from the arguments (§ 3.4) | the arguments' tier |
| Literal | its class; a list or map literal takes the join of **all** its items (today: the first) | known when every item agrees, else guessed |
| `var x = expr` | the type of `expr`; if `x` is assigned again, the join of every assignment | the weakest tier among them |
| Field | its declaration line; else the join of its assignments in the class | known / guessed |
| Method return | its annotation; else the join of its `return` expressions and its last expression (today: only `Foo.new(…)`) | known / guessed |
| Getter | same | same |
| Block parameter | its annotation; else what the callee's `Fn(…)` parameter declares, with type arguments substituted from the receiver | known |
| Loop variable | the sequence's `T` | the sequence's tier |
| Handler parameter | the designer (§ 4.2) | known |
| Other parameter | its annotation; else the join over **every call site in the program**, only when the method is private by convention (trailing `_`) or every send of that name resolves to it (§ 4.4) | guessed |
| Same, after a run | the classes observed at run time (§ 4.6) | guessed |

The join of `A` and `B` is their nearest common superclass when it is not `Object`, else the union `A | B`; a join of more than four classes is dynamic.

### 3.9 Checked versus hinted

| | Known | Guessed | Dynamic |
|---|---|---|---|
| Completion after `.` | yes | yes | names the program sends to it elsewhere, marked uncertain |
| Hover | `(parameter) e: PressSample` | `(parameter) e: DragStartSample — from its callers` | `(parameter) e` |
| Inlay hint | not drawn where the text says it | drawn | none |
| Signature help | yes | yes | names only |
| `unknown-member`, `type-mismatch` | reported | never | never |
| Semantic token | resolved | resolved | none (as today) |

## 4. Where types come from with no annotation

### 4.1 Generated bindings

Everything is already in `TypeIR`. Today `bindingReturn` (`sdk/wren/language/library.ts:226`) drops `any`, `void`, `bytes`, `oneOf`, record fields, a map's value type, optional and nullable, enum literals and a block's parameter **types** beyond one level. T2 replaces it with a total mapping:

| Descriptor | Type |
|---|---|
| `t.string` / `t.num` / `t.bool` | `String` / `Num` / `Bool` |
| `t.int`, `t.path`, `t.text`, `t.bytes` | `Int`, `Path`, `Text`, `Bytes` |
| `t.any` | `Any` |
| `t.void` | `Null` |
| `t.enum(["a","b"])` | `"a" \| "b"` |
| `t.list(x)` | `List of X` |
| `t.map(x)` | `Map of String to X` |
| `t.record({…})` | a record |
| `t.handle(C)` / `t.value(C)` | `C` |
| `t.fn({ e: X })` | `Fn(X)` |
| `t.oneOf(a, b)` | `A \| B` |
| `t.optional(x)`, IR `nullable` | `X?` |
| fluent method | returns the receiver's type (`this`) |

Two losses sit upstream of the descriptor and are fixed in the generator: IR `literals` and `nullable` never reach the descriptor, and `t.fn` records a block's **return** nowhere (add `returns` to `t.fn`; `Fn(Item): Bool` for a predicate).

### 4.2 Wrench's designer

The designer is a type source as authoritative as an annotation. Each row is a change to `apps/wrench/language-provider.ts` (and, where named, the service).

| Code | Today | After |
|---|---|---|
| `button1_Click(e)` | `e: PressSample` | `e: PressSample`, `e.source: Button` |
| `text1_KeyDown(e)` (an Input) | `e: KeySample` | same, `e.source: Input` |
| `settingsChanged(e)`, assigned in the designer to eight events of eight controls (bill-splitter: two Inputs' Input, a ComboBox's Change, four Radios' and a Checkbox's Click) | untyped (`handlers()` lists only `Name_Event` names) | `e` is the union of those events' samples, so the members they share complete (`source`, `preventDefault`); `e.source` is the join of the controls' classes |
| A menu item's `handler: Convert_Click` | untyped (filtered out of `eventObjects`) | `e: MenuClickEvent`, `e.source: Menu` |
| One method assigned to events with different samples | untyped | the union of the samples |
| `Form_Load(arg)` | untyped on purpose | `arg` is the join of what the program's `Forms.X.showDialog(…)` calls pass (§ 4.4), guessed; `Any` if none |
| `button1_Click()` and the user types `e.` | nothing: there is no `e` | `unknown-name` on `e` with the fix **Add parameter `e`** (the runtime always passes one argument; a zero-parameter handler is called without it) |
| `names`, `status` inside the form | typed getters of the run class | unchanged |
| `Forms.Card` | typed | unchanged |
| `this.controls` | `List<Widget>` | `List of Widget` |

`e.source` narrowing uses `refine` on the class type (§ 3.1): `{ kind: "class", name: "PressSample", refine: { source: Button } }`. No new class is invented, and hover says `e: PressSample` with `source: Button`.

`LangHandler.paramTypes` becomes `readonly (Type | null)[]`; `handlers(unit)` gains the designer-assigned names. The `unreachable-handler` rule already reads the same assignments, so the two cannot disagree.

### 4.3 The walkthrough: a form handler with no annotations

`apps/wrench/samples/drag-and-drop.wrench`, as shipped:

```wren
class Form1 is Form {
  fruit_DragStart(e) { pick_(e) }
  basket_DragStart(e) { pick_(e) }

  pick_(e) {
    var list = e.source
    if (list.selectedOption == null) return e.preventDefault()
    list.dragData = list.selectedOption
    _moved = false
  }
}
```

1. The caret is after `list.` in `pick_`. The service resolves `list`: a local whose initial value is `e.source`.
2. `e` is a parameter of `pick_`. `pick_` is no handler, and it has no annotation. It ends in `_`, so its callers are collected (§ 4.4): two sends, in `fruit_DragStart` and `basket_DragStart`, each passing its own `e`.
3. `fruit_DragStart` is a handler: the provider's `handlers("f_1")` names it with `paramTypes: [DragStartSample refined { source: ListBox }]`, because control `fruit` is a `ListBox` whose `DragStart` event's sample is `DragStartSample` (`sdk/wren/generated/designer/ListBox.ts`). `basket_DragStart` gives the same.
4. The join of the two arguments is `DragStartSample` with `source: ListBox`. So `e` in `pick_` is that, tier guessed.
5. `e.source` is `ListBox` (the refinement; the descriptor alone says `Widget?`). `list` is `ListBox`.
6. Completion lists `selectedOption`, `dragData`, `options`, `selectedIndex`, … with documentation from the generated descriptor. Hover on `e` reads `(parameter) e: DragStartSample — from its callers`.
7. A typo `list.selectedOptoin` is **not** reported: the tier is guessed. Write `pick_(e: DragStartSample)` and it is — though then `e.source` is `Widget?` unless the annotation is left off or the local is annotated `var list: ListBox = e.source`. The handler methods themselves (`fruit_DragStart`) are known, so a typo on `e.` there is reported with no annotation at all.

Today steps 2–5 give nothing: `e` in `pick_` is untyped and every chain through it stops.

### 4.4 Callers

Whole-program parameter inference, from the symbol index that already lists every send.

- Eligible: a method whose name ends in `_`, or one where every `send:<name>` in the program resolves to this method alone (no other class answers the name). Public methods of a class that other units might call dynamically are not eligible unless every send is resolved.
- The parameter's type is the join of the argument types at every call site; a dynamic argument makes the parameter dynamic.
- Always tier guessed.
- Cost: the index already has the occurrences; this adds one pass per eligible method on re-index, and the callers' argument types enter the "world" signature (`symbols.ts` `unitSignature`) so an edit in one unit reaches another.

### 4.5 Records, JSON, Prefs, Signals

- **Map literals** infer a record: `var blank = {"name": "", "phone": "", "email": ""}` is `{ name: String, phone: String, email: String }`, guessed. `Contacts.all.map {|contact| contact["name"] }` then completes the keys inside the quotes.
- **`JSON.parse` and `Prefs.get`** return `Any`. One annotation at the border types everything downstream: `var settings: Settings = Prefs.get("bill", "settings")`.
- **A Wrench project may declare its Prefs**: a `prefs:` map in the `.wrench` file (`key: type text`), edited in Project Properties. `Prefs.get(app, "key")` with a literal key then returns that type, known. This is a project-format change (version 9) and an open question (5).
- **Signals.** `sdk/std/signal.wren` is annotated in T8: `class Signal of T { construct new(initial: T) … value: T … static computed of U(fn: Fn(): U): Computed of U }`. `Signal.new(0)` is `Signal of Num` with nothing written. The generator's VM rules carry it through: `bindText(signal: Signal of Text)`, and `each(items: Signal of List of T) {|item: T| … }` types the block's `item`.
- **F15/F16.** The brief mentions Records and Components; the plans call F15 *UserControls* and F16 *data binding and Document view*. Both consume this design rather than define it: a UserControl's exposed properties and events are designer metadata (so § 4.2 applies to a form that places one), and F16's `Table` is `Table of R` for a record `R`, so `bindItems(people, "name")` can check and complete the field name.

### 4.6 Runs (observed types)

The VM knows every value's class (`wrenGetSlotClassName`, already exported for the debugger).

- **While paused**, the Immediate window, watches and data tips take each frame local's runtime class as its type. `wireCodeLanguage`'s `values` option grows a `frameTypes()` reader; the scratch unit resolves bare names through it first. Completion at a breakpoint then works on anything, annotated or not.
- **After a run**, optionally: the debug engine records the classes each untyped parameter received (a bounded table per method, filled from the line hook at method entry, debug runs only). They feed the guessed tier, and a code action **Write down observed types** turns them into annotations. The program teaches the editor what it is.
- The second half needs a fork hook at method entry (or a cheap use of the line hook) and is the most speculative part of the design; it is its own late slice.

## 5. Checking

### 5.1 Diagnostics

New codes, beside the existing eight. All read known types only.

| Code | Reports | Default severity | Quick fix |
|---|---|---|---|
| `type-mismatch` | an argument, an assignment to an annotated variable or field, or a `return` whose known type is not assignable to the declared one | warning | change the annotation; wrap (`.toString`, `Num.fromString(…)`) where one conversion is obvious |
| `unknown-type` | an annotation naming no class, record or type parameter | error | did-you-mean; **Add import** when a module defines it |
| `unknown-key` | a string-literal subscript or map-literal key a record does not have | warning | did-you-mean |
| `missing-key` | a map literal passed where a record requires a key it lacks | warning | add the key |
| `possibly-null` | a member sent to a `T?` with no guard | info | insert `if (x == null) return`; (ships with narrowing) |
| `not-callable` | a block whose parameter count no `Fn(…)` the callee declares accepts | warning | fix the block's parameters |
| `redundant-annotation` | off by default | info | remove |

Existing rules sharpen for free: `unknown-member` and `wrong-arity` fire wherever a receiver becomes known (every handler's `e`, every annotated parameter).

A type name in an annotation **is a use of the class**: `not-imported` applies, the import quick fix applies, references and rename include it, and an import used only in annotations is not "unused".

### 5.2 Narrowing

The shipped samples guard with `if (x == null) return` on nearly every nullable. Without narrowing, `possibly-null` would be noise, so they ship together.

- `if (x == null) return|break|continue|Fiber.abort(…)` — `x` is non-null after.
- `if (x != null) { … }` — non-null inside.
- `if (x is Button) { … }` — `Button` inside.
- `x == null ? a : x.name`, `x != null && x.name`, `x == null || x.name`.
- Only locals, parameters and `for` variables narrow. A field narrows within one statement only (another method may assign it).
- An assignment to the variable ends the narrowing.

This is a small forward flow over the token stream per member body, not a control-flow graph.

### 5.3 Strictness

A per-program setting, three levels. Wrench stores it in the project (`project.typing`); Scribe and Slide use a desktop preference beside `yore.wren.semanticColors`.

| Level | Behaviour |
|---|---|
| **Relaxed** (default) | the table above |
| **Strict** | `type-mismatch` and `unknown-key` are errors; `possibly-null` is a warning; a public method's unannotated parameter gets an info with the fix **Annotate from callers** |
| **Off** | no type diagnostics; completion and hover unchanged |

No level blocks a Run. The compiler decides what runs; the checker advises.

### 5.4 Run-time checks (opt-in, last)

- Off by default and absent from a Make App build. On in a Wrench debug run when the project asks.
- The fork's compiler, given `WrenConfiguration.checkAnnotations`, emits at method entry an `is` test per annotated parameter whose type is a class or a union of classes, and at an annotated `return`. Generics are checked shallowly (`List of Contact` checks `List`). Records, literals and `Fn` signatures are not checked.
- A failure aborts the fiber with `TypeError: expected Contact for 'c', got Num` and the debugger stops there like any error.
- Fork cost: ~150 more lines, a second compile mode to test, and the interpreter untouched (the checks are ordinary bytecode). Generic: any embedder can use it.
- It contradicts #519's "purely a tool" position only when switched on. Whether it is worth having at all is open question 6.

Generated bindings already check every argument at run time with `Ensure`; this adds the same for the user's own methods.

## 6. IDE integration

### 6.1 Language service changes

| Feature | Change |
|---|---|
| Model | `TypeRef` → `Type` + tier (`sdk/wren/typing/`). `LangParam.type`, `LangMember.returns`, `LangGlobal.type`, `LangHandler.paramTypes` follow. `LangMember.params` is filled for **user** methods (today the outline never sets it; names are re-read from `display`). |
| Outline | `OutlineMember.params` becomes `{ name, type?: span }[]`; `returns?: span`; field declarations and records become outline entries. `paramsBetween` stops taking every identifier. |
| Scopes | `LocalName.annotation?: span`; a type name in a parameter list is no longer a shadowing parameter; `var x: T = v` keeps its `init`. |
| Completion | members of unions (the intersection, then the rest marked "only on Button"); record keys inside `[" "]` and map literals; enum literals inside quotes where a `"a" \| "b"` is expected; type names after `:` in a type position (classes, records, `of`, `to`); the guessed-tier and dynamic rows of § 3.9. |
| Hover | the printed type and its source: annotation, binding, designer ("the Click event of `addButton`"), callers, a run. |
| Signature help | `label` from the one printer; block parameters show their types (`fn: Fn(change: FileChange)`). |
| Inlay hints | unchanged in kind; never drawn where an annotation says the same; **double-click a type hint to write it** (a code action on the hint's place). Parameters of user methods get type hints when guessed. |
| Go to Definition | on a type name in an annotation: the class, record or declaration. Into generated classes: the declaration tab now shows **real annotated Wren** instead of `// read(path: string) → FileEntry` comments. |
| References, rename | type positions are occurrences (`class:` keys); records get `record:` keys; a record's field renames its string-literal uses that resolve to it. |
| Semantic tokens | one new type, `type` (records, type parameters, `Any`, `Int`); class names in annotations are `class` as elsewhere. `of`/`to`/`record` take the keyword colour in a type position. |
| Code actions | Add annotation (from a hint, from callers, from a run); Annotate all parameters of this method; Generate Event Handler and Extract Method write annotated heads when the unit already uses annotations (`sdk/wren/members.ts` `memberHeader`); Convert map to record. |
| Index | declared parameter, return and field types, records, and callers' argument types enter `unitSignature`. |
| Help parser | `sdk/wren/reference.ts` `parseMember`'s regex accepts `: Type` after the head (measured today: such a member drops out of Help). |
| CodeMirror | `wrenStreamParser` (`sdk/platform/code-editor-vendor.ts`) learns the contextual words so syntax colour is right before semantic tokens land. |

### 6.2 Every surface

| Surface | How it gets types | Work |
|---|---|---|
| Wrench Code tabs | `wrenchLanguageProvider` | § 4.2 |
| Wrench Immediate | scratch unit on the same service | frame types while paused (§ 4.6) |
| Wrench watches, Quick Watch | plain `Input` today | become `CodeEditor.commandLine()` on the scratch unit (the code-editing-everywhere rule); the value's class is shown |
| Wrench data tips, Locals | value only | `name: Class = value` |
| Scribe | inline provider, units only | nothing beyond the service; droplets' `Main` statics (`onRun`, `onOpen(path)`) become provider handlers with types |
| Scribe editing a Buzz script | no `Chat` class in scope | Scribe picks a provider by the file's folder: under `/Home/Library/Buzz/Scripts`, Buzz's prelude classes and its callback types. The registry is a public seam (`sdk/wren/language/`), Buzz registers into it; no cross-app import |
| Slide button scripts | `slideScriptProvider` | the prelude's `Slide` class gets annotations; `G` stays `Map of String to Any` |
| Help examples | read-only `CodeEditor`, no service | wire `wireCodeLanguage` read-only (hover and Go to Definition; no diagnostics, no lightbulbs) |
| Web pages (`<?wren ?>`) | none | out of scope; noted |
| Text opening `.wren` | highlight only | out of scope |

### 6.3 Generator and Help

- **One printer.** `typeLabel` (`sdk/wren/bindings/types.ts:203`) is replaced by `typing/print.ts`. `SIGNATURES.md` regenerates in the annotation syntax: `list(path: String): List of FileEntry`, `type(value: "button" | "submit" | "reset")`, `watch(prefix: String, fn: Fn(FileChange)): FileWatch`. The diff is large and mechanical; review it once.
- **Typed declaration files.** `bun run build:wren-bindings` additionally emits `docs/wren/declarations/<module path>.wren`: body-less annotated Wren with the JSDoc as comments, committed and `--check`ed like the rest. They are what a declaration tab opens, what Help links to, and a readable record of the API.
- **Round-trip gate.** A test parses every declaration file with `typing/parse.ts` and asserts the types equal the descriptor-derived ones. This proves the notation can say everything the generator knows; a `TypeIR` shape it cannot say fails generation.
- **The language service still loads from descriptors**, not by parsing the declaration files at startup (no new boot cost).
- **Runtime Wren.** `emitWrenModule` writes annotated heads into the source the VM compiles, once T3 is in, so the debugger and any run-time check see the same types. They are erased; the boot cost is the extra tokens. Measure `loadStdlibModules()` before and after and drop this if it moves by more than 5%.
- **Help's API Reference** prints the Wren signature from the same printer beside the TypeScript one. Hand-written Wren modules (`std/json`, `std/signal`, `folder-action`) get real types from their annotated source, which retires `typed: display` for them; `HAND_WRITTEN_TWINS` stays as the join to their TypeScript page.
- **`@wren-type`** takes the annotation syntax (`@wren-type fn = Fn(Item): Bool`) instead of the `t.*` mini-language.

### 6.4 Performance

The service is synchronous on the main thread, debounced (highlights 60 ms, completion 80 ms, diagnostics 300 ms). Measured today on a 2000-line unit: re-index ~20 ms, classify ~2 ms, hints ~8 ms; the 20 × 240-method project test asserts `editMs < 120`.

Budgets, asserted in tests off CI as the existing ones are:

| Operation | Budget |
|---|---|
| Re-index one 2000-line unit after an edit, with annotations and caller joins | ≤ 30 ms |
| Diagnostics for that unit, with type rules and narrowing | ≤ 30 ms |
| Completion scope | ≤ 10 ms |
| Project of 20 × 240 methods, one keystroke | `editMs < 120` (unchanged) |

What keeps it there: types are memoized per query as now; caller joins are computed on re-index, not per query; narrowing runs per member body on demand; assignability is memoized per pair of type identities.

**Worker threshold.** If any single service call exceeds 50 ms at p95 on the project test, or the frame-clock watch (`yore.canvas.clockDebug`) attributes a stall to `[wren-lang]`, the service moves to a module worker. It is already pure and headless, and the provider's answers are plain values, so the move is a protocol (provider snapshot in, answers out) and not a rewrite. The design does not move it pre-emptively: a worker round trip on every completion costs more than 10 ms of synchronous work saves.

Debug: `localStorage["yore.wren.langDebug"]` gains `types` lines (the resolved type, its tier and its source, per query) and `callers` lines (the joins computed on re-index).

## 7. Rollout

Each slice is one PR against `wrench-integration`. "Fork" marks a `codebutler/wren` PR first.

| # | Slice | Contents | Depends |
|---|---|---|---|
| **T1** | **Wrench handlers** | `handlers(unit)` lists designer-assigned handlers and menu `handler:` methods with their samples; a method assigned to several events gets the join; `e.source` narrowed to the control's class (a provider-side member override carried on `TypeRef`, no model rewrite); parameters of `_`-suffixed helpers inherit the type when every caller passes a typed handler parameter; `unknown-name` on `e` in a zero-parameter handler offers **Add parameter `e`**. Tests over the shipped samples (`drag-and-drop`, `bill-splitter`, `resizable-notes`, `minesweeper`). | — |
| T2 | Type model | `sdk/wren/typing/` (model, print, assign, members); total descriptor mapping; generator carries `literals`, `nullable`, `t.fn` returns; unions, records, literals, nested generics; completion of record keys and enum literals in calls into bindings; printer still emits today's spelling. | — |
| T3 | Grammar (Fork) | `typeAnnotation()` and its call sites; byte-identical-bytecode tests; `WREN_REF` bump, rebuild. | decision 1 |
| T4 | pc reads the grammar | tokenizer words, outline, scopes, `reference.ts` regex, formatter rules and golden tests, stream parser. No types consumed yet: annotated text parses, formats, outlines and compiles. Corpus gates green. | T3 |
| T5 | Annotations are types | parameters, returns, locals, fields, block and loop variables; user `LangMember.params`; hover, completion, signature help, hints, Go to Definition, references and rename in type positions, `unknown-type`, `not-imported`; Add annotation actions; `unitSignature`. | T2, T4 |
| T6 | One notation | printer switches to the annotation syntax; `SIGNATURES.md` regenerated; declaration files and round-trip gate; declaration tabs show real Wren; Help API Reference; `@wren-type` syntax. | T5 |
| T7 | Checking | `type-mismatch`, `not-callable`, narrowing, `possibly-null`; strictness levels; quick fixes. | T5 |
| T8 | Library sources | `core.wren` declarations replace `CORE_RETURNS`/`ELEMENT_BLOCKS`; `signal.wren`, `json.wren`, `folder-action.wren`, Buzz and Slide preludes annotated; `Signal of T` end to end; generated VM rules (`bind`, `each`) typed. | T5 |
| T9 | Records | `record` declarations, map-literal inference, `unknown-key`, `missing-key`, Convert map to record; Wrench `prefs:` schema if approved. | T5 (grammar part rides T3) |
| T10 | Callers | whole-program parameter inference in general (T1 has the handler case); full return inference; Annotate from callers. | T5 |
| T11 | Surfaces | Immediate/watches/data tips with frame types; watches become code editors; Scribe provider by folder (Buzz, droplets); Help examples wired read-only. | T5 |
| T12 | Observed types (Fork) | per-method observed classes in debug runs; Write down observed types. | T11, decision 7 |
| T13 | Run-time checks (Fork) | § 5.4. | T5, decision 6 |
| T14 | Samples and docs | annotate shipped samples where it teaches (not everywhere); `docs/wren/` language page on annotations with runnable examples; blog post. | T7 |

T1 and T2 are independent and can run in parallel. T3 can start as soon as the syntax is decided. T1 alone fixes the reported symptom for the cases Wrench's own samples hit.

### Risks

| Risk | Mitigation |
|---|---|
| The fork's single-pass compiler has a corner where `:` is already legal after a name (a map literal key on a line beginning with an identifier) | annotations are recognised only at declaration sites, never in expression position; the fork's tests include map literals at each neighbouring site |
| Contextual `of`/`to` collide with a program's identifiers | they are words only after `:` in a type; a variable named `of` elsewhere is untouched; corpus grep before T3 |
| `record` as a contextual declaration surprises | `record X {` is a compile error today; the check is two tokens |
| Guessed types read as promises | hover names the source; guessed types never produce diagnostics; inlay hints draw them in the hint style |
| Caller inference makes edits in one unit re-index others | it enters the world signature only when the join changes; measured against the 120 ms budget |
| Annotated Wren no longer runs on stock Wren | true, and accepted: the fork is the language here. Deleting annotations gives back stock Wren mechanically (a formatter mode can do it) |
| `SIGNATURES.md` churn breaks the review habit | T6 is one mechanical regeneration, reviewed once, no semantic change in that PR |
| Run-time checks change behaviour | off by default, debug runs only, never in Make App output |
| The ~600-text corpus gates | T4 lands with zero annotated shipped texts; annotations enter the corpus only in T8 and T14, each under the format and compile gates |

## 8. Examples

### 8.1 A Wrench form

Before (as shipped; what the editor knows today):

```wren
class BillSplitter is Form {
  settingsChanged(e) {                    // e: untyped — assigned in the designer
    tipCustomValue.enabled = tipCustom.checked
    show_()
  }

  personName_KeyDown(e) {                 // e: KeySample
    if (e.key == "Enter") e.preventDefault()
  }

  addButton_Click() {
    var contact = Forms.Card.showDialog({"contact": blank_(), "title": "New Contact"})
    if (contact == null) return
    Contacts.add(contact)                 // contact: untyped
  }

  total_(items, rate) {                   // both untyped; result untyped
    var sum = 0
    for (item in items) sum = sum + item["cents"]
    return sum * (1 + rate / 100)
  }
}
```

The form is condensed from `bill-splitter.wrench` and `address-book.wrench`. After T1, **the same text**: `e` in `settingsChanged` is the union of its eight events' samples, with `source: Input | ComboBox | Radio | Checkbox`; `e.source` in `personName_KeyDown` is `Input`. After T10, `items` and `rate` are guessed from `total_`'s callers and its result is `Num`.

After, with the annotations a careful author would add (nothing else changes):

```wren
record Contact { name: String, phone: String?, email: String }
record Item { label: String, cents: Int }

class BillSplitter is Form {
  _items: List of Item

  settingsChanged(e) {
    tipCustomValue.enabled = tipCustom.checked
    show_()
  }

  addButton_Click() {
    var contact: Contact? = Forms.Card.showDialog({"contact": blank_(), "title": "New Contact"})
    if (contact == null) return
    Contacts.add(contact)                 // Contact: narrowed
  }

  total_(items: List of Item, rate: Num): Num {
    var sum = 0
    for (item in items) sum = sum + item["cents"]      // item: Item; "cents" completes
    return sum * (1 + rate / 100)
  }
}
```

### 8.2 A window built in code, with Signals and `each`

Before: `count`, `names`, `item` and `e` are all untyped past the first step.

```wren
import "gui/toolkit" for Window, Column, Row, Label, Button, Input
import "std/signal" for Signal

var names = Signal.new([])
var count = Signal.computed { names.value.count }

var field = Input.new()
var list = Column.new()
list.each(names) {|name| Label.new(name) }

var add = Button.new("Add")
add.onClick {|e|
  names.value = names.value + [field.value]
  field.value = ""
}

Window.new().title("Names").child(Row.new().child(field).child(add)).child(list).show()
```

After T8, with **one** annotation (an empty list has no items to infer from):

```wren
var names: Signal of List of String = Signal.new([])
var count = Signal.computed { names.value.count }      // Computed of Num

list.each(names) {|name| Label.new(name) }             // name: String
add.onClick {|e|                                       // e: PressSample, source: Button
  names.value = names.value + [field.value]            // List of String + List of String
  names.value = names.value + [field]                  // type-mismatch: Input is not a String
}
```

### 8.3 A JSON record

Before:

```wren
import "std/json" for JSON
import "system/files" for Files

var text = Files.read("/Home/Documents/contacts.json").body
var contacts = JSON.parse(text)
for (c in contacts) System.print(c["nmae"])            // prints null; nothing flags it
```

After:

```wren
record Contact { name: String, phone: String?, email: String }

var text = Files.read("/Home/Documents/contacts.json").body     // FileEntry.body: String?
var contacts: List of Contact = JSON.parse(text)                // Any → the claim
for (c in contacts) System.print(c["nmae"])                     // unknown-key: did you mean "name"
System.print(contacts[0]["phone"].count)                        // possibly-null (info)
```

With run-time checks on (T13), nothing more happens here: records are not checked at run time. A `validate` helper generated from a record is a possible follow-up, not part of this design.

## 9. Open questions for Eric

1. **Generics spelling.** `List of Contact` / `Map of String to Num` (recommended, § 2.4) or `List<Contact>` / `Map<String, Num>`? Everything else is independent of the answer; T3 waits on it.
2. **Return spelling.** `find(name: String): Contact?` (recommended: one token, Pascal, matches #519 and #527) or `-> Contact?` (a new token in two lexers and the formatter)?
3. **Which case did you hit?** `button1_Click(e)` with the default name is typed today. If `e.` completed nothing, it was one of: the bare `button1_Click()` stub, a designer-assigned shared handler, a menu handler, or a helper. T1 covers all four; knowing which one tells us whether there is also a plain bug to find first (instrument with `yore.wren.langDebug` before theorizing).
4. **Should a new handler's stub always declare `e`?** Today a Click stub is bare on purpose (`widget-control.ts:405`). Always writing `(e)` makes `e.` work at once and costs one unused parameter per handler.
5. **Prefs schema in the project file** (§ 4.5): worth a `.wrench` version bump, or is one annotation at the read enough?
6. **Run-time checks** (§ 5.4): wanted at all? They are the one part that changes what a program does, and only when asked.
7. **Observed types** (§ 4.6): worth a fork hook at method entry? The paused-frame half needs no fork change and is in T11 regardless.
8. **`record`**: erased description of a Map (this design), or should it also make a real class with getters, so `c.name` works? The second is a bigger language change and collides with F16's `Table`.
9. **Strictness default**: Relaxed everywhere, or Strict for new Wrench projects?

## 10. Decisions (Eric, date)

None yet.
