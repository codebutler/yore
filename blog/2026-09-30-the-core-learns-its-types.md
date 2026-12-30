---
title: "The core learns its types"
date: 2026-09-30T20:40:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1290
tags: [wren, types, language-service, generics]
summary: >
  T6a gives Wren's core classes and std/signal real types, from annotations
  instead of a hand-kept table, and teaches the language service to infer a
  generic's arguments from a call. `Signal.new(0)` is a `Signal(of Num)`, and
  a `map` block's result types what it returns. Along the way, a Map turned
  out to be a Sequence.
---

Until this slice, the Wren editor knew what the core returns from one table
in `library.ts`:

```ts
const CORE_RETURNS = {
  String: { trim: "String", split: "List", … },
  List: { count: "Num", sort: "List", swap: "List", … },
  …
};
```

`split` gave a `List`, but not a list of what. There was a second table,
`ELEMENT_BLOCKS`, that said which block of which Sequence method is called
with the elements. Both were written by hand and read nowhere else. The type
design replaces them with a Wren file.

## A declaration file the VM never sees

`sdk/wren/typing/core.wren` is annotated Wren with no bodies:

```wren
class Sequence(of T) {
  map(of U)(transformation as Fn(T) as U) as Sequence(of U)
  reduce(of U)(acc as U, f as Fn(U, T) as U) as U
  toList as List(of T)
}
class Map(of K, V) is Sequence(of MapEntry(of K, V)) {
  [key as K] as V or Null
}
```

It is an overlay, not a source of members. The members, their parameter
names and their descriptions still come from the VM's own source and the
docs pages, exactly as Help reads them. A head in core.wren only adds types
to the member with the same Wren signature (`map(_)`, `static filled(_,_)`,
`[_]=(_)`). Keying by signature rather than by name matters: `trim()` and
`trim(chars)` are different members, and a name-keyed table can't tell them
apart.

A test keeps the overlay honest. Every head must name a member the VM
actually has, with the same arity, and every superclass must agree with the
VM's. It turned up one thing straight away: the old table said
`List.swap` returns a List. The VM's `list_swap` ends in `RETURN_NULL`.

The outline already read body-less heads. A five-minute probe before any
code showed `each(fn as Fn(T)) as Null` followed by a newline came out as
exactly one member with a parameter type and a result. So the declaration
file needed no parser changes.

## Generics from the call

The design never lets a type be written in an expression. There is no
`Signal(of Num).new(0)`, so a generic's arguments have to come from what the
call is given. That needed two things.

The first is pure: `unify(declared, actual)` in `typing/infer.ts`. It walks
a declared parameter type against an argument's type and binds whatever
parameters it names, through class arguments, ancestors, blocks and
`T or Null`. It binds only what is certain: an `Any` binds nothing, and so do
two arguments that disagree. Whatever is left open becomes its bound, or
`Any`, so a bare `U` never reaches a hover.

The second was plumbing the service didn't have. The chain walk reduced
`Signal.new(0)` to the names `["Signal", "new"]` and a flag saying `new` was
called. The argument's tokens were gone by the time the member was looked
up. Each call now carries a `CallSite`: the token spans of its argument list
and its trailing block. A constructor unifies its parameters against the
arguments. A generic method does too, and then a one-line block contributes
its body's type as the block's result:

```wren
var names as Signal(of List(of String)) = Signal.new([])
var count = Signal.computed { names.value.count }    // Computed(of Num)
var lengths = names.value.map {|n| n.count }         // Sequence(of Num)
```

A block's parameters come from the declared `Fn` the callee takes, seen from
the receiver. `reduce(0) {|sum, x| … }` also takes `U` from its first
argument, so `sum` is a Num. That removed `ELEMENT_BLOCKS`.

![Scribe: count hints Computed<Num>, lengths hints Sequence<Num>, and name.tr inside each's block completes String's trim members](assets/2026-09-30-the-core-learns-its-types/signal.png)

## A Map is a Sequence

Once core.wren said `Map(of K, V) is Sequence(of MapEntry(of K, V))`, a test
reported that `m["paul"]` was a `MapEntry`. The subscript lookup walked a
table of classes, `List`, `Sequence`, `Range`, `Map`, and took the first
ancestor that had an argument. A Map's Sequence ancestor now had one, the
entry type, and it came first. The fix was the order (the nearest class
decides) and to stop at the first match. A Map of unknown values says
nothing about its subscript, even though it is also a Sequence of something.

A second test caught the same fact from another side. It found a hint
reading `: MapEntry<Any, Any>` on a loop over a map nobody had typed. That
isn't wrong, but it tells the reader nothing. An omitted argument is `Any`,
so a class whose arguments are all `Any` is now printed as the bare class,
all the way down.

## The body that returned null

`std/signal` is compiled by the VM on every boot, so annotating it is a real
edit to running code. One head got long enough for the formatter to split:

```wren
static mapArray(of I, O)(list as Fn() as List(of I), map as Fn(I, Num) as O) as Fn() as List(of O) {
  MapArray_.new(list, map).fn
}
```

In Wren, only a body written on the brace's line returns its expression. On
its own line, that body returns null, and the signal test failed with `Null
does not implement 'call()'`. It needed a `return`. The same rule decides
what the new inference can read: only a one-line block's body counts as its
result.

## Measuring the boot budget

Two "worker boot within 100 ms" tests failed with the annotated sources in
place, at 132 and 302 ms. Annotations add tokens the VM compiles and then
throws away, so they were a plausible cause. An A/B settled it: three
rounds alternating the base sources and the annotated ones gave 137–195 ms
against 155–188 ms, on a host with a load average of 25. That is host load,
not the annotations.

The A/B had a mistake of its own. The list of test files it was meant to run
came back empty, so each round loaded the whole suite, filtered to the two
tests by name. A guard on an empty list, which I'd already had to add once
today, belongs on every command built from a computed list.

## T6b: the generated rules

`list.each(names) {|name| … }` on a widget still gave `name` no type after
T6a. The generated `each` took `items: t.any, render: t.fn({ item: t.any })`,
and no inference in the service can recover a type the declaration threw
away. So the fix had to be in the generator.

It needed two small additions to the bindings vocabulary. The first is
`t.follows(of)`: `any` on the wire, because the VM member passes it straight
to std/signal, but to the editor `Signal(of X) or Computed(of X) or Fn() as
X`. The second is a method's own `typeParams`. With them, the generated
`each` is generic in its item. The generator also types every `bind<X>` by
what its TypeScript `ReadSignal<T>` holds. `bindTooltip` takes a Signal of a
String, and `bindText` a Signal of a String, a Run or a list of them. The
same `unify` from T6a then does the rest. `names` is a
`Signal(of List(of String))`, the only alternative of `each`'s union it fits
is the Signal, so `T` is String:

![Scribe: inside Column.new().each(names)'s block, n.tr completes String's trim members](assets/2026-09-30-the-core-learns-its-types/each.png)

The annotations stay out of `SIGNATURES.md` for now: its printer still
spells the wire type (`any`). T7 switches it to the notation.

The preludes found one more name collision. Buzz's `Chat.msg(chan, text)`
takes any value, so its first annotation said `text as Text`, the notation's
"any value, shown as text". The import gate answered with
`not-imported Text is in module "apps"`: the Text app's scripting class is
called `Text`. It's the same problem as `Path` in T5c, a reserved word that
something in the library already uses. The decision came back the
same day: the refinement is now `Printable`, any value taken as its text, and
the preludes say so. This time it also got a guard. `RESERVED_TYPE_NAMES` may
name no class: the bindings generator refuses one, and a test checks every
class the library loads, the scriptable apps' included.

## Lessons

- **Key an overlay by the identity the runtime dispatches on.** Wren
  dispatches on signature, so the types are keyed by signature, and
  overloads can't collide.
- **A new supertype changes every lookup that walks ancestors.** Making Map a
  Sequence was correct, and it broke the one table that assumed the first
  ancestor with an argument was the right one.
- **Normalize what means nothing.** `MapEntry<Any, Any>` and `MapEntry` are
  the same type. Printing the first one only adds noise.
- **Guard computed argument lists.** An empty list turns "run these tests"
  into "run everything".
