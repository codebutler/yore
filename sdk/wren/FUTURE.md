# Wren — deferred work

**Issue:** #2702

A running list of things we explicitly chose not to do in the initial Wren
stdlib + Script Editor pass. Each one has a sketch of the right approach so
the next person doesn't have to re-derive it.

## Binary host values (`callBin`) — SHIPPED

`Host.callBin(name, bytes)` exists now (issue #65): a second foreign next to
`call` in `vendor/wren/wren_host.c` (`host_call_bin` / `fn_call_bin`), routed
to a separate JS `binMethods` table (`createVM({ binMethods })`) whose
handlers exchange `Uint8Array`s. Args/return are Wren `String`s used as raw
length-counted byte buffers — no base64, no UTF-8 transcode. The stdlib ships
`Files.readBlob(path)` / `Files.writeBlob(path, bytes)` on top.

Binary **verb** args/results — **SHIPPED** (#2702): `Apps.tellBin` and
`Apps.tellBytes` (`sdk/system/scripting/apps.ts`,
`sdk/system/scripting/internal/app-dispatch.ts`) ride `Host.callBin` so verbs
declared with `bytes` arguments and/or `returns: "bytes"` pass raw `Uint8Array`
payloads without JSON serialization or UTF-8 transcoding. Synthesized per-app
classes (`sdk/system/scripting/dictionary.ts`) route binary verbs automatically.

## Wren module loader (`import "name" for Class`) — SHIPPED

Shipped via `host_load_module` and `host_resolve_module` in `vendor/wren/wren_host.c` (`blog/2026-09-24-wren-bindings-generated.md`, `blog/2026-09-30-the-import-line-is-the-reference.md`): generated modules, stdlib modules, and `.wrench` libraries all load via `import "…" for …`.

## Libuv-style I/O (`io`, `os`, `scheduler`, `timer`)

wren-console ships `io` (File/Directory/Stat), `os` (Process/Platform),
`scheduler`, `timer` modules backed by libuv. None of that runs in our wasm
build (`FILESYSTEM=0`, no libuv, no libc runtime). We deliberately did NOT
port them — `Files` already covers the file-shaped use cases via our async
VFS, and `Time.sleep` covers the timer case. If a future Wren program
demands a more wren-console-compatible API, the right move is to provide
wren-console-shaped Wren classes that _delegate_ to our existing host
methods (`io.File.open(path)` → `Files.read(path)`, etc.), not to pull in
libuv. Skip the C entirely.

## Net.fetch — SHIPPED (G6a)

`import "net/http" for Http`: `Http.fetch(url, options)` and
`Http.upload(url, bytes, options)` return an `HttpResponse`. The permission
question was settled as parity with TypeScript apps (Wrench coverage track,
Decision 4): a program reaches what a TypeScript app's `fetch` reaches,
CORS and the page's cross-origin isolation included, with no prompt.

## Strings module — SHIPPED

`import "std/strings" for Strings` (`sdk/std/strings.ts`, `@wren-thread vm` —
#2702): `Strings.upcase(text)`, `Strings.downcase(text)`, and
`Strings.globMatch(text, pattern)` (Unicode case conversion and iterative
Tcl-style glob matching), executed synchronously in the VM's own thread.

## Mirror (reflection) — SHIPPED

`import "std/mirror" for Mirror, ClassMirror, MethodMirror, ObjectMirror, FiberMirror`
(`sdk/std/mirror.wren` backed by C foreigns in `vendor/wren/wren_host.c` —
#2702): synchronous VM-internal reflection over classes, methods (signatures,
arity, foreign/static flags, source module/line), instance fields, fibers
(state, caller, stack frames), and loaded module variables.

## Wren syntax structure — SHIPPED

`sdk/gui/internal/wren.grammar` (compiled to `sdk/gui/internal/wren-parser.ts`
by `scripts/build-wren-grammar.mjs` with nested block-comment and
raw/interpolated string scanning in `sdk/gui/internal/wren-tokens.ts` — #2702)
replaces the lexical regex scanner in `sdk/gui/internal/editor-syntax.ts`.
Wren now parses incrementally with Lezer both at top level and inside `<?wren ?>`
regions of HTML/Markdown via `parseMixed`, giving structural syntax navigation,
contextual type keywords (`record`, `of`, `or`), and nested block comments.

## REPL polish — SHIPPED

The Script Editor REPL ships with multi-line input detection (unbalanced
braces/parens), auto-print of bare expressions, ↑/↓ history, syntax-highlighted
`CodeEditor` prompt, and (#2702):

- **Double-print suppression on side-effect-then-return expressions — SHIPPED.**
  `interpretRepl` (`sdk/wren/repl.ts`) separates expression evaluation from
  auto-printing and tracks stdout growth during evaluation; if the expression
  wrote to stdout (such as a method ending in `System.print(...)`), the
  duplicate auto-print of its return value is suppressed.
- **Syntax-highlighted REPL input — SHIPPED.** `sdk/gui/internal/widgets/console.ts` uses a one-line `CodeEditor` with Wren syntax highlighting (`blog/2026-09-20-a-console-that-keeps-your-place.md`).
- **Tab completion.** Supported via `Console`'s `CodeEditor` and the shared Wren language service.
- **Per-prompt timing — SHIPPED.** `interpretRepl` measures elapsed evaluation
  time and formats `[12ms]` annotations shown in Scribe's and Buzz's consoles.

## Stdlib unit tests — SHIPPED

Shipped via W0 (`blog/2026-09-19-the-wren-vm-was-already-testable.md`): Wren WASM executes under `bun test` (`sdk/wren/conformance.test.ts`, `bindings.test.ts`, `samples.test.ts`, etc.).
