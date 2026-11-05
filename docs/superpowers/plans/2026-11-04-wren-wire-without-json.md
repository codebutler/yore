# The Wren wire without JSON

Status: outbound-wire changes merged in #2254. The inbound-wire follow-up is
recorded in section 7. Sections 1–5 retain the original investigation and
its historical measurements; their line references describe that revision.

Since the thin runtime's step 8 (`2026-11-03-thin-wren-runtime.md`), a
designed Wrench control is built by emitted Wren calling generated
constructors and fluent setters, so a Repeater row is ~5 waited host calls
and ~32 posts, and rows got ~2.5× slower than the old TypeScript-built path.
This note maps the wire, measures where a row's time goes, evaluates the
alternatives (including WASI and a TypeScript Wren VM), and records what the
prototype on this branch changed.

## 1. The wire before #2254

### Waited call (`b.isEnabled()`)

1. Generated body (`sdk/wren/bindings/emit-wren.ts` `callBody`, ~l.545):
   `Ensure` checks, then `Host.callJSON(wire, {"self": id_, …})` — a Wren
   Map literal of the arguments after `encode()` (l.321: handles become
   `Refs_.ref` maps `{"__ref": [class, id]}`, blocks `Callbacks_.add` ids,
   values stay instances).
2. `Host.callJSON` (`sdk/wren/host-source.ts` l.36):
   `Callbacks_.resume_(JSON_.parse(Host.call(name, JSON_.stringify(arg))))`.
   `JSON_.stringify` is `JsonStringifier_` — Wren code that builds the text
   with `+` (one new String per piece) and scans every string's bytes for
   escapes.
3. `Host.call` → `RawHost_.call` (foreign `fn_call`, `vendor/wren/wren_host.c`
   l.122) → `host_call` (`EM_ASYNC_JS`, l.56): an asyncify unwind, the JS
   `__wrenHosts.call` (`sdk/wren/main.ts` l.108), and a rewind.
   - main-thread VM: `VMHost.call` (`sdk/wren/index.ts` l.188) → `methods[wire]`.
   - worker VM: `vm-worker.ts` `call()` posts `{type: "call", id, name, arg}`
     to the page; `worker-client.ts` (l.195) answers with `{type: "reply"}`.
4. Page: `dispatch.ts` `register` (l.1124): `methods[wire] = (json) =>
   parkable(body)` → `JSON.parse`, `args()` (`validateArgs` + `fromWire`,
   l.1094), the implementation, `reply()` = `JSON.stringify(toWire(result))`;
   `parkable`/`park` (l.875/783) answer early with
   `{"__wren_resume": ticket, run}` when blocks come due while it waits.
5. Back in Wren: `Host.checked_` makes a SECOND foreign call,
   `RawHost_.call("__wren.takeError", "")` — a second asyncify unwind/rewind —
   to learn whether the first failed; then `JSON_.parse` (`JsonParser_`, Wren
   code) of the reply, then `Callbacks_.resume_` (emit-wren l.245) loops on
   early answers (`__wren.resume`).

### Post (`b.z(3)`, every fluent setter)

1. Generated body: `Host.postJSON(wire, {map})` → `Host.post(name,
   JSON_.stringify(arg))` → `LocalHost_.local("__wren.post", name, text)`.
2. `fn_local` / `local_once` (wren_host.c l.417/375): typed slots into flat
   arrays; for `__wren.post` it appends the caller's frames, 8 of them
   `snprintf`'d as `module\x1fline\x1ffunction\x1e` (`post_frames`, l.348), then
   `host_call_local` (`EM_JS`, l.285): UTF-8 decodes each slot, asks
   `localBinary` which slots are bytes, calls `__wrenHosts.callLocal`.
3. `main.ts` `callLocal` → `VMHost.post` (index.ts l.217): held inside a
   reactive flush, else `apply` → `methods[wire](json, true)` — the same
   `JSON.parse` / `validateArgs` / `fromWire` body. On a worker, `vm-worker.ts`
   posts `{type: "post", name, arg, frames}` and the page's `worker-client.ts`
   (l.199) calls the same `host.post`.

### Events and early answers back into Wren

A fired block reaches Wren as source text interpreted by the page:
`Callbacks_.fireQueue_(ticket, id, json)` → `runBlock_` (emit-wren l.263) →
`JSON_.parse(json)` and the block's decoder. Early answers ride the waited
call's reply (`__wren_resume`). The bridge's own control posts
(`__wren.block`, `__wren.failed`, `__wren.answer`, `__wren.flush`, …) are
`Host.post` with hand-built text and carry no frames.

### Existing non-JSON paths

- `Host.callBin` + `RawHost_.encodeLists` (WLS1): top-level `List(of String)`
  parameters of waited calls, a C walk of Wren lists
  (`fn_encode_lists`, l.170), decoded by `bindings/string-lists.ts`.
- `@wren-thread vm` modules: `LocalHost_.local(wire, …)` with one typed slot
  per argument; `localSlot()` (`bindings/types.ts` l.294) classifies each
  parameter as scalar / bytes / value (`.wire_` text) / handle (`.id_`) /
  json, and `bindings/local.ts` decodes by the same table.

## 2. Measurements (before)

Environment: macOS, `bun test`/`bun` (JavaScriptCore; the browser is V8, so
absolute numbers differ), Apple Silicon, host load average 2–7 (shared with
other agents; `hw.ncpu` is not readable in the sandbox). Every number is the
fastest of several runs.

### Micro-benchmark (`scripts/bench-wren-wire.ts`, N = 5000, µs per call)

| Variant | What it does | main VM | worker VM |
|---|---|---:|---:|
| floor | a Wren method call | 0.2–0.4 | 0.2–0.4 |
| map | + the generated checks and wire Map | 0.9–1.1 | 0.6–0.8 |
| encode | + `JSON_.stringify` of that Map | 3.8–3.9 | 4.5–4.8 |
| localNoop | one `LocalHost_.local` crossing to a no-op | 1.0 | 1.7–1.9 |
| localDeep | the same, 3 frames deep | 2.0 | 2.5 |
| postText | `Host.post` of ready-made text | 1.3 | 2.7 |
| takeError | `RawHost_.call("__wren.takeError")` alone | 1.2 | 1.2 |
| postNoop | `Host.postJSON` to a no-op page method | 8.5–9.5 | 9.6–10.0 |
| postReal | `b.enabled(true)` | 9.1–9.9 | 7.4–8.1 |
| rawCall | one `RawHost_.call` to a no-op | 1.3 | 17–21 |
| callNoop | `Host.callJSON` to a no-op | 10.7 | 30–34 |
| callReal | `b.isEnabled()` | 12.2–12.5 | 34–37 |

Reading: on a main-thread VM a post is ~9 µs and ~4 of it is Wren's own JSON
encoding; a waited call adds a second asyncify suspend (`takeError`). On a
worker, a waited call's floor is the round trip (~17–21 µs) that no encoding
change touches.

### In situ: the Todo Repeater (`scripts/bench-wren-rows.ts`)

Per row: 5 waited calls (`Box.new`, `Checkbox.new`, `Button.new`,
`Widget.onClick`, `CheckControl.onChange`) and 32 posts (`text`, `z`×3,
`minW`/`minH`/`overflow`/`nowrap`/`widthSizing`/`heightSizing`/`anchored`/
`controlId`/`child`×2, `relative`, `flexNone`, `width`, `height`, `clip`,
`background`, `foreground`, `checked`). Posts average ~280 B on the wire, and
~250 B of that is the 8 frames.

| Rows | main VM | worker VM | Wren floor (100k map ops) |
|---:|---:|---:|---:|
| 200 | 290 ms | 349 ms | 252–277 ms |
| 800 | 1176 ms | 1430 ms | 258–262 ms |

Ablations, 400 rows on a main-thread VM (`Host.postJSON` edited in place):

| Variant | 400 rows |
|---|---:|
| as shipped | 635–677 ms |
| posts applied by nobody (crossing kept) | 518–576 ms |
| posts not sent (encode kept) | 495 ms |
| posts neither encoded nor sent | 226 ms |

So in situ, encoding a post's arguments costs ~21 µs (269 ms / 12 800
posts) — five times the micro-benchmark — crossing ~14 µs and the page's
apply (widget work included) 5–10 µs. Timed inside the same VM after a
400-row build: `JSON_.stringify({"self": "h7", "value": 0})` 10.3 µs, with a
12-character string value 20.6 µs, the `anchored` record 47.5 µs, and one
full `System.gc()` 3.1 ms. The CPU profile (`bun --cpu-prof-md` with a
`--profiling-funcs` build, 1600 rows) agrees: `runUnhooked` 45 % self,
`wrenCollectGarbage` 11–16 %, `wrenStringFormat` (String `+`) 11 % total,
`printf_core`/`__vfprintf_internal` (frames and `Num.toString`) ~3 %; the
page's JavaScript (dispatch, `validateArgs`, marshal, the toolkit) is a few
per cent. The cost is allocation: every `+` in the JSON writer is a new
String, and every collection traces the whole program heap.

## 3. Alternatives

Each with its expected cost from the measurements above, what changes, and
the risks.

| | Idea | Expected effect | Changes | Risk | Effort |
|---|---|---|---|---|---|
| a | A binary argument frame built in C from Wren slots (WLS1 generalized: tag bytes per null/bool/num/string/list/map/handle) | Removes the Wren encode (the ~21 µs in situ) | C encoder, JS decoder, generator | A second codec beside JSON; little gain over (b) for 2–4 slot payloads | M |
| b | Scalars, handle ids and values' cached wire text as typed foreign slots (the `@wren-thread vm` slot machinery, `localSlot`) | Same as (a) for every argument that is not a record/list/union | Generator `callBody`, one C branch, page decode by `localSlot` | Positional order must agree on both sides — it does by construction (one table) | S |
| c | Per-member compiled positional decoder from the descriptors | Part of (b): the page rebuilds the wire map by the member's parameter order | dispatch `register` | — | S |
| d | Batching posts into one message per turn (worker) | Measured: micro post 3.9 → 2.0 µs, 800 rows 962 → 938 ms (noise-level) | vm-worker/worker-client | Latency of posts during a long computation (needs a time cut) | S — **not in** |
| e | Applying pure-style setters VM-side | Would remove the crossing for some posts | Large: widget state would live in two places | Ordering with waited reads, renderer state is the page's | L — not pursued |
| f | SharedArrayBuffer ring for posts | Saves the structured clone, which (d) shows is not the cost | Ring + futex, both sides | Complexity for ~nothing | M — not pursued |
| g | **WASI / the Component Model** | None on its own: a WASI host call is still a wasm import with i32/f64 params over linear memory — what `host_call_local`'s typed slot arrays already are. The Component Model's canonical ABI is a schema-driven layout of the same values (this note's (b)+(c) is its hand-sized form) | Rebuild with wasi-sdk/wit-bindgen/jco; lose `EM_ASYNC_JS`/asyncify parking (needs JSPI or the debugger's blocking SAB protocol); Emscripten produces no components | High, for zero wire gain | XL — rejected |
| h | **A Wren VM in TypeScript** | Would dissolve the boundary (Wren objects are JS objects, a host call is a JS call) | None exists: a search finds only Emscripten builds of the C VM ([ppvk/wrenjs](https://github.com/ppvk/wrenjs), kettek's wrenjs-plus) and a TypeScript *analyzer* (wrenalyzer's port in [the VS Code extension](https://marketplace.visualstudio.com/items?itemName=BojanEndrovski.wren); [GitHub topic](https://github.com/topics/wren-language)). A port means rewriting the interpreter and every fork addition pc depends on (annotations, line/interrupt hooks, fiber error reporting, `replace_methods`, the debugger API) | The interpreter is 45 % of a row's profile; a JS interpreter of Wren's bytecode would likely be slower than the wasm one on that half | XL — rejected |

**Decision: (b) + (c), plus the JSON that remains written in C.** A post's
arguments are 2–4 slots; the typed-slot crossing already costs ~1 µs, and a
worker's structured clone of a small array is cheaper than any codec we
would write. The remaining JSON (records, lists, unions) is written by a C
walk of the Wren value (`RawHost_.json`), so the Wren JSON writer leaves the
hot path entirely, without a second wire format.

## 4. What the prototype changed

1. **Positional posts** (`emit-wren.ts` `postArgs`, `host-source.ts`
   `POST_ARGS`): a generated one-way post is
   `LocalHost_.local("__wren.postArgs", wire, receiver?, a, b, …)`, one slot
   per parameter as `localSlot` classifies it — scalar as itself, a handle as
   its `id_`, a value as its cached `wire_` (a Map standing for a value as
   its JSON), anything else as JSON text. `local_once` appends the frames for
   it as it does for `Host.post`. `main.ts` hands the slots to
   `VMHost.post(name, slots, frames)` (a worker posts them as they are); the
   page's `apply` calls the bound member's `slots` form, which rebuilds the
   wire map by parameter order (`fromSlot`: non-finite numbers become null,
   as `JSON_` wrote them; a handle id becomes its `{__ref}`) and runs the same
   `validateArgs`/`fromWire`/implementation. An embedder that answers a
   generated member with its own JSON method gets the JSON map its twin
   carried (`slotArgs`). Members with bytes or more than 12 params keep
   `Host.postJSON`. FIFO order with waited calls, the flush hold and failure
   attribution are unchanged: it is the same `post` seam with another
   argument shape.
2. **JSON written in C** (`wren_host.c` `fn_json`, `Host.stringify`): what
   still crosses as JSON — json-kind slots, every waited call's map — is
   written by a C walk of the value (`wrenGetMapEntry`, already in the fork),
   byte-identical to `JSON_` (numbers as `%.14g` with an integer fast path,
   the same escapes); an instance, a non-string key or nesting deeper than
   its scratch slots answers null and `JSON_` writes it.
   - **Found on the way: a latent interpreter bug.** The interpreter does not
     reload its frame after a foreign call (`wren_interpreter.inc`,
     `METHOD_FOREIGN`: `callForeign` then no `LOAD_FRAME`), so a foreign
     method that grows the fiber's stack (`wrenEnsureSlots` past capacity,
     which reallocates it) leaves the running frame reading the old stack.
     The first version of `fn_json` called `wrenEnsureSlots` and corrupted
     arguments in exactly the tests that happened to sit at a stack boundary
     (`rtkit.make` received `""`). `fn_json` now takes its scratch slots as
     the call's own 15 trailing arguments and never grows the stack.
     `fn_encode_lists` (`wrenEnsureSlots(vm, 9)` for a 5-argument call) has
     the same exposure. The fork now reloads the frame after a foreign
     call (codebutler/wren#17, vendored by #2256); rebased on it, `fn_json`
     takes one argument and asks for its scratch slots with
     `wrenEnsureSlots`, as any foreign method may.
3. **Frames without `snprintf`** (`post_frames`): the same
   `module\x1fline\x1ffunction\x1e` text, written by hand.
4. **Event subscriptions are posts** (`classSource`, `nowait: true` on the
   `on<Stem>(fn)` hook; approved by Eric). The block crosses as its
   `Callbacks_` id (a number slot). The page applies the subscription before
   anything the program does next (FIFO with waited calls, the flush hold
   applied before a waited call), so a fire from the next waited call
   reaches the block; a hook that refuses is a runtime error at the
   subscribing line and the program goes on (`wire-vm.test.ts`, both VM
   threads). wren.md's rule text says so.
5. **A new handle wraps no methods** (`marshal.ts` `handleWrapper`): it used
   to wrap every member of every new handle in a closure to run `after`
   hooks (a timer's cancel releasing its block). A member is now wrapped
   only when a hook is added for it, on that instance; hooks are kept per
   host object, so the most specific family wrapper (`handleClass`) runs the
   hooks its class's wrapper registered (before, a hook added through a
   class's wrapper for an object of a registered subclass was kept where that
   object's own wrapper never looked). Identity and `handleClass` semantics
   are unchanged. The generated `members<Class>(o)` closures are still built
   per object; making those a per-class table means the generated host
   adapters take the object as a parameter — a generator change left for
   later (~2 % of the profile now). Also: a class's events are looked up once
   per descriptor (`allEvents`), not per new handle.

## 5. Measurements (after)

Same environment and scripts; the host was busier during the after runs
(Wren floor 266–350 ms against 252–277 ms before), so the speed-ups are if
anything understated.

| | 200 rows main | 200 rows worker | 800 rows main | 800 rows worker |
|---|---:|---:|---:|---:|
| before | 290 | 349 | 1176 | 1430 |
| + positional posts | 207 | 291 | 847 | 1154 |
| + JSON in C | 175 | 293 | 735 | 1047 |
| + frames by hand | 169 | 233 | 647 | 962 |
| + subscriptions as posts² | | | 610–652 | 744–994 |
| + no per-method wrappers² | | | **496–543** | **755–776** |
| TypeScript-built rows, before step 8 (thin-runtime note)¹ | ~109–125 | ~154–191 | ~596–765 | ~676–686 |

¹ From the thin-runtime note: other sessions and hosts, not run with these
scripts. A rough reference, not a directly comparable row.

² Rebased on #2251, interleaved A/B/C runs at load average ~8–16 (the
previous row's state measured 634–694 / 966–1022 in the same runs); noisy,
the V8 run below is the cleaner picture.

### V8 (Chrome 156), the same row benchmark

Run in the page (agent-browser, `bunx agent-browser`), through the same
headless program host (`sdk/wren/runtime/testing/program-host.ts`) with a
real module Worker for the worker VM; 10 cores, dpr 1, fastest of 3, Wren
floor 205–225 ms on both. Reference = `origin/main` (e6ac11916) served from
an overlay of this tree with the wire's files at their `origin/main` text,
`dev-server.py` on two ports.

| | 200 main | 200 worker | 800 main | 800 worker |
|---|---:|---:|---:|---:|
| origin/main | 223 | 323 | 908 | 1307 |
| this branch | **109–113** | **151–157** | **405–421** | **591–685** |

About 2.1× on a main-thread VM and 2× on a worker, under the TypeScript-
built row's ~125 / ~765 ms (main, thin-runtime note) from before step 8.

### Wrench sample smoke, V8

`scripts/e2e/wrench-samples-smoke.mjs` sections `todo-form`, `address-book
Card` and `star-rating` pass on both revisions, and Porthole's "Connect to
desktop" sheet opens on both; screenshots taken mid-run on each and
compared: the run windows are pixel-identical (20–38 px differ per shot,
all in the taskbar clock and in pushpin/overflow icons of the designer's
panel headers, i.e. hover state). Porthole's sheet: identical.

Micro-benchmark after (µs): main post 9.1–9.9 → 2.9–3.2, main waited call
12.2 → 6.0 (its map is now written in C); worker post 7.4–8.1 → 3.3–3.9,
worker waited call 34–37 → 27–29 (the round trip remains). The 1600-row
profile after: `wrenCollectGarbage` 11 % → 5 %, `wrenStringFormat` gone from
the top, `printf_core` from 7 % to the `%.14g` of non-integers only.

## 6. What remained after #2254

- **Worker waits are now the worker's cost.** A row's 3 remaining waited
  calls are its constructors (`Box.new`, `Checkbox.new`, `Button.new`); each
  waits for the page to drain every post before it (FIFO) and come back.
  Constructors as posts would need VM-minted handle ids and would move a
  failed construct to the post's line — not done.
- **Waited calls on the wire.** A waited call still makes a second foreign
  call for its error (`Host.checked_` → `__wren.takeError`, ~1.2 µs) and its
  reply is parsed by the Wren `JsonParser_`. Typed result slots (number,
  string, bool, null, handle id) and the error riding the reply would take a
  main-thread wait from ~6 to ~3 µs — about 2 % of a row today. The early-
  answer protocol (`__wren_resume`) makes this the riskiest part of the
  wire, and dispatch.ts's parking is being changed concurrently (#2251).
- **Events into Wren** still arrive as source text plus JSON
  (`Callbacks_.fireQueue_(ticket, id, json)` → `JSON_.parse`). Not on a row
  build's path; it is on every event's.
- **Beyond the wire:** what is left of a main-thread row is the emitted
  Wren build itself (`runUnhooked` ~38 % self of the 1600-row profile after
  the marshal change) and the page's widget work; the generated
  `members<Class>(o)` closures per object (above).


## 7. Inbound events and waited results (2026-11-05)

Baseline: `0702299fa` on main, including #2254 and #2288's typed WebAssembly
loader. This follow-up keeps JSON as the representation between host and VM,
but stops executing the Wren-written JSON parser on the binding wire.

### Implementation and compatibility

- `RawHost_.parse(text)` walks UTF-8 JSON in C and creates Wren strings,
  lists, maps, numbers, booleans and null through the slot API. `Host.parse`
  tries it first and delegates refusals to `JSON_.parse`. The fallback uses
  the `RawHost_` class as a sentinel, so valid `null` and `false` results
  remain unambiguous. The public JSON library still has its original parser.
- Generated waited results, early-resume answers, callback payloads,
  structured VM-local results, and non-byte binary-call results now use
  `Host.parse`. Handle revival, validation, callback ownership, FIFO order
  and parking stay in their existing layers. Ordinary events still arrive
  as Wren source; this change removes their JSON parse cost, not compilation.
- After a text or binary host call, the C bridge invokes a synchronous
  `host_take_error` import. A saved rejection aborts the calling fiber before
  execution resumes. This removes `Host.checked_` and its second foreign
  call/Asyncify suspension. The check does not send a second worker RPC.
  Debugger commands consume the debug engine's separate pending error.
- `sdk/wren/wasm.ts` implements the new import for the standalone wasm built
  by current main. No Emscripten JavaScript glue is restored. The fork stays
  pinned to `1bd967aedcd1c7d219ccd43f7f36dd08415abcd2`.
- Inputs rejected by the fast path retain the Wren parser's behavior. This
  includes malformed JSON, containers nested beyond 64 levels, and number
  literals outside `Num.fromString`'s range. `strtod` must clear and check
  `errno`: underflow and overflowing exponents previously became zero or
  infinity silently. A direct `RawHost_.parse` call roots its input with a
  temporary Wren handle while scratch slots are reused; otherwise collection
  could free the source text midway through a large array.
- Parser buffer growth is checked and capped at 1 GiB before signed
  multiplication. Temporary memory and the input handle are released on
  success and fallback. Embedded NULs use length-counted Wren strings.
- User error attribution keeps the caller's line. The internal Scribe trace
  frame changes from `stdlib:13: checked_(_)` to `stdlib:12: call(_,_)`;
  examples and assertions now describe that frame explicitly.

### Measurement method

The earlier handoff's event numbers are withdrawn: ordinary `fire()` returns
void, so awaiting it timed enqueueing, and the subsequent burst absorbed
unfinished work. The original `ring` also did not exercise an awaited early
answer. Those observations cannot serve as before/after evidence.

The replacement harness is identical on reference and candidate, imported in
a browser or run under Bun. It validates payload results and callback counts
and checksums. Host-fired events include an acknowledgement and a final
interpret barrier; their numbers therefore include the benchmark's completion
protocol. Parser-only loops distinguish parsing cost from host transport.
The recorded samples, environment, and aggregate tables below describe this
harness, not the old toolkit-row timings.

Raw evidence (all samples, ranges, payload sizes, environment and exact wasm /
source hashes): [benchmark data](../../benchmarks/2026-11-05-wren-wire-results.json).

### Inbound measurements

macOS 27.0 arm64, Apple M1 Pro (10 cores), Bun 1.4.2/JavaScriptCore and
Chrome 156/V8 (cross-origin isolated; real worker for the worker VM).
Order was baseline, candidate, candidate, baseline. Each run has two warmups
and three measured samples of 1,000 operations; each revision's table entry
is the median of six samples. The shared machine remained heavily loaded
(load average roughly 27–38). Reversing order reduces systematic drift but
does not remove it; the raw ranges must accompany these medians. These are
synthetic binding costs, not claims of equivalent whole-application speedup.

All entries are **before → after, microseconds per operation**.

**V8**

| Case | Main VM | Worker VM |
|---|---:|---:|
| Bool result | 2.6 → 2.0 | 28.2 → 30.1 |
| Unicode string result | 10.3 → 2.5 | 42.7 → 34.0 |
| Six-field value result | 63.5 → 4.8 | 110.5 → 37.4 |
| Existing handle result | 18.8 → 3.3 | 47.2 → 36.9 |
| Deferred event inside a waited call | 89.4 → 23.6 | 140.1 → 90.5 |
| Awaited early-answer event | 207.1 → 25.8 | 327.6 → 119.8 |
| Host event + acknowledgement/drain | 145.0 → 77.3 | 274.1 → 185.1 |
| Burst of host events + final drain | 83.2 → 19.1 | 99.2 → 41.7 |
| Parse record in Wren loop | 62.6 → 1.3 | 63.8 → 1.6 |
| Parse 50-string list in Wren loop | 366.5 → 6.1 | 381.6 → 6.5 |

**JavaScriptCore**

| Case | Main VM | Worker VM |
|---|---:|---:|
| Bool result | 4.1 → 7.2 | 65.1 → 68.4 |
| Unicode string result | 39.8 → 3.7 | 143.8 → 41.7 |
| Six-field value result | 368.3 → 7.3 | 704.4 → 64.2 |
| Existing handle result | 54.2 → 4.8 | 408.4 → 64.0 |
| Deferred event inside a waited call | 263.8 → 48.2 | 456.1 → 180.2 |
| Awaited early-answer event | 991.2 → 90.6 | 1984.1 → 359.5 |
| Host event + acknowledgement/drain | 593.1 → 379.9 | 1624.5 → 728.5 |
| Burst of host events + final drain | 330.8 → 72.2 | 341.6 → 49.2 |
| Parse record in Wren loop | 266.5 → 2.2 | 271.2 → 2.1 |
| Parse 50-string list in Wren loop | 1882.2 → 8.0 | 2004.8 → 6.9 |

The structured-value and parser-only gains recur in both engines and VM
placements. Boolean results are too small/noisy to establish a general
improvement: JSC's main median worsened and both worker medians were roughly
flat. Host-event numbers include acknowledgement overhead and source
compilation; they are not raw dispatch latency. Removing the error-check
suspend was measured together with C parsing, not as a separate ablation.

The chosen next step is C parsing of the existing representation. It improves
structured replies and events without introducing a second on-wire format or
changing the early-answer protocol. Typed result slots remain a possible
future optimization; no typed-result prototype was benchmarked here.

### Browser behavior and remaining limits

Todo, Address Book's Card dialog (including saving and reloading), and Star
Rating smoke sections pass on reference and candidate. Porthole's connect
sheet opens with its address input and Cancel/Connect buttons on both. All
eight screenshots were read. The Star Rating and Porthole run areas are
pixel-identical. Address Book differs at the blinking caret (16 pixels),
and Todo at a lower border over a differently placed designer (35 pixels).
The complete desktops are not pixel-identical. The first reference Address
Book run timed out opening Card; retrying the unchanged reference passed.

The direct wasm-loader Bun smoke passes. A native scriptc smoke could not be
compiled: 28 SC0001 errors in the existing wasm-api.ts path also reproduce on
the baseline. No native executable result is claimed.

### Generic binary-format control

This replaces the earlier handoff's blanket claim that JSON wins in V8.
`msgpackr@1.12.1` was installed in a temporary directory with scripts disabled
and bundled for the browser. **The identical pure-JavaScript bundle** ran in
Bun and Chromium; no native extraction extension participated. The repository
gets only reproducible developer benchmark scripts, no runtime dependency.

Decode compares `TextDecoder` + `JSON.parse` with unpacking bytes. Encode
compares `JSON.stringify` + `TextEncoder` with packing. Every shape has eight
payload variants. Seven measured samples of 20,000 operations rotate the codec
and direction order after warmup. Encoders and decoders are separate; record
messages include their schema and must decode using a fresh decoder. Roundtrip
values are checked, output bytes copied before reuse, and raw samples retained.
This does not measure a C MessagePack decoder, wasm memory copying, worker
transport, or Wren value construction.

Cells are **encode / decode medians in microseconds**. `Records` means
independent MessagePack records including their definitions.

**V8**

| Shape | JSON | MessagePack maps | Records |
|---|---:|---:|---:|
| small | 0.639 / 0.343 | 0.122 / 0.106 | 0.275 / 0.315 |
| record | 0.853 / 0.686 | 0.418 / 0.365 | 0.651 / 1.036 |
| color | 0.742 / 0.653 | 0.337 / 0.294 | 0.579 / 0.651 |
| sample | 1.000 / 0.719 | 0.483 / 0.414 | 0.741 / 0.753 |
| strings50 | 3.855 / 3.257 | 2.732 / 5.536 | 2.855 / 5.584 |
| refs200 | 13.697 / 21.632 | 17.996 / 19.782 | 17.101 / 10.706 |

**JavaScriptCore**

| Shape | JSON | MessagePack maps | Records |
|---|---:|---:|---:|
| small | 0.079 / 0.112 | 0.271 / 0.121 | 0.184 / 0.421 |
| record | 0.938 / 1.319 | 0.639 / 0.805 | 2.066 / 2.220 |
| color | 0.373 / 0.292 | 0.362 / 0.420 | 0.635 / 5.062 |
| sample | 0.724 / 0.562 | 2.201 / 0.958 | 2.144 / 3.935 |
| strings50 | 5.650 / 12.136 | 10.762 / 29.176 | 9.448 / 34.979 |
| refs200 | 26.911 / 94.595 | 80.833 / 169.237 | 49.728 / 93.981 |

MessagePack maps clearly win several small shapes in V8. The 50-string list
wins on encode but loses on decode; the 200-handle list and independent-record
mode have different tradeoffs. JSC favors JSON for most shapes, with the
placement record an exception. The old universal claim is unsupported.

**Decision:** do not vendor a generic binary codec in this follow-up. The
selective page-side wins merit future end-to-end measurement, but do not yet
establish a cross-engine wire improvement sufficient to add another decoder
and representation. C parsing already removes the expensive Wren-written
parser while preserving JSON interoperability and existing errors.

To reproduce the codec control, run
`bun scripts/prepare-wire-codec-bench.ts`; it prints the temporary standalone
module path. Import that same module in Bun and through agent-browser (as a
self-contained data URL), then call `run({ n: 20000, samples: 7 })`.
To reproduce inbound results, use
`bun --preload ./scripts/test-preload.js scripts/bench-wren-events-cli.ts 1000 3 both Host.parse`
on this branch and `JSON_.parse` on main with the same benchmark scripts.
In the browser, import `scripts/bench-wren-events.ts` and call `runWrenEvents`
with matching options. Repeat baseline/candidate/candidate/baseline.

### Integrated Todo rows

Three runs per revision and case, using the program host with actual Repeater
rows. Values below are **before → after medians in milliseconds**. These use
current main as their baseline and are not directly comparable to section 5's
older builds or fastest-of-three figures.

| Engine | 200 main | 800 main | 200 worker | 800 worker |
|---|---:|---:|---:|---:|
| V8 | 138.9 → 102.6 | 517.4 → 415.0 | 225.6 → 224.4 | 863.5 → 725.9 |
| JavaScriptCore | 339.5 → 305.5 | 996.4 → 1050.3 | 435.1 → 691.8 | 3098.0 → 2629.0 |

V8's Wren-only floor was comparable: median 267–293 ms before and 263–291 ms
after across cases. Its 800-row measurements support an integrated improvement.
JSC's floors were inflated and variable (individual samples span roughly
458–3,497 ms, against the earlier approximately 250 ms floor), so the JSC row
results are inconclusive. Neither engine's 200-worker result establishes a
row-speed improvement. Exact row samples and floors are in the raw evidence.

### Validation

Focused coverage includes numeric overflow/underflow and subnormal rejection,
negative zero, escaped Unicode and NULs, deep fallback, transient-input GC,
text/binary rejection recovery, callback ordering/ownership, and debugger
rejection/recovery both while stopped and while pausing on a host failure.
The broader targeted suite includes sdk/wren, Scribe, Wrench and Help's Wren
examples; the full repository test suite was not requested.

Final local checks: lint, format:check and typecheck pass. The targeted CI
wrapper (`bun scripts/test.mjs sdk/wren/ apps/scribe/ apps/wrench/
apps/help/wren-examples.test.ts`) passes **4,654 tests across 182 files, zero
failures**. No timeout retries were needed.
