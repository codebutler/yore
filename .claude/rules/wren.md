# Wren — the fork is the source of record

`vendor/wren/` is the Wren VM built as wasm. Scribe, droplets, Slide, net-web
and (later) Wrench run on it through `js/wren/`. Same rules as Executor and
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
  not be one. `wren.mjs` / `wren.wasm` are build output: never hand-edit them.
- **Nothing pc-specific in the fork.** Its C API stays generic and usable by
  any embedder. pc's bridge lives in `vendor/wren/wren_host.c`, which is pc
  source: edit it, then rebuild.

## Where the boundary is

- **Fork (VM):** compiler, interpreter, core library, public C API
  (`wren.h`) — including the debugger surface: `wrenSetLineHook`, the
  compiler-recorded variable names, and the stack/variable inspection calls;
  and `wrenSetInterruptHook`, the safepoint every N loop iterations and calls
  that the watchdog ends runaway scripts from (`docs/wren-watchdog.md`).
  The interpreter loop lives in `src/vm/wren_interpreter.inc` and is compiled
  twice (plain and hooked) so a VM without a hook pays nothing for it.
- **pc bridge (`vendor/wren/wren_host.c`):** the multi-VM table, the
  `__Host.call`/`callBin` foreign bridge, and `wren_debug_*` — breakpoints,
  stepping, value display — over the fork's API.
- **pc JS (`js/wren/`):** `createVM`, the worker backend
  (`docs/wren-workers.md`), the debugger engine/protocol (`debug-engine.ts`,
  `debug-protocol.ts`), and user-line attribution (`source-lines.ts`).

## Rebuilding

Needs `emcc`. On macOS with Homebrew's emscripten, the bundled cache dir is
read-only; point `EM_CACHE` at a writable **real** path (not a `/tmp` symlink:
the system-library build computes relative paths from it):

```sh
EM_CACHE=/private/tmp/emcache bash vendor/wren/build.sh
```

`WREN_SRC=/path/to/fork-checkout` builds a local checkout while iterating on
a fork branch; commit only artifacts built from a merged fork commit.
Afterwards run `bun test js/wren js/apps/scribe`, and measure the hook's cost
with `bun scripts/bench-wren-hook.mjs <baseline wren.mjs>` when the
interpreter changed.

## Bindings — every Wren API the desktop exposes is a descriptor

The Wren classes a script calls into (the stdlib's `VFS`, `Clipboard`, and
from M1 on `Dialog`, `Timer`, `Date`, …) are generated from a typed
**descriptor**, never hand-written as a `.wren` wrapper plus a hand-parsed
host handler. One value drives the Wren class, the host dispatch, Help's
member list, Scribe's completions, the round-trip test and the committed
signature snapshot. The DSL lives in `js/wren/bindings/`; the plan is
`docs/superpowers/plans/2026-09-23-wren-bindings-generation.md`.

**Add a binding (a stdlib service):**

1. `js/wren/stdlib/<name>.ts` — the descriptor, pure (no DOM, no VFS, never
   imports its host file):
   ```ts
   export const Clipboard = defineService("Clipboard", {
     description: "Reads and replaces the text on the system clipboard.",
     methods: {
       read: method({}, t.string, "The text on the clipboard."),
       write: method({ text: t.string }, t.void, "Replaces the clipboard's contents with text."),
     },
   });
   ```
2. `js/wren/stdlib/<name>.host.ts` — `implement(Desc, { member: async (args) => … })`.
   The compiler checks every member: a missing one, a wrong arg or return
   type, a setter on a read-only prop. Throw to abort the calling fiber; the
   message is what the script sees.
3. Register it: add the descriptor to `STDLIB_SERVICES`
   (`js/wren/stdlib/services.ts`) and the binding to `stdlibBindings` in
   `js/wren/stdlib.ts`. Add its class to `DESKTOP_CLASSES` in
   `js/apps/help/wren-ref.ts` with `file: null`.
4. `bun scripts/build-wren-signatures.mjs` and commit `docs/wren/SIGNATURES.md`
   (`bun run typecheck` fails while it is stale). Review that diff: a removed
   or re-spelled line breaks users' droplets.
5. Write `docs/wren/desktop/<name>.md` — one `### Class.member(args)` section
   per signature, with executed examples; `wren-ref.test.ts` fails on a
   member without one. Give the Help examples' fake desktop
   (`js/apps/help/wren-examples.test.ts`) an `implement(Desc, …)` of it.

**The vocabulary** (`t.*`, `js/wren/bindings/types.ts`): `string int num bool
any void bytes color path`, `text` (any value, the host gets its text: a
Wrench control's `text = 42` shows 42), `enum([...])`, `list(of)`,
`record({fields}?)`, `handle(ClassDesc)` (an instance proxy; identity
survives), `value(ValueDesc)` (plain data, a class on the Wren side),
`fn({params})` (a block the host calls back, `release()` when done),
`oneOf(a, b)` (only where arity can't disambiguate, alternatives of different
Wren classes — handles of different classes count), `optional(x)` (trailing
params become shorter arity overloads; the host sees null), `default(x, v)`.
`classRef("Menu")` names a class inside its own descriptor (`Menu.add(item)`).
`defineService` (methods, static `props`, `constants`), `defineClass`
(props/methods/events → `on<Event>(fn)`, `constructors`), `defineValue`
(fields and `fieldDocs`, `extends`, host `statics`, VM `constructors`,
`props` and `methods`), `defineEvent` (bus topic + payload) cover the rest.

**Where a member runs.** A member is the HOST's unless it says otherwise. A
member with a `wren` body is answered in the VM — a value's constructor or
copy (`Font.new`, `Font.withBold`), state only the VM holds
(`PrintDocument.line`, a Wrench control's `tag`), a lifecycle written in Wren
(`Form.showDialog`). It is still declared, so Help, completions, the
snapshot (`(Wren)` instead of a host method) and the lint see it; the host
implements nothing for it. `designOnly` props exist only for a designer's
Properties grid (a Wrench form's BorderStyle): no Wren member at all.
`internal` members (`name_`) are plumbing a fragment calls: emitted and
dispatched, never documented. A descriptor's `wren` string is a FRAGMENT of
Wren members emitted verbatim into its class (constructors a class builds
itself, operators, helpers). Bodies rely on the storage emit-wren.ts
documents: a class's `_id`, a value's `toMap_`/`setMap_(m)`.

**Embedder-owned classes** (Wrench's controls, forms, menu items):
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
name). `designRows`/`designProps` (`js/wren/bindings/model.ts`) read it;
Wrench's `control()` derives a control type's rows, defaults and Events rows
from it, so a Properties row cannot disagree with the setter's checks.

**Add a Wrench control:** declare its class on `Control` or `VisualControl`
(`js/wrench-runtime/model/control.ts`: shared prop groups, event groups,
`made(type)` for `new()`) beside its `build`, and hand both to `control()`
(`controls/types.ts`); register it in `CONTROL_TYPES`. `build` returns a
`ControlInstance<typeof Desc>`: its stored values, and `members` for the
class's own host methods and any prop its values do not answer (typed
against the descriptor). Everything else — the Wren class, the host side
(`control-host.ts`, shared by runtime.ts and test-run.ts), the Properties and
Events rows, completions, Help's Wrench Object Model page, SIGNATURES.md and
the round trip (`controls/descriptors.test.ts`) — follows.

**Rules the lint enforces** (`js/wren/bindings/lint.ts`, run by
`bindings.test.ts`): classes and events PascalCase, members and params
lowerCamel with no trailing `_` or reserved word (an internal member's name
ends in `_`; a VM method may be an operator), every member described in one
line, a VM member has a body (a settable VM prop a setter), a class
constructor has a body, a value's props and methods are VM members, design
options match the enum, optionals trail, at most one `t.bytes` per member and
never nested, enums of two or more, no two members with one Wren signature.

**`js/wren/bindings/impl.typecheck.ts` is a gate, not dead code.** Nothing
imports it; it exists so the strict typecheck compiles its `@ts-expect-error`
pins (tests are excluded from `tsconfig.json`, so a pin in a `*.test.ts` is
never checked). Removing its directives must produce ten errors; if it
produces none, the pins have stopped working.

**What the generated code guarantees:** arguments are checked in Wren with
`Ensure` (same messages as the hand-written stdlib; a setter's names its
prop); the wire arg is a Map by
param name to `<lowercased class>.<member>`; a `t.bytes` member rides
`Host.callBin`; generated frames are library frames. Test doubles use
`stub(Desc, { member })` (partial) or `implement` (full) through `bindHost`,
never a hand-written `"ns.member"` JSON handler.
`localStorage["yore.wren.bindingsDebug"]="1"` dumps the generated source,
numbered, when the stdlib is assembled. `bun scripts/report-wren-binding-coverage.mjs`
prints which toolkit widgets Wren can reach (informational).

