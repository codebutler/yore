---
title: "Help learns Wren: documentation that has to run"
date: 2026-09-23T07:12:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_5bad972a-716d-4aad-935f-2d1ebe24f74b
tags: [help, wren, documentation, testing, scribe, wrench]
summary: >
  The desktop had two Wren IDEs and nowhere to learn Wren. Help now has a Wren
  section: a language guide whose 432 examples all run in Scribe's VM, and core,
  desktop and Wrench references generated from source so they can't drift.
---

Until this change, Scribe and Wrench were two Wren IDEs with no way to learn
the language inside the system. Wren's own documentation is good and
MIT-licensed, so the obvious move was to copy it into Help. Two rules shaped
the work instead. **Every example has to run in our VM**, and **every
reference list has to come from source**. Documentation you can't run and
member lists nobody regenerates drift out of date quietly, and a reader only
finds out when an example fails for them.

## Member lists from source, descriptions from people

Wren's core library is half C and half Wren. `Num.abs` is a primitive
registered in `wren_core.c`:

```c
PRIMITIVE(vm->numClass, "abs", num_abs);
PRIMITIVE(vm->numClass->obj.classObj, "fromString(_)", num_fromString);
```

`String.split` and all of `Sequence` are plain Wren in `wren_core.wren`. The
fork is the source of record, so `vendor/wren-docs/fetch.sh` copies both files,
the optional `random` and `meta` modules, and the original markdown from
`codebutler/wren`. It pins the same commit `vendor/wren/build.sh` builds, and a
test fails if the two pins ever differ. Help parses the sources at view time. A
primitive bound on `->obj.classObj` is static, `FUNCTION_CALL` covers
`Fn.call`'s seventeen arities (collapsed into one `call(...)`), and a small Wren
class-body parser handles the rest: getters, setters, `[_]=(_)` subscripts,
operators, and `%(…)` interpolations that nest quotes inside strings.

The descriptions are authored markdown keyed by signature: `### atan(x)`
documents the canonical `atan(_)`. Two tests hold the two halves together:

- **Coverage.** Every generated member must have a section, and every section
  must name a member that exists. A description left behind by a removed
  method fails the build as surely as a missing one.
- **Existence.** Wren has no method reflection, so the test calls every
  documented signature with `null` arguments in the shipped wasm and looks for
  the VM's own `does not implement 'atan(_)'`. Any other error (a type check)
  proves the method is there. The test first probes a bogus `Num.bogus(_)` as
  a control, so a harness that could never say MISSING fails instead of
  passing vacuously.

The desktop library (`VFS`, `Dialog`, `App`, `Bus`, …) goes through the same
parser, reading `js/wren/stdlib/*.wren`. Wrench's object model was a boundary
question. Help can't import `js/apps/wrench/object-model.ts`, because apps
don't import each other. So Wrench's manifest gained a lazy thunk, the same
seam `scripting:` already uses:

```ts
objectModel: () => import("./object-model.ts").then((m) => m.wrenchClasses()),
```

Help renders whatever an app publishes there. The Button page's events come
out as the handler you'd actually write, arguments included.

![Help showing Wrench's Button class: an Events table listing handlers such as Button1_KeyDown(keyCode, shift) and Button1_MouseDown(button, shift, x, y), with descriptions.](assets/help-learns-wren/wrench-button-events.png)

## Examples that run, and what running them found

The harness boots the same VM Scribe gets (the real wasm with the pc stdlib
loaded) in a fresh instance per block. It runs every ` ```wren ` fence under
`docs/wren/` and treats Wren's `//> output` comments as assertions. Host calls
go to a small in-memory desktop: a `hello.txt`, a prompt that answers "Ada", a
Calc whose `display` verb returns 42. With that, even `VFS` and `App.tell`
examples execute their real Wren code paths.

Three agents adapted the guide, the core pages and the desktop pages in
parallel against that harness. The harness then reported where Wren's upstream
docs and our VM disagree:

- `Random.new(12345).float()` prints `0.61170465614228`, not the upstream
  docs' `0.53178795980617`.
- Errors read `Num does not implement 'badMethod'.`, without the word
  "method".
- `Object`'s default `!=` ignores an overridden `==`.
- A first line starting with `#!` is eaten as a shebang, attribute and all.
- Bitwise operators in our wasm build clamp: `-1 & 255` is `0`, not `255`.
- `Class.attributes` sometimes drops an attribute group, depending on
  unrelated code elsewhere in the program. That one smells like a rooting bug
  in the fork and is written down for it.

Those findings changed the pages: the examples use the real output, and the
surprising cases are stated plainly. Modules got the most honest rewrite.
Only `random` and `meta` import here, and the page says so with a failing
example:

```wren error
import "helpers" for Thing //! Could not load module
```

The harness also caught a bug in its own fake desktop. The fake read `id` from
`App.tell`'s payload, but `app.wren` sends `app`. The desktop-library agent
noticed every tell example failing with `no app "undefined"`, worked around it
defensively, and reported it rather than weakening the examples. Fixing the
fake turned those examples back into assertions: `//> 6 * 7 = 42`.

## Finding things

Help's Index used to list page titles, so "interpolation" found nothing. It is
now a keyword index with a filter field, covering every class member, each
guide page's keywords, and Wrench's library, in a virtualized list, so its 1,400-odd
rows cost nothing. A new **Search** tab does full-text search over every page,
building an in-memory index (`js/fts.ts`) the first time you search. Page
titles that repeat ("Overview") name their section, and a last test walks
every `help://` link on every page in the section and checks that it
resolves.

![Help's Search tab with the query "Fiber": 26 matching pages, the Fiber class page first, then Fibers, Error Handling, App and the rest.](assets/help-learns-wren/search-fiber.png)

## What's still open

- Code completion shows member descriptions (Wrench's `info`), but nothing in
  CodeMirror's info panel can link to a Help page yet.
- `HtmlDocument` can't scroll to an anchor, so the Index and Search land on
  the class page, not the member.
- `VFS.readBlob` and `writeBin` are described in prose only; their host side
  needs IndexedDB, which the test VM doesn't have.
- Writing the desktop pages turned up real stdlib quirks, all documented as
  they behave today: app events on `yore.*` topics are unreachable from
  `Bus.on`, trashing a file fires `itemChanged` rather than `itemRemoved`, and
  `Ensure.positiveNum` accepts zero.

## Lessons

- **Make documentation executable, then read what fails.** The failures here
  were upstream docs that no longer match the VM we ship. A test harness is
  the only reviewer that reads every example.
- **Generate the lists, author the prose, and test the join in both
  directions.** A stale description is as wrong as a missing one.
- **When you can't reflect, probe, and include a control.** "Nothing was
  reported missing" means nothing until you've seen the probe report
  something.
- **Have test fixtures reported, not worked around.** The fake-desktop bug
  surfaced because the agent reported it instead of loosening the examples
  to pass.
