# Generating the Wren bindings from TypeScript

**Status:** plan, revised 2026-09-24 after Eric's directive; awaiting his
review of § 9. Nothing is built by this document except the proof of
concept in § 10.
**Date:** 2026-09-23, revised 2026-09-24
**Branch of record:** `wrench-integration` at `760d768cc` (bindings phases
0–3 landed as § 11–12 describe).
**Scope:** the generator that turns the TypeScript source of the toolkit and
the system services into Wren bindings, the JSDoc tag vocabulary it reads,
its gates, and the migration that deletes every hand-written descriptor.
Scheduling is the Coverage track's
([2026-09-23-wrench-coverage-track.md](./2026-09-23-wrench-coverage-track.md)
§ 2, phases G0–G2).

## 0. Summary

**The directive (Eric, 2026-09-24).** No bespoke API wrappers: every Wren
binding is generated from the TypeScript source itself. Three rules follow,
and they govern this plan and the Coverage track:

1. **No backwards compatibility.** Not for Wrench samples, not for Help
   examples, not for Scribe droplet signatures. The generated API is the
   API. The `bindings.test.ts` "droplet compatibility" golden set is
   deleted, and samples, Help examples and droplets are rewritten to what
   the generator emits.
2. **JSDoc resolves every ambiguity.** Where types and naming conventions
   cannot decide something — a Wren name, whether a write-only fluent setter
   reads back, whether a Promise is waited on, how long a block is held,
   whether a widget is a designer control and what it starts as — the
   answer is a `@wren-*` JSDoc tag on the TypeScript declaration. Never a
   side table, an allowlist module, or a config file. § 5.4 is the whole
   vocabulary.
3. **No bespoke code.** Zero hand-written per-API binding code: no hand
   descriptors, no per-class host glue, no hand-written Wren classes over
   host calls. The only hand-written code is the generator and general
   runtime infrastructure that is specific to no single API (the VM bridge,
   the dispatcher, the `Callbacks_`/`Refs_` tables, the drawing accumulator
   as a mechanism, the made-app registration plumbing, pure-Wren library
   code such as `json.wren`). A case that cannot be generated gets no
   escape hatch: it is an open question for Eric (§ 9), with the reason.

**What changes from the 2026-09-23 recommendation.** That version chose a
hand-authored typed descriptor (option (b)) and rejected build-time codegen
from TypeScript types (option (a)) for four reasons. Each is answered, not
waved away:

| 2026-09-23 objection | Answer now |
|---|---|
| Types are erased at runtime | Generation runs at dev time with the TypeScript 6 compiler API (`typescript-api`, the repo's AST-script alias) and its output is committed and gated, exactly like `icon-vectors.ts` and `SIGNATURES.md`. Nothing reflects at runtime. |
| TypeScript 7 has no compiler API | TypeScript 7 keeps the typecheck; TypeScript 6 (already a dependency, already used by four gates) does the generation. Two compilers were "a cost"; they are the repo's existing arrangement. |
| Toolkit JSDoc is too sparse | Measured (§ 5.7): 124 of 670 fluent widget methods carry a JSDoc line; the service modules have between none and five. This is a **backfill task with a lint**, not a reason to keep a second source of prose. A generated member without a description is a generation error, so the backfill happens in the same PR that exposes the member. |
| The fluent API is write-only and Signal-typed, so a control cannot be derived from a widget | False on inspection. Every fluent setter writes the widget's **retained state** (`WidgetNode.state`, public, with `layout`/`paint`/`content`/`control`/`semantics` slots): `Slider.value(v)` is `this.control({ value })`, so the property reads back from `state.control.value`. `bindX(signal)` is the same property with a generator-owned backing signal. § 5.2. |

The descriptor DSL (`sdk/wren/bindings/`) is **kept as the intermediate
representation**: `defineClass`/`defineService`/`defineValue` values are now
*emitted by the generator* into committed modules, never authored. Its
emitter, dispatcher, model, signatures, lint and round-trip test all keep
working unchanged on generated input, which is why the migration is a
deletion of authored files plus a regeneration, not a rewrite of the VM
side.

**In one paragraph.** `bun scripts/build-wren-bindings.mjs` loads the
program with TypeScript 6, walks (a) every export of `sdk/gui/toolkit.ts`
that extends `Widget` and (b) every module carrying a file-level
`@wren-service <Name>` tag, classifies each public member by its type and
by what it writes into retained state, reads the `@wren-*` tags that settle
the rest, and writes `js/wren/generated/**` — descriptor modules (the IR),
one typed host adapter per service module, and the designer metadata — plus
`docs/wren/SIGNATURES.md`. A `--check` run in `bun run typecheck` fails
when the output is stale. At runtime nothing new happens: the existing
emitter compiles the generated descriptors into the VM bootstrap, the
existing dispatcher answers them, one **generic widget host** applies a
control's values through the fluent setters by name and reads them back
from `state`, and the generated service adapters call the system modules.
The proof of concept (§ 10) does this for `Slider` and `Clipboard` on the
real VM.

## 1. Corrections to the brief

These matter because the plan is read against the tree.

- `Dialog.openFile` does not exist yet. `sdk/system/dialog.ts` has no file dialog; the
  only one is Wrench's `CommonDialog` control. `openFile` is M1.5's target.
  §5.3.4 shows `Dialog.prompt` as today's binding and `openFile` as the new one.
- The coverage-gap doc has no "Coverage track". Its schedule is "§ Leverage
  order", seven steps; §8 sequences against those.
- `ClickInfo`, `KeyStroke` and `DragInfo` are not toolkit types. The event
  samples are `PressSample`, `KeyStrokeSample`, `DragSample`,
  `RightClickSample`, `HoverSample` (`sdk/gui/internal/widgets/widget.ts:29-92`).
  `MenuItem` (`sdk/gui/menu.ts:42`) is not re-exported from `toolkit.ts`.
- Manifests declare `verbs:` and `events:`. `scripting:` is a lazy thunk to a
  handler module and only calc uses it (`apps/calc/manifest.ts:20`), with
  Zod schemas that already disagree with the manifest: `press` declares no
  args, the schema requires `{ key }` (§2.3).
- M1 has not started. `origin/wrench-m1-runtime-api` is F11 + F6 + F17 + M3a +
  F10 + toolbox-views merged with one lint commit; M1.0 exists as one unpushed
  local commit. §8 sequences against that, not against "after M1 lands".
- `js/wrench-runtime/` exists only on `origin/wrench-f10-make-app` (a pure
  rename of `controls/*`, `prelude`, `object-model`, `runtime`, `run-bridge`,
  `run-view`, `form-model`, `project-model`, `code-model`, plus new
  `made-app.ts`). Paths below are given as `apps/wrench/…` with the moved
  location in parentheses where it differs.
- Several source comments are stale and must not be quoted as the contract:
  `__Host.call` (the class is `RawHost_`, `sdk/wren/host-source.ts:13`),
  `{__err}` in `app-dispatch.ts:28` (the envelope is `{__appErr}`), "dictionary
  NOT consulted" in `app-dispatch.ts:5-8`, and F11's "SENDER first" (handlers
  get one `Event`).

## 2. Inventory: every hand-maintained binding layer

Line counts are `wc -l` on `wrench-integration` (`50e2d27ec`) unless noted.

### 2.1 The wire (shared, stays as it is)

| Layer | Where | Lines | Role |
|---|---|---|---|
| Foreign bridge | `vendor/wren/wren_host.c` | 784 | Two generic foreigns, `RawHost_.call(name, arg)` and `callBin`. `bindMethod` (:117-125) ignores class and module; there are no per-method C bindings. `host_call` is `EM_ASYNC_JS`, so a host promise parks the fiber. |
| Bootstrap | `sdk/wren/host-source.ts` | 33 | Emits `RawHost_`/`Host`/`Host.callJSON`. `Host.checked_` polls `__wren.takeError` after every call (two foreign calls per host call). |
| VM API | `sdk/wren/index.ts`, `types.ts`, `main.ts` | 247, 242, 256 | `createVM({ stdlib, library, methods, binMethods })`. `methods` is `Record<string, (json: string) => unknown>`; an unknown name returns `""` silently (`index.ts:101`). |
| Worker | `vm-worker.ts`, `worker-protocol.ts`, `worker-client.ts` | 88, 44, 330 | `{type:"call", id, name, arg}` out, `{type:"reply"}` back. Host methods always run on the page thread. |
| Host → VM | `bus-bridge.ts:87-98`, `wrench/runtime.ts:1146,1261` | | Delivery is source injection: `vmInterpret("BusDispatch_.fire(id, <json literal>)")` tail-queued as library code, `%` escaped. Closures never leave the VM. |

None of this changes. The generator targets the same `Host.callJSON(name,
arg)` wire and the same `library` bootstrap slot.

### 2.2 The desktop stdlib (hand-written, two copies + four readers)

| Layer | Where | Lines | Drift / duplication |
|---|---|---|---|
| Wren wrappers | `sdk/wren/stdlib/{vfs,dialog,clipboard,time,app,bus}.wren` | 62, 36, 11, 13, 174, 115 | Each method re-states name, arity, arg names, `Ensure` checks and the dotted host name. `dialog.wren` offers `title` only on `alert`; `stdlib.ts:290-304` accepts it on `confirm`/`prompt` too. |
| Pure Wren (not bindings) | `json.wren`, `ensure.wren`, `runtime.wren`, `folder-action.wren` | 531, 59, 23, 58 | Wren logic; stays `.wren`. `Runtime.capabilities` (`runtime.wren:12`) is a hand list of what is loaded. |
| Host table | `sdk/wren/stdlib.ts` | 376 | One flat `Record<"ns.verb", (json) => Promise<string>>`. Every handler hand-parses and hand-stringifies. Two error conventions (throw vs `{__appErr}` envelope). Header comment (:6-35) is a third prose copy of the class list. |
| File list | `sdk/wren/stdlib-files.ts` | 17 | Load order, hand-kept. |
| Verb dictionary | `sdk/system/scripting/dictionary.ts` | 454 | The one *already generated* island: `synthesizeAppClasses` (:318-350) emits a Wren class per manifest with `verbs:`, three arity overloads each. Its `TypeSpec` vocabulary (`string int num bool list record any void`, `optional`, `default`, :42-46) is the seed for §5's vocabulary. `validateArgs` (:198) is the runtime validator. |
| Standard Suite | `app-dispatch.ts:191` (`STANDARD_VERBS`), `dictionary.ts:289` (`STANDARD_SUITE_PROXIES`), `dictionary-model.ts:77` (`STANDARD_VERBS_DOC`) | | The same seven verbs listed three times. |
| Event allowlist | `sdk/system/scripting/internal/system-events.ts` | 169 | `PUBLIC_TOPICS` (:27-57) carries `payload` shapes that nothing validates; `isPublicTopic`/`isEmittableByScript` are the gates. Manifest `events:` join via `listOwnedTopics`. |
| Calc's Zod | `apps/calc/scripting.ts` | 78 | Second arg schema beside the manifest; already drifted (§1). |
| Help member lists | `apps/help/wren-store.ts:180-186`, `wren-ref.ts` | 423, 647 | Regex-parses the `.wren` sources for classes/members. `DESKTOP_CLASSES`/`DESKTOP_INTERNAL` (:617-642) hand-listed. |
| Help prose | `docs/wren/desktop/*.md` | 13 files, 1542 | Authored, keyed by canonical signature (`### Dialog.alert(message)`). `wren-ref.test.ts` fails on an undocumented or stale member. **Stays hand-written** (§6.6). |
| Executed examples | `apps/help/wren-examples.test.ts` | 275 | 432 fenced blocks run on the real VM. `fakeDesktop()` (:78-227) is a **second hand copy of the whole host table**. |
| Scribe completions | `sdk/system/scripting/internal/dictionary-model.ts` | 428 | `parseWrenSymbols` (:299-338) regex-parses stdlib source; `buildCompletionScope` (:407). Wrench and Butler consume it too. |
| Tests | `sdk/wren/stdlib.test.ts`, `vm.test.ts`, `bus-bridge.test.ts`, `app-dispatch.test.ts`, `scripting/*.test.ts` | 231, 411, 236, 1015, ~900 | Behavioural; none checks that a `.wren` signature matches its `stdlib.ts` handler. |

### 2.3 Wrench (one data source, four derived readers, four hand copies)

| Layer | Where | Lines | Derived? | Drift / duplication |
|---|---|---|---|---|
| Control specs | `js/apps/wrench/controls/types.ts` + 20 `controls/*.ts` | 395 + ~2 900 | **source** | `PropSpec` (10 kinds), `EventSpec { name, params: string[] }` (no arg types), `MethodSpec { name, params, getter? }` (no return type). Prop keys are written twice per control: `props` and `defaultProps` (`textbox.ts:26-45` vs `58-66`). Controls `fire("Click", …)` by string; nothing checks it against `events`. |
| Prelude | `prelude.ts` (→ `js/wrench-runtime/`) | 654 | half | `typeClass` (:142) and `constantClass` are generated from the specs. `WrenchHost_`, `Control`, `Form`, `MsgBox`, `InputBox`, `Program`, `Screen`, `Now`, `Printer`, `Color` (:170-327) and, on the F11/F6/F17 branches, `Event`, `DragEvent`, `Menu` are hand-written Wren strings. |
| Object model | `object-model.ts` (→ `js/wrench-runtime/`) | 735 | half | Control classes derived (`controlClass`, :615). `FORM_RUNTIME_PROPS`, `FORM_METHODS`, `FORM_EVENTS`, `LIBRARY_CLASSES` (:111-557) are hand-typed **doc data beside hand-written Wren**; a member added to one and not the other is invisible to tests. `runtimeProps` (:72) collapses 10 kinds to 4, so enum/min/max are validated in the grid (`props.ts:413-455`) but not at run time (`run-bridge.ts:21-42`). |
| Host dispatch | `runtime.ts` (→ `js/wrench-runtime/`) | 1 982 | **hand** | `get` (:663-701) and `set` (:705-757) are string switches over form props and the geometry/visible/enabled/flow/timer/exclusive cases; `call` (:776-847) switches on every `VISUAL_METHODS` and CommonDialog method, then falls through to `listCall`. `wrench.program`/`wrench.printer` (:1032-1087) are switches again. Every `MethodSpec` name therefore exists twice with no arity check between them. |
| Wire helpers | `run-bridge.ts` | 318 | hand | `coerceRuntimeValue`, `listCall`, `modifierBits`/`mouseButton` (the same bit values as the `Modifiers`/`Mouse` constants in `LIBRARY_CLASSES`). |
| Test host | `test-run.ts` | 329 | **hand** | A third implementation of `wrench.get/set/call/form/modalWait/msgbox/inputbox/now/printer` (:132-260). Nothing checks it against `runtime.ts`. |
| Properties grid | `props.ts` | 574 | half | Control rows derived from `controlType().props`. `FORM_PROPS` (:44-140) is a sixth declaration of the form's properties (with `FormSpec`, `FORM_RUNTIME_PROPS`, two runtime switches, test-run). Width/height floors 100/60 appear as `min` here and as `Math.max(…)` at `runtime.ts:713`. |
| Completions | `prelude.ts:548-635` (`completionSymbols`) | | half | Control members derived; `Me`'s members rebuilt by hand from `FORM_RUNTIME_PROPS`/`FORM_METHODS` (:562-575) beside `formClass()`. Hover docs (M3a) read the same descriptions. |
| Object Browser | `object-browser.ts` | 155 | derived | Deleted by M3a. |
| Help pages | `wren-ref.ts:579` (`modelClassMarkdown`) over the manifest `objectModel` thunk | | derived | No `docs/wren/wrench/`; no executed examples for Wrench. `ObjectModelClass` (`sdk/system/scripting/internal/object-model-doc.ts`) is a structural copy of `ModelClass`. |
| Collab parser (F19) | `collab-model.ts` | 627 | schema-free | Flattens props to `"props:<key>"`; its only name knowledge is `["caption","text"]` at :614. Needs nothing from a generator beyond the key list. |
| User guide | `help.md` | 706 | hand | Re-lists members in prose (:245, :292-324, :531, :555-566) that Help also renders from data. |
| Tests | `prelude.test.ts`, `object-model.test.ts`, `props.test.ts`, `samples.test.ts` | 419, 85, 284, 322 | | `prelude.test.ts` executes the generated prelude on the real VM. **No test** checks `defaultProps` keys against `props`, a `MethodSpec` against a `call` case, a fired event name against `events`, or `test-run.ts` against `runtime.ts`. |

The full duplication list (17 items with line refs) is in the research this
plan was built from; the table keeps the ones a generator removes.

## 3. What Wren can express, and how the descriptor says it

The vocabulary is fixed by the target, not by TypeScript. Every option in §4
has to encode these; the encodings are the same for all three, so they are
stated once.

| Wren constraint | Descriptor encoding | Emitted Wren |
|---|---|---|
| No overloading by type; dispatch is name + arity | Params are ordered; trailing params may be `t.optional(x)`. A **gate** rejects two members with the same name and arity. | One method per arity from the required count up (`move(left, top)`, `move(left, top, width, height)`); missing trailing args are sent as `null`, the host fills defaults. Proven in §10. |
| A type-branch inside one arity (M1.4's `prompt(message, x)` where `x` is a String or a Map) | `t.oneOf(t.string, t.record)` on that param | The generated body branches `if (x is Map)` and sends a tagged arg. Open question #2: allow this, or change M1.4 to arity-only. |
| Getters and setters | `prop(t.string, "…")` / `prop(…, readOnly)` | `text { … }` and `text=(value) { … }`; no setter when read-only. A getter-shaped method (`listCount`) is a read-only prop. |
| Statics vs instance | `defineService` members are static; `defineClass` members are instance | `static alert(message)` vs `caption`. |
| Foreign classes vs pure-Wren proxies | **Proxies only.** No new C. A class instance is a Wren object holding an opaque id (`Button.new_("c_12")` today). | Generated `construct new_(id)`, `id_`, and every member as `Host.callJSON("<class>.<member>", [_id, …])`. |
| Value vs handle types across the wire | `t.handle(ClassDesc)`: crosses as `{ "__ref": ["Button", "c_12"] }`; the VM keeps one proxy per id in a generated `Refs_` table so identity survives (`e.sender == Button1`). `t.value(ValueDesc)`: a `defineValue` shape (Font, Date, PrintDocument, Event and its subclasses) crosses as a plain Map; the generated class has `fromMap_`/`toMap_`. Scalars: `string num int bool color path enum list record any void`. | Handles never leave the VM as objects; the host's handle table is per-VM and swept on dispose, as `bus-bridge`'s `subs` is today. |
| Closures and events crossing the worker boundary | `t.fn(args)` params never cross. Generated code registers the block in a VM-side `Callbacks_` table (Bus's `BusDispatch_` shape, generalised) and sends the id. An `event(args)` member emits both the `on<Event>(block)` method and, for Wrench, the `<Name>_<Event>` handler route in the boot subclass's `raise_` table. | Host fires with `interpretLibrary("Callbacks_.fire(id, <json>)")`, tail-queued, `%`-escaped, exactly as `bus-bridge.ts:87-98`. |
| Binary payloads | `t.bytes`: crosses on the existing `Host.callBin` foreign instead of `callJSON`. A member with one `t.bytes` param or a `t.bytes` return is emitted over `callBin`; other args ride a JSON header before a `\n` and the raw bytes after it, the wire `vfs.writeBin` uses today (`stdlib.ts:352-376`). `stdlibBinMethods` becomes the generated `binMethods` table. | `readBlob(path) { Host.callBin("VFS.readBlob", path) }` |
| Errors | Host validation failures throw `Error("<Class>.<member>: …")` | `Host.checked_` turns it into `Fiber.abort` on the **caller's** line (§10 test 2 shows line attribution). |
| Async | unchanged | `Host.callJSON` parks the fiber under ASYNCIFY; a `Dialog.openFile` handler `await`s `pickPath`. |
| Line numbers in generated code | Generated source is `library` code (`createVM({ library })`), so its frames are relabelled `stdlib` and never blame a user line (`source-lines.ts:51-59`). The generator emits a `// <Class>.<member>` comment per member so a dump reads. `localStorage["yore.wren.bindingsDebug"]="1"` dumps the generated bootstrap with line numbers (`[wren-bindings]` prefix, left in-tree per the debugging rule). A bun test compiles the whole generated bootstrap, so a generator bug is a red test, not a runtime library error. | |

**Architecture rules.** Descriptors and the emitter are pure (no DOM, no VFS
at load) and live under the no-DOM gates; the Wrench `build` functions keep
using toolkit widgets, which are already DOM-free; stdlib host
implementations live in `js/` on the page thread as `stdlib.ts` does now. The
only things that cross the boundary are JSON values and opaque ids, so no
native handle crosses. The dispatcher is one generic function keyed by
descriptor; it has no `if (class === …)`, so no app-specific branch can
appear in a shared layer.

## 4. Options, revisited (2026-09-24)

The three options of the first draft are in git history (`754e7535f`,
§ 4–§ 9 of that revision); this section records only what changed. Option (a) —
build-time generation from TypeScript with the TypeScript 6 compiler API —
is chosen, with the descriptor value of option (b) demoted to a generated
intermediate representation. Option (c), "types → script → descriptors →
runtime", is in fact what this is, minus the objection that killed it: the
interface and the descriptor cannot drift, because the descriptor is
written by the script and a stale one fails the gate.

What made the difference is not a new argument but two facts about the
tree that the first draft did not check:

- **The toolkit is readable.** `WidgetNode.state` (`sdk/gui/widget-kernel.ts`)
  is a public readonly snapshot with five slots, and every semantic fluent
  setter is one line that writes one slot key. The renderer reports user
  changes back through `updateControlFromRenderer`, into the same slot. A
  generator that reads the setter's body knows the property's storage; a
  generic host reads it back. Nothing is write-only that matters.
- **The generation seam already exists.** `report-wren-binding-coverage.mjs`
  already builds a TypeScript 6 program over `toolkit.ts` and the control
  modules, resolves re-export aliases with the checker, walks class
  hierarchies to `Widget`, and lists `on*` hooks. The generator is that
  script's walk plus a classifier, an emitter and a gate.

The no-build-step rule is respected the way it is for icon vectors, theme
colours and SIGNATURES.md: the generator runs at dev time, its output is
committed source, and CI proves the commit is current.

## 5. The generator

### 5.1 Shape and files

```
scripts/build-wren-bindings.mjs        the CLI: bun, TypeScript 6 (`typescript-api`)
                                       `--check` byte-compares the committed output
sdk/wren/gen/                           pure, DOM-free, bun-tested:
  program.ts                           load tsconfig, resolve toolkit exports + tagged modules
  tags.ts                              the @wren-* vocabulary (§ 5.4): parse + validate
  classify.ts                          member → prop | event | method | ctor | hidden (§ 5.2)
  types-map.ts                         TS type → `t.*` (§ 5.3); native-type detection
  widgets.ts                           widget class → ClassDesc IR (+ designer metadata)
  services.ts                          tagged module → ServiceDesc/ClassDesc/ValueDesc IR
  probe.ts                             construct a widget headlessly, snapshot `state` → defaults
  emit-ts.ts                           IR → committed descriptor source + service adapters
sdk/wren/generated/                     COMMITTED OUTPUT, never edited by hand — ONE FILE PER
                                       WREN CLASS so parallel PRs rarely touch the same file:
  widgets/<Widget>.ts                  defineClass(...) for one widget
  values/<Value>.ts                    defineValue(...) for one value class (shared by referrers)
  services/<Name>.ts                   defineService(...) for one service class
  services/<Name>.host.ts              its typed adapter: implement(Desc, { m: (args) => module.fn(...) })
  services/<Class>.ts                  a handle class a service module exports (one file each)
  designer/<Widget>.ts                 one control's Toolbox/Properties metadata (probe defaults)
  index.ts                             the only many-class file: import + list of everything above
                                       (append-only one-liners; a merge conflict here is trivial)
docs/wren/SIGNATURES.md                the human digest (unchanged shape)
js/wrench-runtime/widget-host.ts       the ONE generic control host (§ 5.5), hand-written infra
```

`sdk/wren/bindings/` (types, define, emit-wren, dispatch, model, signatures,
lint, roundtrip) is unchanged: it consumes generated descriptors exactly as
it consumed authored ones. `js/wren/generated/**` is excluded from oxlint's
hand-edit expectations only in the sense that the generator formats it with
oxfmt before writing, so `format:check` passes on it too.

### 5.2 Widgets: from a class to a Wren class

> **Amended 2026-09-25** ([2026-09-25-wrench-g1.md](./2026-09-25-wrench-g1.md)
> § 0–§ 1): layout and paint are NOT the designer's. Every public member of
> every widget is generated (the "one public API" rule), fluent members stay
> fluent in Wren, a one-parameter fluent setter is also a property when
> TypeScript has a reader, and what is not generated yet is listed in the
> temporary `sdk/wren/gen/g1-deferred.ts`, not tagged. The table below
> stands where it does not contradict that.

**Selection.** Every export of `sdk/gui/toolkit.ts` whose declaration is a
class extending `Widget` (transitively, through re-export aliases) is
generated, unless its class JSDoc carries `@wren-hidden`. `Widget` and
`WidgetNode` themselves are generated as the base `Widget` class every
other one extends. Generics erase: `DataTable<T>` has `T` as `record`,
`Tabs<T extends string>` has `T` as `string`.

**Member classification**, in this order; the first rule that matches wins,
and a member the rules cannot place is a generation error naming it (rule 2:
a tag settles it, nothing else):

| Member shape | Becomes | Readable from |
|---|---|---|
| `@wren-hidden` | nothing | — |
| private (`#x`), `protected`, `static`, `override` of a hidden member, or a name ending in `Event`/`FromRenderer`/`Handle` used by the kernel | nothing | — |
| `on<Stem>(handler: (a: A, b: B…) => R)` | event `Stem` (PascalCase), with fields named after the handler's parameters; a single object parameter contributes its own fields (`PressSample` → `x`, `y`, `button`…); `R` other than `void`/`WidgetEventResponse` is a generation error (§ 9 #1) | — |
| `bind<Stem>(signal: ReadSignal<T>)` | property `stem` of `T`, generator-owned backing signal; merged with the fluent setter `stem(v)` when both exist | the backing signal |
| `<name>(v: T): this` whose body writes one key of `state.control` / `state.content` / `state.semantics` (`this.control({ key: … })`, possibly through one helper on the same class) | property `name` of `T` | `state.<slot>.<key>` |
| `<name>(v: T): this` whose body writes `state.layout` or `state.paint`, or a `StyleRefinement` (`hover`, `active`, `selected`…), or has no parameters and returns `this` (`flexRow()`, `mono()`, `tint()`) | nothing: **appearance and layout are the designer's** (the form model owns geometry, font, colours, anchors) | — |
| `<name>(v: T): this` whose body the generator cannot read as a slot write | property `name` if `@wren-reads <slot>.<key>` or `@wren-reads <getter>()` names the reader; otherwise a generation error | as tagged |
| `is<Stem>(): boolean`, `get<Stem>(): T`, `<stem>(): T` (zero-arg, non-`this` return) | read-only property `stem`, or merged as the reader of the property `stem` a setter declared | the call |
| `<name>(…): T` with parameters, `T` not `this` | method `name`; a `Promise<T>` return parks the fiber (`@wren-nowait` to return at once); overloads become arity overloads, trailing optionals shorter arities | — |
| `<name>(…): this` with a parameter of function type that is not an `on*` hook (`rowClass(fn)`, `configureRow(fn)`, `canDrag`) | generation error (§ 9 #1): a worker VM cannot answer a synchronous callback | — |
| constructor parameters | constructor arities; a `Widget`-typed parameter is a child slot and needs `@wren-slot <name>`; a `Signal<T>` parameter is a property named after the parameter (backing signal); an options object contributes one property per field; other parameters are properties too when a fluent setter of the same name exists, else constructor-only | as above |

Further rules the proof of concept added — alias de-duplication, `_`
prefix hidden, two setters on one slot key are one property, slot-named
members hidden, class-name collisions settled by `@wren-name` — are listed
in § 10.

**Kernel members.** Members declared on `WidgetNode` (`widget-kernel.ts`)
are renderer plumbing — `mount`, `snapshot`, `own`, the slot writers
`layout`/`paint`/`content`/`control`/`semantics`/`interactions` — and are
hidden; only its `on*Event` hooks are events. Members declared on
`Widget` and below follow the table.

**Events and `Event` subclasses.** Every event delivers ONE argument, `e`,
a generated value class that `is Event`: a handler whose single parameter
is an object type (`onClick(handler: (sample: PressSample) => …)`) gets
`PressSample` generated as `defineValue("PressSample", { extends: Event
})` with the sample's data fields (its `consume()`/`preventDefault()`
methods become `e.consume()`/`e.preventDefault()` on the base `Event`, a
reply the host honours); a handler with scalar parameters
(`onInput(handler: (value: number) => void)`) gets a generated
`<Widget><Stem>Event is Event` (`SliderInputEvent { value }`), so
`tip_Input(e)` reads `e.value`. The event's descriptor is therefore
`event({ e: t.value(<that class>) })` — the shape Wrench's `Control` base
already routes as `name_Event(e)` — and the same value class is reused by
every widget whose hook takes the same sample type. (The proof of concept
in § 10 emitted the fields positionally, `{ |value| … }`, because it did not
generate value classes; that is the PoC's shortcut, not the rule.)

Events keep the retained-state contract: the generic host subscribes with
the widget's own `on*` and fires the event with the sample's fields as
the value. A derived class's hook with the same stem as a base hook
(`Slider.onInput` over `WidgetNode.onInputEvent`) replaces it — the most
specific declaration wins, no tag.

**What falls out for `Widget` itself** — the property set every control
inherits — is printed by the generator (`--explain Widget`) and pasted into
the phase PR; the proof of concept's run is in § 10. The expected members
are the semantic ones: `text`, `tooltip`, `ariaLabel`, `hidden`/`visible`,
`inert`, `tabIndex`, `tabKey`, `focusStop`, the input hooks (`Click`,
`DoubleClick`, `RightClick`, `KeyStroke`, `FocusChange`, `HoverChange`,
`Wheel`, `Resize`, `Drag`), and nothing from the ~200 layout/paint methods.

### 5.3 Types: TypeScript → `t.*`

| TypeScript | Wren type | Note |
|---|---|---|
| `string` | `t.string` | `@wren-text` → `t.text` (any value, taken as text: a Label's text) |
| `number` | `t.num` | `@wren-int` → `t.int` |
| `boolean` | `t.bool` | |
| `"a" \| "b"` | `t.enum(["a","b"])` | labels for the designer from the literal, Title-cased; `@wren-design options=` overrides |
| `T \| null`, `T \| undefined`, optional parameter | `t.optional(T)` | a default value → `t.default(T, v)` when the initializer is a literal |
| `readonly T[]` / `T[]` / `Iterable<T>` | `t.list(T)` | |
| an exported `interface`/`type` literal | `t.value(<Name>)` → a generated `defineValue` class (fields from the members); an inline object literal → `t.record({…})` | `@wren-name` renames the class |
| a discriminated union of interfaces (`CanvasPrimitive`) | one value class per member and a `t.oneOf` of them; the discriminant becomes the class | § 5.6 |
| an exported class that is a widget or `@wren-handle` | `t.handle(<Class>)` | identity survives (`Refs_`) |
| an exported class that is not a widget | `t.value` if it is data (only readonly fields / getters), else `t.handle`; `@wren-value`/`@wren-handle` decides otherwise | |
| `Uint8Array`, `ArrayBuffer`, `Blob` | `t.bytes` | rides `Host.callBin` |
| `(a: A) => void` | `t.fn({ a: A })` | `@wren-callback` sets lifetime (§ 5.4) |
| `Promise<T>` | `T`, the fiber parks | `@wren-nowait` → `t.void`, returns at once |
| `ReadSignal<T>` / `Signal<T>` | property of `T` | § 5.2 |
| `Window` (the semantic window widget) as an optional parameter | supplied by the binding context (the calling program's active window), never crosses | a required one is a generation error |
| `unknown`, `any`, `symbol`, a function returning a value, a generic type parameter without a constraint | generation error | rule 2: `@wren-type <t-expression>` states the wire type |
| a renderer/native type (the `nativeTypes` list `check-public-toolkit-api.mjs` already keeps: `HTMLElement`, `Event`, `CanvasRenderingContext2D`, `ImageBitmap`…) | generation error naming the member | the platform-layering rule: a handle that would leak fails generation, and `@wren-hidden` is the only response |

### 5.4 The `@wren-*` tag vocabulary (complete)

Every tag is a JSDoc block tag on the declaration it governs. The generator
rejects an unknown `@wren-` tag, a tag on a declaration kind it does not
apply to, and a tag whose argument does not parse. This is the whole list;
adding one is a generator change with a consumer, like adding a widget.

| Tag | On | Meaning |
|---|---|---|
| `@wren-hidden [<param> \| <reason…>]` | class, member, export, field | Not generated. The one opt-out. With one word on a member: that optional parameter is dropped from the Wren signature (the host gets `undefined`); several words are the reason, for the reader. |
| `@wren-name <Ident>` / `@wren-name <param> <Ident>` | class, member, export, field | The Wren spelling when the TypeScript name is wrong for scripts (`publicIdentity` → `me`; `LocalDate` → `Date`); the two-word form renames a parameter. |
| `@wren-service [<Name>]` | module (file-level JSDoc) | **The one opt-in**: the module's exported functions and constants are the static members of a Wren class imported from the module's path (**Wren mirrors the TypeScript tree**, `sdk/wren/gen/module-path.ts`: `sdk/system/files.ts` → `import "system/files" for …`). The class is named after the file's basename in PascalCase (`file-picker.ts` → `FilePicker`); `<Name>` overrides that when the basename is not the class's name (`sdk/system/files.ts` → `VFS`). No module name is ever written: moving the TypeScript file moves the Wren module. |
| `@wren-instance` / `@wren-static` | exported function in a service module | An exported function whose first parameter is a generated handle or value type is an instance method of that class by default (`withBold(font, on)` → `font.withBold(on)`); `@wren-static` keeps it static; `@wren-instance` forces the pairing when the first parameter's type is a union. |
| `@wren-value` / `@wren-handle` | exported class or interface | How instances cross: as a Map copy (value) or an opaque id (handle). Defaults in § 5.3. |
| `@wren-type <expr>` / `@wren-type <param>=<expr>` | member, field | The wire type where the TypeScript type has no single one (a union of unrelated types): `string int num bool any text color path bytes`, `list(x)`, `optional(x)`. A last resort (Decision 5): tighten the TypeScript first. |
| `@wren-int [<param>]`, `@wren-text [<param>]` | `number` / `string` member or field | Refines the scalar (§ 5.3); the one-word form names the parameter. |
| `@wren-reads <slot>.<key>` / `@wren-reads <getter>()` | fluent setter | Where the property reads back when the body is not a plain slot write. |
| `@wren-event <Name>` | `on*` hook | The event's name when the stem is wrong (`onChangeEvent` → `Change` is automatic; `onValue` → `Input` is not). |
| `@wren-callback <param> once\|held\|<member>` | member with a function-typed parameter | Block lifetime: released after its first call (`Timer.after`); held until the receiver or the returned handle is released (default); or released when `<member>` is called on the returned handle. |
| `@wren-nowait` | Promise-returning member | The call returns at once; the fiber does not park (an animation, a fire-and-forget send). |
| `@wren-local` | member of a service module that imports nothing from the DOM/VFS/registry graph | Answered inside the VM worker synchronously through numeric slots (the drawing accumulator, § 5.6). Gate-checked: a `@wren-local` module that reaches the page graph is an error. |
| `@wren-control [icon=<px-class>] [size=WxH] [min=WxH]` | widget class | The widget is a designer-placeable control: it gets a Toolbox tile and the Wrench `Control` base (§ 5.5). Defaults: icon `wrench-<lowercase name>` (must exist in `css/icons.css`), size from the probe (§ 5.5), min 8×8. |
| `@wren-category <Name>` | `@wren-control` widget class | The Toolbox group the control is listed under (Decision 3). A designer fact about the class, like `@wren-control` itself; the Properties window stays one alphabetical list. |
| `@wren-container [flow]` | `@wren-control` widget class | Child controls may be placed inside; `flow` lays them out with the surface's flow mode (Toolbar, StatusBar). |
| `@wren-slot <name>` | `Widget`-typed constructor parameter of a `@wren-control` | A named child container the designer fills (SplitView's panes). |
| `@wren-design [row=<kind>] [min=] [max=] [step=] [options=a:Label,b:Label] [exclusive=form\|container] [theme]` | property | Properties-window metadata the type alone cannot give: the row kind when the type's default is wrong, bounds, labelled enum options, an exclusive boolean (Button Default/Cancel), a colour that may be null for "follow the theme". |
| `@wren-default <literal>` | property | The value a NEW control starts with when the probe cannot read it (a property with no initial state). `NAME` is the control's name (`text` of a Button). |
| `@wren-tray` | class | A non-visual class Wrench's designer shows in its **component tray** (Signal, Computed, Timer; data sources and Room later): the user drops one on a form, its public properties are edited in the Properties window, and its events are handled as `name_Event` like a control's. Built in F15/F16; G0 only reads the tag (Decision 8). |
| `@example` (standard) with a ```` ```wren ```` fence | any documented member | An executed example (`apps/help/wren-examples.test.ts` conventions: `//>` expected output, ```` ```wren error ````). |

Not tags, by design: Properties-window categories (Properties is one
alphabetical list — Eric, 2026-09-22; `@wren-category` groups the TOOLBOX,
above), verb declarations (manifests already declare `verbs:` as data),
permissions (Decision 4: none).

### 5.5 Wrench controls: the generic host and the designer

A `@wren-control` widget becomes a Wren class that `is Control`, where
**`Control` is itself generated** from the runtime's placed-control class
(`js/wrench-runtime/placed.ts`, a TypeScript class with `left`, `top`,
`width`, `height`, `visible`, `enabled`, `name`, `tag`, `tabIndex`, anchors,
flow, `move`, `setFocus`, `zOrder`, and the input events the form routes —
every one a JSDoc-described member of a real TypeScript class the runtime
uses for its own bookkeeping). The base is written once, as system code; it
is the form model's API, not a binding.

**The generic widget host** (`js/wrench-runtime/widget-host.ts`, replacing
today's per-control `build` functions and `control-host.ts`'s hand groups)
does, for any generated widget descriptor:

1. **construct** — `new <Widget>(...ctorArgs)` from the stored values (the
   descriptor records which values are constructor parameters, in which
   arity); a `@wren-slot` parameter gets a fresh container `Box` the form
   model fills; a `Signal<T>` parameter gets the property's backing signal;
2. **apply** — for each stored value, call the fluent setter recorded for
   the property (`widget[setter](value)`), or write the backing signal;
   values are applied in declaration order, constructor parameters first;
3. **read** — answer a getter from the recorded reader: `state.<slot>.<key>`,
   a getter call, or the backing signal;
4. **wire** — subscribe every event's `on*` hook once and fire the Wrench
   event with the sample's fields; a hook that reports a value the widget
   also stores (`Slider.onInput(value)`) writes the value back so `get`
   reads what the user sees (the `changes` rule `controlInstance` has
   today, now derived: a field whose name matches a property);
5. **designer defaults** — the **probe** (`js/wren/gen/probe.ts`, run by
   the generator, not at runtime) constructs each `@wren-control` widget
   headlessly (sdk/gui is DOM-free and its tests already run under bun)
   with placeholder slot children and snapshots `state` and the backing
   signals: those are the values a new control starts with, written into
   `generated/designer.ts`. A property with no readable initial value needs
   `@wren-default`. The Properties rows come from the type (§ 5.3) plus
   `@wren-design`; the Events rows from the events.

Nothing in the host knows a widget's name. `appearance.ts` (font/colour
application), `layout.ts` (anchors, flow), `mnemonic.ts` and `text-keys.ts`
are runtime mechanisms and stay, keyed by the generated `Control` base's
properties, not by control type.

**Forms.** `Form` is generated from two TypeScript sources: the semantic
`Window` widget (`sdk/gui/internal/widgets/window.ts`: `title`, geometry, `onKey`,
`isMinimized`, `isActive`, `moveTo`, `setIcon`…) and the runtime's form
class (`js/wrench-runtime/form-runtime.ts`: `show`, `hide`, `showDialog`,
`close`, `startUpPosition`, `Load`/`Unload`/`Resize`/`Activate`…). No tag
merges the pair: the runtime's form class `extends Window` in TypeScript,
so the generated `Form` inherits the window's members the way any derived
widget inherits its base's. The Wren-side glue that is
not an API — the modal loop, `WrenchForms_.ensure_`, the event loop's
`run_`, the boot class's per-control getters (M2) — stays hand-written in
`prelude.ts` as runtime infrastructure.

**Program, Screen, Printer, Menu, Color, Align.** Each becomes a
`@wren-service` module in `js/wrench-runtime/` (Program: the run's
lifecycle; Screen: the desktop metrics; Printer/PrintDocument:
`print-model.ts`; Menu: `menu-model.ts` over `sdk/gui/menu.ts`'s
`MenuItem` value; Color/Align: constant modules). Their hand descriptors
in `sdk/wren/runtime/model/` are deleted.

**Lists.** A widget's list content is a **value pushed whole** (`SelectList`
`items([...])`, `Tree` `nodes([...])`, `DataTable` `data([...])`): the Wren
property is a `List`, `items = items + ["x"]` appends. Today's live
`listOp_` Sequence (`list-ops.ts`, `WrenchItems_`) is deleted with the
hand descriptors; it was the one shape the descriptor could not describe
and the generator will not describe it either.

### 5.6 Services and the drawing accumulator

A module tagged `@wren-service <Name>` yields:

- one static method per exported function (parameters in order, return
  mapped; `async` parks the fiber);
- one property per exported `busProperty`/signal-shaped export, with a
  `<Name>Change` event when it is observable;
- one value class per exported interface a member references; one handle
  class per exported class (with its public methods as instance methods),
  plus "extension methods" from functions whose first parameter is that
  class (§ 5.4 `@wren-instance`);
- one **typed adapter**, `generated/services/<name>.host.ts`:
  `implement(Desc, { fn: (args) => module.fn(args.a, args.b) })`. It is
  generated, but it is *TypeScript the checker compiles against the real
  module*, so a generator mapping mistake (argument order, a changed
  signature) is a typecheck failure, not a runtime surprise.

**Every Wren API is a TypeScript API first.** Timer, Date, Font,
PrintDocument and the YoreNet `Room` have no system module today (the
current `timer.host.ts` calls `setInterval` inside binding glue). Under
rule 3 the answer is a real module any TypeScript app can use — `sdk/std/timers.ts`
(`every`/`after` returning a `TimerHandle` class), `sdk/std/time.ts` grows the
date parts, `sdk/wren/runtime/print-model.ts` already has `Font` — tagged
`@wren-service`, then generated. Authoring those is system work the phases
list under "TypeScript surface to author"; it is not binding code.

**Drawing v2.** `CanvasPrimitive` (`sdk/platform/renderer/types.ts`) is a
discriminated union of ten interfaces. The generator turns it into the
`Draw` vocabulary: one value class per member for scenes pushed as values,
and — on the worker-local accumulator module (`js/wrench-runtime/
scene-builder.ts`, tagged `@wren-service Draw` with `@wren-local` members)
— one numeric-slot method per member whose parameters are the interface's
fields flattened (`line(x1, y1, x2, y2, color, width)`). The accumulator's
packing, flush and decode are mechanism (hand-written infrastructure); the
method list, arities, docs and completions are generated from the union.
Decision 1 (Coverage track § 5) measures this route against retained scene
handles before the phase commits to it.

### 5.7 Docs, completion, hover — JSDoc is the single source

The member's JSDoc summary is its `description` (required: a generated
member without one is a generation error that names the declaration, so
the backfill lands with the exposure). `@param` text becomes parameter
docs; `@example` fences are executed. Help's Wren reference, the code
editor's hover, completion and signature help, and SIGNATURES.md all read
the generated model — nothing parses Wren source and nothing reads a
second prose file. **`docs/wren/desktop/*.md` is deleted**: the class pages
are rendered from the model (`sdk/wren/reference.ts` already renders model
classes for the Wrench object model), and their executed examples move into
`@example` blocks on the TypeScript declarations they document.

Measured backfill (2026-09-24, `wrench-integration`): 670 fluent methods in
`sdk/gui/widgets/` with 124 documented; the § 5.2 rules exclude the ~450
layout/paint ones, leaving roughly 200 semantic members to document across
132 widget classes, of which the first two phases touch about 60 (the base
plus the 21 existing control types and the chrome/data set). Service
modules: `identity.ts` 5 of 12, `vfs/index.ts` 2 of 42, `tray.ts` 0 of 8,
`notify.ts` 0 of 2, `audio.ts` 0 of 6, `tts/index.ts` 0 of 6,
`network/index.ts` 3 of 12. The lint is the generator itself; a report mode
(`--undocumented`) lists what a phase must write before it can enable a
module or widget.

### 5.8 Performance and budgets

(Amended in G1.3c: the one 6 000-line number, "bootstrap plus every
module", was outgrown when the toolkit generated — 6 291 lines, while a
worker importing everything still booted in 80 ms at load average 76. The
compile gate now budgets each part a program pays for: the bootstrap below
1 500 lines and any one module below 6 000, with the 100 ms boot unchanged.)

The compile gate keeps its numbers (100 ms worker boot, 6 000 bootstrap
lines, measured at 29 ms / 1 278 lines for stdlib + 21 control types) but
the bootstrap is **assembled per program**, which is what keeps the budget
independent of the toolkit's size:

- **Services** are always emitted (Scribe droplets, Slide buttons, Wrench):
  roughly a dozen classes, ~300 lines.
- **Widget classes** are emitted only for a Wrench program, and only the
  classes its forms place plus the classes its code names (the compile
  checker and `code-model.ts` already know both), plus their ancestors. A
  form with six control types boots six classes, not 132.
- **Value classes** follow their referrers.

Emission is memoised per class so the second VM pays only compilation, as
today. The proof of concept (§ 10) measured the ceiling — every one of the
115 widget classes emitted eagerly: 1 995 lines, 38.4 ms worker boot
against the 100 ms / 6 000-line budget — and the realistic case, a
six-control form: 242 lines and about 5 ms over the stdlib's own boot. The
lazy rule is therefore a nicety that keeps the budget flat as the toolkit
grows, not a requirement to ship.

### 5.9 When bindings are generated — Option C (Eric, 2026-09-24)

Generation happens twice, and the second run exists only to catch what the
first cannot see:

1. **In each PR, by the author.** Whoever changes a tagged module, a
   toolkit widget or a `@wren-*` tag runs `bun run build:wren-bindings` and
   commits the output with the change. The output is one file per Wren
   class (§ 5.1), so two PRs generating at once conflict only when they
   touch the same class, or in `index.ts`, where the conflict is two
   append-only lines. `bun run typecheck` runs the generator in `--check`
   mode: **stale output fails the PR**, and so does every generation error
   (an ambiguity no tag settles, a leaked native handle, an undocumented
   member, an unknown tag). The PR is therefore reviewable: the generated
   diff IS the API change, next to the source that caused it.
2. **After merge, by CI, only if needed.** Merge order can leave the
   committed output stale even though every PR was green on its own branch
   (PR A renames a type PR B's widget references; each checks clean against
   its base). A workflow on the model of `rebuild-catalogs.yml` — same
   deploy-key push, same concurrency group with `cancel-in-progress`, same
   retry loop against the latest branch head, same "skip the bot's own
   commit" guard — regenerates after every push to **`main` and
   `wrench-integration`** and pushes a `chore: regenerate wren bindings`
   commit **only when the output changed**. It never runs on
   `pull_request`/`pull_request_target` (the pwn-request rule in
   `.claude/rules/ci-workflows.md`). It pushes with the same write deploy
   key (`CATALOG_DEPLOY_KEY`) because the ruleset's bypass is deploy keys,
   and `wrench-integration` must be under the same ruleset for the bypass
   to apply — a one-time settings check listed in G0.

Consequences the phases rely on: a PR never *waits* on the bot (its own
generated output is what CI checks); a `chore:` commit on the branch is
the signal that a merge-order drift happened, and the next PR's author
picks it up by rebasing, as with the catalogs. The same workflow can fold
the catalogs' regeneration in later; this plan keeps it a separate file
(`regenerate-wren-bindings.yml`) so the two concurrency groups stay
independent and a blog-post merge does not re-run the generator.

## 6. What is generated (revised)

| Artifact | From | When | Replaces |
|---|---|---|---|
| **Committed** descriptor modules `sdk/wren/generated/{widgets,services}/*.ts` | TypeScript source + tags | `bun run build:wren-bindings`; `--check` in typecheck | every authored descriptor: `js/wren/stdlib/*.ts`, `js/wrench-runtime/model/*.ts`, the descriptor half of `controls/*.ts` |
| **Committed** service adapters `generated/services/*.host.ts` | the same | same | every `*.host.ts`; `app.wren`/`bus.wren`/`time.wren`/`win.wren`'s host calls |
| **Committed** `generated/designer.ts` (control metadata, defaults from the probe) | `@wren-control`, the probe | same | `control()` metadata, `defaultProps`, Toolbox order |
| **Committed** `docs/wren/SIGNATURES.md` | `signatures.ts` over the generated set | same | itself |
| Wren classes, dispatch table, object model, completions, Help member lists, Properties rows, round-trip tests | `js/wren/bindings/*` over the generated descriptors | VM boot / on demand / `bun test` | unchanged mechanism, generated input |
| The generic widget host | `js/wrench-runtime/widget-host.ts` | runtime | every `build` in `controls/*.ts`, `controlInstance`, the hand groups in `control-host.ts` |
| Coverage report | `scripts/report-wren-binding-coverage.mjs` | on demand, informational (Decision 7) | itself; now lists widgets neither `@wren-control` nor `@wren-hidden`, and undocumented members |

## 7. Gates (revised)

- **`build:wren-bindings --check`** (typecheck's `light` list): regenerate
  in memory, oxfmt, byte-compare every file under `sdk/wren/generated/` and
  `SIGNATURES.md`. Stale output fails the PR (§ 5.9, Option C).
- **`regenerate-wren-bindings.yml`** on push to `main` and
  `wrench-integration`: regenerate, push a `chore:` commit only if the
  output changed. Not a PR gate; it repairs merge-order drift (§ 5.9).
- **Generation errors are gate failures**: an undocumented exposed member;
  an unplaceable member (§ 5.2); a leaked native type; a sync-return
  callback; an unknown or misapplied `@wren-*` tag; a `@wren-local` module
  that imports the page graph; a `@wren-control` icon that does not exist;
  a duplicate name+arity across modules sharing a service name.
- **Descriptor lint, compile gate, round trip, docs gate** — unchanged,
  over generated input. The docs gate becomes "every generated member has
  a description" (already enforced by generation) plus "every `@example`
  runs".
- **Deleted**: the droplet-compatibility golden set in `bindings.test.ts`
  (rule 1). Droplets, samples and Help examples are rewritten to the
  generated signatures in the same PR that changes them.
- **Coverage report**: informational, never a gate (Decision 7).

## 8. Migration: delete and regenerate, no compatibility layer

One sequence, three phases, each one PR-sized or two (Coverage track § 2,
G0–G2). Nothing is shimmed; a file is deleted the moment its generated
replacement lands in the same PR.

**G0 — generator + services.** `js/wren/gen/*`, the CLI, the `--check`
gate, the tag reader, `probe.ts` (used from G1), the generated tree for the
first services. Tag `@wren-service` on `sdk/platform/clipboard.ts`
(`Clipboard`), `sdk/system/files.ts` (`VFS`), `sdk/std/time.ts` (`Time`),
`sdk/system/dialog.ts` + `sdk/system/dialog/internal/file-picker.ts` (`Dialog`), `sdk/system/identity.ts`
(`Identity`), `sdk/system/prefs.ts` (`Prefs`), `sdk/system/notify.ts` (`Notify`),
`sdk/system/apps.ts` + `js/scripting/app-dispatch.ts` (`App`, `Win`),
`sdk/system/bus.ts` (`Bus`), the new `sdk/std/timers.ts` (`Timer`, `TimerHandle`).
JSDoc backfill on every exposed export of those modules. **Delete**:
`sdk/wren/stdlib/{vfs,clipboard,dialog,timer,date,font}.ts` and their
`.host.ts`, `stdlib/{app,bus,time}.wren` (their classes are generated),
`stdlib/services.ts` (replaced by `generated/index.ts`), the hand host
table in `sdk/wren/stdlib.ts` (keeps only bootstrap assembly), the
`fakeDesktop()` in `wren-examples.test.ts` (replaced by `stub(Desc)` over
the generated descriptors with the round-trip generator's sample values),
`docs/wren/desktop/*.md` (examples move to `@example`), the droplet golden
set. `json.wren`, `ensure.wren`, `runtime.wren` and `folder-action.wren`
stay: they are Wren library code with no host calls of their own
(`Runtime.capabilities` becomes generated from the service set).
`.claude/rules/wren.md` § Bindings is rewritten to the generator recipe.
Scribe's droplet samples and Help's Wren pages are updated to the generated
names in the same PR. **Workflow (Option C, § 5.9):** `package.json` gains
`build:wren-bindings`; `scripts/typecheck.mjs`'s `light` list gains the
`--check` run; `.github/workflows/regenerate-wren-bindings.yml` is added
(copied from `rebuild-catalogs.yml`: `on: push` to `main` and
`wrench-integration` + `workflow_dispatch`, `contents: read`, the
`CATALOG_DEPLOY_KEY` checkout, `namespace-profile-xs` or the same
self-hosted runner, its own concurrency group, the retry loop resetting to
the pushed branch's head, the skip-own-commit guard on the message
`chore: regenerate wren bindings`); `.claude/rules/ci-workflows.md`'s
catalog section gains the second regenerating workflow; and a one-time
settings check that the Default Rules ruleset (deploy-keys bypass) covers
`wrench-integration` as well as `main` — if it does not, the push fails
GH013 and Eric extends the ruleset (no tool can do that from here).

**G1 — widgets + the generic host + Wrench.** `classify.ts`/`widgets.ts`/
`probe.ts` complete; `@wren-control` + JSDoc on the widgets behind today's
21 control types (`Button`, `Checkbox`, `Radio`, `Input`, `TextArea`,
`SelectList`, `Select`, `Label`, `Image`, `Progress`, `Slider`, `Box`,
`Fieldset`, `Canvas`, `VectorCanvas`, the file lists' widgets…);
`js/wrench-runtime/placed.ts` and `form-runtime.ts` (the `Control` and
`Form` TypeScript sources), `widget-host.ts`; `Program`/`Screen`/`Printer`/
`Menu`/`Color`/`Align` as `@wren-service` modules. **Delete**: every
`controls/*.ts` (the registry becomes `generated/designer.ts`'s list),
`controls/{types,instance,list-ops,drawing}.ts`, `js/wrench-runtime/model/*`,
`control-host.ts`'s hand groups, the descriptor fragments in `prelude.ts`,
`controls/descriptors.test.ts` (the shared round trip covers generated
classes). API changes this implies are taken, not bridged: `HSlider`/
`VSlider` become one `Slider` with `orientation`; `PictureBox`'s VB
drawing verbs are gone (G4 gives `Canvas.draw`); `Shape`/`Line` become
`VectorCanvas` content; list `items` are values. Every sample is
rewritten; `help.md` and the Wrench Help pages regenerate.

**G2 — the chrome, data and content widgets.** An annotation pass
(`@wren-control`, `@wren-container`, `@wren-slot`, JSDoc) over Toolbar,
ToolButton, ToolbarSeparator, Spacer, StatusBar, SplitView, Sidebar, Tabs/
TabbedPane, Segmented, SearchField, Panel, Notice, Badge, Tree, DataTable,
VirtualList/ListRow, IconGrid, HtmlView, WebView, CodeEditor, Console,
MediaPlayer/AudioPlayer/VideoPlayer, LcdDevice, AssistantCharacter,
DocumentTabs and Link (Decision 6), plus the generator features they need
(slots, flow containers, `Signal` constructor parameters, generic erasure,
value classes for `TreeNode`/`DataTableColumn`). The widgets with
sync-return callbacks wait on § 9 #1. `@wren-hidden` on the system-owned,
IDE-class and engine widgets (`DesktopIconLabel`, `SelectionMarquee`,
`PreviewStamp`, `ScreensaverBackdrop`, `DesignSurface`, `PropertyGrid`,
`DockLayout`, `DockPanelFrame`, `ToolPalette`, `Artboard`,
`WindowFramePreview`, `HistoryPanel`, `ShareStatus`, `PrintHost`,
`EngineSurface`, `Wasm4Console`, `FlashConsole`, `CameraSource`,
`TerminalSurface`, `PdfPages`, `PdfThumbnails`) — an annotation, not a
list module.

Later services (identity extras, `Net`, YoreNet `Room`, audio/MIDI/speech,
system preferences, documents) are Coverage-track phases: each is a
`@wren-service` tag plus JSDoc plus, where no TypeScript API exists yet, the
system module that should have existed anyway.

## 9. Decisions (Eric, 2026-09-24)

These were the open questions; each is now decided.

1. **Synchronous callbacks → change the toolkit to value shapes.** A worker
   VM cannot answer a host callback that needs a return value now
   (`DataTable.rowClass`/`configureRow`, `CardTable.canDrag`/`canDrop`,
   `IconGrid`'s tile builder, `Tree.sortable(accept)`). Each such API is
   rewritten as data pushed whole (e.g. a per-row class field, a per-card
   `draggable` flag), with its TypeScript consumers migrated in the same
   PR (no back-compat). It then generates like any other member. Not
   "leave out", not "hide".
2. **Reactive values: properties AND a Wren `Signal` (option C).** Every
   `Signal` constructor parameter and `bind*` pair becomes a plain
   read/write property plus a `Change` event (`slider.value`), and Wren
   also gets a generated `Signal` class with `Signal.computed { … }`.
   Reading a control property inside `computed` is tracked. The toolkit's
   `bind*` methods surface as `bindText(signal)` and the like, and a
   binding between controls evaluates on the page with no worker round
   trip. F16's data binding builds on this `Signal`.
3. **Designer tags live on `sdk/gui` classes.** `@wren-control`,
   `@wren-category` and `@wren-default` are JSDoc on the widget classes.
   They are generic `@wren-*` facts, not Wrench-specific names.
4. **Help prose moves into JSDoc.** `docs/wren/desktop/*.md` is deleted.
   Class JSDoc carries the overview, members carry their own docs, and
   `@example` fences stay executed as tests.
5. **`unknown` → tighten the TypeScript signatures.** Replace `unknown` and
   loose types with real types in the source, which the platform-layering
   rule wants anyway. `@wren-type` is a last resort, and each use is
   justified in its PR.

6. **Explicit imports everywhere (G0).** A generated class is reachable
   only by `import`, in Wrench, Scribe and Slide alike; nothing is injected
   into a program's scope but the hand-written core (`JSON`, `Ensure`,
   `Error`, `ArgumentError`, `Runtime`). Wrench's implicit prelude
   injection of desktop classes is gone. Completion offers classes not yet
   imported and adds the import when one is accepted; a use without an
   import is the `not-imported` diagnostic, whose quick fix adds it (the
   #1117 Add Import action). No compatibility: samples, Help and droplets
   were updated.
7. **Wren modules mirror the TypeScript tree (G0).** Supersedes the
   std/system/net/gui/apps taxonomy and any module name in
   `@wren-service`: a class is imported from the path of the TypeScript
   file it was generated from (`js/` and `/index` dropped). One function
   decides it (`wrenModulePath`) and one names a module's service class
   (`wrenServiceName`, the basename in PascalCase), both in
   `sdk/wren/gen/module-path.ts` with a table test, so reorganising the
   TypeScript (#1123: `sdk/std`, `sdk/system`, … with `VFS` → `Files`) is a
   data change, not a generator change.
8. **`@wren-tray`: a component tray (G0 records it; F15/F16 build it).**
   This reverses M1's "no invisible form controls" rule **for the tray
   only**: a tray component is a non-visual object dropped on a form and
   edited in Properties, never an invisible control on the form surface.

Also: Eric is adding the deploy-key bypass for `wrench-integration` to the
Default Rules ruleset, so G0's post-merge regenerate job runs there too.

## 10. Proof of concept (2026-09-24: the generator)

> The 2026-09-23 descriptor PoC that this section described was removed in
> phase 0 (its five mistake classes are pinned in `impl.typecheck.ts`, its VM
> round trip is `roundtrip.test.ts`). The section now records the generator
> proof of concept.

`scripts/poc/wren-gen.poc.ts` (+ `wren-gen.fixture.ts`, a tagged service
module). Outside every tsconfig and the `bun test` glob; run with
`bun scripts/poc/wren-gen.poc.ts` (whole demonstration) or
`--explain <Widget>` (classify one widget). Measured 2026-09-24 on
`wrench-coverage-plan` at `507662335`, Apple Silicon, bun 1.3.14,
TypeScript 6.0.2 as `typescript-api`.

**What it proves, end to end on the real VM (worker backend):**

1. **A widget class becomes a descriptor with no hand input.** `Slider`
   (`sdk/gui/internal/widgets/slider.ts`) is read with the TypeScript 6 checker; the
   classifier reads each fluent setter's BODY and finds the retained-state
   slot it writes: `value` → `state.control.value`, `pageStep` →
   `state.control.pageStep`, `orientation` → `state.control.orientation`
   (through the `vertical()` shortcut, one call deep); `bindValue(signal)`
   merges into `value`; `onInput(handler: (value: number) => void)` becomes
   the event `Input { value: num }`; `updateControlFromRenderer` is hidden
   by the kernel-name rule. The JSDoc summaries become descriptions where
   they exist (`pageStep`, `vertical`) and the report names the four that do
   not (`orientation`, `value`, `bindValue`, `onInput`) — the backfill list
   for that widget. The emitted IR is a `defineClass` value the existing
   emitter compiles.
2. **One generic host serves the widget.** With no Slider-specific code,
   `Ui.make("Slider")` constructs the real widget headlessly; the Wren
   program sets `s.value = 40`, `s.pageStep = 5`, `s.orientation =
   "vertical"` through the setters by name and reads them back from
   `state.control` — `[40, 5, vertical]`. A native slider operation
   (`inputs.beginSliderOperation` + `slider-native-input`, the same call
   `slider.test.ts` makes) then runs the widget's own `onInput`, the host
   fires the generated event into the Wren block (`Input 12` printed from
   Wren), and the property reads what the user saw (`after drag: 12`).
3. **A service module becomes a class plus a typed adapter.** The tagged
   fixture (`@wren-service Fixture` in its file-level JSDoc) yields
   `Fixture.add(2, 3) → 5`, `Fixture.at(["a","b","c"], 1) → b` (renamed by
   `@wren-name at`, its index refined by `@wren-int index`), `mood("sad") →
   SAD` (a literal union as an enum), `later(5)` parking the fiber on a
   Promise (`waited 5`), and `internalReset` hidden by `@wren-hidden`. The
   untagged `sdk/std/time.ts` and `sdk/platform/clipboard.ts` (names given on
   the command line where the tag would sit) yield `TimeGen.yyyymmdd()` and
   `ClipboardGen.readClipboardText()` (null headless, no fiber error); the
   generated adapter source is printed in the `.host.ts` shape of § 5.1.
   Generation errors report as designed: `installPortableLinkClipboard`
   (returns a function) and `Time.now()` (returns a `Date`, an object the
   PoC mapped as a record — the real generator lists `Date` as native and
   asks for `@wren-type` or a tightened signature).
4. **The whole toolkit, sized.** All 115 widget classes exported by
   `toolkit.ts` (after alias de-duplication: `Para`/`Paragraph` are one
   class) classified and emitted in one bootstrap:

| Measure | Value |
|---|---|
| Exposed members | 303 (149 props, 118 events, 36 methods) |
| Layout/paint members not exposed (the designer's) | 348 |
| Members that need a tag (`@wren-reads`, `@wren-type`, `@wren-hidden`) | 147 — 58 "body is not a slot write", 19 unions needing `oneOf`/`@wren-type`, 18 sync-return or refinement callbacks, 14 unmapped sample types (`PressSample`, `PointerPressSample`…, which the real generator turns into value classes), the rest records with one unmappable field |
| Undocumented exposed members | 249 (the backfill) |
| Emitted Wren | 1 995 lines, 81 KB, 350 signatures |
| Boot, stdlib + all 115 classes | **13.8 ms** main thread, **38.4 ms** worker (median of 5) |
| Boot, stdlib + a six-control form's classes (Widget, Button, Checkbox, Input, Slider, SelectList, Label) | 29.7 ms worker, 242 lines |
| Stdlib alone (bindings plan § 10, 2026-09-23) | 24.6 ms worker |

So even the ceiling — every widget, eagerly — is inside the 100 ms /
6 000-line budget, and the per-program rule (§ 5.8) makes the realistic
cost about 5 ms and 250 lines over the stdlib. `Widget` itself falls out
as: props `text`, `tooltip`, `controlId`, `capturesInput`, `tabKey`,
`ariaLabel`, `ariaHidden`, `checkedState`, `opacity`, `brightness`,
`underline`, `italic`, `pointerEnabled`, `visible`, `hidden`, `inert`,
`rect` (read-only); events `RightClick`, `Pointer`, `KeyStroke`,
`FocusChange`, `HoverChange`, `Wheel`, `Resize`, `Drag`; 172 layout/paint
members not exposed; 27 needing a tag (`child`/`children`, the style
refinement callbacks, the `bind*` of union-typed lengths and colours,
`onClick`/`onDoubleClick` until `PressSample` is a value class,
`tabIndex`, which writes two semantics keys). That list is what the G1
annotation pass settles on the base class — a handful of tags, mostly
`@wren-hidden` on the composition and style members.

**Rules the PoC added to § 5.2** (each hit by a real declaration):

- One Wren class per declaration: an alias export is the same class, and
  the declaration's own name is the Wren name (`Paragraph`, not `Para`).
- A member whose name starts with `_` is hidden (Wren reads `_x` as a
  field; the toolkit uses the prefix for kernel plumbing:
  `_mountableAsRoot`).
- Two setters writing the same slot key (`vertical(bool)` and
  `orientation(enum)` both write `control.orientation`) are one property,
  the typed one; the shortcut is hidden.
- A member named after a slot (`control`, `paint`, `layout`, `content`,
  `semantics`) is the kernel's generic writer, hidden.
- A generated class name that collides with an app's synthesized script
  class (the toolkit's `Slide` widget versus the Slide app's `Slide` verb
  class, which `synthesizeAppClasses` names after the app) is a generation
  error settled by `@wren-name` (`SlidePlayer`).
- A generated class name that collides with a hand-written stdlib class
  (`Time`, `Clipboard`) is the migration's own signal: G0 deletes the hand
  class in the same PR, so the collision never ships.
- The PoC fired an event's fields as positional block parameters
  (`s.onInput { |value| … }`) because it generated no value classes; the
  rule (§ 5.2) is one `e` of a generated `Event` subclass, as every Wrench
  sample assumes.
- A `Date` return (or parameter) is a native type: `@wren-type` or a
  tightened signature, never a record.

**Not covered by the PoC**, and why each is not a feasibility question:
constructor parameters as properties (`Slider(value, min, max, step)` —
the PoC did not classify constructors, so `s.min` is absent; it is the
same parameter walk as methods), value classes from exported interfaces
(`PressSample` → `t.value`; the same field walk the PoC does for inline
records), the probe for designer defaults (constructing the widget
headlessly is what section 2 already does), and the committed-output
`--check` gate (the `icon-vectors` pattern).

## 11. Phase 2 as built

Phase 2 landed on `wrench-integration` after M1 (#1096). What changed from
§8's sketch, for phase 3's owner:

- **Every Wrench class is a descriptor**: the Event family
  (`sdk/wren/runtime/model/events.ts`), `Control` and `VisualControl`
  (`model/control.ts`, with the shared prop and event groups), one class per
  control type beside its `build` (`controls/*.ts`, through `control()` in
  `controls/types.ts`), `Form`, `Menu`, `Program`, `Screen`, `Color`,
  `Align`, `PrintDocument` and `Printer`. `WRENCH_DESCRIPTORS`
  (`model/index.ts`) is the list; the prelude emits it and keeps only the
  glue no descriptor describes (the event loop's Wren side, the modal loop,
  `WrenchItems_`, `WrenchDrag_`, `Forms`, one `var` per control).
- **DSL additions it took** (all generic, each with a Wrench consumer): VM
  members (a `wren` body; `designOnly` props; `internal` members), value and
  class constructors, service static props and constants, class/value/
  service fragments, `design` metadata with `NAME` defaults, `t.text`,
  `oneOf` of handles, `classRef`, `fieldDocs`, `listeners: "vm"`,
  `idGetter`/`construct` knobs, and `BindContext.instances` (embedder-owned
  ids resolved on every call). Font and PrintDocument (M1's phase-0 gap) are
  descriptors now; `font.wren` is gone.
- **Deleted**: runtime.ts's `wrench.get/set/call/menu/program/group`
  switches and `coerceRuntimeValue`; test-run.ts's hand host (it now builds
  the real controls and answers them with the same `control-host.ts` as
  runtime.ts); object-model.ts's hand class data; `FORM_PROPS`'s hand rows;
  `COMMON_PROPS`, `VISUAL_METHODS`, `MethodSpec` and every control's hand
  `props`/`events`/`defaultProps`; the hand Event/Control/Form/Menu/Program/
  Screen/Color/PrintDocument Wren.
- **Derived**: the Properties rows and their defaults (identical to before,
  key for key and pixel for pixel), the Events rows, completions and hover
  docs, Help's Wrench Object Model, the collab repair's text-follows-name
  keys, SIGNATURES.md, and a round trip per control type
  (`controls/descriptors.test.ts`).
- **Kept on purpose**: the list operations stay one internal `listOp_` over
  `list-ops.ts` (a live `Sequence` with subscripts is not a descriptor
  shape); `wrench.create/place/listen/form/modalWait/prevent/makeMenu` stay
  hand host methods (they are the run's machinery, not an object's API).
- **Behavior**: every sample runs as before (samples.test.ts and the
  browser smoke). Setters now validate from the descriptor (an enum's
  options, a number, a colour) with the stdlib's `Ensure` messages naming the
  property; text props still take any value as its text. New arities:
  `move(left, top, width)` and `popup(menu, x)` (trailing optionals).

**Phase 3 (M2)** is now an emitter/prelude change: replace the per-control
module `var`s with per-form getters (`button1 { Refs_.get(...) }` on the
form's boot class, or generated members on a per-form class), and filter
`completionSymbols` per form. The control descriptors do not change.

## 12. Phase 3 (M2) as built

- **Controls and menu items are getters on each form's run class**, not
  module variables. The prelude still builds every object eagerly and keeps
  it by id (`WrenchForms_.keep_("c_9f2", Button.new_("c_9f2").bind_("button1",
  "f_1"))`); `bootClassSource` adds `button1 { WrenchForms_.own_("c_9f2") }`
  per control and named menu item (`formObjects`). §8's
  `Refs_.get("c_12")` sketch was wrong (`Refs_.get` takes a ref map, and
  allocating one per access is waste). Edit and Continue's boot-class
  re-swap passes the same getters.
- **Names**: controls and menu items are lowercase-first
  (`CONTROL_NAME_RE`), never ending in `_`, unique on their form only, and
  never a Form member (`FORM_MEMBER_NAMES`, derived from the descriptor), a
  Wren keyword or a member of the form's own code. Forms and modules keep
  `CLASS_NAME_RE` and project-wide uniqueness (`validateClassName`,
  `projectNames` now lists only them). Handlers are `button1_Click`; the
  form's own stay `Form_Load`.
- **Completion** (`completionSymbols(here, members, forms)`): `this` and the
  bare words list only the edited form's controls; one symbol per form
  (`Main`) lists that form's controls, so the editor's one-level
  `Forms.Main.` completion works.
- **Lint**: a lowercase bare name inside a form method compiles to a send to
  `this`, so a typo is no longer a compile error. `unknownSends`
  (code-model) warns at the line when nothing on the form answers it, and
  `handlerWarnings` also flags a member a control would hide.
- **Collab**: `uniqueNames` settles clashes per form for controls and menu
  items, project-wide for forms and modules.
- **Format 6**; every sample rewritten. No descriptor changed.
