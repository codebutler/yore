---
title: "The wire was the garbage"
date: 2026-11-04T18:57:35Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
tags: [wren, wasm, performance, profiling, bindings]
summary: >
  Every Wren host call wrote its arguments as JSON, in Wren. Measured in
  place, that cost five times what a micro-benchmark said, because every
  String it built was traced by every collection. Moving the encoding out of
  Wren, and two smaller fixes after it, made Repeater rows about twice as
  fast in Chrome, and turned up a latent interpreter bug on the way.
---

Wrench's Todo sample builds each list row out of emitted Wren: three
generated constructors, two event subscriptions, and thirty-two fluent
setters (`z`, `minW`, `anchored`, `text`, …). Since that change, rows had
been about two and a half times slower than when TypeScript built them. The
working theory was "the wire": every binding call marshals its arguments to
JSON in Wren, crosses into JavaScript, and is parsed again. The ask was to
stop doing that, but first to find out where the time actually went.

## The micro-benchmark said "a bit"

The first instrument was a loop of one statement per variant
(`scripts/bench-wren-wire.ts`): a plain Wren call as the floor, building the
wire map, stringifying it, crossing the foreign boundary to a no-op, a real
post, a real waited call. On a main-thread VM a fluent post came to about
9 µs, of which `JSON_.stringify` of `{"self": "h7", "value": 0}` was about
3. A third. Worth fixing, not the whole story.

Then the arithmetic didn't add up. A row is 32 posts and 5 waits; at those
prices that is ~350 µs, but a row measured ~1.7 ms. Either the wire was a
fifth of the problem, or the micro-benchmark was lying.

## Ablate it in place

So the next run cut the wire out of the real program, one piece at a time,
by editing `Host.postJSON` in the bootstrap: 400 rows as shipped took
635–677 ms; still stringifying but not posting, 495 ms; neither
stringifying nor posting, 226 ms. The encoding alone, inside the real
program, was ~21 µs a post. Timing `JSON_.stringify` *inside* that VM after
the build agreed: 10 µs for the tiny map, 20 µs with a twelve-character
string value, 47 µs for the `anchored` record. One `System.gc()` took
3.1 ms.

The CPU profile (a `--profiling-funcs` build of the wasm under
`bun --cpu-prof-md`) said why: `wrenCollectGarbage` was 11–16 % self time
and `wrenStringFormat`, which is what Wren's `String +` calls, another 11 %.
The JSON writer builds its text with `+`, a new String per piece. In the
micro-benchmark the heap was small. In a Wrench program it holds the whole
toolkit, and Wren's collector is a full mark-and-sweep, so every bit of
argument garbage paid its share of tracing all of it.

## What crosses now

The fix reuses something the tree already had. `@wren-thread vm` modules
already call a synchronous foreign, `LocalHost_.local(wire, a, b, …)`, with
one typed slot per argument, classified by one table (`localSlot`): scalars
as themselves, handles as their id, values as the wire text they already
cache. A generated post now does the same:

```wren
LocalHost_.local("__wren.postArgs", "gui/toolkit.Widget.z", id_, value)
```

The C side appends the caller's frames as it always has for posts, and the
page rebuilds the same wire map by parameter order and runs the same
validation, so nothing about ordering, flush batching or error attribution
moved. What still has to be JSON (records, lists, unions) is written by a C
walk of the Wren value, `RawHost_.json`, byte-for-byte what `JSON_` would
have written, falling back to `JSON_` for anything it can't (an instance, a
number as a map key). The post's frames, eight `snprintf` calls per post,
became a hand-written copy.

![Bar chart (bun, JavaScriptCore): 800 Repeater rows on the main VM fall from 1176 ms to 647 ms and on the worker VM from 1430 ms to 962 ms across the three steps](assets/2026-11-04-the-wire-was-the-garbage/rows.svg)

## The bug that only showed up at a stack boundary

The first version of the C JSON writer called `wrenEnsureSlots` to get
scratch slots for walking maps. Most tests passed. Ten failed, and the
failure was absurd: `rtkit.make` received an empty argument. The same map,
stringified from a script line just before, came out right.

The cause is in the interpreter: after a foreign method returns,
`runInterpreter` does not reload its frame. If the foreign method grew the
fiber's stack past its capacity, the reallocation moved it, every saved
frame pointer was fixed up, and the running loop kept reading the old copy.
Only calls that happened to land at a stack boundary broke; the two
unrelated-looking failures in the same run (a watchdog test and a widget
round trip) went away with the rest once the writer stopped growing the
stack. For a while `fn_json` took its scratch
slots as fifteen trailing `null` arguments. The existing WLS1 list encoder
calls `wrenEnsureSlots(vm, 9)` and had the same exposure. The real fix,
reloading the frame after a foreign call, went into the Wren fork right
after; with it vendored, the writer asks for slots like any foreign method.

## What didn't help

Batching a worker's posts into one message per turn had already been tried
and measured as no gain. With the encoding gone it was tried again: the
micro-benchmark's post went from 3.9 to 2.0 µs, and 800 rows from 962 to
938 ms, which is inside the noise on a shared host. It stayed out.

Two of Eric's questions got an honest no. WASI doesn't change the wire: a
host call from a WASI module is still a wasm import over typed parameters
and linear memory, which is what the typed slots already are, and leaving
Emscripten would cost the asyncify parking every waited call relies on. And
there is no Wren VM written in TypeScript to switch to: the search turned up
only Emscripten builds of the C VM and a TypeScript *analyzer*. A port would
dissolve the boundary, but the interpreter is still the largest line in the
profile, and a JavaScript one would probably be slower at exactly that.

## Two more, once the wire was quiet

With the encoding gone, a worker row was mostly waiting: five waited calls
per row, each one stuck behind the page draining every post ahead of it.
Two of the five were event subscriptions (`onClick`, `onChange`), which
answer nothing. An A/B that made them posts took 800 worker rows from 922
to 842 ms. It also changes when a failure shows up, since a refused
subscription becomes a runtime error at its line rather than one that stops
the fiber. That's the same rule fluent setters already follow, and Eric
approved it. Subscriptions are now posts. A test on both VM threads checks
that a fire from the very next waited call still reaches the block.

The page side had one leftover too. `marshal.ts` wrapped every method of
every new handle in a closure, just in case an `after` hook (a timer's
cancel releasing its block) was ever added. A Widget has hundreds of
members and a row makes three handles. Now a member is wrapped only when a
hook is actually added for it. Untangling that showed the hooks had lived
in two maps, so a hook added through a class's wrapper for an object of a
registered subclass would never have run. They now live per host object.

## Where it stands

In Chrome (V8), through the same row benchmark, 800 rows on a main-thread
VM went from 908 to ~410 ms and on a worker from 1307 to ~590–685 ms,
against `origin/main` served side by side. That's under the TypeScript-built
numbers from before the emitter. The Todo, Address Book and Star Rating
samples and Porthole's connect sheet render the same as on `origin/main`.
What's left on a worker is three constructors per row, which are still
waited calls.

Lessons worth keeping:

- **Micro-benchmark garbage in a small heap is cheap.** Allocation-heavy
  code has to be measured inside the program it runs in, or the collector's
  cost disappears.
- **Ablate before you optimize.** Three edits to one bootstrap line split
  the time into encode, cross and apply better than any amount of reading.
- **A foreign call that grows the stack is unsafe in this interpreter.**
  Until the fork reloaded its frame, the safe move was to pass scratch
  slots as arguments.
- **Reuse the table you already have.** One `localSlot` classification now
  serves both VM-thread calls and posts, so the two sides can't disagree.
