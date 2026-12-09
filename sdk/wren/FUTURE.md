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
`Files.readBlob(path)` / `Files.writeBin(path, bytes)` on top.

Still deferred: binary **verb** args/results (`Paint.exportPng`,
`Music.getRaw`, `Camera.snapshot`). `Apps.tell` is JSON-only; a binary verb
channel would route the dictionary's `tell` through `callBin` with a small
header convention (the `writeBin` wire format — JSON header + `\n` + bytes —
is the template). Add it when the first binary verb lands.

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

## Strings module

wren-console's `Strings.upcase` / `downcase` / `globMatch` ship as C foreigns
(utf8.h + Tcl glob match). The upcase/downcase part is one `String#toUpperCase`
away in JS land — easy to add as `strings.upcase` / `strings.downcase` host
methods. globMatch is a small pure-Wren parser if we want it. Added only when
a script asks for it.

## Mirror (reflection)

wren-console's `Mirror` module reaches into Wren internals via C foreigns
(ObjFiber inspection, ClassMirror, etc.) — not portable to our generic
`Host.call` bridge. Wren-side reflection in the embedder model is limited
to what's reachable via `is`, `.toString`, and `Object.same`. If we ever
want full fiber/class introspection we'd need C-side foreigns; not worth it
until something concrete depends on it.

## Wren syntax structure

`sdk/gui/internal/editor-syntax.ts` classifies Wren both at the top level and
inside `<?wren ?>` regions of Markdown/HTML. Script Editor selects it with
`language: "wren"`. This remains lexical classification (no Wren AST) — fine for highlighting, won't support things like
parser-driven indentation, structural folding, or smart bracket matching
beyond the regex. A real lezer grammar would unlock those; not worth it
until a user complains about indent.

## REPL polish

The Script Editor REPL ships with the basics: multi-line input detection
(unbalanced braces/parens), auto-print of bare expressions, ↑/↓ history,
prompt-line. Deferred:

- **Double-print of side-effect-then-return expressions.** Wren's
  `System.print(s)` returns `s`, and a method whose last expression is
  `System.print(...)` therefore returns the printed value too. So
  `Greeter.hello("x")` prints `Hello, x!` from inside the method AND
  again as the REPL's auto-print of the return value. Possible fixes:
  (a) suppress auto-print if the expression's stdout grew during the
  interpret (track byte-count before/after), or (b) detect "trailing
  call expression that names a known printer" — both heuristics with
  rough edges. Lowest-cost user fix today: drop the result with
  `var _ = Greeter.hello("x")`.
- **Syntax-highlighted REPL input — SHIPPED.** `sdk/gui/internal/widgets/console.ts` uses a one-line `CodeEditor` with Wren syntax highlighting (`blog/2026-09-20-a-console-that-keeps-your-place.md`).
- **Tab completion.** Mostly supported via `Console`'s `CodeEditor`; keyword/builtin completion list remains optional.
- **Per-prompt timing.** REPL doesn't show how long each interpret took;
  easy to add a `[12ms]` annotation if useful.

## Stdlib unit tests — SHIPPED

Shipped via W0 (`blog/2026-09-19-the-wren-vm-was-already-testable.md`): Wren WASM executes under `bun test` (`sdk/wren/conformance.test.ts`, `bindings.test.ts`, `samples.test.ts`, etc.).
