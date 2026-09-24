# Generating the Wren bindings from TypeScript

**Status:** proposal, awaiting Eric's review
**Date:** 2026-09-23
**Scope:** design and sequencing only. Nothing in the product is migrated by
this document. A proof of concept under `scripts/poc/` settles the two
questions the recommendation depends on (§10).

## 0. Summary

Every place Wren meets the desktop is described by hand at least twice today:
once for the VM (a `.wren` class or a Wren string template) and once for the
host (a `"ns.verb"` string keyed into a JSON-in, JSON-out function). The
Wrench control surface adds a third and fourth copy (the runtime's `switch`
on property and method names; the doc-only `LIBRARY_CLASSES` data), and Help,
Scribe and the tests then re-derive the member lists by regex-parsing the
`.wren` source. The coverage-gap analysis (#1091) shows the cost: 25 of its
gaps are "an existing toolkit widget or system service is not exposed to
Wren", and each exposure is a four-file hand job.

**Recommendation: a typed descriptor value is the single source of truth; the
Wren classes, the host dispatch table, the object model, completions, Help
member lists, the Properties-grid rows, the event allowlist and a round-trip
test are all derived from it, at boot or under `bun test`. One generated file
is committed for review: a human-readable signature snapshot, held current by
a `--check` gate.** This is option (b) in the brief, plus the committed
snapshot from option (a). Build-time codegen from TypeScript *types* (option
(a) proper) is rejected as the primary mechanism: types are erased at runtime,
TypeScript 7 has no compiler API, the toolkit's JSDoc is too sparse to carry
docs, and the toolkit's fluent API is write-only and Signal-typed, so a control
cannot be derived from a widget class anyway. The TypeScript 6 compiler API is
used in exactly one place, the binding-coverage report, following the one
checker-backed gate the repo already has.

The repo already runs this pattern twice in production: Wrench's prelude
emits control classes from `PropSpec`/`EventSpec`/`MethodSpec` data, and
`synthesizeAppClasses` emits one Wren class per app manifest with `verbs:` at
stdlib load. This plan closes the gap between those two half-generated islands
and the hand-written rest; it does not introduce generation.

Start **now, before M1** (§8): a phase-0 that lands the descriptor DSL on the
two stdlib classes M1 does not touch, so M1's new API (Dialog.openFile,
Timer.every, Date, Font, PrintDocument) is written as descriptors once, never
hand-written and then converted.

## 1. Corrections to the brief

These matter because the plan is read against the tree.

- `Dialog.openFile` does not exist yet. `js/dialog.ts` has no file dialog; the
  only one is Wrench's `CommonDialog` control. `openFile` is M1.5's target.
  §5.3.4 shows `Dialog.prompt` as today's binding and `openFile` as the new one.
- The coverage-gap doc has no "Coverage track". Its schedule is "§ Leverage
  order", seven steps; §8 sequences against those.
- `ClickInfo`, `KeyStroke` and `DragInfo` are not toolkit types. The event
  samples are `PressSample`, `KeyStrokeSample`, `DragSample`,
  `RightClickSample`, `HoverSample` (`sdk/gui/widgets/widget.ts:29-92`).
  `MenuItem` (`sdk/gui/menu.ts:42`) is not re-exported from `toolkit.ts`.
- Manifests declare `verbs:` and `events:`. `scripting:` is a lazy thunk to a
  handler module and only calc uses it (`js/apps/calc/manifest.ts:20`), with
  Zod schemas that already disagree with the manifest: `press` declares no
  args, the schema requires `{ key }` (§2.3).
- M1 has not started. `origin/wrench-m1-runtime-api` is F11 + F6 + F17 + M3a +
  F10 + toolbox-views merged with one lint commit; M1.0 exists as one unpushed
  local commit. §8 sequences against that, not against "after M1 lands".
- `js/wrench-runtime/` exists only on `origin/wrench-f10-make-app` (a pure
  rename of `controls/*`, `prelude`, `object-model`, `runtime`, `run-bridge`,
  `run-view`, `form-model`, `project-model`, `code-model`, plus new
  `made-app.ts`). Paths below are given as `js/apps/wrench/…` with the moved
  location in parentheses where it differs.
- Several source comments are stale and must not be quoted as the contract:
  `__Host.call` (the class is `RawHost_`, `js/wren/host-source.ts:13`),
  `{__err}` in `app-dispatch.ts:28` (the envelope is `{__appErr}`), "dictionary
  NOT consulted" in `app-dispatch.ts:5-8`, and F11's "SENDER first" (handlers
  get one `Event`).

## 2. Inventory: every hand-maintained binding layer

Line counts are `wc -l` on `wrench-integration` (`50e2d27ec`) unless noted.

### 2.1 The wire (shared, stays as it is)

| Layer | Where | Lines | Role |
|---|---|---|---|
| Foreign bridge | `vendor/wren/wren_host.c` | 784 | Two generic foreigns, `RawHost_.call(name, arg)` and `callBin`. `bindMethod` (:117-125) ignores class and module; there are no per-method C bindings. `host_call` is `EM_ASYNC_JS`, so a host promise parks the fiber. |
| Bootstrap | `js/wren/host-source.ts` | 33 | Emits `RawHost_`/`Host`/`Host.callJSON`. `Host.checked_` polls `__wren.takeError` after every call (two foreign calls per host call). |
| VM API | `js/wren/index.ts`, `types.ts`, `main.ts` | 247, 242, 256 | `createVM({ stdlib, library, methods, binMethods })`. `methods` is `Record<string, (json: string) => unknown>`; an unknown name returns `""` silently (`index.ts:101`). |
| Worker | `vm-worker.ts`, `worker-protocol.ts`, `worker-client.ts` | 88, 44, 330 | `{type:"call", id, name, arg}` out, `{type:"reply"}` back. Host methods always run on the page thread. |
| Host → VM | `bus-bridge.ts:87-98`, `wrench/runtime.ts:1146,1261` | | Delivery is source injection: `vmInterpret("BusDispatch_.fire(id, <json literal>)")` tail-queued as library code, `%` escaped. Closures never leave the VM. |

None of this changes. The generator targets the same `Host.callJSON(name,
arg)` wire and the same `library` bootstrap slot.

### 2.2 The desktop stdlib (hand-written, two copies + four readers)

| Layer | Where | Lines | Drift / duplication |
|---|---|---|---|
| Wren wrappers | `js/wren/stdlib/{vfs,dialog,clipboard,time,app,bus}.wren` | 62, 36, 11, 13, 174, 115 | Each method re-states name, arity, arg names, `Ensure` checks and the dotted host name. `dialog.wren` offers `title` only on `alert`; `stdlib.ts:290-304` accepts it on `confirm`/`prompt` too. |
| Pure Wren (not bindings) | `json.wren`, `ensure.wren`, `runtime.wren`, `folder-action.wren` | 531, 59, 23, 58 | Wren logic; stays `.wren`. `Runtime.capabilities` (`runtime.wren:12`) is a hand list of what is loaded. |
| Host table | `js/wren/stdlib.ts` | 376 | One flat `Record<"ns.verb", (json) => Promise<string>>`. Every handler hand-parses and hand-stringifies. Two error conventions (throw vs `{__appErr}` envelope). Header comment (:6-35) is a third prose copy of the class list. |
| File list | `js/wren/stdlib-files.ts` | 17 | Load order, hand-kept. |
| Verb dictionary | `js/scripting/dictionary.ts` | 454 | The one *already generated* island: `synthesizeAppClasses` (:318-350) emits a Wren class per manifest with `verbs:`, three arity overloads each. Its `TypeSpec` vocabulary (`string int num bool list record any void`, `optional`, `default`, :42-46) is the seed for §5's vocabulary. `validateArgs` (:198) is the runtime validator. |
| Standard Suite | `app-dispatch.ts:191` (`STANDARD_VERBS`), `dictionary.ts:289` (`STANDARD_SUITE_PROXIES`), `dictionary-model.ts:77` (`STANDARD_VERBS_DOC`) | | The same seven verbs listed three times. |
| Event allowlist | `js/scripting/system-events.ts` | 169 | `PUBLIC_TOPICS` (:27-57) carries `payload` shapes that nothing validates; `isPublicTopic`/`isEmittableByScript` are the gates. Manifest `events:` join via `listOwnedTopics`. |
| Calc's Zod | `js/apps/calc/scripting.ts` | 78 | Second arg schema beside the manifest; already drifted (§1). |
| Help member lists | `js/apps/help/wren-store.ts:180-186`, `wren-ref.ts` | 423, 647 | Regex-parses the `.wren` sources for classes/members. `DESKTOP_CLASSES`/`DESKTOP_INTERNAL` (:617-642) hand-listed. |
| Help prose | `docs/wren/desktop/*.md` | 13 files, 1542 | Authored, keyed by canonical signature (`### Dialog.alert(message)`). `wren-ref.test.ts` fails on an undocumented or stale member. **Stays hand-written** (§6.6). |
| Executed examples | `js/apps/help/wren-examples.test.ts` | 275 | 432 fenced blocks run on the real VM. `fakeDesktop()` (:78-227) is a **second hand copy of the whole host table**. |
| Scribe completions | `js/scripting/dictionary-model.ts` | 428 | `parseWrenSymbols` (:299-338) regex-parses stdlib source; `buildCompletionScope` (:407). Wrench and Butler consume it too. |
| Tests | `js/wren/stdlib.test.ts`, `vm.test.ts`, `bus-bridge.test.ts`, `app-dispatch.test.ts`, `scripting/*.test.ts` | 231, 411, 236, 1015, ~900 | Behavioural; none checks that a `.wren` signature matches its `stdlib.ts` handler. |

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
| Help pages | `wren-ref.ts:579` (`modelClassMarkdown`) over the manifest `objectModel` thunk | | derived | No `docs/wren/wrench/`; no executed examples for Wrench. `ObjectModelClass` (`js/scripting/object-model-doc.ts`) is a structural copy of `ModelClass`. |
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

## 4. Options

### (a) Build-time codegen from TS types (TypeScript 6 compiler API)

The source of truth is a TS interface per class (`interface ButtonApi { caption:
string; readonly name: string; onClick: Event<[]>; move(left: number, top:
number, width?: number): void }`). A script under `scripts/` loads the program
with `typescript-api`, walks the interfaces, and writes committed Wren source,
a descriptor JSON, the object model and docs stubs; a `--check` gate keeps them
current, as `build-icon-vectors.mjs --check` does for `icon-vectors.ts`.

- **DX (add a property):** one line in the interface, run the generator,
  commit two or three generated files. Implementation is checked because the
  impl type is the interface itself.
- **Type safety across the worker:** good on the host side (impl implements
  the interface); the Wren side is untyped by nature, so the same.
- **Docs/completions:** JSDoc on interface members is the only channel. The
  toolkit has 16 `/**` blocks over about 230 `Widget` methods; every
  description would be new writing either way. Metadata the grid needs (min,
  max, enum labels, exclusive, theme-colour null) has no home in a type;
  it needs JSDoc tags (`@min 0`) or branded types, both worse than a value.
- **Debuggability:** generated `.wren` files are committed and readable; a
  stack line names a real file. Best of the three here, but §3's dump flag
  gets (b) most of the way.
- **Boot performance:** identical to today (the bootstrap is a string either
  way; fetching a committed `.wren` vs building one in memory is a wash).
- **Wren constraints:** overload-by-arity needs optional params (`width?:`),
  fine; getters vs methods needs a convention (`readonly` = getter, a
  zero-arg method = method); handles vs values needs two branded type
  families; callbacks are function-typed members. All expressible, all by
  convention the generator must document.
- **Architecture rules:** fine, but the no-build-step rule turns every
  binding edit into "run the script, commit the output", and the TS 6 API is
  a second compiler with its own resolution quirks (the existing checker-
  backed gate, `check-public-toolkit-api.mjs`, resolves aliases but inspects
  identifiers by name because full type inspection was not worth it).
- **Why not primary:** two compilers; committed generated Wren that reviewers
  diff on every property change; JSDoc as the metadata channel; and it still
  cannot derive controls from widget classes (write-only fluent API, Signal
  params, no read-back). The one thing it does uniquely well, walking
  `toolkit.ts` exports with a checker, is kept for the coverage report.

### (b) Runtime reflection from a typed descriptor value

The source of truth is a plain object built with a small DSL
(`defineClass({ props: { caption: prop(t.string, "…") }, … })`). TS infers the
implementation contract from it (`Impl<typeof Button>`), so the host code is
checked member-by-member without a build step. The Wren source, the dispatch
table, the object model and the completion scope are built from the same
object when the VM boots (as `synthesizeAppClasses` and `preludeSource` do
today). One committed artifact: a signature snapshot for review and for the
droplet-compatibility gate.

- **DX:** one line in the descriptor; the impl fails to typecheck until the
  accessor exists (§10 proves the five mistake classes are caught under
  `strict`). No generator to run. Docs prose stays in `docs/wren`.
- **Type safety:** same host-side strength as (a); additionally the
  descriptor validates values at runtime from the same object (enum options,
  min/max, record fields), which closes today's grid-vs-runtime split.
- **Docs/completions:** the descriptor carries a required one-line
  `description`; Help and Scribe read the object, not the source. Prose and
  executed examples stay in `docs/wren/<group>/<Class>.md`, keyed by the
  canonical signature the descriptor emits, so `wren-ref.test.ts`'s stale-doc
  check keeps working unchanged.
- **Debuggability:** generated source is in memory. Mitigations in §3 (library
  attribution, per-member comment, dump flag, compile test). The snapshot
  file is the reviewable artifact.
- **Boot performance:** measured (§10): stdlib + today's whole Wrench prelude
  (all 21 types, 1 278 lines, 64 KB) boots in 10.5 ms on the main-thread
  engine and 29 ms in a worker; a synthetic 60-class × 25-prop × 6-method
  bootstrap (3 540 lines, 170 KB) boots in 41 ms / 63 ms. String assembly is
  microseconds; the cost is Wren compilation, which is paid today already.
  The emitted string is memoised per descriptor set, so the second VM pays
  only compilation.
- **Wren constraints:** §3, all as data on the descriptor.
- **Architecture rules:** descriptors are pure values in DOM-free modules;
  the impl is a separate module (host thread for stdlib, `build` for
  controls). No native type appears in any descriptor.
- **Cost:** a DSL to design well once (~300 lines of types + emitter +
  dispatcher, PoC is 250); a naming policy to write down; the snapshot gate.

### (c) Hybrid: TS types → script → descriptors → runtime

Interfaces as in (a), a script emits the descriptor objects, the runtime does
(b) with them. This pays both costs: the generator and its gate from (a), the
runtime machinery from (b), and the metadata problem of (a) (where does
`min: 0` live?). It adds one thing (a) lacks: the runtime validators. It adds
nothing over (b) except "the source looks like an interface", and it loses
(b)'s inference because the interface and the descriptor are two files that
can drift until the gate runs. Rejected.

### Comparison

| | (a) build-time from types | (b) typed descriptor, runtime | (c) hybrid |
|---|---|---|---|
| Add a property | edit + run script + commit output | edit one line | edit + run script |
| Host impl checked | yes (interface) | yes (inferred) | yes (generated type) |
| Runtime value validation | separate | from the same object | from the generated object |
| Grid/enum/min metadata | JSDoc tags | fields | JSDoc tags |
| Docs member lists | generated files | in memory + snapshot | generated files |
| Stack traces | file names | library-attributed + dump flag | file names |
| Boot | same | same (measured) | same |
| No-build-step rule | strained (committed output per change) | satisfied (one review snapshot) | strained |
| Second compiler in the loop | TS 6 API | none (TS 6 API only for the report) | TS 6 API |
| Precedent in tree | `icon-vectors.ts` | `synthesizeAppClasses`, `preludeSource` | none |

## 5. Recommendation: the source-of-truth format

### 5.1 The DSL (`js/wren/bindings/`)

New DOM-free leaf modules:

- `types.ts`: the vocabulary `t` and the four definers. `t` extends the
  dictionary's existing `TypeSpec` words so manifest verbs and descriptors
  share one validator (`validateArgs` is reused, not reimplemented):
  `t.string t.int t.num t.bool t.list(of) t.record(fields) t.any t.void`
  plus `t.bytes t.color t.path t.enum(options) t.handle(cls) t.value(cls) t.fn(args)
  t.oneOf(...) t.optional(x) t.default(x, v)`.
- `define.ts`: `defineService(name, { members })` (statics: Dialog, VFS,
  Clipboard, Timer…), `defineClass(name, { props, methods, events })`
  (instances: controls, `TimerHandle`, `Win`, `Menu`), `defineValue(name, {
  fields })` (Font, Date, Event, KeyEvent, MouseEvent, DragEvent,
  PrintDocument), `defineEvent(topic, { payload })` (bus topics, manifest
  events). Each member takes a required one-line `description`. Optional
  `design: { label, min, max, exclusive, theme }` carries Properties-grid-only
  metadata next to the runtime kind so the two cannot disagree.
- `impl.ts`: `Impl<typeof Desc>` mapped types (the PoC's `Impl`) and
  `implement(desc, impl)`.
- `emit-wren.ts`: descriptor → Wren source (the PoC's `wrenClass`, plus
  services, values, events, arity chains, `oneOf` branches, the `Refs_` and
  `Callbacks_` tables).
- `dispatch.ts`: descriptor + impl → the `methods` table `createVM` takes
  (the PoC's `dispatcher`, plus handle marshalling, `t.fn` registration,
  validation via `validateArgs`, and the `{__appErr}` envelope for coded
  errors).
- `signatures.ts`: descriptor → canonical signatures (`static alert(_,_)`,
  `caption=(_)`), the same spelling `wren-ref.ts`'s `canonicalSignature`
  uses, so docs keying and the snapshot share it.
- `model.ts`: descriptor → `ObjectModelClass[]` (Help, Scribe, Wrench
  completion and hover all read this; `ModelClass` in `object-model.ts` and
  the copy in `object-model-doc.ts` collapse into it).

### 5.2 Where descriptors live

- Stdlib services: `js/wren/stdlib/<name>.ts` (descriptor, pure) and
  `js/wren/stdlib/<name>.host.ts` (`implement(...)`, page thread, may import
  `js/dialog.ts`, `js/vfs`, `sdk/platform/clipboard.ts`). The `.wren` file
  for that service is deleted. `json.wren`, `ensure.wren`,
  `folder-action.wren` stay: they are Wren programs, not bindings.
- Wrench controls: beside the `build` they belong to,
  `js/wrench-runtime/controls/<type>.ts` (today `js/apps/wrench/controls/`).
  The descriptor replaces `props`/`events`/`methods`/`defaultProps`; `build`
  returns `Impl<typeof Desc>` instead of `ControlInstance`.
- Wrench library (Form, Program, Screen, Printer, Menu, Event family):
  `js/wrench-runtime/model/*.ts`, replacing the hand Wren in `prelude.ts` and
  the doc data in `object-model.ts`.
- Manifest verbs and events: unchanged shape in `manifest.ts` (they already
  are descriptors in the dictionary's vocabulary); the Zod schemas in
  `calc/scripting.ts` are deleted and the handler module becomes
  `implement(CalcVerbs, { … })`.

### 5.3 Before and after, five bindings

**5.3.1 A control property (`TextBox.text`).** Today: `controls/textbox.ts:27`
declares `{ key: "text", label: "Text", kind: "multiline", description }`,
`:58` repeats `text: name` in `defaultProps`, `prelude.ts:118-131` emits the
accessors, `runtime.ts:705-757` routes `set` through `coerceRuntimeValue`
then the `firesOnSet` branch, `props.ts` renders the row, `object-model.ts`
describes it, `test-run.ts:141` re-implements it. After:

```ts
// js/wrench-runtime/controls/textbox.ts
export const TextBox = defineClass("TextBox", {
  extends: VisualControl,
  props: {
    text: prop(t.string, "The text in the box.", { default: (name) => name, design: { label: "Text", multiline: true } }),
    …
  },
  events: { Change: event({}, "The text changed because the user typed.") , …INPUT_EVENTS },
});
export const textbox = control(TextBox, {
  icon: "wrench-textbox", namePrefix: "Text", defaultSize: …,
  build: (mode, values) => implement(TextBox, { props: { text: { get: () => field.value(), set: (v) => field.setValue(v) }, … }, wire: (fire) => field.onInput((v) => fire.Change({})) }),
});
```

Emitted Wren is unchanged (`text { WrenchHost_.get(…) }`, `text=(value)`);
the grid row, the runtime coercion, the completion entry, the Help row and
the round-trip test all come from `TextBox`. The `default` is a field, so
"prop declared, default missing" is a type error.

**5.3.2 An event with an `Event` object (`Button.Click` after M1.7).** Today
(F11 branch): `EventSpec { name: "Click", params: [] }`, `eventClassSource()`
hand-emits `class Event` with `x/y/button/key/keyCode/shift/ctrl/alt`
getters over a `params_` map, `runtime.ts` builds the positional arg array by
hand, `routeOf()` picks closure/shared/default, and the boot subclass's
`raise_` table is generated. After:

```ts
export const MouseEvent = defineValue("MouseEvent", { extends: Event, fields: {
  button: t.enum(["left", "right", "middle"]), buttons: t.list(t.string), x: t.num, y: t.num,
  shift: t.bool, ctrl: t.bool, alt: t.bool, meta: t.bool } });
// on the control:
events: { Click: event(Event, "The button was clicked."), MouseDown: event(MouseEvent, "A mouse button went down.") }
```

Emitted: `class MouseEvent is Event { construct fromMap_(m) … button { _m["button"] } … }`,
`onClick(fn) { on_("Click", fn) }` on `Button`, the `raise_` route
`"Button1_Click"` in the boot subclass, and the host-side `fire.Click(e)`
whose argument type is `{ sender: Handle<Button>, … }`; the host serialises
the value from the descriptor, so the arg order and the modifier encoding
exist in one place. `preventDefault()` is a field of `Event` with a generated
host reply, not a special case.

**5.3.3 A method returning a value (`ListBox.item(index)` → M1.10's `items`).**
Today `LIST_METHODS` declares `item(index)` with no return type;
`run-bridge.ts:60-104` implements it in a switch keyed by name; `test-run.ts`
does not implement it at all. After:

```ts
methods: { item: method({ index: t.int }, t.string, "The text of the item at index (from 0).") }
```

The impl signature is forced to `(args: { index: number }) => string`; a
`return 42` fails typecheck; a Wren `List1.item("x")` fails at the host with
`ListBox.item: index expected int, got string` on the caller's line.

**5.3.4 A stdlib service (`Dialog.prompt` today, `Dialog.openFile` new).**
Today: `dialog.wren:26-35` (two arities, `Ensure` lines, dotted name) and
`stdlib.ts:297-304` (parse, call `promptDialog`, stringify), plus
`fakeDesktop()` and `docs/wren/desktop/dialog.md`. After:

```ts
// js/wren/stdlib/dialog.ts (pure)
export const Dialog = defineService("Dialog", {
  prompt: method({ message: t.string, options: t.optional(t.oneOf(t.string, t.record({ title: t.optional(t.string), default: t.optional(t.string) }))) }, t.optional(t.string), "Asks for a line of text; null on Cancel."),
  openFile: method({ options: t.optional(t.record({ filter: t.optional(t.string), folder: t.optional(t.path) })) }, t.optional(t.path), "Lets the user pick a file; null on Cancel."),
});
// js/wren/stdlib/dialog.host.ts
export const dialogHost = implement(Dialog, {
  prompt: async ({ message, options }) => promptDialog(message, typeof options === "string" ? { defaultValue: options } : options),
  openFile: async ({ options }) => pickPath({ start: options?.folder, filter: options?.filter }),
});
```

Emitted: `class Dialog { static prompt(message) { … } static prompt(message,
options) { … } static openFile() { … } static openFile(options) { … } }`.
`dialog.md` gains `### Dialog.openFile(options)` and an executed example; the
example test's fake desktop becomes `implement(Dialog, fakeImpl)`, typed
against the same descriptor, so it cannot drift.

**5.3.5 An existing toolkit widget as a Wrench control (`SplitView`, gap C2).**
Today: not exposed; the cost is a new `controls/splitview.ts` (spec + build),
a `typeClass` (free), new `runtime.ts` cases for any method, a `test-run.ts`
copy, prose in `help.md`. After, the whole binding is:

```ts
export const SplitView = defineClass("SplitView", { extends: Container, props: {
  axis: prop(t.enum(["x", "y"]), "Which way the divider runs."),
  position: prop(t.num, "The first pane's size in pixels."),
  collapsedA: prop(t.bool, "Whether the first pane is hidden."), … },
  events: { Resize: event(Event, "The divider moved.") } });
export const splitview = control(SplitView, { icon: "wrench-splitview", namePrefix: "Split", container: "two", build: (mode, values) => {
  const w = new ToolkitSplitView(paneA, paneB, { axis: values.axis, defaultPx: values.position });
  return implement(SplitView, { props: { axis: …, position: …, collapsedA: { get: () => a.get(), set: (v) => a.set(v) } }, wire: (fire) => … });
} });
```

Everything else (Wren class, dispatch, grid rows, completion, Help page,
round-trip test, snapshot line) is derived. The one hand-written function is
`build`, because only it knows the widget. This is the cost the leverage
order's C1–C5, C7 items pay per widget after this plan: one descriptor and one
`build`.

### 5.4 What stays hand-written

- **Naming and ergonomics policy** (written once in `.claude/rules/wren.md`):
  classes PascalCase, members lowerCamel, events PascalCase names with
  `on<Event>` methods, no trailing `_` on public members, no VB numbers in
  enum options, `text` not `caption`, null for "none". A gate checks the
  mechanical parts.
- **`build` per control** (the widget mapping) and each stdlib `.host.ts`.
- **One-line `description` per member** in the descriptor (required; the
  gate fails without it). **Prose and executed examples** in `docs/wren/`,
  keyed by canonical signature, including a new `docs/wren/wrench/` (open
  question #4).
- **Pure-Wren library code** (`json.wren`, `ensure.wren`,
  `folder-action.wren`, the Form lifecycle body, the modal loop): Wren logic
  whose only host contact is through generated members. These are emitted
  verbatim from `.wren` files, not from templates.
- **Behavioural tests** (Form lifecycle, modal loop, list semantics, drag
  sessions). The generated round-trip test covers the plumbing, not the
  meaning.

## 6. What is generated

| Artifact | From | When | Replaces |
|---|---|---|---|
| Wren classes (services, controls, values, events, `Refs_`, `Callbacks_`, the boot subclass `raise_` table, `Forms`) | `emit-wren.ts` | VM boot, memoised | `stdlib/*.wren` wrappers, `prelude.ts` templates, `eventClassSource` |
| Host dispatch table | `dispatch.ts` | VM boot | `stdlib.ts` handler table, `runtime.ts` `get/set/call` switches, `wrench.program/printer` switches, `test-run.ts`, `fakeDesktop()` |
| Object model (`ObjectModelClass[]`) | `model.ts` | on demand | `object-model.ts` `LIBRARY_CLASSES`/`FORM_*`, `object-model-doc.ts` copy |
| Completions and hover | `model.ts` → `CodeEditorCompletionScope` | on demand | `parseWrenSymbols`, `completionSymbols`'s hand `Me` block |
| Help reference member lists | `model.ts` + `signatures.ts` | Help load | `wren-store.ts`'s `.wren` parsing for desktop classes; `DESKTOP_CLASSES` list (core stays parsed from the fork's source) |
| Properties-grid rows | descriptor `design` metadata | grid build | `props.ts` `FORM_PROPS`, the kind collapse, the split validators |
| Collab schema | descriptor prop keys | F19 rename rule | the `["caption","text"]` literal |
| Event allowlist | `defineEvent` topics + manifest `events:` | boot | `PUBLIC_TOPICS` payload docs become validated shapes; `isPublicTopic`/`isEmittableByScript` derive from the set |
| Standard Suite | one `defineService("App")` | boot | the three lists |
| Round-trip tests | `js/wren/bindings/roundtrip.test.ts` iterates every registered descriptor | `bun test` | the untested seams in §2.3 |
| **Committed:** signature snapshot `docs/wren/SIGNATURES.md` | `signatures.ts` | `scripts/build-wren-signatures.mjs`, `--check` in `bun run typecheck` | nothing; new. One line per member: `Dialog.prompt(_,_) → dialog.prompt`. Reviewers diff it; droplets are protected by it (§8, phase 0). |
| **On demand:** binding-coverage report | `scripts/report-wren-binding-coverage.mjs` (TS 6 checker over `sdk/gui/toolkit.ts`, the `check-public-toolkit-api.mjs` pattern) | manual, and printed by the rebuild-catalogs job | the hand-kept gap table in #1091 |

## 7. Gates

- **`check:wren-signatures`** (in `typecheck.mjs`'s `light` list): regenerate
  `docs/wren/SIGNATURES.md` in memory, oxfmt it, byte-compare with the
  committed file; the `icon-vectors` pattern.
- **Descriptor lint** (`scripts/check-wren-bindings.mjs`, syntax-free: it
  imports the descriptors under bun and inspects the values): every member
  has a description; no duplicate name+arity; names follow policy; every
  `t.enum` has ≥2 options; every `design.min ≤ max`; every control's
  `default` covers every prop (that one is also a type error).
- **Compile gate** (bun test): the full generated bootstrap (stdlib +
  Wrench) compiles in a fresh VM with zero errors; boot time and line count
  are asserted under a budget (start at 2× today's measured numbers).
- **Docs gate**: `wren-ref.test.ts` unchanged, now fed by descriptors: every
  public member has a `### signature` section, no stale section.
- **Round-trip test per binding**: for each class, set/get each prop through
  the VM against a recording impl; call each method with a sample of each
  param type and assert the impl saw typed args; fire each event from the
  host and assert the Wren handler saw the value fields.
- **Golden test for droplets** (phase 0 only, then kept): the canonical
  signature set parsed from today's `stdlib/*.wren` by `wren-ref.ts` must be
  a subset of the generated set. Real users' Scribe droplets keep working by
  construction.
- **Coverage report** is informational, not gating: it lists toolkit widgets
  with no descriptor, and bound widgets whose public `on*`/setter members
  have no counterpart, so the leverage order can be re-ranked from data.

## 8. Migration, sequenced against M1/M2/M3 and the leverage order

Constraints: the roadmap forbids two phases editing the same files at once;
"never an infra-only PR with no consumer"; M1 rewrites `prelude.ts`,
`object-model.ts`, `runtime.ts`, `run-bridge.ts`, `controls/*`, `dialog.wren`
and `time.wren`; F10 moves the runtime directory and must not run beside M1
or M2; Scribe droplets are user data.

**Phase 0: DSL + two stdlib services (now, before M1; ~1 PR).**
`js/wren/bindings/*`, the snapshot gate, the descriptor lint, the round-trip
test generator, and `model.ts` feeding Help and Scribe. Consumer: `Clipboard`
and `VFS` converted (M1 touches neither); `clipboard.wren` and `vfs.wren`
deleted; `fakeDesktop()` for those two becomes `implement(...)`. The golden
droplet test is written here against today's parsed signatures. Touches
nothing M1 or F10 move. Also: the coverage report script, run once to update
#1091's numbers.

**Phase 1: M1 writes its stdlib API as descriptors (inside the M1 PRs).**
`Dialog` (M1.4/M1.5: `show`, `prompt(message, Map)`, `openFile`, `saveFile`,
`pickColor`, `pickFont`), `Timer.every/after` + `TimerHandle` (M1.6; the
first `t.fn` and the first `defineClass` handle in the stdlib), `Date`
(M1.12), `Font` (M1.15), `PrintDocument` (M1.13) are descriptors from their
first commit. `dialog.wren` and `time.wren` are deleted in the same PRs. The
M1.7 `Event`/`KeyEvent`/`MouseEvent` are `defineValue`s in
`js/wrench-runtime/model/`. This is where "M1's API becomes the first input"
lands without writing it twice.

**Phase 2: controls (with M1's `controls/*` rewrite, or the PR right after,
before M2).** `PropSpec`/`EventSpec`/`MethodSpec` become descriptors;
`ControlInstance` becomes `Impl<…>`; `runtime.ts`'s `get/set/call` switches,
`run-bridge.ts`'s `coerceRuntimeValue`/`listCall` (M1.10 removes the list
methods anyway), `test-run.ts`'s host, `object-model.ts`'s hand data and
`props.ts`'s `FORM_PROPS` are deleted; the Form is a descriptor whose
lifecycle body is a `.wren` fragment. `prelude.ts` shrinks to the module
assembly order. Expected delta: roughly −1 500 lines of hand code against
+400 of descriptors, with `runtime.ts` keeping only the form/window/modal/
debugger machinery.

**Phase 3: M2 on the generated side.** Per-form control getters are an
emitter change (`bootClassSource` emits `button1 { Refs_.get("c_12") }`
instead of a module `var`); `completionSymbols` per form is a `model.ts`
filter. No descriptor changes.

**Phase 4: leverage order steps 2 and 4 (C1 Toolbar/StatusBar, C2
SplitView/Sidebar, C3 Tabs, then C4 Tree, C5 DataTable, C7 lists).** Each is a
descriptor + `build` (§5.3.5), shipped with the first sample that needs it,
per #1091's rule. The coverage report tracks the remainder. Step 3
(drawing v2 + `Frame` event) is a `defineClass("Canvas")` whose batched scene
is one `t.list(t.record)` method; its display pacing is a host concern, not a
binding one.

**Phase 5 (orthogonal, any time after phase 0): verbs, events, allowlist.**
`App` Standard Suite as one `defineService`; manifest `events:` and
`PUBLIC_TOPICS` as `defineEvent`s with validated payloads; calc's Zod deleted.
`synthesizeAppClasses` becomes a call into `emit-wren.ts`.

Do not do: convert M1's targets before M1 (throwaway), or run phase 2 beside
M2 (same files). If F10 has not merged when phase 2 starts, phase 2 lands in
`js/apps/wrench/controls/` and F10's rename carries it.

## 9. Risks and open questions for Eric

1. **Sequencing.** Recommended: phase 0 before M1, then M1 authors its API as
   descriptors. Alternative: hand-write M1 as planned, convert afterwards.
   The alternative writes Dialog/Timer/Date/Font/PrintDocument twice and
   delays the deletion of `runtime.ts`'s switches by one phase; it costs
   nothing else. Which?
2. **Type dispatch inside one arity.** M1.4 specifies `Dialog.prompt(message,
   x)` branching on `x is Map`. Wren cannot overload on type, so the
   descriptor needs `t.oneOf` (which emits the branch) or M1.4 changes to
   arity-only (`prompt(message)`, `prompt(message, options)` with the old
   `defaultString` form dropped, which breaks a droplet that calls
   `prompt("?", "Anon")`). The golden test would catch the break. Allow
   `oneOf`, or change M1.4?
3. **Descriptor placement after F10.** Beside `build` in
   `js/wrench-runtime/controls/` (recommended, one file per control), or a
   separate `js/wrench-runtime/api/` directory so the designer can import
   descriptors without importing toolkit widgets? Today `props.ts` already
   imports the registry, so there is no layering gain; the split only helps
   if the object model must load in a context with no toolkit at all.
4. **Wrench docs.** Wrench has no `docs/wren/wrench/*.md` and no executed
   examples; its Help pages are rendered from the one-line descriptions.
   Adopt the stdlib convention (prose + executed examples, keyed by
   signature, gated by `wren-ref.test.ts`) for controls too? It needs a
   headless form host for the examples, which the phase-2 `test-run.ts`
   replacement provides.
5. **Snapshot format.** `docs/wren/SIGNATURES.md` (readable in PR diffs,
   recommended) vs a JSON file (machine-diffable, unreadable). Both can be
   emitted; commit one.
6. **Manifest verbs.** Keep them as manifest literals (registry-loaded, no
   TS inference, validated by `validateArgs` at dispatch) or move each app's
   verbs into a descriptor module the manifest thunks to (inference, one
   more file per app)? Recommended: keep literals for apps with verbs and no
   handler module; use descriptors where a `scripting:` module exists.
7. **Coverage report gating.** Informational (recommended) or a ceiling
   ("no new toolkit widget without a descriptor or an explicit `wren:
   false` mark")? A ceiling turns every toolkit widget PR into a binding
   decision, which is the #950-era ledger pattern the rules dislike.
8. **Budget.** The compile gate needs a number. Measured today: 29 ms worker
   boot for stdlib + all 21 control types; 63 ms for a 60-class synthetic.
   Proposed ceiling: 100 ms worker boot and 6 000 bootstrap lines on the
   bench machine, reviewed when either is hit.

Risks not needing a decision: the `Callbacks_` table must be swept when a
form unloads (Bus already does this per VM; per-form sweeping is new and is
where M1.6's "a timer belongs to the form whose event created it" lives);
`t.handle` identity requires the `Refs_` table to intern by id, or `e.sender
== Button1` is false; the descriptor lint must run under bun without DOM, so
descriptor modules must never import a `.host.ts`.

## 10. Proof of concept (committed, marked, not product code)

> **Removed in phase 0.** The real DSL in `js/wren/bindings/` subsumed it:
> the five mistake classes are pinned in `js/wren/bindings/impl.typecheck.ts`
> and the VM round trip is `js/wren/bindings/roundtrip.test.ts`. The text
> below describes the PoC as it was.

`scripts/poc/wren-bindings-descriptor.poc.ts` and
`scripts/poc/wren-bindings-descriptor.poc.test.ts`. They are outside every
tsconfig and outside the `bun test` glob; run them with the commands in their
headers.

What it proves:

1. **Inference is strong enough.** A `defineClass` value with four props
   (one read-only), three methods (one with two trailing optionals, one
   returning a string) and two events (one with fields) gives an `Impl<…>`
   under which five mistake classes are compile errors, each pinned by a
   `@ts-expect-error` that fails the typecheck if inference stops catching
   it: a missing prop; a setter with the wrong value type; a method with the
   wrong return type; an event fired with missing fields; a setter offered
   for a read-only prop. Verified with TypeScript 7's `tsc --strict`.
2. **The emitted class runs on the real VM.** The generated Wren compiles as
   `library`; `b.caption = "Go"`, `b.enabled = false`, three arities of
   `move`, and a string-returning method round-trip through
   `Host.callJSON` to a typed impl with one generic dispatcher (no
   per-property switch). A host-side type error (`b.enabled = "yes"`)
   surfaces as a Wren runtime error whose stack names the user's line 2,
   with the generated setter attributed to the library.

Measured boot (this machine, 5-run means, stdlib always loaded):

| Bootstrap | Lines | Size | Main thread | Worker |
|---|---|---|---|---|
| stdlib only | — | — | 16.6 ms | 24.6 ms |
| stdlib + today's Wrench prelude, all 21 types | 1 278 | 64 KB | 10.5 ms | 29.2 ms |
| stdlib + 60 classes × 25 props × 6 methods | 3 540 | 170 KB | 40.7 ms | 63.4 ms |

(The main-thread "stdlib only" row is higher than the prelude row because
the first VM in the process pays wasm instantiation.)

The PoC does not cover: `t.handle`/`t.value` marshalling, `t.fn` callback
tables, `t.oneOf`, services (statics), or the Properties-grid metadata. None
of those is a feasibility question; each is the same string emission and
mapped-type shape as what is proven.

## 11. Phase 2 as built

Phase 2 landed on `wrench-integration` after M1 (#1096). What changed from
§8's sketch, for phase 3's owner:

- **Every Wrench class is a descriptor**: the Event family
  (`js/wrench-runtime/model/events.ts`), `Control` and `VisualControl`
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
