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
