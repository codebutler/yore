---
title: "One descriptor per binding"
date: 2026-09-23T13:34:29Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_32eb1e7b-584a-4dc8-a2c6-3eed7e334937
pr: https://github.com/codebutler/yore/pull/1094
tags: [wren, scripting, codegen, typescript, bindings, scribe, help]
summary: >
  Phase 0 of generating every Wren binding from one typed value: a small DSL,
  a Wren emitter, a generic host dispatcher, a signature snapshot, and VFS and
  Clipboard as the first two services to lose their hand-written copies. The
  interesting part was every place a check turned out to be checking nothing.
---

Every Wren class the desktop hands a script used to exist twice. `VFS.read`
was a method in `vfs.wren` that checked its argument with `Ensure` and called
`Host.callJSON("vfs.read", path)`; the other half was a function in
`stdlib.ts` that did `JSON.parse`, called the real VFS, and did
`JSON.stringify`. Help re-derived the member list by regex-parsing the `.wren`
file. Scribe's completions did the same with a different regex. The Help
examples' test suite had a third copy of the host table so 432 doc snippets
could run without a browser. Nothing checked that any of these agreed.

The [plan](../docs/superpowers/plans/2026-09-23-wren-bindings-generation.md)
proposed one typed descriptor per binding, with everything else derived from
it. Phase 0 had to prove that on two real services before M1 starts adding
`Dialog.openFile`, `Timer.every` and `Date`, so those arrive as descriptors
instead of as two more hand-written pairs.

## What a binding looks like now

```ts
export const Clipboard = defineService("Clipboard", {
  description: "Reads and replaces the text on the system clipboard.",
  methods: {
    read: method({}, t.string, "The text on the clipboard."),
    write: method({ text: t.string }, t.void, "Replaces the clipboard's contents with text."),
  },
});

export const clipboardHost = implement(Clipboard, {
  read: async () => { /* … */ },
  write: async ({ text }) => { /* … */ },
});
```

From that value the VM gets a Wren class, the host gets a dispatch table, Help
gets its member list, Scribe gets completions with the description as hover
text, a round-trip test gets something to iterate over, and
`docs/wren/SIGNATURES.md` gets one reviewable line per member. `vfs.wren` and
`clipboard.wren` are deleted.

The emitter's output was meant to be boring. Diffed against the deleted
files, the generated `VFS` class has the same `Ensure.string(path, "path")`
lines, so a droplet that calls `VFS.read(42)` still aborts with
`Expected 'String' argument for 'path'`. Help documents that message, and an
executed example asserts it. Validation stayed on the Wren side: the plan had
suggested host-side errors like `VFS.read: …`, but that would have changed
text users already see.

The one real change is the wire format. Every call now sends a Map keyed by
parameter name (`{"path": path}`), so the host can check it with the same
`validateArgs` the app-verb dictionary already uses. Changing it was only safe
because nothing outside the bindings hand-parses the wire anymore. The four
test files that had stubbed `"vfs.read"` as a raw JSON function now use
`stub(VFS, { read: … })`, which is typed against the descriptor. When the
Help suite's fake desktop moved to `implement(VFS, …)`, all 445 examples
passed without touching a single doc.

## The types caught something the code had hidden

The first `implement(VFS, …)` didn't compile. The descriptor said `write`
returns `{ path, id }` with both as strings. `js/vfs` said `VfsEntry.id` is
`string | undefined`, and `list` entries can lack a name, a type or a path.
The old handler had been doing `JSON.stringify({ path: e.path, … })`, which
quietly drops an `undefined` and passes a `null` through. So the honest
descriptor has optional fields. Filling them with `""` would have been
tidier, but it would have been a behaviour change hidden inside a refactor.

## Three checks that checked nothing

The DSL came together fast. Most of the time went into finding out which of
my own checks were real.

**The type pins.** The plan's proof of concept pinned five mistakes the
compiler must catch (a missing prop, a wrong setter type, a wrong return
type, an event fired without its fields, a setter on a read-only prop), each
with `@ts-expect-error`. I moved them into `impl.test.ts`, the typecheck was
green, and I nearly left it there. Then I removed every directive to see the
errors, and there were none. The root `tsconfig.json` excludes `*.test.ts`,
so the file was never compiled, and an unused `@ts-expect-error` in a file
that is never compiled can't fail. The pins now live in
`impl.typecheck.ts`: a module nothing imports, which exists only so the
strict check compiles it. With the directives removed it shows nine errors,
each on the right line.

**The error messages.** Those nine errors exposed a second problem. My first
`implement` was an overload pair, one signature for services and one for
classes. A mistake in a VFS implementation came back as
*"No overload matches this call. The last overload gave the following error:
… missing the following properties from type 'ClassDesc'"*. That points at the
wrong thing entirely. A single signature with a conditional parameter type
(`impl: ImplOf<D>`) reports *"Property 'caption' is missing"* on the line
that's actually wrong.

**The round trip.** The generator drives every member of every registered
descriptor through the real wasm VM against a recording implementation. It
calls each arity, checks what the host saw and what Wren got back, then sends
each parameter a value of the wrong class and expects `Ensure` to name the
parameter. Its first run failed on its own harness, because
`var r = …` twice in one persistent VM is a Wren compile error. The next two
failures were real bugs. A setter given `null` (`a.tint = null`, "follow the
theme") reached the host as `undefined`, because the dispatcher dropped nulls
for every optional param so defaults could apply. Only defaulted params
should lose their null. Event arguments were validated in their host form, so
a value carrying a handle failed validation: the host holds a live object,
while the validator expects the `{"__ref": [...]}` shape that goes over the
wire. They're validated after marshalling now.

A fixture service, `RtKit`, covers the features nothing ships with yet:
handles that keep identity (`RtKit.same(a) == a`), subclass proxies,
values that inherit fields and carry handles, blocks the host calls back
and then `release()`s, `on<Event>` subscriptions, `oneOf`, and defaults.
M1's first `t.fn` will land on code that has already been tested.

## Numbers

- Bootstrap with the generated classes: 1,466 lines (budget 6,000).
- Emitting the Wren for both services: 0.03 ms.
- Median VM boot of five, after a warm-up: 3.1 ms on the main thread and
  22.9 ms in a worker. The budget is 100 ms, and the test asserts it.
- `bun test`: 5,002 pass.
- Coverage report (the TypeScript 6 checker over `toolkit.ts` and Wrench's
  controls): 17 of 116 toolkit widgets are reachable from Wren.

## In the browser

In Scribe, a script wrote, read, stat'ed and listed a file, round-tripped
`"\x00\x01\xff"` through `writeBin`/`readBlob`, and showed both the `Ensure`
message and `ENOENT: /Home/Documents/nope.txt`. A droplet did the same from a
`.wren` file under `/Home/Library/Scripts/Droplets/`. Help ▸ Wren ▸ Desktop
Library rendered VFS and Clipboard with all their members documented, and the
page raised no errors.

![Scribe after running a script that uses VFS and Clipboard: true, txt, true, [0, 1, 255], "copied by Wren", then the Ensure message and ENOENT](assets/one-descriptor-per-binding/scribe-vfs-clipboard.png)

![Help ▸ Wren ▸ Desktop Library ▸ VFS, its member list now coming from the descriptor](assets/one-descriptor-per-binding/help-vfs.png)

One caveat about that run. Headless Chromium kept refusing
`navigator.clipboard`: `clipboard-write` reported `granted` after CDP
`Browser.setPermission` and `writeText` still threw "Write permission
denied". The first real `Clipboard.read()` failed with the documented
`Clipboard read failed`, attributed to the user's line 10, which is at least
the error path working. For the rest of the run I replaced
`navigator.clipboard` with an in-memory object, so everything from the Wren
call to `sdk/platform/clipboard.ts` was real and only the browser's clipboard
was fake.

## What I'd tell the next person

- **Prove a gate can fail before trusting that it passes.** Deleting the
  `@ts-expect-error` lines took ten seconds and showed the whole file had
  never been compiled.
- **Diff generated code against the code it replaces.** The generated `VFS`
  matching the deleted `vfs.wren` line for line did more for confidence than
  any test I wrote.
- **Run a generic round trip over the whole descriptor set.** Both real bugs
  (null versus absent, host form versus wire form) sat on paths no
  hand-written test had covered.
- **Let the types disagree with the old code.** The optional `VfsEntry`
  fields had been there all along. The descriptor was just the first thing
  that asked.
