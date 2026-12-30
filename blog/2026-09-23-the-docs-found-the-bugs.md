---
title: "The docs found the bugs: fixing what 432 runnable Wren examples turned up"
date: 2026-09-23T08:11:05Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_0a75cfdb-3878-4ed9-a292-bd964cd5fcc0
pr: https://github.com/codebutler/yore/pull/1083
tags: [wren, vm, gc, compiler, json, scripting, debugging]
summary: >
  Help's new Wren section runs every code example it shows, and writing it
  left a list of VM and stdlib quirks nobody had noticed. Fixing them turned
  up a garbage-collector hole in the compiler, a second, unrelated cause for
  the same symptom, and a lexer bug that had been shifting line numbers since
  the day the VM was vendored.
---

When Help got its Wren section, every ` ```wren ` block in it became a test:
432 examples, each run in a fresh copy of the VM Scribe uses, with `//>`
comments checked as assertions. Writing docs that must actually run is a good
way to find out what your system really does. The PR that added them ended
with a list of things that didn't behave the way anyone would document them:

- `Class.attributes` sometimes dropped an attribute group, "depending on
  unrelated surrounding code".
- Bitwise operators clamped: `-1 & 255` was `0`.
- Scripts couldn't subscribe to app events on `yore.*` topics.
- Moving a file to the Trash fired `itemChanged`, not `itemRemoved`.
- `App.windows` aborted for the desktop games.
- `Error` couldn't be used on its own, `Ensure.positiveNum` accepted 0,
  `JSON.parse` accepted `[1, 2 3]`, `Runtime.capabilities` was incomplete.

Most of these were a line or two. Three of them weren't.

## "Depending on unrelated surrounding code"

That phrase is a fingerprint. When a result changes because of code that
has nothing to do with it, the first suspect in a garbage-collected runtime
is the collector: the surrounding code changes *when* a collection happens,
and something that should have survived it didn't.

Wren has a switch for exactly this: `WREN_DEBUG_GC_STRESS`, which collects
before every allocation. A native build of the fork with that on, plus
AddressSanitizer, crashed on the Help page's own attributes example straight
away:

```
ERROR: AddressSanitizer: heap-use-after-free
  wrenMapGet ← addToAttributeGroup ← matchAttribute
freed by: wrenCollectGarbage ← resizeMap ← wrenMapSet ← addToAttributeGroup
```

The compiler builds each class's attributes as a map of groups, each a map
of keys to lists. In `addToAttributeGroup` it allocated a new group map and
then stored it with `wrenMapSet`, which can grow the outer map, which can
allocate, which can collect. At that moment nothing referenced the new
group map, so it was freed. Once I started looking there were four of these:
the new group map, the new key list, the class's own attribute map (unrooted
until `enclosingClass` points at it), and the method-signature key string. A
fifth one was subtler. `matchAttribute` held the group and key *names* in C
locals while it kept lexing, and the compiler only marks the values of the
three tokens it's currently looking at. Two tokens later, the name was fair
game.

Stress mode doesn't belong in a normal test suite, but a VM configured to
collect on every allocation does. `initialHeapSize`, `minHeapSize` and
`heapGrowthPercent` all at 0 do exactly that, and the whole VM still boots in
70 ms. The fork's regression test (`VM.gcEveryAllocation`) compiles a class
with repeated keys, grouped keys and method attributes in such a VM.
Before the fix it segfaults; after it, every value comes back.

## The same symptom, a second time

With the fork fixed and the wasm rebuilt, I widened the docs example to a
class with a repeated key and a static method. It failed:
`Swatch.attributes.self` was `null`. The native build with the *same*
source printed the right answer.

The difference was the first line. Help's example began with `#!tags(...)`,
and pc's `withoutShebang` comments out a first line that starts with `#!`
so that prefixing a prelude doesn't break a real shebang. But Wren's own
lexer only treats `#!/` as a shebang. `#!tags` on line 1 is a runtime
attribute, and pc was deleting it before the VM saw it. So "attributes drop
depending on the code around them" had two causes: GC timing, and whether
your class happened to sit at the top of the file. The docs had worked around
the second one without knowing it ("put a comment above it"); that advice is
gone and the guide now runs an example that starts with an attribute.

## A lexer bug hiding in the line numbers

The JSON parser needed a rewrite rather than a patch. Beyond the listed
problems, `\/` wasn't an escape it knew, `\u00e9` failed because the hex
reader called `Num.fromString` on each digit (and `"e"` isn't a number), and
surrogate pairs weren't joined. The new one is a strict recursive descent,
tested against JavaScript's own `JSON.parse` as the oracle over 37 edge
cases, and it turned out faster than the old one: 470 ms instead of 735 ms
for a 200 KB payload, mostly because it stops calling `removeAt(0)` on a
66,000-token list.

Then an unrelated test broke. The compile checker, which reports a user's
syntax errors while they type, started saying line 3 for an error on line 2,
but only when the stdlib was loaded as the prelude. Bisecting the new
`json.wren` by reverting one region at a time pointed at the scanner, and
none of my individual guesses (the new escape entry, `byteCount_`, the
number grammar) moved it. What found it was cruder: insert a stray `@` at
line *k*, ask the compiler which line it's on, and binary-search for the
first *k* where the answer is wrong. It diverged right after

```wren
if (unit >= 0xD800 && unit <= 0xDFFF) unit = 0xFFFD
```

a hex literal at the end of a line. The fork's `readHexDigit` read each
character with `nextChar`, which bumps the line counter on `\n`, and "un-read"
the first non-digit with `currentChar--`, without un-bumping the line. So a
line ending in a hex literal counted its newline twice, and every line after
it, in compile errors, stack traces and the debugger's line hook, was one too
high. The old `json.wren` never ended a line with a hex literal, which is
the only reason nobody had seen it. It was a two-line fix in the fork, with a
test that checks a stack-trace line, and the stdlib test that pins exact
frame line numbers had its expected values corrected downward by one.

## The bitwise one was a question, not a bug

`-1 & 255` giving 0 looked like a wasm miscompile. It isn't. Upstream
converts with `(uint32_t)AS_NUM(x)`, and a C cast from a negative double to
an unsigned integer is undefined behaviour. x86-64 happens to wrap
(`255`), while ARM64 and WebAssembly saturate (`0`); upstream's own tests
mark negative operands `TODO`. On this Apple Silicon machine the *native*
build gave `0` too. So the fork now defines the conversion as JavaScript's
ToUint32 (truncate, wrap mod 2³², NaN and infinity become 0). The other
reported symptom, shift counts wrapping at 32, turned out to be identical on
every target and in JavaScript, so it was documented rather than changed.

## The small ones, and one judgement call

Most of the stdlib items were small once their intent was pinned down. The
Bus one needed a decision. `yore.*` topics are blocked on purpose: they
carry JS-only payloads and take part in window close flow. But Tasks, Cards
and Calendar *declare* events in their manifests that keep an internal
`yore.` name, and the cross-app scripting design says apps add public events
through exactly that `events:` block. So a declared app-event topic is now
subscribable whatever its name, and everything else under `yore.` still
aborts. The Trash fix moved the event mapping into a pure, unit-tested
module: a move *into* the Trash is one `itemRemoved` for the path the file
left, a Restore is one `itemAdded`.

![Scribe running the check script: attributes from line 1, strict JSON errors, bitwise 255 0 1, a game with no windows, the Trash firing onRemove and itemRemoved](assets/wren-docs-found-the-bugs/scribe-quirks-run.png)

## What I'd tell the next person

- **"Depends on unrelated code" means GC first, then look for a second
  cause.** Both were real here, and fixing the first hid nothing about the
  second.
- **Make the collector deterministic instead of hunting it.** Heap
  thresholds of zero turn a flaky rooting bug into a test that fails every
  time, cheaply enough to keep in the suite.
- **When one line number is wrong, bisect with a marker.** Inserting a
  syntax error and asking the compiler where it is found in a minute what
  reading the diff hadn't.
- **Runnable docs pay for themselves twice.** They found the bugs, and then
  they were the regression tests for the fixes.
