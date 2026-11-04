# The Wren wire without JSON

Status: investigation + prototype (draft PR). Not merged.

Since the thin runtime's step 8 (`2026-11-03-thin-wren-runtime.md`), a
designed Wrench control is built by emitted Wren calling generated
constructors and fluent setters, so a Repeater row is ~5 waited host calls
and ~32 posts, and rows got ~2.5× slower than the old TypeScript-built path.
This note maps the wire, measures where a row's time goes, evaluates the
alternatives (including WASI and a TypeScript Wren VM), and records what the
prototype on this branch changed.

## 1. The wire today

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
     the same exposure today. The fix belongs in the fork (reload the frame
     after `callForeign`) and is being done there separately; once pc
     vendors it, `fn_json` can drop its 15 scratch arguments and call
     `wrenEnsureSlots` like any foreign method (`Host.stringify` becomes
     `RawHost_.json(v)`).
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

## 6. What remains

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
- **The interpreter fix in the fork** (reload the frame after a foreign
  call, in progress separately), then `fn_json` drops its scratch arguments
  and `fn_encode_lists` is safe.
- **Beyond the wire:** what is left of a main-thread row is the emitted
  Wren build itself (`runUnhooked` ~38 % self of the 1600-row profile after
  the marshal change) and the page's widget work; the generated
  `members<Class>(o)` closures per object (above).
