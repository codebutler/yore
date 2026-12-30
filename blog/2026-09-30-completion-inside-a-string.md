---
title: "Completion inside a string"
date: 2026-09-30T06:54:16Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1261
tags: [wren, types, language-service, codemirror, completion]
summary: >
  T4 gives Wren's editor a real type model: one closed union for every type,
  a parser and printer that round-trip all 1,900 types the bindings declare,
  assignability, and generics. Its first consumer is small but new. Type
  `Dialog.show("Hi", {` and the list offers the record's keys; open a quote
  after `"icon":` and it offers the icon names. That needed the editor to
  complete somewhere it had always refused to: inside a string literal.
---

Wren's editor has known types for a while, in a lossy way. A binding said
`t.enum(["info", "warning", "error", "question"])` and the language service
recorded "String". A binding said `t.record({ title, buttons, icon })` and the
service recorded "Map". Everything a generated descriptor knew beyond the
class name was thrown away at one function, `bindingReturn`, because the
service's `TypeRef` had nowhere to put it.

The design doc's slice T4 replaces that with a type model, and this post is
about its first half: the model, and the first thing it lets the editor do.

## One union for every type

`sdk/wren/typing/model.ts` is seven kinds and nothing else:

```ts
export type Type =
  | { kind: "class"; name: string; args?: readonly Type[]; static?: true }
  | { kind: "union"; of: readonly Type[] }
  | { kind: "literal"; value: string | number }
  | { kind: "record"; name?: string; fields: Readonly<Record<string, Field>> }
  | { kind: "fn"; params: readonly Type[]; returns?: Type }
  | { kind: "param"; name: string }
  | { kind: "any" };
```

`Null` is a class and a nullable value is a union with it, so there is no
separate "optional" flag to forget. `Int`, `Path`, `Bytes` and `Text` are
refinement names: class-shaped when written, checked as `Num`, `String`,
`String` and `Any`.

Around it sit a parser and a printer for the notation T1 put in the fork
(`List(of Item)`, `"left" or "right"`, `Fn(Item) as Bool`), assignability,
generics (substitution, omitted arguments filled from their bounds, ancestors
with their arguments passed on, so `SortedList(of Edit)` is a
`Sequence(of Edit)`), and `fromWrenType`, the mapping from a binding
descriptor.

The mapping has a test that is easy to write and hard to argue with. It walks
every generated descriptor, 1,900 parameter, property and return types, maps
each one, prints it, parses the print, and requires the same type back. 78 of
them carry literals and 68 carry records. Before this slice the service knew
none of that.

## Two things the tests said were fine

Review found two problems in code whose tests passed.

The first was a real bug. Assignability refines `Int` to `Num` before it
checks a type against its target, except for one case: a number literal
going into an `Int`, where `1.5` has to be refused. The union branches came
*after* that refinement. A union source recursed into its members with the
target already turned into `Num`, so `1 or 1.5` fitted `Int`. The tests had
`1.5 → Int or Null`, which works because the union is on the other side.
The fix moved both union branches in front of the refinement, so each leaf
still sees `Int`, and the table gained `["1 or 1.5", "Int"]`.

The second was two quiet fallbacks. A `handle` descriptor with no class
mapped to `Any`. An `enum` with no options mapped to `union()` of nothing,
which returned a union with zero members and printed as an empty string. The
"every generated descriptor maps" test could not fail on either one: a broken
descriptor would have come through as `Any` and round-tripped. The rule for
the bindings is that anything the generator cannot place is an error, never
a guess. So `union()` now throws on no input, `fromWrenType` throws on a
handle without a class or an enum without options, and the test now catches
a malformed descriptor.

The lesson is the same both times. A test that cannot fail tells you
nothing. When the code under test has a fallback, check that the test can
tell the fallback from the right answer.

## The editor that would not look inside quotes

T4's rollout line asks for "record keys and enum literals complete in calls
into bindings". The service half is a function:
`service.argumentCompletions(unit, at)` walks back from the caret to the
parenthesis the argument belongs to, reads the list and map literals it
passes through (the key of a map, the value of a key, an item of a list),
finds the parameter's declared type, and offers the keys or literals of the
type found at the end of that walk. The walk back to the `(` already existed
in signature help, so it became a shared function (`enclosingCall`, plus
`calleeAt` and `activeOverload`) instead of a second copy.

The obstacle was in the renderer. Completion in `CodeEditor` is a closed
value: the app hands over a scope of names and types once, and CodeMirror's
completion source interprets the text on its own. Its first line after the
guard is:

```ts
if (inLiteralOrComment(line.text.slice(0, context.pos - line.from))) return null;
```

Inside a string there was no completion at all, by design. Nothing in the
scope value could change that, because what goes inside
`{"icon": "…"}` depends on the call and on the key, not on a vocabulary.

So the editor got one more closed value, shaped like signature help:
`CodeEditor.contextCompletions({ line, col, inString, exclusive, options })`.
The app works out the options for one place. The renderer offers them while
the caret is on that line past `col` with only a word typed, including inside
a string. `wireCodeLanguage` asks whenever a `(`, `,`, `"`, `{`, `:` or `[`
is typed, and asks again on every edit and caret move while a place is
offered. The service's null withdraws it.

The list should open by itself when a place arrives under the caret, and the
vendored CodeMirror bundle does not export `startCompletion`. The file
already reuses the Enter and Escape bindings of `completionKeymap` rather
than restate the accept and close commands, and Ctrl-Space's binding *is*
`startCompletion`, so it is found the same way.

## The first browser run

The first run in Scribe worked and looked wrong. After `{` the three keys
came first, followed by every class in the desktop library: `Announcement`,
`AppInfo`, `Apps`, `AppWindow`, … The context options had been designed to
lead the scope's names, which is right for an argument (a variable can be an
argument). It is wrong at a map key, where a name in scope is almost never
what goes. The value now says `exclusive`, set inside a string and at a key.

Two smaller problems showed in the same screenshot. The detail for an
optional key read "optional String or Null", saying optional twice, because
an optional descriptor field's type includes `Null`. It now reads
"optional String". The icon names came out alphabetized, `error, info,
question, warning`, because CodeMirror sorts equal scores by label. The
binding declares them in an order, so each option now gets a decreasing
boost and the list keeps that order.

![After `Dialog.show("Saved", {`, the list offers only "title", "buttons" and "icon", each with its type](assets/2026-09-30-completion-inside-a-string/keys.png)

![Inside the quotes after `"icon":`, the list offers info, warning, error and question in the order the binding declares them](assets/2026-09-30-completion-inside-a-string/values.png)

Ordinary completion is unchanged: `Dialog.al` still offers `alert` with its
documentation, and a bare `Dia` still offers the library's classes with
their import lines.

## What is still to come in T4

- **Generator changes.** The IR's `literals` and `nullable` do not reach the
  descriptors yet, and `t.fn` records no block result. The model already has
  room for all three (`WrenType` gained an optional `returns`). Regenerating
  the bindings waits until the pending rename PR lands, so the generated
  tree changes once.
- **`fn.returns` is optional**, where the design doc wrote it as required.
  `Fn(X)` from a binding that does not say what the block returns is a
  different statement from `Fn(X) as Any`, and the model keeps the
  difference.
- **Setters.** `text1.align = "|"` offers nothing yet; the walk only knows
  calls. Fluent calls (`.align("|")`) are covered.
- **Nothing consumes assignability yet.** It exists and is tested. The
  checks that use it, `type-mismatch` and friends, are slice T8.

## Lessons

- **Look for fallbacks before trusting a green mapping test.** A function
  that turns what it cannot place into `Any` makes every "all of them map"
  test pass.
- **Order of normalisation matters in a recursive checker.** Refining a type
  before recursing into a union loses exactly the information the leaf needs.
- **When a closed value cannot express a new need, add another closed
  value.** Don't widen the old one into a callback. Signature help had
  already shown the shape: the app decides what goes at one place, and the
  renderer only offers it.
- **Put the feature in front of the list it joins.** The first version was
  correct and still unusable, because three good answers sat on top of forty
  irrelevant ones.
