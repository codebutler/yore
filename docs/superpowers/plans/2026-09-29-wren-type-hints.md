# Wren type annotations — design

**Status:** design, for review. Nothing here is implemented. Revised 2026-09-29 after three rulings (§ 10): no guessing, no magic naming, a notation of words.
**Date:** 2026-09-29
**Branch of record:** `wrench-integration`
**Scope:** an optional, erased type notation for Wren (in the `codebutler/wren` fork), the type model and checker in `sdk/wren/language/`, explicit event wiring in Wrench, and how every Wren editing surface gets types.
**Depends on:** the bindings generator (`2026-09-23-wren-bindings-generation.md`), G1 (`2026-09-25-wrench-g1.md`), the language service slices 1–6 (`.claude/rules/wren.md`).
**Prior art read (read-only, never contacted):** wren-lang/wren issue #519 and its closed PR #527.

A word on names. "Type hints" already names a shipped feature: the inlay labels after a `var` (`yore.wren.inlayTypes`, `sdk/wren/language/hints.ts`). In this document an **annotation** is a type written in the source; a **hint** stays the inlay label the editor draws.

## 0. Summary

1. **One rule: a type is declared, or it is certain, or there is none.** Declared means written in the source or generated from TypeScript. Certain means it cannot be wrong whatever else the program does (a literal, `Foo.new()`, the result of a declared member). Nothing is inferred from callers, from the first item of a list, from a run, or from a name.
2. **No magic naming.** Today Wrench wires `button1_Click` to `button1`'s Click by its name, and the editor types `e` from that same name. Both go. Every handler is an explicit entry in the project file (the `handlers:` map shared handlers already use), and the method's type is in its own head: `addContact(e is PressSample)`. Wrench writes both when it creates the handler.
3. **Annotations are real grammar in the fork, parsed and erased, and written in words.** Wren already says `class Book is Form`, `x is Num` and `for (c in list)` where other languages use symbols; types continue that. Four words, two of them Wren's own: `is`, `of`, `to`, `or`.

   ```wren
   total(items is List of Item, taxRate is Num) is Num { … }
   var byName is Map of String to Contact = {}
   find(name is String) is Contact or Null { … }
   names.each {|c is Contact| … }
   ```

4. **The user rarely types an annotation.** The system API is generated with full types; Wrench writes handler heads; blocks take their parameters' types from the declared member they are passed to; an override takes its parameters' types from the method it overrides. What is left to write by hand is the user's own methods, fields, and values that arrive as `Any` (JSON, Prefs).
5. **Runtime semantics do not change.** Annotations compile to nothing. Opt-in run-time checks (debug runs only) are the last slice and may never ship.
6. **First slices** (§ 7): T1 the fork grammar, T2 pc reads it, T3 Wrench's explicit wiring with annotated stubs. The form-handler fix lands in T3. It cannot come sooner, because the fix **is** the annotation.

### What is true today (measured on `wrench-integration`)

A probe against the real language service and `hello.wrench`:

| Handler written as | Hover on `e` | `e.` |
|---|---|---|
| `helloButton_Click(e) {` | `(parameter) e: PressSample` | PressSample's members |
| `helloButton_Click() {` — the stub Wrench generates for a Click | nothing | nothing |
| `helper_(e) {` | nothing | nothing |

The first row works through the method's name: the provider lists `<control>_<Event>` names with the class the runtime passes (`LangHandler.paramTypes`), and the service matches the enclosing method's name against that list. On `main` the same mechanism gives the older hand-written `Event` classes. This is the mechanism ruling 2 removes.

## 1. Goals and non-goals

### Goals

- Completion, hover, signature help and diagnostics work inside form handlers, blocks, user methods, fields, and on values from JSON and Prefs.
- **Everything the editor says about a type can be read in a declaration.** Go to Definition on a type always lands on text: the user's source or a generated declaration file.
- **Gradual.** Every existing Wren text compiles and behaves identically. An annotation is never required to run a program.
- **One notation.** What the programmer writes, what hover shows, what Help's API Reference prints, what `SIGNATURES.md` records and what a declaration tab displays are the same spelling.
- **No main-thread stalls.** Budgets in § 6.4, measured, with a stated threshold for moving the service to a worker.
- **False positives stay worse than misses.**

### Non-goals

- Soundness. A `List of Contact` may hold a Num at run time; the checker reports what it can prove from declarations.
- Inference beyond § 3.8. No whole-program analysis, no flow-joined types, no types learned from runs.
- Type-directed behaviour: no overloading by type, no dispatch on annotations, no reflection over them in v1.
- Structural typing of classes, variance annotations, conditional or mapped types.
- A second syntax for the same thing (no comment or attribute form).
- Anything pc-specific in the fork. The grammar is generic Wren; the checker is pc's.
- Migration of Wrench projects (the no-back-compat rule): the project format and the samples change directly.

## 2. Syntax

### 2.1 The constraint that decides it

The fork's compiler runs on every Wren text pc touches: the editor's live compile check (`sdk/wren/compile-check.ts`), `format.test.ts` ("compiles the same on the real VM before and after"), `wren-examples.test.ts`, `samples.test.ts`. So a notation the compiler does not accept is a compile error everywhere.

| | A. Attributes / comments | B. Grammar in the fork, erased | C. pc strips before compile |
|---|---|---|---|
| Fork change | none | ~250 lines in `wren_compiler.c` + tests | none |
| Parameters, returns | `#types(e = "KeySample", returns = "Bool")` above the method | `f(e is KeySample) is Bool` | same as B |
| Locals, fields, block and `for` variables | **no site** (attributes attach to classes and methods only) | yes | yes |
| One source for debugger, hot-swap, line attribution | yes | yes | **no**: every consumer needs the stripped text and a map back |
| Reads as | configuration | the language | the language |

**Recommendation: B.** A cannot reach a local, a field or a block parameter. C breaks the one-source assumption of `source-lines.ts`, `hot-swap.ts`, the debugger and the formatter gate, and it means a `.wren` file is not Wren.

### 2.2 What upstream's discussion settled

- **#519** proposed `foo: Foo`, a `: Type` return, unions with `/` (`Foo/null`), generics in square brackets (`List[Foo/Num]`), and insisted the notation be "purely a tool for programming", not run-time assertions. One maintainer confirmed the intent was compile-time only; another participant objected to generic arguments as a precedent; a later comment suggested `|` for unions. No decision was recorded.
- **#527** implemented colon annotations on variables, parameters, returns, subscripts and setters by parsing the type **as an expression** and emitting a `CODE_POP`. It was questioned for generating bytecode for something ignored, and closed unmerged.

What this design takes: one marker for parameters, returns and variables alike; tooling-only semantics; no new reserved words. What it changes: a **type grammar of its own** (not an expression, so nothing is emitted), and words in place of every symbol the thread proposed.

### 2.3 The notation

```ebnf
annotation  = "is" type
type        = primary { "or" primary }
primary     = NAME [ "of" type [ "to" type ] ]
            | "Fn" "(" [ type { "," type } ] ")" [ "is" type ]
            | STRING                         (* a literal: "left" or "right" *)
            | "(" type ")"
```

| Word | Means | In Wren today |
|---|---|---|
| `is` | "has the type" | reserved: `class A is B`, the `x is Num` test |
| `of` | a type's argument | an identifier; a word only inside a type |
| `to` | a Map's value type | an identifier; a word only inside a type |
| `or` | one type or another | an identifier; a word only inside a type |

There is no symbol in the notation. A value that may be null is `Contact or Null`: `Null` is already a class, so nullable needs no sign of its own. A type is written on one line.

| Site | Written |
|---|---|
| Parameter | `add(item is Item, count is Num)` |
| Return | `find(name is String) is Contact or Null` |
| Getter | `count is Num { _items.count }` |
| Setter | `text=(value is String) { … }` |
| Subscript | `[index is Num] is Item { … }` and `[index is Num]=(value is Item) { … }` |
| Operator | `+(other is Vec) is Vec { … }`, `- is Vec { … }` |
| Constructor | `construct new(name is String) { … }` (no return: it is the class) |
| Static | `static load(path is String) is List of Contact { … }` |
| Foreign | `foreign static now() is Num` |
| Local | `var total is Num = 0`, `var pending is Contact or Null` |
| Loop variable | `for (c is Contact in contacts) { … }` |
| Block parameter | `contacts.each {\|c is Contact\| … }` |
| Field | a line in the class body: `_items is List of Item` / `__all is Map of String to Contact` |
| Function type | `filter(keep is Fn(Item) is Bool) is List of Item` |
| Record (§ 3.5) | `record Contact { name is String, phone is String or Null, email is String }` |
| Generic class | `class Stack of T { push(item is T) { … } }` (§ 3.4) |
| Generic method | `static computed of U(fn is Fn() is U) is Computed of U` (a type parameter between the name and the parameters; § 3.4) |

Rules that keep it unambiguous:

- **`is` after a declared name is an annotation; `is` in an expression is the test.** `var ok is Bool` declares; `var ok = x is Bool` tests. A name being declared is never an expression, so the two never meet. The compiler decides by position alone.
- `class A is B` keeps its meaning. A generic class with a superclass is `class List of T is Sequence of T`. A type parameter's bound goes in parentheses so it cannot be read as the superclass: `class PressSample of (Source is Widget) is Value_`.
- A class may define the `is` operator (`is(other) { … }`); that is a member named `is`, followed by `(`. An annotated getter is a name followed by `is`.
- `Fn(Item) is Bool or Null` is a function returning `Bool or Null`; a function that may itself be null is `(Fn(Item) is Bool) or Null`.
- Generics are right-associative: `Map of String to List of Num` is a map from String to `List of Num`. `or` binds loosest: `List of Num or Null` is a list or null; a list of nullable numbers is `List of (Num or Null)`.
- A field declaration is a class-body line beginning `_name` or `__name` followed by `is`. Class bodies hold only members today, so nothing else starts that way. It declares; it does not assign.
- `record Name {` at statement level is two identifiers in a row, which is a compile error today, so no existing program changes meaning. `record` stays usable as an identifier.

### 2.4 Why words

Three consistent spellings were compared. A mix of them (the first draft had a colon, `?` and `|` beside `of` and `to`) was rejected: all symbols or all words.

| | Words: `items is List of Item` | Symbols, angle: `items: List<Item>` | Symbols, square: `items: List[Item]` |
|---|---|---|---|
| New tokens in the fork's lexer | none | none, but `>>` must be split inside a type | none |
| pc tokenizers (`outline.ts`, the stream parser) | unchanged | `>>` split in each | unchanged |
| Formatter | existing spacing is already right: every part is a word | must learn type positions: `<`, `>` and `?` are spaced as operators today (measured: `List < Num >`, and a `?` makes the next `b:` print as `b : String`) | must learn them for `?` |
| Block parameters | `{\|v is Num or String\| … }` | a union's `\|` collides with the closing `\|` | same collision |
| Nullable | `Contact or Null` | `Contact?` | `Contact?` |
| Fits Wren | `is`, `in`, `for`, `as`, `class … is …` are already words | Wren uses symbols for arithmetic and comparison only | reads as indexing |
| Matches what pc prints today | no: hover, Help and `SIGNATURES.md` are regenerated once (T7) | yes | no |
| Length | longest | shortest | shortest |

**Decision: words** (§ 10). They are the cheapest to build, since no tokenizer and no formatter rule changes, and they are the spelling a Wren programmer would guess. The cost is length, and one regeneration of the printed signatures.

`is` was chosen over `as` for the marker. Both are reserved in Wren already (`as` renames an import). `is` states a fact about the name, the way `class Book is Form` does; `as` reads as a conversion in most languages. Open question 1.

### 2.5 Erasure in the fork

- `wren_compiler.c` gains `typeAnnotation()`: a recursive-descent parser over the grammar above that **consumes tokens and emits nothing**. No expression parse, no `CODE_POP` (the fault found in #527), no constant-table entries.
- Call sites (each begins at the word `is`): after a parameter name in `finishParameterList` (methods, setters, subscripts, block parameters), after a signature (return), after the name in `variableDefinition` and in `forStatement`, at a field token in a class body, at `record NAME {` in `definition()`, after `class NAME` for `of T`, and between a method's name and its `(` for `of U`.
- The parser's existing one-token lookahead suffices: every annotation is introduced by `is` directly after a name being declared, where `is` is an error today, or by `record NAME`.
- The compiled bytecode of an annotated program is byte-identical to the same program with annotations deleted. The fork's test suite asserts it.
- Optional, behind a compile flag off by default: record each parameter's annotation text in `FnDebug` beside the variable names the fork already records. Only the run-time checks (§ 5.4) need it.
- Cost estimate: ~250 lines of C, ~40 test files under `test/language/types/`, one fork PR (`--repo codebutler/wren --base main`), then `WREN_REF` bump and rebuild. Interpreter untouched; run `bench-wren-hook.mjs` anyway.

### 2.6 What the formatter does

`sdk/wren/format.ts` never moves a line break. `is` is already in its keyword list; `of`, `to` and `or` are identifiers, which it spaces as words. So annotated text formats correctly with **no new rule**: measured, `formatWren` leaves every row of § 2.3 as written. The mangling measured on the symbol spellings (`- >`, `List < Num >`, `b : String`) cannot occur. Field declaration lines indent as members. `format.test.ts` gains golden cases per row of § 2.3 to hold it there.

## 3. Type system

### 3.1 The model

`TypeRef` becomes a closed union, in a new `sdk/wren/typing/model.ts` (pure, headless), used by the language service **and** produced from the generator's descriptors:

```ts
export type Type =
  | { kind: "class"; name: string; args?: readonly Type[]; static?: true }
  | { kind: "union"; of: readonly Type[] }          // T? is union with Null
  | { kind: "literal"; value: string | number }      // "left"
  | { kind: "record"; name?: string; fields: Readonly<Record<string, Field>> }
  | { kind: "fn"; params: readonly Type[]; returns: Type }
  | { kind: "param"; name: string }                  // T inside a generic declaration
  | { kind: "any" };                                 // written `Any`
```

An expression has a `Type` or it has none. There are no tiers and no confidence.

Beside it: `parse.ts` (type text → `Type`), `print.ts` (the one printer: hover, hints, Help, `SIGNATURES.md`), `assign.ts` (assignability), `members.ts` (members of a type, substitution of type arguments).

### 3.2 Classes are nominal

A class type is its name; subclasses are assignable to superclasses. `Object` is the checked top: a value typed `Object` has Object's members only. `Null` is a class.

### 3.3 Untyped and `Any`

- **Untyped**: no declaration and no certain inference. No completion after `.`, no hover type, no diagnostics about it. Under Strict (§ 5.3) an untyped parameter or field is itself reported, so the gap is visible.
- **`Any`**: written deliberately. Anything is assignable to and from it and its members are not checked. `Prefs.get` and `JSON.parse` return `Any`. It is a type-only name, not a class.
- The difference matters: `Any` is a statement ("this can be anything"); untyped is an omission.

### 3.4 Core library and generics

- The core classes get a **declaration file**, `sdk/wren/typing/core.wren`: annotated, body-less Wren that the language service parses and the VM never sees. It replaces the hand-kept `CORE_RETURNS` and `ELEMENT_BLOCKS` tables.

  ```wren
  class Sequence of T {
    each(fn is Fn(T)) is Null
    map of U(fn is Fn(T) is U) is Sequence of U
    where(fn is Fn(T) is Bool) is Sequence of T
    toList is List of T
    count is Num
  }
  class List of T is Sequence of T {
    add(item is T) is T
    [index is Num] is T
  }
  class Map of K to V is Sequence of MapEntry of K to V { [key is K] is V or Null }
  ```

- **User generics** (`class Stack of T`, and a method's own `of U`) parse everywhere, since library sources the VM compiles need them (`sdk/std/signal.wren`). They are a library author's tool; Wrench's templates and samples do not use them.
- **Type arguments at a call** come from the declared parameter types and the arguments' types: `Signal.new(0)` is `Signal of Num` because the constructor is declared `new(initial is T)` and `0` is a Num. Where an argument is untyped or empty (`Signal.new([])`), the type argument is unresolved and the result is untyped until annotated.
- A type parameter may have a bound: `class PressSample of (Source is Widget)`. A bare `PressSample` is then `PressSample of Widget` (§ 4.2).
- `Fn` is written with its signature when it matters: `Fn(Contact) is Bool`.

### 3.5 Records

A `record` describes a **Map with known string keys**. It is erased: no class exists at run time, `is` cannot test it.

```wren
record Contact { name is String, phone is String or Null, email is String }

var c is Contact = JSON.parse(text)     // Any assigns to anything: the annotation is the claim
c["name"]                             // String
c["nmae"]                             // unknown-key, did you mean "name"
```

- Subscript by a string **literal** reads the field's type. Subscript by a computed key is untyped.
- A map literal is a record only where a record is **expected** (an annotated variable, a declared parameter): its keys are then checked. A map literal on its own is a `Map`.
- The generator's `t.record({ … })` becomes the same kind, so `Dialog.show(msg, { "title": …, "buttons": … })` checks its keys and completes them inside the braces.

### 3.6 Nullability

There is no nullable sign: a value that may be null is `T or Null`. Descriptor `optional` and `nullable` both map to it. Narrowing (§ 5.2) removes `Null` after a guard. Until narrowing ships, `possibly-null` is not reported.

### 3.7 Num and Int

Wren has one number class. `Int`, `Path`, `Text` and `Bytes` are **refinement names**: type-only aliases the generator already distinguishes.

| Name | Is | Checked as |
|---|---|---|
| `Int` | a Num that is whole | Num; a literal `1.5` passed to an `Int` is reported; nothing else is |
| `Path` | a String naming a file | String |
| `Text` | any value, shown as text | Any |
| `Bytes` | a String used as bytes | String |

`Any` and the four refinement names are built into the notation: they name no class and live in no module, so `unknown-type` and `not-imported` never apply to them.

### 3.8 Inference: only what is certain

This is today's `strict` query, which becomes the **only** query. Each rule's result cannot be changed by code elsewhere.

| Thing | Its type |
|---|---|
| Anything annotated | the annotation |
| Literal | `String`, `Num`, `Bool`, `Null`, `Range of Num` |
| List or map literal | `List of T` / `Map of K to V` when **every** item is certain and of one class; else `List` / `Map` with no arguments |
| `Foo.new(…)` | `Foo`; a generic class's arguments per § 3.4 |
| A class name | the class itself |
| `this` | the enclosing class |
| A send to a typed receiver | the member's **declared** return, type arguments substituted |
| `var x = expr`, never assigned again | the type of `expr` |
| `var x = expr`, assigned again | none, unless annotated |
| Field | its declaration line; none otherwise |
| Method or getter of the user's | its annotation; none otherwise |
| Parameter | its annotation; or, for an **override**, the overridden method's declared parameter; none otherwise |
| Block parameter | its annotation; or the type the callee's declared `Fn(…)` parameter gives it |
| Loop variable | its annotation; or the sequence's `T` |
| After a guard | narrowed (§ 5.2) |

**Removed from today's service**: a list's element from its first item, a list's element from what is later `add`ed to it (`listFromAdds`), a field's type from its first assignment, a method's return from a body that "plainly constructs" (`constructedReturn`), a getter's return from its returned expression, and a parameter's type from its method's name. Each is replaced by an annotation the user can see.

**Consequence to accept:** some completions that work today stop until the code is annotated (`__all = []` then `__all.add(Contact.new(…))` no longer makes `__all` a list of Contact). T3 annotates the shipped samples in the same PR so nothing regresses there, and each loss has a one-keystroke fix: the `untyped` diagnostic's **Add annotation** action (§ 5.1).

### 3.9 The override rule

A method that overrides one declared in a superclass takes its parameter and return types from that declaration when it writes none of its own. This is not a guess: a subclass must accept what its superclass's callers pass.

It is what types a program's entry points without a naming convention special to the editor. A droplet is `class Main is Droplet`, and `Droplet` declares `onOpen(path is Path)`, so `onOpen(path)` in the droplet is typed by inheritance like any other override (§ 6.2).

## 4. Where types come from

### 4.1 Generated bindings

Everything is already in `TypeIR`. Today `bindingReturn` (`sdk/wren/language/library.ts:226`) drops `any`, `void`, `bytes`, `oneOf`, record fields, a map's value type, optional and nullable, and enum literals. T4 replaces it with a total mapping:

| Descriptor | Type |
|---|---|
| `t.string` / `t.num` / `t.bool` | `String` / `Num` / `Bool` |
| `t.int`, `t.path`, `t.text`, `t.bytes` | `Int`, `Path`, `Text`, `Bytes` |
| `t.any` | `Any` |
| `t.void` | `Null` |
| `t.enum(["a","b"])` | `"a" or "b"` |
| `t.list(x)` | `List of X` |
| `t.map(x)` | `Map of String to X` |
| `t.record({…})` | a record |
| `t.handle(C)` / `t.value(C)` | `C` |
| `t.fn({ e: X })` | `Fn(X)` |
| `t.oneOf(a, b)` | `A or B` |
| `t.optional(x)`, IR `nullable` | `X or Null` |
| fluent method | returns the receiver's type |

Two losses sit upstream of the descriptor and are fixed in the generator: IR `literals` and `nullable` never reach the descriptor, and `t.fn` records a block's **return** nowhere (add `returns`).

### 4.2 Wrench: explicit wiring

**The project file names every handler.** A control's (and the form's, and a menu item's) `handlers:` map is the only thing that connects an event to a method. The mechanism exists today for shared handlers; it becomes the only one.

```yaml
- id: c_add
  type: Button
  name: addButton
  handlers:
    Click: addContact
```

```wren
addContact(e is PressSample) {
  …
}
```

| Piece | Today | After |
|---|---|---|
| Run-time dispatch (`sdk/wren/runtime/prelude.ts`) | the designer-picked method, else the default `name_Event` | the designer-picked method. No fallback by name. |
| Double-click a control / Events panel ▸ New | writes `button1_Click()` | writes the method **and** the `handlers:` entry, in one undo step. The name is a suggestion the user may change; it means nothing. |
| The stub's head | bare for a Click, `(e)` otherwise, untyped | always `(e: <Sample>)` |
| Typing `e` | by the method's name (`LangHandler.paramTypes`, `handlerParamType` in `service.ts`) | by its annotation. The name-matching path is deleted. |
| `unreachable-handler` (a handler-shaped name nothing calls) | a naming rule | deleted |
| New: `missing-handler` | — | a `handlers:` entry naming a method the form does not declare. Fix: create it. |
| New: `handler-mismatch` | — | a wired method whose declared parameter does not accept the event's sample, or that takes more than one parameter. Fix: change the annotation. |
| Renaming a control | renames its handlers' prefixes | renames the control. Handlers are methods; rename them like methods. |
| Renaming a handler method | refused | allowed; the `handlers:` entries are references of the method and change with it (the provider reports them as occurrences) |
| Events panel | lists events; a name appears when a method matches | lists events and the wired method; choosing another method rewires |
| Form events | `Form_Load(arg)` by name | the form's own `handlers:` (`Load: loaded`), `loaded(e is FormLoadEvent)`; what `showDialog(arg)` passed is `e.arg` |
| Menu items | `handler:` or the default name | `handler:` only |

`LanguageProvider.handlers(unit)` stays, with a narrower job: it lists the form's wiring (method, object, event, sample) so the service can report `missing-handler` and `handler-mismatch`, count `handlers:` entries as references, and offer **New handler for…** completions. It no longer types anything.

**`e.source`.** A sample declares `source is Source or Null` where `Source` is a type parameter bounded by `Widget` (§ 3.4). The stub Wrench writes names the control's class:

```wren
fruitDragStart(e is DragStartSample of ListBox) { … }
```

A handler wired to controls of several classes declares what it accepts (`PressSample of Input or Radio`, or plain `PressSample`), and `handler-mismatch` checks every wired control against it. The generator emits the parameter on every sample class; its rule is already there (`source` is typed as the nearest class shared by every class that fires the event).

**Controls** stay as they are: typed getters of the form's run class, declared by the designer (`names is ListBox`). That is a declaration, shown in the form's generated declaration, not a convention.

### 4.3 The walkthrough: a form handler

`apps/wrench/samples/drag-and-drop.wrench`, after T3:

```yaml
- id: c_fruit
  type: ListBox
  name: fruit
  handlers:
    DragStart: pick
- id: c_basket
  type: ListBox
  name: basket
  handlers:
    DragStart: pick
```

```wren
class Form1 is Form {
  _moved is Bool

  pick(e is DragStartSample of ListBox) {
    var list = e.source
    if (list == null) return
    if (list.selectedOption == null) return e.preventDefault()
    list.dragData = list.selectedOption
    _moved = false
  }
}
```

1. The caret is after `list.`. `list` is a local assigned once; its type is the type of `e.source`.
2. `e` is a parameter annotated `DragStartSample of ListBox`.
3. `source` is declared `Source or Null` on `DragStartSample`; with `Source = ListBox` it is `ListBox or Null`.
4. The guard `if (list == null) return` narrows `list` to `ListBox`.
5. Completion lists ListBox's members with their documentation. `list.selectedOptoin` is `unknown-member`, with did-you-mean.
6. Go to Definition on `DragStartSample` opens its generated declaration; on `pick` in the Events panel, this method.

Every step reads a declaration. The two forwarding methods the sample has today (`fruit_DragStart(e) { pick_(e) }`, `basket_DragStart(e) { pick_(e) }`) are gone, since two controls can name one method.

### 4.4 JSON, Prefs, Signals

- **`JSON.parse` and `Prefs.get`** return `Any`. One annotation at the border types everything downstream: `var settings is Settings = Prefs.get("bill", "settings")`.
- **A Wrench project may declare its Prefs**: a `prefs:` map in the `.wrench` file (`key: type text`), edited in Project Properties. `Prefs.get(app, "key")` with a literal key then returns that type. Open question 4.
- **Signals.** `sdk/std/signal.wren` is annotated in T6: `class Signal of T { construct new(initial is T) … value is T … }`. `Signal.new(0)` is `Signal of Num`. The generator's VM rules carry it through: `each(items is Signal of List of T, render is Fn(T) is Widget)` types the block's `item`.
- **F15/F16.** The brief mentions Records and Components; the plans call F15 *UserControls* and F16 *data binding and Document view*. A UserControl's exposed properties and events are designer declarations, so § 4.2 applies to a form that places one. F16's `Table` is `Table of R` for a record `R`, so `bindItems(people, "name")` can check and complete the field name.

### 4.5 While paused

At a breakpoint the VM reports each frame local's class (`wrenGetSlotClassName`, already exported for the debugger). That is a fact about a value that exists, so the Immediate window, watches and data tips use it: `wireCodeLanguage`'s `values` option grows a `frameTypes()` reader, and the scratch unit resolves bare names through it first. Nothing learned this way outlives the pause or reaches the Code tabs.

## 5. Checking

### 5.1 Diagnostics

New codes, beside the existing ones.

| Code | Reports | Default severity | Quick fix |
|---|---|---|---|
| `type-mismatch` | an argument, an assignment to an annotated variable or field, or a `return` whose type is not assignable to the declared one | warning | change the annotation; wrap (`.toString`, `Num.fromString(…)`) where one conversion is obvious |
| `unknown-type` | an annotation naming no class, record or type parameter | error | did-you-mean; **Add import** when a module defines it |
| `unknown-key` | a string-literal subscript or map-literal key a record does not have | warning | did-you-mean |
| `missing-key` | a map literal passed where a record requires a key it lacks | warning | add the key |
| `possibly-null` | a member sent to a `T or Null` with no guard | info | insert `if (x == null) return` (ships with narrowing) |
| `not-callable` | a block whose parameter count the callee's declared `Fn(…)` does not accept | warning | fix the block's parameters |
| `untyped` | a parameter, field or non-private method result with no type (Strict only) | info | **Add annotation…**: inserts ` is ` and opens type completion |
| `missing-handler`, `handler-mismatch` | § 4.2 (Wrench's, through the provider) | error, warning | create the method; change the annotation |

`unreachable-handler` is deleted with the naming convention.

Existing rules sharpen for free: `unknown-member` and `wrong-arity` fire wherever a receiver is typed.

A type name in an annotation **is a use of the class**: `not-imported` applies, the import quick fix applies, references and rename include it, and an import used only in annotations is not "unused".

### 5.2 Narrowing

The shipped samples guard with `if (x == null) return` on nearly every nullable. Without narrowing, `possibly-null` would be noise, so they ship together.

- `if (x == null) return|break|continue|Fiber.abort(…)` — `x` is non-null after.
- `if (x != null) { … }` — non-null inside.
- `if (x is Button) { … }` — `Button` inside.
- `x == null ? a : x.name`, `x != null && x.name`, `x == null || x.name`.
- Only locals, parameters and `for` variables narrow. An assignment to the variable ends the narrowing.

Narrowing is certain: it follows from a test the code itself makes. It is a small forward pass over one member body, not a control-flow graph.

### 5.3 Strictness

A per-program setting. Wrench stores it in the project (`project.typing`); Scribe and Slide use a desktop preference beside `yore.wren.semanticColors`.

| Level | Behaviour |
|---|---|
| **Standard** (default) | the table above, without `untyped` |
| **Strict** | `type-mismatch` and `unknown-key` are errors; `possibly-null` is a warning; `untyped` is reported |
| **Off** | no type diagnostics; completion and hover unchanged |

No level blocks a Run. The compiler decides what runs; the checker advises.

### 5.4 Run-time checks (opt-in, last)

- Off by default and absent from a Make App build. On in a Wrench debug run when the project asks.
- The fork's compiler, given `WrenConfiguration.checkAnnotations`, emits at method entry an `is` test per annotated parameter whose type is a class or a union of classes, and at an annotated `return`. Generics are checked shallowly. Records, literals and `Fn` signatures are not checked.
- A failure aborts the fiber with `TypeError: expected Contact for 'c', got Num`.
- Fork cost: ~150 more lines and a second compile mode to test; interpreter untouched.
- Whether it is worth having at all is open question 5.

## 6. IDE integration

### 6.1 Language service changes

| Feature | Change |
|---|---|
| Model | `TypeRef` → `Type` (`sdk/wren/typing/`). `LangMember.params` is filled for **user** methods (today the outline never sets it). `LangHandler.paramTypes` is removed. |
| Queries | one query. The non-strict paths (`listFromAdds`, first-item elements, `constructedReturn`, getter-body returns, handler-name typing) are deleted; `CORE_RETURNS` and `ELEMENT_BLOCKS` are replaced by `core.wren`. |
| Outline | `OutlineMember.params` becomes `{ name, type?: span }[]`; `returns?: span`; field declarations and records become outline entries. `paramsBetween` stops taking every identifier, and a head may run on after `)` (measured today: `find(name is String) is Contact or Null {` is a six-parameter method with no body followed by getters named `is`, `Contact`, `or` and `Null`; earlier probe: `foo(a is Num)` has two parameters). |
| Scopes | `LocalName.annotation?: span`; a type name in a parameter list is no longer a shadowing parameter; `var x is T = v` keeps its `init`. |
| Completion | members of unions (those every alternative has); record keys inside `[" "]` and expected map literals; enum literals inside quotes where a `"a" or "b"` is expected; type names after `is` in a declaration. Nothing after `.` on an untyped receiver. |
| Hover | the printed type, and where it is declared. |
| Signature help | labels from the one printer; block parameters show their types (`fn is Fn(FileChange)`). |
| Inlay hints | a `var`'s certain type, as today; never drawn where an annotation says it; **double-click a type hint to write it**. |
| Go to Definition | on a type name: the class, record or declaration. Declaration tabs show **real annotated Wren** instead of `// read(path: string) → FileEntry` comments. |
| References, rename | type positions are occurrences; records get `record:` keys; a record's field renames its string-literal uses that resolve to it; a Wrench `handlers:` entry is an occurrence of its method. |
| Semantic tokens | one new type, `type` (records, type parameters, `Any`, `Int`). `of`/`to`/`or`/`record` take the keyword colour in a type position. |
| Code actions | Add annotation; New handler (writes the head and the wiring); Extract Method writes an annotated head when every value it takes is typed (`sdk/wren/members.ts` `memberHeader`); Convert map to record. |
| Index | declared parameter, return and field types and records enter `unitSignature`, so an edit to an annotation reaches other units. |
| Help parser | `sdk/wren/reference.ts` `parseMember`'s regex accepts `is Type` after the head (its `(\{|$)` tail rejects anything between `)` and `{` today). |
| CodeMirror | `wrenStreamParser` learns the contextual words so syntax colour is right before semantic tokens land. |

### 6.2 Every surface

| Surface | How it gets types | Work |
|---|---|---|
| Wrench Code tabs | annotations, the designer's declarations (controls, `Forms`), bindings | § 4.2 |
| Wrench Immediate | scratch unit on the same service | frame classes while paused (§ 4.5) |
| Wrench watches, Quick Watch | plain `Input` today | become `CodeEditor.commandLine()` on the scratch unit; the value's class is shown |
| Wrench data tips, Locals | value only | `name is Class = value` |
| Scribe | annotations and bindings | nothing beyond the service |
| Droplets | entry points are found by name on `Main` today (`onRun`, `onOpen`, `onIdle`, `onQuit`) | `class Main is Droplet`; `Droplet` (a generated class) declares them; the override rule types them. The runtime calls the overrides. Open question 3. |
| Buzz scripts (edited in Scribe) | no `Chat` class in scope | Buzz's prelude is annotated and importable (`import "buzz" for Chat`), so a script says what it uses |
| Slide button scripts | `slideScriptProvider` | the prelude's `Slide` class gets annotations; `G` is `Map of String to Any` |
| Help examples | read-only `CodeEditor`, no service | wire `wireCodeLanguage` read-only (hover and Go to Definition) |
| Web pages (`<?wren ?>`), Text opening `.wren` | none | out of scope |

### 6.3 Generator and Help

- **One printer.** `typeLabel` (`sdk/wren/bindings/types.ts:203`) is replaced by `typing/print.ts`. `SIGNATURES.md` regenerates in the annotation syntax: `list(path is String) is List of FileEntry`, `type(value is "button" or "submit" or "reset")`, `watch(prefix is String, fn is Fn(FileChange)) is FileWatch`. The diff is large and mechanical; review it once.
- **Typed declaration files.** `bun run build:wren-bindings` additionally emits `docs/wren/declarations/<module path>.wren`: body-less annotated Wren with the JSDoc as comments, committed and `--check`ed. They are what a declaration tab opens and what Help links to.
- **Round-trip gate.** A test parses every declaration file with `typing/parse.ts` and asserts the types equal the descriptor-derived ones. A `TypeIR` shape the notation cannot say fails generation.
- **The language service still loads from descriptors**, not by parsing the declaration files at startup (no new boot cost).
- **Runtime Wren.** `emitWrenModule` writes annotated heads into the source the VM compiles. They are erased; the boot cost is the extra tokens. Measure `loadStdlibModules()` before and after and drop this if it moves by more than 5%.
- **Help's API Reference** prints the Wren signature from the same printer beside the TypeScript one. Hand-written Wren modules get real types from their annotated source.
- **`@wren-type`** takes the annotation syntax (`@wren-type fn = Fn(Item) is Bool`) instead of the `t.*` mini-language.

### 6.4 Performance

The service is synchronous on the main thread, debounced (highlights 60 ms, completion 80 ms, diagnostics 300 ms). Measured today on a 2000-line unit: re-index ~20 ms, classify ~2 ms, hints ~8 ms; the 20 × 240-method project test asserts `editMs < 120`.

Dropping the non-strict paths removes work (no scan of a class for `add` calls, no second query mode). Budgets, asserted in tests off CI:

| Operation | Budget |
|---|---|
| Re-index one 2000-line annotated unit after an edit | ≤ 25 ms |
| Diagnostics for that unit, with type rules and narrowing | ≤ 30 ms |
| Completion scope | ≤ 10 ms |
| Project of 20 × 240 methods, one keystroke | `editMs < 120` (unchanged) |

**Worker threshold.** If any single service call exceeds 50 ms at p95 on the project test, or the frame-clock watch (`yore.canvas.clockDebug`) attributes a stall to `[wren-lang]`, the service moves to a module worker. It is already pure and headless, so the move is a protocol and not a rewrite. The design does not move it pre-emptively.

Debug: `localStorage["yore.wren.langDebug"]` gains `types` lines (the resolved type and the declaration it came from, per query).

## 7. Rollout

Each slice is one PR against `wrench-integration`. "Fork" marks a `codebutler/wren` PR first.

| # | Slice | Contents | Depends |
|---|---|---|---|
| **T1** | **Grammar (Fork)** | `typeAnnotation()` and every call site of § 2.5; byte-identical-bytecode tests; `WREN_REF` bump, rebuild. | question 1 |
| **T2** | **pc reads the grammar** | outline, scopes, `reference.ts` regex, formatter golden tests, stream parser words (no tokenizer or formatter rule changes). Annotated text parses, formats, outlines and compiles; no types consumed yet. Corpus gates green. | T1 |
| **T3** | **Wrench wiring and annotated handlers** | parameter annotations naming a class are types (the smallest service change: `LangParam.type` from the outline); explicit `handlers:` for every control, form and menu event; run-time dispatch without the name fallback; stubs `name(e is Sample)`; Events panel; `missing-handler`, `handler-mismatch`; name-typing and `unreachable-handler` deleted; all 15 samples and Help's Wrench examples rewritten. **Form handlers complete `e.` here.** | T2 |
| T4 | Type model | `sdk/wren/typing/`; total descriptor mapping; generator carries `literals`, `nullable`, `t.fn` returns, samples' `of Source`; unions, records, literals, nested generics; record keys and enum literals complete in calls into bindings. | — (parallel with T1–T3) |
| T5 | Annotations everywhere | returns, locals, fields, block and loop variables, the override rule; one query (non-strict paths deleted); hover, completion, signature help, hints, references and rename in type positions; `unknown-type`, `not-imported`; Add annotation; `unitSignature`; samples annotated where a deleted inference path typed them. | T3, T4 |
| T6 | Library sources | `core.wren` replaces `CORE_RETURNS`/`ELEMENT_BLOCKS`; `signal.wren`, `json.wren`, `folder-action.wren`, Buzz and Slide preludes annotated; `Signal of T` end to end; generated VM rules (`bind`, `each`) typed. | T5 |
| T7 | One notation | printer switches to the annotation syntax; `SIGNATURES.md` regenerated; declaration files and round-trip gate; declaration tabs show real Wren; Help API Reference; `@wren-type` syntax. | T5 |
| T8 | Checking | `type-mismatch`, `not-callable`, narrowing, `possibly-null`, `untyped`; strictness levels; quick fixes. | T5 |
| T9 | Records | `record` declarations, `unknown-key`, `missing-key`, Convert map to record; Wrench `prefs:` schema if approved. | T5 |
| T10 | Surfaces | Immediate/watches/data tips with frame classes; watches become code editors; `Droplet` base class; Buzz prelude importable; Help examples wired read-only. | T5 |
| T11 | Run-time checks (Fork) | § 5.4. | T5, question 5 |
| T12 | Docs | `docs/wren/` language page on annotations with runnable examples; Wrench help. | T8 |

T4 can run in parallel with T1–T3. T3 is the first slice a user sees.

### Risks

| Risk | Mitigation |
|---|---|
| Completions that work today stop when the inference behind them is deleted | T5 annotates the shipped corpus in the same PR; `diagnostics.test.ts` and `language-provider.test.ts` pin the cells; the `untyped` fix is one action |
| Removing the name fallback breaks every existing `.wrench` project | accepted (no back-compat in Wrench); samples are rewritten in T3; `samples.test.ts` round-trips the new format |
| `is` means two things | by position: after a name being declared it annotates, in an expression it tests. The fork's tests pair each site with the test form (`var a = b is C` beside `var a is C = b`); the editor colours the annotation's `is` as a keyword and the type as a type |
| Contextual `of`/`to`/`or` collide with a program's identifiers | they are words only inside a type, which only follows an annotating `is`; corpus grep before T1 |
| Annotated heads get long | one type per line is never required, but a long parameter list may break after a comma as any Wren call does |
| Annotated Wren no longer runs on stock Wren | true, and accepted: the fork is the language here. Deleting annotations gives back stock Wren mechanically |
| `SIGNATURES.md` churn | T7 is one mechanical regeneration, reviewed once |
| Users find annotating tedious | Wrench writes handler heads; blocks and overrides need none; inlay hints convert with a double-click; Strict is opt-in |
| The ~600-text corpus gates | T2 lands with zero annotated shipped texts; annotations enter in T3 and T5 under the format and compile gates |

## 8. Examples

### 8.1 A Wrench form

Before (condensed from `bill-splitter.wrench` and `address-book.wrench`, as shipped):

```wren
class BillSplitter is Form {
  settingsChanged(e) {                    // wired in the designer; e untyped
    tipCustomValue.enabled = tipCustom.checked
    show_()
  }

  personName_KeyDown(e) {                 // wired and typed by its name
    if (e.key == "Enter") e.preventDefault()
  }

  addButton_Click() {                     // wired by its name; no e
    var contact = Forms.Card.showDialog({"contact": blank_(), "title": "New Contact"})
    if (contact == null) return
    Contacts.add(contact)
  }

  total_(items, rate) {
    var sum = 0
    for (item in items) sum = sum + item["cents"]
    return sum * (1 + rate / 100)
  }
}
```

After. Every handler is in the project's `handlers:` maps; the heads were written by Wrench:

```wren
record Contact { name is String, phone is String or Null, email is String }
record Item { label is String, cents is Int }

class BillSplitter is Form {
  _items is List of Item

  settingsChanged(e is WidgetEvent) {       // eight events of eight controls accept it
    tipCustomValue.enabled = tipCustom.checked
    show_()
  }

  nameKey(e is KeySample of Input) {
    if (e.key == "Enter") e.preventDefault()
  }

  addContact(e is PressSample of Button) {
    var contact is Contact or Null = Forms.Card.showDialog({"contact": blank_(), "title": "New Contact"})
    if (contact == null) return
    Contacts.add(contact)                 // Contact: narrowed
  }

  total_(items is List of Item, rate is Num) is Num {
    var sum = 0
    for (item in items) sum = sum + item["cents"]      // item is Item; "cents" completes
    return sum * (1 + rate / 100)
  }
}
```

`settingsChanged` is wired to Input, Change and Click events, whose samples differ. It declares the class they share. If the generator has no common superclass for samples today, T4 adds one (`WidgetEvent`: `source`, `preventDefault`, `consume`); the alternative is writing the union.

### 8.2 A window built in code, with Signals and `each`

Before: `names`, `name` and `e` are untyped past the first step.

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

After T6, with **one** annotation (an empty list says nothing about its items):

```wren
var names is Signal of List of String = Signal.new([])
var count = Signal.computed { names.value.count }      // Computed of Num: the block's declared result

list.each(names) {|name| Label.new(name) }             // name is String, from each's declared Fn(T)
add.onClick {|e|                                       // e is PressSample, from onClick's declared Fn
  names.value = names.value + [field.value]
  names.value = names.value + [field]                  // type-mismatch: Input is not a String
}
```

Blocks need no annotation because the member they are passed to declares what it calls them with.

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
record Contact { name is String, phone is String or Null, email is String }

var text = Files.read("/Home/Documents/contacts.json").body     // FileEntry.body is String or Null
var contacts is List of Contact = JSON.parse(text)                // Any → the claim
for (c in contacts) System.print(c["nmae"])                     // unknown-key: did you mean "name"
System.print(contacts[0]["phone"].count)                        // possibly-null (info)
```

## 9. Open questions for Eric

1. **The marker word.** `name is String` (recommended: Wren's own word for "has this type") or `name as String` (VB's; `as` is also reserved in Wren already)? T1 waits on it.
2. **Nullable.** `Contact or Null` everywhere (recommended: no special case), or a word such as `maybe Contact` for the commonest union?
3. **Droplets and other entry points found by name.** `Main.onRun`, `onOpen`, `onIdle`, `onQuit` are the same kind of convention as `button1_Click`. Recommended: `class Main is Droplet` with the override rule (§ 3.9). Does the ruling extend to them, and to Slide's message handlers when they arrive?
4. **Prefs schema in the project file** (§ 4.4): worth a `.wrench` version bump, or is one annotation at the read enough?
5. **Run-time checks** (§ 5.4): wanted at all?
6. **`record`**: erased description of a Map (this design), or a real class with getters so `c.name` works? The second is a bigger language change and meets F16's `Table`.
7. **Default handler names.** With names meaningless, what should Wrench suggest: `addButtonClick`, `addButton_Click` (familiar, but looks like the old convention), or ask for a verb (`addContact`)?
8. **How much inference to delete at once.** § 3.8 removes five paths that type things today. T5 does it in one PR with the samples annotated alongside. The alternative is one path per PR.

## 10. Decisions (Eric, 2026-09-29)

1. **No guessing.** Certain inference only (§ 3.8). Caller inference, types observed in runs, a list's element from its first item, and any "guessed" tier are out. A value with no declared or certain type is untyped until annotated.
2. **No magic naming.** Handlers are wired explicitly by the designer in the project file; a method's name carries no meaning to the runtime or the editor. Wrench generates each handler's stub with its parameter's type written out.
3. **Words, not symbols, and not a mix.** Wren already uses words such as `is` where other languages use symbols. The notation is `is`, `of`, `to`, `or`.
4. **No new runtime features now.** No `handles` clause in the language; wiring stays in the project file.
